import type Long from 'long';
import _, { isEmpty, isNumber, toNumber } from 'lodash';
import { queueAttachmentDownloads } from './attachments';
import { Data } from '../data/data';
import { ConversationModel } from '../models/conversation';
import { MessageModel } from '../models/message';
import { ConvoHub } from '../session/conversations';
import { type BaseDecodedEnvelope, type SwarmDecodedEnvelope } from './types';
import { MessageDirection } from '../models/messageType';
import { READ_MESSAGE_STATE } from '../models/conversationAttributes';
import { ConversationTypeEnum } from '../models/types';
import { SignalService } from '../protobuf';
import { DisappearingMessages } from '../session/disappearing_messages';
import { PubKey } from '../session/types';
import { UserUtils } from '../session/utils';
import { lookupQuoteInStore, pushQuotedMessageDetails } from '../state/ducks/conversations';
import { selectMemberInviteSentOutsideRedux } from '../state/selectors/groups';
import { LinkPreviews } from '../util/linkPreviews';
import { GroupV2Receiver } from './groupv2/handleGroupV2Message';
import LIBSESSION_CONSTANTS from '../session/utils/libsession/libsession_constants';
import { longOrNumberToNumber } from '../types/long/longOrNumberToNumber';
import { getHideMessageRequestBannerOutsideRedux } from '../state/selectors/settings';
import { showMessageRequestBannerOutsideRedux } from '../state/ducks/settings';
import { getFeatureFlag } from '../state/ducks/types/releasedFeaturesReduxTypes';
import type { StateType } from '../state/reducer';
import { isUsFromCache } from '../session/utils/User';
import { isUsAnySogsFromCache } from '../session/apis/open_group_api/sogsv3/knownBlindedkeys';

export async function pushQuotedMessageToStoreIfNeeded(quoteDetails: {
  id: Long | number;
  author: string;
}) {
  const idNumber = longOrNumberToNumber(quoteDetails.id);
  const { foundProps } = lookupQuoteInStore({
    timestamp: idNumber,
    quotedMessagesInStore:
      (window.inboxStore?.getState() as StateType)?.conversations.quotedMessages || [],
  });
  if (foundProps) {
    return foundProps;
  }
  // If the quote is not found in memory, we try to find it in the DB
  // We always look for the quote by sentAt timestamp, for opengroups, closed groups and session chats
  // this will return an array of sent messages by id that we have locally.
  const quotedMessagesCollection = await Data.getMessagesBySenderAndSentAt([
    {
      timestamp: idNumber,
      source: quoteDetails.author,
    },
  ]);

  const first = quotedMessagesCollection?.at(0);
  const foundPropsOrLookedUp = first?.getMessageModelProps();

  if (foundPropsOrLookedUp) {
    window?.log?.info(`Found quoted message id: ${idNumber}`);
    window.inboxStore?.dispatch(pushQuotedMessageDetails(foundPropsOrLookedUp));
  } else {
    window?.log?.info(`We did not found quoted message ${idNumber}.`);
  }

  return foundPropsOrLookedUp;
}

/**
 * Note: this function does not trigger a write to the db nor trigger redux update.
 * You have to call msg.commit() once you are done with the handling of this message
 */
async function copyFromQuotedMessage(
  msg: MessageModel,
  quote?: SignalService.DataMessage.IQuote | null
): Promise<void> {
  if (!quote) {
    return;
  }
  const { id: quoteId, author } = quote;

  const quoteLocal = {
    timestamp: longOrNumberToNumber(quoteId),
    author:
      isUsFromCache(author) || isUsAnySogsFromCache(author)
        ? UserUtils.getOurPubKeyStrFromCache()
        : author,
  };
  const foundPropsOrLookedUp = await pushQuotedMessageToStoreIfNeeded(quote);

  if (!foundPropsOrLookedUp) {
    msg.setQuote(quoteLocal);
    return;
  }

  msg.setQuote(quoteLocal);
}

/**
 * Note: This does not trigger a redux update, nor write to the DB
 */
function handleLinkPreviews(messageBody: string, messagePreview: any, message: MessageModel) {
  const urls = LinkPreviews.findLinks(messageBody);
  const incomingPreview = messagePreview || [];
  const preview = incomingPreview
    .filter(
      (item: any) =>
        (item.image || item.title) &&
        urls.includes(item.url) &&
        LinkPreviews.isLinkSafeToOpen(item.url)
    )
    .map((p: any) => ({
      ...p,
      pending: true,
    }));
  if (preview.length < incomingPreview.length) {
    window?.log?.info(
      `${message.idForLogging()}: Eliminated ${
        preview.length - incomingPreview.length
      } previews with invalid urls'`
    );
  }

  message.setPreview(preview);
}

