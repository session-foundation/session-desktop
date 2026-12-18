/* eslint-disable no-await-in-loop */
import { ContactInfoGet, GroupPubkeyType, UserGroupsGet } from 'libsession_util_nodejs';
import { compact, difference, isEmpty, isNil, isNumber, partition } from 'lodash';
import { ConfigDumpData } from '../data/configDump/configDump';
import { SettingsKey } from '../data/settings-key';
import { deleteAllMessagesByConvoIdNoConfirmation } from '../interactions/conversationInteractions';
import { getOpenGroupManager } from '../session/apis/open_group_api/opengroupV2/OpenGroupManagerV2';
import { OpenGroupUtils } from '../session/apis/open_group_api/utils';
import { getOpenGroupV2ConversationId } from '../session/apis/open_group_api/utils/OpenGroupUtils';
import { getSwarmPollingInstance } from '../session/apis/snode_api';
import { ConvoHub } from '../session/conversations';
import { ProfileManager } from '../session/profile_manager/ProfileManager';
import { PubKey } from '../session/types';
import { StringUtils, UserUtils } from '../session/utils';
import { FetchMsgExpirySwarm } from '../session/utils/job_runners/jobs/FetchMsgExpirySwarmJob';
import { LibSessionUtil } from '../session/utils/libsession/libsession_utils';
import { SessionUtilContact } from '../session/utils/libsession/libsession_utils_contacts';
import { SessionUtilConvoInfoVolatile } from '../session/utils/libsession/libsession_utils_convo_info_volatile';
import { SessionUtilUserGroups } from '../session/utils/libsession/libsession_utils_user_groups';
import { configurationMessageReceived } from '../shims/events';
import { getCurrentlySelectedConversationOutsideRedux } from '../state/selectors/conversations';
import { assertUnreachable, stringify, toFixedUint8ArrayOfLength } from '../types/sqlSharedTypes';
import { BlockedNumberController } from '../util';
import { Storage } from '../util/storage';
import { sleepFor } from '../session/utils/Promise';
// eslint-disable-next-line import/no-unresolved, import/extensions
import { HexString } from '../node/hexStrings';
import {
  SnodeNamespace,
  SnodeNamespaces,
  SnodeNamespacesUserConfig,
} from '../session/apis/snode_api/namespaces';
import { RetrieveMessageItemWithNamespace } from '../session/apis/snode_api/types';
import { groupInfoActions } from '../state/ducks/metaGroups';
import {
  ConfigWrapperObjectTypesMeta,
  ConfigWrapperUser,
  getGroupPubkeyFromWrapperType,
  isStaticSessionWrapper,
  isUserConfigWrapperType,
} from '../webworker/workers/browser/libsession_worker_functions';
// eslint-disable-next-line import/no-unresolved, import/extensions
import { Data } from '../data/data';

// eslint-disable-next-line import/no-unresolved
import {
  ContactsWrapperActions,
  UserGenericWrapperActions,
  MetaGroupWrapperActions,
  UserGroupsWrapperActions,
  ConvoInfoVolatileWrapperActions,
} from '../webworker/workers/browser/libsession_worker_interface';
import { CONVERSATION } from '../session/constants';
import { CONVERSATION_PRIORITIES, ConversationTypeEnum } from '../models/types';
import { getFeatureFlag } from '../state/ducks/types/releasedFeaturesReduxTypes';
import {
  buildPrivateProfileChangeFromContactUpdate,
  buildPrivateProfileChangeFromUserProfileUpdate,
  type SessionProfilePrivateChange,
} from '../models/profile';
import {
  getCachedUserConfig,
  UserConfigWrapperActions,
} from '../webworker/workers/browser/libsession/libsession_worker_userconfig_interface';
import { reconcileProProof } from '../state/ducks/proBackendData';
import { ed25519Str } from '../session/utils/String';
import { isErasedGroupStub } from './erasedGroupStub';

type IncomingUserResult = {
  /** false when the wrapper holds the same config as before the merge */
  configChanged: boolean;
  needsPush: boolean;
  needsDump: boolean;
  publicKey: string;
  latestEnvelopeTimestamp: number;
  namespace: SnodeNamespacesUserConfig;
};

function byUserNamespace(incomingConfigs: Array<RetrieveMessageItemWithNamespace>) {
  const groupedByVariant: Map<
    SnodeNamespacesUserConfig,
    Array<RetrieveMessageItemWithNamespace>
  > = new Map();

  incomingConfigs.forEach(incomingConfig => {
    const { namespace } = incomingConfig;
    if (!SnodeNamespace.isUserConfigNamespace(namespace)) {
      throw new Error(`Invalid namespace on byUserNamespace: ${namespace}`);
    }

    if (!groupedByVariant.has(namespace)) {
      groupedByVariant.set(namespace, []);
    }

    groupedByVariant.get(namespace)?.push(incomingConfig);
  });
  return groupedByVariant;
}

async function printDumpForDebug(prefix: string, variant: ConfigWrapperObjectTypesMeta) {
  if (isStaticSessionWrapper(variant)) {
    return; // nothing to print for those static wrappers
  }

  if (isUserConfigWrapperType(variant)) {
    window.log.info(prefix, StringUtils.toHex(await UserGenericWrapperActions.makeDump(variant)));
    return;
  }

  const metaGroupDumps = await MetaGroupWrapperActions.metaMakeDump(
    getGroupPubkeyFromWrapperType(variant)
  );
  window.log.info(prefix, StringUtils.toHex(metaGroupDumps));
}