export type RegularMessageType = Pick<
  SignalService.DataMessage,
  | 'attachments'
  | 'body'
  | 'flags'
  | 'communityInvitation'
  | 'quote'
  | 'preview'
  | 'reaction'
  | 'profile'
  | 'profileKey'
  | 'blocksCommunityMessageRequests'
> & { isRegularMessage: true };

/**
 * This function is just used to make sure we do not forward things we shouldn't in the incoming message pipeline
 */
export function toRegularMessage(rawDataMessage: SignalService.DataMessage): RegularMessageType {
  return {
    ..._.pick(rawDataMessage, [
      'attachments',
      'preview',
      'reaction',
      'body',
      'flags',
      'profileKey',
      'communityInvitation',
      'quote',
      'profile',
      'blocksCommunityMessageRequests',
    ]),
    isRegularMessage: true,
  };
}

async function toggleMsgRequestBannerIfNeeded(
  conversation: ConversationModel,
  message: MessageModel,
  source: string
) {
  if (!conversation.isPrivate() || !message.isIncoming()) {
    return;
  }

  const incomingMessageCount = await Data.getMessageCountByType(
    conversation.id,
    MessageDirection.incoming
  );
  const isFirstRequestMessage = incomingMessageCount < 2;
  if (
    conversation.isIncomingRequest() &&
    isFirstRequestMessage &&
    getHideMessageRequestBannerOutsideRedux()
  ) {
    await showMessageRequestBannerOutsideRedux();
  }

  // For edge case when messaging a client that's unable to explicitly send request approvals
  if (conversation.isOutgoingRequest()) {
    // Conversation was not approved before so a sync is needed
    await conversation.addIncomingApprovalMessage(toNumber(message.get('sent_at')) - 1, source);
  }
  // should only occur after isOutgoing request as it relies on didApproveMe being false.
  await conversation.setDidApproveMe(true);
}

async function handleMessageFromPendingMember(
  conversation: ConversationModel,
  message: MessageModel,
  source: string
) {
  const convoId = conversation.id;
  if (
    !conversation.isClosedGroupV2() ||
    !message.isIncoming() ||
    !conversation.weAreAdminUnblinded() || // this checks on libsession of that group if we are an admin
    !conversation.getGroupMembers().includes(source) || // this check that the sender of that message is indeed a member of the group
    !PubKey.is03Pubkey(convoId) ||
    !PubKey.is05Pubkey(source)
  ) {
    return;
  }

  const isMemberInviteSent = selectMemberInviteSentOutsideRedux(source, convoId);
  if (!isMemberInviteSent) {
    return; // nothing else to do
  }
  // we are an admin and we received a message from a member whose invite is `pending`. Update that member state now and push a change.
  await GroupV2Receiver.handleGroupUpdateInviteResponseMessage({
    groupPk: convoId,
    author: source,
    change: { isApproved: true },
    messageHash: null,
  });
}