/**
 * Note the `mergedCount` in the result. libSession's `merge()` reports which hashes it actually
 * took in, and a message it could not merge is simply absent from that list — no throw, no error.
 * So 2-of-3 looks exactly like 3-of-3 to a caller that only checks for an exception, and anything
 * relying on "we incorporated what we fetched" has to compare the counts instead.
 */
async function mergeUserConfigsWithIncomingUpdates(
  incomingConfigs: Array<RetrieveMessageItemWithNamespace>
): Promise<{ results: Map<ConfigWrapperUser, IncomingUserResult>; mergedCount: number }> {
  // first, group by namespaces so we do a single merge call
  // Note: this call throws if given a non user kind as this function should only handle user variants/kinds
  const groupedByNamespaces = byUserNamespace(incomingConfigs);

  const groupedResults: Map<ConfigWrapperUser, IncomingUserResult> = new Map();
  let mergedCount = 0;

  const us = UserUtils.getOurPubKeyStrFromCache();

  try {
    for (let index = 0; index < groupedByNamespaces.size; index++) {
      const namespace = [...groupedByNamespaces.keys()][index];
      const sameVariant = groupedByNamespaces.get(namespace);
      if (!sameVariant?.length) {
        continue;
      }
      const toMerge = sameVariant.map(msg => ({
        data: StringUtils.fromBase64ToArray(msg.data),
        hash: msg.hash,
      }));

      const variant = LibSessionUtil.userNamespaceToVariant(namespace);

      if (getFeatureFlag('debugLibsessionDumps')) {
        await printDumpForDebug(
          `printDumpsForDebugging: before merge of ${toMerge.length}, ${variant}:`,
          variant
        );
      }
      const activeHashesBefore = await UserGenericWrapperActions.activeHashes(variant);
      let hashesMerged: Array<string>;
      // Note: we cache the UserConfig fields, so on merge/init we need to call the methods directly, and not through
      // the GenericWrapperActions
      switch (variant) {
        case 'UserConfig': {
          // Watches both the access expiry and the prepaid marker. The prepaid marker matters on its
          // own: another device's purchase syncs one before the expiry moves, which is exactly when we
          // want to re-read our status. The auto-renewing flag is deliberately not watched — a change
          // there re-derives the display from the value we just received, so fetching would confirm what
          // we were already told.
          //
          // Note: those `?? 0` is here because android sets it to 0 even if it should be unset.
          const proAccessExpiryBefore = (await UserConfigWrapperActions.getProAccessExpiry()) ?? 0;
          hashesMerged = await UserConfigWrapperActions.merge(toMerge);
          const proAccessExpiryAfter = (await UserConfigWrapperActions.getProAccessExpiry()) ?? 0;

          const accessExpiryChanged = proAccessExpiryBefore !== proAccessExpiryAfter;

          if (accessExpiryChanged) {
            // The expiry-changed proof nudge, called directly rather than left to the status fetch above
            // as a side effect. Every completed fetch does end with a reconcile, but that fetch is
            // floored and a dropped one never reaches its callback, so the nudge has to hold whether or
            // not the fetch ran.
            //
            // It is the one edge from config to the proof loop, and it is load-bearing: if the
            // account had lapsed and the proof expired, `pro_renewal_target` returns nothing and the
            // loop sits dormant with no wake. A synced expiry that advances means it would now say
            // "renew now", and nothing else re-evaluates that. A nudge the reconcile ignores (valid
            // proof, future target) is a harmless no-op, so any change is nudged, not just
            // past -> future.
            void reconcileProProof();
          }

          break;
        }
        case 'ContactsConfig':
          hashesMerged = await ContactsWrapperActions.merge(toMerge);
          break;
        case 'UserGroupsConfig':
          hashesMerged = await UserGroupsWrapperActions.merge(toMerge);
          break;
        case 'ConvoInfoVolatileConfig':
          hashesMerged = await ConvoInfoVolatileWrapperActions.merge(toMerge);
          break;
        default:
          assertUnreachable(variant, `mergeConfigsWithInboxUpdates unhandled case "${variant}"`);
      }

      mergedCount += hashesMerged.length;

      const activeHashesAfter = await UserGenericWrapperActions.activeHashes(variant);
      // A dirty wrapper has no active hashes, so an empty list never counts as unchanged.
      const configChanged =
        !activeHashesBefore.length ||
        activeHashesBefore.length !== activeHashesAfter.length ||
        !isEmpty(difference(activeHashesAfter, activeHashesBefore));
      const needsDump = await UserGenericWrapperActions.needsDump(variant);
      const needsPush = await UserGenericWrapperActions.needsPush(variant);
      const mergedTimestamps = sameVariant
        .filter(m => hashesMerged.includes(m.hash))
        .map(m => m.storedAt);
      const latestEnvelopeTimestamp = Math.max(...mergedTimestamps);

      window.log.debug(
        `${variant}: needsPush:${needsPush} needsDump:${needsDump}; mergedCount:${hashesMerged.length} `
      );

      if (getFeatureFlag('debugLibsessionDumps')) {
        await printDumpForDebug(`printDumpsForDebugging: after merge of ${variant}:`, variant);
      }
      const incomingConfResult: IncomingUserResult = {
        configChanged,
        needsDump,
        needsPush,
        publicKey: us,
        namespace,
        latestEnvelopeTimestamp: latestEnvelopeTimestamp || Date.now(),
      };
      groupedResults.set(variant, incomingConfResult);
    }

    return { results: groupedResults, mergedCount };
  } catch (e) {
    window.log.error('mergeConfigsWithIncomingUpdates failed with', e);
    throw e;
  }
}

export function getSettingsKeyFromLibsessionWrapper(
  wrapperType: ConfigWrapperObjectTypesMeta
): string | null {
  if (!isUserConfigWrapperType(wrapperType)) {
    throw new Error(
      `getSettingsKeyFromLibsessionWrapper only cares about user variants but got ${wrapperType}`
    );
  }
  switch (wrapperType) {
    case 'UserConfig':
      return SettingsKey.latestUserProfileEnvelopeTimestamp;
    case 'ContactsConfig':
      return SettingsKey.latestUserContactsEnvelopeTimestamp;
    case 'UserGroupsConfig':
      return SettingsKey.latestUserGroupEnvelopeTimestamp;
    case 'ConvoInfoVolatileConfig':
      return null; // we don't really care about the convo info volatile one
    default:
      try {
        assertUnreachable(
          wrapperType,
          `getSettingsKeyFromLibsessionWrapper unknown type: ${wrapperType}`
        );
      } catch (e) {
        window.log.warn('assertUnreachable:', e.message);
      }
      return null;
  }
}

async function updateLibsessionLatestProcessedUserTimestamp(
  wrapperType: ConfigWrapperUser,
  latestEnvelopeTimestamp: number
) {
  const settingsKey = getSettingsKeyFromLibsessionWrapper(wrapperType);
  if (!settingsKey) {
    return;
  }
  const currentLatestEnvelopeProcessed = Storage.get(settingsKey) || 0;

  const newLatestProcessed = Math.max(
    latestEnvelopeTimestamp,
    isNumber(currentLatestEnvelopeProcessed) ? currentLatestEnvelopeProcessed : 0
  );
  if (newLatestProcessed !== currentLatestEnvelopeProcessed || currentLatestEnvelopeProcessed) {
    await Storage.put(settingsKey, newLatestProcessed);
  }
}

async function handleUserProfileUpdate(result: IncomingUserResult): Promise<void> {
  const ourConvo = ConvoHub.use().get(UserUtils.getOurPubKeyStrFromCache());
  const profile = await buildPrivateProfileChangeFromUserProfileUpdate(ourConvo);
  const priority = getCachedUserConfig().priority;

  const currentBlindedMsgRequest = Storage.get(SettingsKey.hasBlindedMsgRequestsEnabled);
  const newBlindedMsgRequest = getCachedUserConfig().enableBlindedMsgRequest;
  if (!isNil(newBlindedMsgRequest) && newBlindedMsgRequest !== currentBlindedMsgRequest) {
    await window.setSettingValue(SettingsKey.hasBlindedMsgRequestsEnabled, newBlindedMsgRequest); // this does the dispatch to redux
  }
  // NOTE: if you do any changes to the user's settings which are synced, it should be done above the `updateOurProfileViaLibSession` call

  await updateOurProfileFromLibSession({ profile, priority });

  // NOTE: If we want to update the conversation in memory with changes from the updated user profile we need to wait until the profile has been updated to prevent multiple merge conflicts
  if (ourConvo) {
    let changes = false;

    const expireTimer = ourConvo.getExpireTimer();

    const { noteToSelfExpirySeconds } = getCachedUserConfig();

    if (noteToSelfExpirySeconds !== expireTimer) {
      const success = await ourConvo.updateExpireTimer({
        providedDisappearingMode:
          noteToSelfExpirySeconds && noteToSelfExpirySeconds > 0 ? 'deleteAfterSend' : 'off',
        providedExpireTimer: noteToSelfExpirySeconds,
        providedSource: ourConvo.id,
        sentAt: result.latestEnvelopeTimestamp,
        fromSync: true,
        shouldCommitConvo: false,
        fromCurrentDevice: false,
        fromConfigMessage: true,
        messageHash: null,
      });
      changes = success;
    }

    // make sure to write the changes to the database now as the `AvatarDownloadJob` triggered by updateOurProfileFromLibSession might take some time before getting run
    if (changes) {
      await ourConvo.commit();
    }
  }

  const settingsKey = SettingsKey.latestUserProfileEnvelopeTimestamp;
  const currentLatestEnvelopeProcessed = Storage.get(settingsKey) || 0;

  const newLatestProcessed = Math.max(
    result.latestEnvelopeTimestamp,
    isNumber(currentLatestEnvelopeProcessed) ? currentLatestEnvelopeProcessed : 0
  );
  if (newLatestProcessed !== currentLatestEnvelopeProcessed) {
    await Storage.put(settingsKey, newLatestProcessed);
  }
}