async function handleRegularMessage(
  conversation: ConversationModel,
  sendingDeviceConversation: ConversationModel,
  message: MessageModel,
  rawDataMessage: RegularMessageType,
  decodedEnvelope: BaseDecodedEnvelope
): Promise<void> {
  // this does not trigger a UI update nor write to the db
  await copyFromQuotedMessage(message, rawDataMessage.quote);

  if (
    rawDataMessage.communityInvitation &&
    rawDataMessage.communityInvitation.url &&
    rawDataMessage.communityInvitation.name
  ) {
    message.setCommunityInvitation(rawDataMessage.communityInvitation);
  }

  handleLinkPreviews(rawDataMessage.body, rawDataMessage.preview, message);

  // Sized from the proof THIS message carried, not from what we had stored for its sender. The stored
  // record is only ever refreshed by a message that also carries a profile block
  // (buildPrivateProfileChangeFromSwarmDataMessage returns null without one), so sizing from it made the
  // limit depend on the profile rather than on the proof: a first message from a newly-Pro sender, or any
  // message sent without a profile, would be cut against a record that had never heard of their proof.
  // iOS and Android both read the arriving proof here.
  //
  // Our own messages synced from another device are sized the same way. Reading our current access
  // instead would cut a message we sent while Pro once our Pro has lapsed, so this device would store a
  // shorter copy than the one our other devices and the recipients hold.
  const senderIsProForThisMessage = decodedEnvelope.proProofEntitlesFeaturesAtSentTime();

  // NOTE: The truncation value must be the Pro count so when Pro is released older clients wont truncate pro messages.
  const maxChars =
    !getFeatureFlag('proAvailable') || senderIsProForThisMessage
      ? LIBSESSION_CONSTANTS.MESSAGE_CHARACTER_LIMIT_PRO
      : LIBSESSION_CONSTANTS.MESSAGE_CHARACTER_LIMIT_STANDARD;

  const body = [...rawDataMessage.body].slice(0, maxChars).join('');

  message.set({
    // quote: rawDataMessage.quote, // do not do this copy here, it must be done only in copyFromQuotedMessage()
    attachments: rawDataMessage.attachments?.map(m => ({
      ...m,
      pending: true,
    })),
    body,
    conversationId: conversation.id,
    messageHash: decodedEnvelope.messageHash,
    errors: undefined,
  });

  const serverTimestamp = message.get('serverTimestamp');
  if (
    conversation.isOpenGroupV2() &&
    PubKey.isBlinded(sendingDeviceConversation.id) &&
    isNumber(serverTimestamp)
  ) {
    const updateBlockTimestamp = !rawDataMessage.blocksCommunityMessageRequests
      ? 0
      : serverTimestamp;
    await sendingDeviceConversation.updateBlocksSogsMsgReqsTimestamp(updateBlockTimestamp, false);
  }

  await toggleMsgRequestBannerIfNeeded(conversation, message, decodedEnvelope.getAuthor());
  await handleMessageFromPendingMember(conversation, message, decodedEnvelope.getAuthor());

  const conversationActiveAt = conversation.getActiveAt();
  if (
    !conversationActiveAt ||
    conversation.isHidden() ||
    (message.get('sent_at') || 0) > conversationActiveAt
  ) {
    const interactionNotification = message.getInteractionNotification();
    conversation.setActiveAt(message.get('sent_at'));
    conversation.setLastMessage(message.getNotificationText());
    conversation.setLastMessageInteraction(
      interactionNotification
        ? {
            type: interactionNotification.interactionType,
            status: interactionNotification.interactionStatus,
          }
        : null
    );

    // A conversation is resurfaced by someone else messaging you. A copy of our own message, synced
    // from another of our devices, arrives here the same way but is not that — nobody has contacted
    // us — so a conversation we hid stays hidden.
    //
    // Keyed on the sender rather than on the conversation: Note to Self is where our own messages
    // always land, but they can sync into any conversation, and the question is who sent it.
    if (!isUsFromCache(decodedEnvelope.getAuthor())) {
      await conversation.unhideIfNeeded(false);
    }
  }

  // we just received a message from that user so we reset the typing indicator for this convo
  await conversation.notifyTypingNoCommit({
    isTyping: false,
    sender: decodedEnvelope.getAuthor(),
  });
}

async function markConvoAsReadIfOutgoingMessage(
  conversation: ConversationModel,
  message: MessageModel
) {
  const isOutgoingMessage =
    message.get('type') === 'outgoing' || message.get('direction') === 'outgoing';
  if (isOutgoingMessage) {
    const sentAt = message.get('serverTimestamp') || message.get('sent_at');
    if (sentAt) {
      const expirationType = message.getExpirationType();
      const expireTimer = message.getExpireTimerSeconds();
      // NOTE starting disappearing messages timer for all outbound messages
      if (
        expirationType &&
        expireTimer > 0 &&
        Boolean(message.getExpirationStartTimestamp()) === false
      ) {
        const expirationMode = DisappearingMessages.changeToDisappearingConversationMode(
          conversation,
          expirationType,
          expireTimer
        );

        if (expirationMode !== 'off') {
          message.setMessageExpirationStartTimestamp(
            DisappearingMessages.setExpirationStartTimestamp(
              expirationMode,
              message.get('sent_at'),
              'markConvoAsReadIfOutgoingMessage',
              message.id
            )
          );
          await message.commit();
        }
      }
      conversation.markConversationRead({
        newestUnreadDate: sentAt,
        fromConfigMessage: false,
      });
    }
  }
}