function getContactsToRemoveFromDB(contactsInWrapper: Array<ContactInfoGet>) {
  const allContactsInDBWhichShouldBeInWrapperIds = ConvoHub.use()
    .getConversations()
    .filter(SessionUtilContact.isContactToStoreInWrapper)
    .map(m => m.id);

  const currentlySelectedConversationId = getCurrentlySelectedConversationOutsideRedux();
  const currentlySelectedConvo = currentlySelectedConversationId
    ? ConvoHub.use().get(currentlySelectedConversationId)
    : undefined;

  // we might have some contacts not in the wrapper anymore, so let's clean things up.

  const convoIdsInDbButNotWrapper = difference(
    allContactsInDBWhichShouldBeInWrapperIds,
    contactsInWrapper.map(m => m.id)
  );

  // When starting a conversation with a new user, it is not in the wrapper yet, only when we send the first message.
  // We do not want to forcefully remove that contact as the user might be typing a message to him.
  // So let's check if that currently selected conversation should be forcefully closed or not
  if (
    currentlySelectedConversationId &&
    currentlySelectedConvo &&
    convoIdsInDbButNotWrapper.includes(currentlySelectedConversationId)
  ) {
    if (
      currentlySelectedConvo.isPrivate() &&
      !currentlySelectedConvo.isApproved() &&
      !currentlySelectedConvo.didApproveMe()
    ) {
      const foundIndex = convoIdsInDbButNotWrapper.findIndex(
        m => m === currentlySelectedConversationId
      );
      if (foundIndex !== -1) {
        convoIdsInDbButNotWrapper.splice(foundIndex, 1);
      }
    }
  }
  return convoIdsInDbButNotWrapper;
}

async function deleteContactsFromDB(contactsToRemove: Array<string>) {
  window.log.debug('contacts to fully remove after wrapper merge', contactsToRemove);
  for (let index = 0; index < contactsToRemove.length; index++) {
    const contactToRemove = contactsToRemove[index];
    try {
      await ConvoHub.use().delete1o1(contactToRemove, {
        fromSyncMessage: true,
        justHidePrivate: false,
        keepMessages: false,
      });
    } catch (e) {
      window.log.warn(
        `after merge: deleteContactsFromDB ${contactToRemove} failed with `,
        e.message
      );
    }
  }
}

/** Lets the window paint and take input between batches of a loop over every conversation. */
async function yieldToRendererEvery(index: number, batchSize = 50) {
  if (index > 0 && index % batchSize === 0) {
    await sleepFor(0);
  }
}

async function handleContactsUpdate(result: IncomingUserResult) {
  const us = UserUtils.getOurPubKeyStrFromCache();

  const allContactsInWrapper = await ContactsWrapperActions.getAll();
  const contactsToRemoveFromDB = getContactsToRemoveFromDB(allContactsInWrapper);
  await deleteContactsFromDB(contactsToRemoveFromDB);

  // create new contact conversation here, and update their state with what is part of the wrapper
  for (let index = 0; index < allContactsInWrapper.length; index++) {
    await yieldToRendererEvery(index);
    const wrapperConvo = allContactsInWrapper[index];

    if (wrapperConvo.id === us) {
      // our profile update comes from our userProfile, not from the contacts wrapper.
      continue;
    }
    const contactConvo = await ConvoHub.use().getOrCreateAndWait(
      wrapperConvo.id,
      ConversationTypeEnum.PRIVATE
    );
    if (wrapperConvo.id && contactConvo) {
      let changes = false;

      // the display name set is handled in `updateProfileOfContact`
      if (wrapperConvo.nickname !== contactConvo.getNickname()) {
        await contactConvo.setNickname(wrapperConvo.nickname || null, false);
        changes = true;
      }

      const currentPriority = contactConvo.getPriority();
      if (wrapperConvo.priority !== currentPriority) {
        if (wrapperConvo.priority === CONVERSATION_PRIORITIES.hidden) {
          window.log.info(
            'contact marked as hidden and was not before. Deleting all messages from that user'
          );
          await deleteAllMessagesByConvoIdNoConfirmation(wrapperConvo.id);
        }
        await contactConvo.setPriorityFromWrapper(wrapperConvo.priority);
        changes = true;
      }

      if (Boolean(wrapperConvo.approved) !== contactConvo.isApproved()) {
        await contactConvo.setIsApproved(Boolean(wrapperConvo.approved), false);
        changes = true;
      }

      if (Boolean(wrapperConvo.approvedMe) !== contactConvo.didApproveMe()) {
        await contactConvo.setDidApproveMe(Boolean(wrapperConvo.approvedMe), false);
        changes = true;
      }

      if (
        wrapperConvo.expirationTimerSeconds !== contactConvo.getExpireTimer() ||
        wrapperConvo.expirationMode !== contactConvo.getExpirationMode()
      ) {
        const success = await contactConvo.updateExpireTimer({
          providedDisappearingMode: wrapperConvo.expirationMode,
          providedExpireTimer: wrapperConvo.expirationTimerSeconds,
          providedSource: wrapperConvo.id,
          sentAt: result.latestEnvelopeTimestamp, // this is most likely incorrect, but that's all we have
          fromSync: true,
          fromCurrentDevice: false,
          shouldCommitConvo: false,
          fromConfigMessage: true,
          messageHash: null,
        });
        changes = changes || success;
      }

      // we want to set the active_at to the created_at timestamp if active_at is unset, so that it shows up in our list.
      if (!contactConvo.getActiveAt() && wrapperConvo.createdAtSeconds) {
        contactConvo.setActiveAt(wrapperConvo.createdAtSeconds * 1000);
        changes = true;
      }

      const convoBlocked = wrapperConvo.blocked || false;
      await BlockedNumberController.setBlocked(wrapperConvo.id, convoBlocked);

      // make sure to write the changes to the database now as the `AvatarDownloadJob` below might take some time before getting run
      if (changes) {
        await contactConvo.commit();
      }
      const convoVolatileDetails = await ConvoInfoVolatileWrapperActions.get1o1(wrapperConvo.id);
      const profile = buildPrivateProfileChangeFromContactUpdate({
        convo: contactConvo,
        contact: wrapperConvo,
        convoVolatileDetails,
      });

      // we still need to handle the `name` (synchronous) and the `profilePicture` (asynchronous)
      await ProfileManager.updateProfileOfContact(profile);
    }
  }
}

async function handleCommunitiesUpdate() {
  // first let's check which communities needs to be joined or left by doing a diff of what is in the wrapper and what is in the DB

  const allCommunitiesInWrapper = await UserGroupsWrapperActions.getAllCommunities();
  window.log.debug(
    'allCommunitiesInWrapper',
    allCommunitiesInWrapper.map(m => m.fullUrlWithPubkey)
  );
  const allCommunitiesConversation = ConvoHub.use()
    .getConversations()
    .filter(SessionUtilUserGroups.isCommunityToStoreInWrapper);

  const allCommunitiesIdsInDB = allCommunitiesConversation.map(m => m.id);
  window.log.debug('allCommunitiesIdsInDB', allCommunitiesIdsInDB);

  const communitiesIdsInWrapper = compact(
    allCommunitiesInWrapper.map(m => {
      try {
        const builtConvoId = OpenGroupUtils.getOpenGroupV2ConversationId(
          m.baseUrl,
          m.roomCasePreserved
        );
        return builtConvoId;
      } catch (e) {
        return null;
      }
    })
  );

  const communitiesToJoinInDB = compact(
    allCommunitiesInWrapper.map(m => {
      try {
        const builtConvoId = OpenGroupUtils.getOpenGroupV2ConversationId(
          m.baseUrl,
          m.roomCasePreserved
        );
        return allCommunitiesIdsInDB.includes(builtConvoId) ? null : m;
      } catch (e) {
        return null;
      }
    })
  );

  const communitiesToLeaveInDB = compact(
    allCommunitiesConversation.map(m => {
      return communitiesIdsInWrapper.includes(m.id) ? null : m;
    })
  );

  for (let index = 0; index < communitiesToLeaveInDB.length; index++) {
    const toLeave = communitiesToLeaveInDB[index];
    window.log.info('leaving community with convoId ', toLeave.id);
    await ConvoHub.use().deleteCommunity(toLeave.id);
  }

  // this call can take quite a long time but must be awaited (as it is async and create the entry in the DB, used as a diff)
  try {
    await Promise.all(
      communitiesToJoinInDB.map(async toJoin => {
        window.log.info('joining community with convoId ', toJoin.fullUrlWithPubkey);
        return getOpenGroupManager().attemptConnectionV2OneAtATime(
          toJoin.baseUrl,
          toJoin.roomCasePreserved,
          toJoin.pubkeyHex
        );
      })
    );
  } catch (e) {
    window.log.warn(
      `joining community with failed with one of ${communitiesToJoinInDB}`,
      e.message
    );
  }

  // if the convos already exists, make sure to update the fields if needed
  for (let index = 0; index < allCommunitiesInWrapper.length; index++) {
    const fromWrapper = allCommunitiesInWrapper[index];
    const convoId = OpenGroupUtils.getOpenGroupV2ConversationId(
      fromWrapper.baseUrl,
      fromWrapper.roomCasePreserved
    );

    const communityConvo = ConvoHub.use().get(convoId);
    if (fromWrapper && communityConvo) {
      let changes = false;

      changes =
        (await communityConvo.setPriorityFromWrapper(fromWrapper.priority, false)) || changes;

      // make sure to write the changes to the database now as the `AvatarDownloadJob` below might take some time before getting run
      if (changes) {
        await communityConvo.commit();
      }
    }
  }
}

async function handleLegacyGroupUpdate() {
  // first let's check which legacy groups needs left by doing a diff of what is in the wrapper and what is in the DB
  const allLegacyGroupsInWrapper = await UserGroupsWrapperActions.getAllLegacyGroups();
  const allLegacyGroupsInDb = ConvoHub.use()
    .getConversations()
    .filter(SessionUtilUserGroups.isLegacyGroupToRemoveFromDBIfNotInWrapper);

  const allLegacyGroupsIdsInDB = allLegacyGroupsInDb.map(m => m.id);
  const allLegacyGroupsIdsInWrapper = allLegacyGroupsInWrapper.map(m => m.pubkeyHex);

  window.log.debug(`allLegacyGroupsInWrapper: ${allLegacyGroupsInWrapper.map(m => m.pubkeyHex)} `);
  window.log.debug(`allLegacyGroupsIdsInDB: ${allLegacyGroupsIdsInDB} `);

  const legacyGroupsToLeaveInDB = allLegacyGroupsInDb.filter(m => {
    return !allLegacyGroupsIdsInWrapper.includes(m.id);
  });

  window.log.info(
    `we have to leave ${legacyGroupsToLeaveInDB.length} legacy groups in DB compared to what is in the wrapper`
  );

  for (let index = 0; index < legacyGroupsToLeaveInDB.length; index++) {
    const toLeave = legacyGroupsToLeaveInDB[index];
    window.log.info(
      'leaving legacy group from configuration sync message with convoId ',
      toLeave.id
    );
    const toLeaveFromDb = ConvoHub.use().get(toLeave.id);
    if (PubKey.is05Pubkey(toLeaveFromDb.id)) {
      // the wrapper told us that this group is not tracked, so even if we left/got kicked from it, remove it from the DB completely
      await ConvoHub.use().deleteLegacyGroup(toLeaveFromDb.id, {
        fromSyncMessage: true,
        sendLeaveMessage: false, // this comes from the wrapper, so we must have left/got kicked from that group already and our device already handled it.
      });
    }
  }

  for (let index = 0; index < allLegacyGroupsInWrapper.length; index++) {
    const fromWrapper = allLegacyGroupsInWrapper[index];

    const legacyGroupConvo = ConvoHub.use().get(fromWrapper.pubkeyHex);
    if (!legacyGroupConvo) {
      // this should not happen as we made sure to create them before
      window.log.warn(
        'could not find legacy group which should already be there:',
        fromWrapper.pubkeyHex
      );
      continue;
    }

    // legacy groups can only be unpinned or deleted now that they are readonly.
    const changes = await legacyGroupConvo.setPriorityFromWrapper(fromWrapper.priority, false);

    if (changes) {
      // this commit will grab the latest encryption key pair and add it to the user group wrapper if needed
      await legacyGroupConvo.commit();
    }
  }
}