export async function handleMessageJob(
  messageModel: MessageModel,
  conversation: ConversationModel,
  regularDataMessage: RegularMessageType,
  decodedEnvelope: SwarmDecodedEnvelope
) {
  window?.log?.info(
    `Starting handleMessageJob for message ${messageModel.idForLogging()}, ${
      messageModel.get('serverTimestamp') || messageModel.get('timestamp')
    } in conversation ${conversation.idForLogging()}, messageHash: ${decodedEnvelope.messageHash}`
  );

  const sendingDeviceConversation = await ConvoHub.use().getOrCreateAndWait(
    decodedEnvelope.getAuthor(),
    ConversationTypeEnum.PRIVATE
  );

  try {
    // NOTE we handle incoming disappear after send messages and sync messages here
    if (
      conversation &&
      messageModel.getExpireTimerSeconds() > 0 &&
      !messageModel.getExpirationStartTimestamp()
    ) {
      const expirationMode = DisappearingMessages.changeToDisappearingConversationMode(
        conversation,
        messageModel.getExpirationType(),
        messageModel.getExpireTimerSeconds()
      );
      const expireTimer = messageModel.getExpireTimerSeconds();

      if (expirationMode === 'deleteAfterSend' && expireTimer > 0) {
        const expirationStartTimestamp = DisappearingMessages.setExpirationStartTimestamp(
          expirationMode,
          messageModel.get('sent_at'),
          'handleMessageJob',
          messageModel.id
        );
        if (expirationStartTimestamp) {
          messageModel.setMessageExpirationStartTimestamp(expirationStartTimestamp);
          messageModel.setExpiresAt(expirationStartTimestamp + expireTimer * 1000);
        }
      }
    }

    if (messageModel.isExpirationTimerUpdate()) {
      // NOTE if we turn off disappearing messages from a legacy client expirationTimerUpdate can be undefined but the flags value is correctly set
      const expirationTimerUpdate = messageModel.getExpirationTimerUpdate();
      if (!expirationTimerUpdate || isEmpty(expirationTimerUpdate)) {
        window.log.debug(
          `[handleMessageJob] The ExpirationTimerUpdate is not defined correctly message: ${messageModel.get(
            'id'
          )}\nexpirationTimerUpdate: ${JSON.stringify(expirationTimerUpdate)}`
        );
        return;
      }

      const expireTimerUpdate = expirationTimerUpdate?.expireTimer || 0;
      const expirationModeUpdate = DisappearingMessages.changeToDisappearingConversationMode(
        conversation,
        expirationTimerUpdate?.expirationType,
        expireTimerUpdate
      );

      await conversation.updateExpireTimer({
        providedDisappearingMode: expirationModeUpdate,
        providedExpireTimer: expireTimerUpdate,
        providedSource: decodedEnvelope.getAuthor(),
        fromSync: decodedEnvelope.getAuthor() === UserUtils.getOurPubKeyStrFromCache(),
        sentAt: messageModel.get('received_at'),
        existingMessage: messageModel,
        shouldCommitConvo: false,
        fromCurrentDevice: false,
        fromConfigMessage: false,
        messageHash: decodedEnvelope.messageHash,
        // NOTE we don't commit yet because we want to get the message id, see below
      });
    } else {
      // this does not commit to db nor UI unless we need to approve a convo
      await handleRegularMessage(
        conversation,
        sendingDeviceConversation,
        messageModel,
        regularDataMessage,
        decodedEnvelope
      );
    }

    await processProDetailsForMsg({ sendingDeviceConversation, messageModel, decodedEnvelope });

    if (decodedEnvelope.replayedPlaceholder?.wasRead) {
      messageModel.set({ unread: READ_MESSAGE_STATE.read });
    }

    // save the message model to the db and then save the messageId generated to our in-memory copy
    const id = await messageModel.commit();
    messageModel.setId(id);

    // Note that this can save the message again, if jobs were queued. We need to
    //   call it after we have an id for this message, because the jobs refer back
    //   to their source message.

    conversation.setActiveAt(
      Math.max(conversation.getActiveAt() || 0, messageModel.get('sent_at') || 0)
    );
    // this is a throttled call and will only run once every 1 sec at most
    conversation.updateLastMessage();
    await conversation.commit();

    if (conversation.id !== sendingDeviceConversation.id) {
      await sendingDeviceConversation.commit();
    }

    void queueAttachmentDownloads(messageModel, conversation);

    await markConvoAsReadIfOutgoingMessage(conversation, messageModel);
    // a replayed message is old, so it never notifies
    if (messageModel.get('unread') && !decodedEnvelope.replayedPlaceholder) {
      conversation.throttledNotify(messageModel);
    }
  } catch (error) {
    const errorForLog = error && error.stack ? error.stack : error;
    window?.log?.error('handleMessageJob', messageModel.idForLogging(), 'error:', errorForLog);
  }
}

async function processProDetailsForMsg({
  decodedEnvelope,
  messageModel,
}: {
  sendingDeviceConversation: ConversationModel;
  messageModel: MessageModel;
  decodedEnvelope: SwarmDecodedEnvelope;
}) {
  // - if there are no pro proof, or
  // - the pro proof is not valid (validOrExpired) at the time the message was sent, or
  // - the pro proof is expired at the time the message was sent, or
  // - the pro proof is revoked at the time the message was sent
  // do not save the pro features associated with that message
  if (
    !decodedEnvelope.validPro ||
    !decodedEnvelope.isProProofValidOrExpired() ||
    decodedEnvelope.isProProofExpiredAtMs(decodedEnvelope.sentAtMs) ||
    decodedEnvelope.isProProofRevokedAtMs(decodedEnvelope.sentAtMs)
  ) {
    return;
  }

  // otherwise, we have a valid pro proof, save the bitset of pro features used in the message
  if (decodedEnvelope.validPro.proMessageBitset || decodedEnvelope.validPro.proProfileBitset) {
    // Note: msgModel.commit() is always called when receiving a message.
    messageModel.setProFeaturesUsed(decodedEnvelope.validPro);
  }
}