async function handleSingleGroupUpdate({
  groupInWrapper,
  userEdKeypair,
}: {
  groupInWrapper: UserGroupsGet;
  userEdKeypair: UserUtils.ByteKeyPair;
}) {
  const groupPk = groupInWrapper.pubkeyHex;
  try {
    // dump is always empty when creating a new groupInfo
    await MetaGroupWrapperActions.init(groupPk, {
      metaDumped: null,
      userEd25519Secretkey: toFixedUint8ArrayOfLength(userEdKeypair.privKeyBytes, 64).buffer,
      groupEd25519Secretkey: groupInWrapper.secretKey,
      groupEd25519Pubkey: toFixedUint8ArrayOfLength(HexString.fromHexString(groupPk.slice(2)), 32)
        .buffer,
    });
    await LibSessionUtil.saveDumpsToDb(groupPk);
  } catch (e) {
    window.log.warn(
      `handleSingleGroupUpdate meta wrapper init of "${groupPk}" failed with`,
      e.message
    );
  }

  const convoExisting = ConvoHub.use().get(groupPk);
  if (!convoExisting) {
    const created = await ConvoHub.use().getOrCreateAndWait(groupPk, ConversationTypeEnum.GROUPV2);
    const joinedAt =
      groupInWrapper.joinedAtSeconds * 1000 || CONVERSATION.LAST_JOINED_FALLBACK_TIMESTAMP;
    const expireTimer =
      groupInWrapper.disappearingTimerSeconds && groupInWrapper.disappearingTimerSeconds > 0
        ? groupInWrapper.disappearingTimerSeconds
        : undefined;
    created.setActiveAt(joinedAt);
    created.setNonPrivateNameNoCommit(groupInWrapper.name || undefined);
    await created.setPriorityFromWrapper(groupInWrapper.priority);
    created.setLastJoinedTimestamp(joinedAt);
    created.setExpirationArgs({
      mode: expireTimer ? 'deleteAfterSend' : 'off',
      expireTimer,
    });
    await created.setDidApproveMe(groupInWrapper.invitePending);

    await created.commit();
    getSwarmPollingInstance().addGroupId(PubKey.cast(groupPk));
  } else {
    // Note: the priority is the only **field** we want to sync from our user group wrapper for 03-groups
    const changes = await convoExisting.setPriorityFromWrapper(groupInWrapper.priority, false);
    if (changes) {
      await convoExisting.commit();
    }
  }
}

async function handleSingleGroupUpdateToLeave(toLeave: GroupPubkeyType) {
  // that group is not in the wrapper but in our local DB. it must be removed and cleaned
  try {
    window.log.debug(
      `About to deleteGroup ${toLeave} via handleSingleGroupUpdateToLeave as in DB but not in wrapper`
    );

    await ConvoHub.use().deleteGroup(toLeave, {
      fromSyncMessage: true,
      sendLeaveMessage: false,
      deletionType: 'doNotKeep',
      deleteAllMessagesOnSwarm: false,
      forceDestroyForAllMembers: false,
      clearFetchedHashes: true,
    });
  } catch (e) {
    window.log.info('Failed to deleteClosedGroup with: ', e.message);
  }
}

/**
 * Called when we just got a userGroups merge from the network. We need to apply the changes to our local state. (i.e. DB and redux slice of 03 groups)
 */
async function handleGroupUpdate(_latestEnvelopeTimestamp: number) {
  // Finish the erase the merge undid: a stub must never become a conversation, and leaving it out
  // of the wrapper's list below removes any conversation we still have for it
  const [erasedGroupStubs, allGroupsInWrapper] = partition(
    await UserGroupsWrapperActions.getAllGroups(),
    isErasedGroupStub
  );
  for (let index = 0; index < erasedGroupStubs.length; index++) {
    const stub = erasedGroupStubs[index];
    window.log.warn(
      `Erasing ${ed25519Str(stub.pubkeyHex)}: the merge recreated it after another device erased it`
    );
    await UserGroupsWrapperActions.eraseGroup(stub.pubkeyHex);
  }

  // first let's check which groups needs to be joined or left by doing a diff of what is in the wrapper and what is in the DB
  const allGroupsIdsInDb = ConvoHub.use()
    .getConversations()
    .map(m => m.id)
    .filter(PubKey.is03Pubkey);

  const allGroupsIdsInWrapper = allGroupsInWrapper.map(m => m.pubkeyHex);
  window.log.debug('allGroupsIdsInWrapper', stringify(allGroupsIdsInWrapper));
  window.log.debug('allGroupsIdsInDb', stringify(allGroupsIdsInDb));

  const userEdKeypair = await UserUtils.getUserED25519KeyPairBytes();
  if (!userEdKeypair) {
    throw new Error('userEdKeypair is not set');
  }

  for (let index = 0; index < allGroupsInWrapper.length; index++) {
    const groupInWrapper = allGroupsInWrapper[index];
    window.inboxStore?.dispatch(groupInfoActions.handleUserGroupUpdate(groupInWrapper) as any);
    await handleSingleGroupUpdate({ groupInWrapper, userEdKeypair });
  }

  const groupsInDbButNotInWrapper = difference(allGroupsIdsInDb, allGroupsIdsInWrapper);
  window.log.info(
    `we have to leave ${groupsInDbButNotInWrapper.length} 03 groups in DB compared to what is in the wrapper`,
    groupsInDbButNotInWrapper
  );

  for (let index = 0; index < groupsInDbButNotInWrapper.length; index++) {
    const toRemove = groupsInDbButNotInWrapper[index];
    await handleSingleGroupUpdateToLeave(toRemove);
  }
}

async function handleUserGroupsUpdate(result: IncomingUserResult) {
  const toHandle = SessionUtilUserGroups.getUserGroupTypes();
  for (let index = 0; index < toHandle.length; index++) {
    const typeToHandle = toHandle[index];
    switch (typeToHandle) {
      case 'Community':
        await handleCommunitiesUpdate();
        break;
      case 'LegacyGroup':
        await handleLegacyGroupUpdate();
        break;
      case 'Group':
        await handleGroupUpdate(result.latestEnvelopeTimestamp);
        break;

      default:
        assertUnreachable(typeToHandle, `handleUserGroupsUpdate unhandled type "${typeToHandle}"`);
    }
  }
}

async function applyConvoVolatileUpdateFromWrapper(
  convoId: string,
  forcedUnread: boolean,
  lastReadMessageTimestamp: number
) {
  const foundConvo = ConvoHub.use().get(convoId);
  if (!foundConvo) {
    return;
  }

  try {
    if (foundConvo.isPrivate() && !foundConvo.isMe() && foundConvo.getExpireTimer() > 0) {
      const messagesExpiring = await Data.getUnreadDisappearingByConversation(
        convoId,
        lastReadMessageTimestamp
      );

      const messagesExpiringAfterRead = messagesExpiring.filter(
        m => m.getExpirationType() === 'deleteAfterRead' && m.getExpireTimerSeconds() > 0
      );

      const messageIdsToFetchExpiriesFor = compact(messagesExpiringAfterRead.map(m => m.id));

      if (messageIdsToFetchExpiriesFor.length) {
        await FetchMsgExpirySwarm.queueNewJobIfNeeded(messageIdsToFetchExpiriesFor);
      }
    }

    // this mark all the messages sent before fromWrapper.lastRead as read and update the unreadCount
    await foundConvo.markReadFromConfigMessage(lastReadMessageTimestamp);
    // this commits to the DB, if needed
    await foundConvo.markAsUnread(forcedUnread, true);

    if (SessionUtilConvoInfoVolatile.isConvoToStoreInWrapper(foundConvo)) {
      await SessionUtilConvoInfoVolatile.refreshConvoVolatileCached(
        foundConvo.id,
        foundConvo.isClosedGroup(),
        false
      );

      await foundConvo.refreshInMemoryDetails();
    }
  } catch (e) {
    window.log.warn(
      `applyConvoVolatileUpdateFromWrapper of "${convoId}" failed with error ${e.message}`
    );
  }
}

async function handleConvoInfoVolatileUpdate() {
  const types = SessionUtilConvoInfoVolatile.getConvoInfoVolatileTypes();
  for (let typeIndex = 0; typeIndex < types.length; typeIndex++) {
    const type = types[typeIndex];
    switch (type) {
      case '1o1':
        try {
          // Note: "Note to Self" comes here too
          const wrapper1o1s = await ConvoInfoVolatileWrapperActions.getAll1o1();
          for (let index = 0; index < wrapper1o1s.length; index++) {
            await yieldToRendererEvery(index);
            const fromWrapper = wrapper1o1s[index];

            await applyConvoVolatileUpdateFromWrapper(
              fromWrapper.pubkeyHex,
              fromWrapper.forcedUnread,
              fromWrapper.lastReadTsMs
            );
          }
        } catch (e) {
          window.log.warn('handleConvoInfoVolatileUpdate of "1o1" failed with error: ', e.message);
        }

        break;
      case 'Community':
        try {
          const wrapperCommunities = await ConvoInfoVolatileWrapperActions.getAllCommunities();
          for (let index = 0; index < wrapperCommunities.length; index++) {
            const fromWrapper = wrapperCommunities[index];

            const convoId = getOpenGroupV2ConversationId(
              fromWrapper.baseUrl,
              fromWrapper.roomCasePreserved
            );

            await applyConvoVolatileUpdateFromWrapper(
              convoId,
              fromWrapper.forcedUnread,
              fromWrapper.lastReadTsMs
            );
          }
        } catch (e) {
          window.log.warn(
            'handleConvoInfoVolatileUpdate of "Community" failed with error: ',
            e.message
          );
        }
        break;

      case 'LegacyGroup':
        try {
          const legacyGroups = await ConvoInfoVolatileWrapperActions.getAllLegacyGroups();
          for (let index = 0; index < legacyGroups.length; index++) {
            const fromWrapper = legacyGroups[index];

            await applyConvoVolatileUpdateFromWrapper(
              fromWrapper.pubkeyHex,
              fromWrapper.forcedUnread,
              fromWrapper.lastReadTsMs
            );
          }
        } catch (e) {
          window.log.warn(
            'handleConvoInfoVolatileUpdate of "LegacyGroup" failed with error: ',
            e.message
          );
        }
        break;

      case 'Group':
        try {
          const groupsV2 = await ConvoInfoVolatileWrapperActions.getAllGroups();
          for (let index = 0; index < groupsV2.length; index++) {
            const fromWrapper = groupsV2[index];

            try {
              await applyConvoVolatileUpdateFromWrapper(
                fromWrapper.pubkeyHex,
                fromWrapper.forcedUnread,
                fromWrapper.lastReadTsMs
              );
            } catch (e) {
              window.log.warn(
                'handleConvoInfoVolatileUpdate of "Group" failed with error: ',
                e.message
              );
            }
          }
        } catch (e) {
          window.log.warn('getAllGroups of "Group" failed with error: ', e.message);
        }
        break;

      default:
        assertUnreachable(type, `handleConvoInfoVolatileUpdate: unhandled switch case: ${type}`);
    }
  }
}

async function processUserMergingResults(results: Map<ConfigWrapperUser, IncomingUserResult>) {
  if (!results || !results.size) {
    return;
  }

  const keys = [...results.keys()];
  for (let index = 0; index < keys.length; index++) {
    const wrapperType = keys[index];
    const incomingResult = results.get(wrapperType);
    if (!incomingResult) {
      continue;
    }

    try {
      const { namespace } = incomingResult;
      const startedAt = Date.now();
      // An unchanged config means the database already matches it. The handlers below walk every
      // contact and conversation, which takes over a minute on an account with thousands of them.
      // The dump flag can't tell: reassembling a multipart config already held sets it.
      const skipHandlers = !incomingResult.configChanged;
      if (!skipHandlers) {
        switch (namespace) {
          case SnodeNamespaces.UserProfile:
            await handleUserProfileUpdate(incomingResult);
            break;
          case SnodeNamespaces.UserContacts:
            await handleContactsUpdate(incomingResult);
            break;
          case SnodeNamespaces.UserGroups:
            await handleUserGroupsUpdate(incomingResult);
            break;
          case SnodeNamespaces.ConvoInfoVolatile:
            await handleConvoInfoVolatileUpdate();
            break;
          default:
            try {
              // we catch errors here because an old client knowing about a new type of config coming from the network should not just crash
              assertUnreachable(
                namespace,
                `processUserMergingResults unsupported namespace: "${namespace}"`
              );
            } catch (e) {
              window.log.warn('assertUnreachable failed', e.message);
            }
        }
      }
      window.log.info(
        `processUserMergingResults: namespace ${namespace} ${skipHandlers ? 'unchanged, handlers skipped' : 'handled'} in ${Date.now() - startedAt}ms`
      );
      const variant = LibSessionUtil.userNamespaceToVariant(namespace);
      try {
        await updateLibsessionLatestProcessedUserTimestamp(
          variant,
          incomingResult.latestEnvelopeTimestamp
        );
      } catch (e) {
        window.log.error(`updateLibsessionLatestProcessedUserTimestamp failed with "${e.message}"`);
      }

      if (incomingResult.needsDump) {
        // The config data had changes so regenerate the dump and save it
        const dump = await UserGenericWrapperActions.dump(variant);
        await ConfigDumpData.saveConfigDump({
          data: dump,
          publicKey: incomingResult.publicKey,
          variant,
        });
      }
    } catch (e) {
      window.log.error(`processMergingResults failed with ${e.message}`);
      return;
    }
  }
}

/**
 * @returns whether every message handed in was actually merged. A partial merge is not an error
 * here — libSession skips what it can't take and carries on, which is what we want — but the
 * caller must be able to tell, because "no exception" does not mean "all of it landed".
 */
async function handleUserConfigMessagesViaLibSession(
  configMessages: Array<RetrieveMessageItemWithNamespace>
): Promise<boolean> {
  if (isEmpty(configMessages)) {
    return true;
  }

  window?.log?.debug(
    `Handling our sharedConfig message via libsession_util ${JSON.stringify(
      configMessages.map(m => ({
        hash: m.hash,
        namespace: m.namespace,
      }))
    )}`
  );

  const { results, mergedCount } = await mergeUserConfigsWithIncomingUpdates(configMessages);
  await processUserMergingResults(results);

  if (mergedCount !== configMessages.length) {
    window.log.warn(
      `handleUserConfigMessagesViaLibSession: merged ${mergedCount}/${configMessages.length} config messages`
    );
  }

  return mergedCount === configMessages.length;
}

async function updateOurProfileFromLibSession({
  priority,
  profile,
}: {
  profile: SessionProfilePrivateChange;
  priority: number | null;
}) {
  await ProfileManager.updateOurProfileSync(profile, priority);

  // do not trigger a sign in by linking if the display name is empty
  const displayName = profile.getDisplayName();
  if (displayName) {
    window.Whisper.events.trigger(configurationMessageReceived, displayName);
  } else {
    window?.log?.warn('Got a configuration message but the display name is empty');
  }
}

export const ConfigMessageHandler = {
  handleUserConfigMessagesViaLibSession,
};
