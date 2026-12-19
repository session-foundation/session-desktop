/* eslint-disable @typescript-eslint/no-misused-promises */
import { Dispatch, type KeyboardEvent, type MouseEvent, useRef } from 'react';

import { isFinite, isNil, isNumber, isString } from 'lodash';
import { MenuOnHideCallback, type InternalProps, type MenuOnShowCallback } from 'react-contexify';
import styled from 'styled-components';
import { toNumber } from 'lodash/fp';
import { useSelector } from 'react-redux';
import { getAppDispatch } from '../../../../state/dispatch';
import { Data } from '../../../../data/data';

import { MessageRenderingProps } from '../../../../models/messageType';
import {
  openRightPanel,
  setReactionBarTriggerPosition,
  showMessageInfoView,
} from '../../../../state/ducks/conversations';
import {
  useMessageIsControlMessage,
  useMessageIsDeleted,
  useMessageIsUnsupported,
  useMessageSender,
  useMessageSenderIsAdmin,
} from '../../../../state/selectors';
import {
  getSelectedCanWrite,
  useSelectedConversationKey,
  useSelectedIsLegacyGroup,
} from '../../../../state/selectors/selectedConversation';
import { SessionContextMenuContainer } from '../../../SessionContextMenuContainer';
import { CopyAccountIdMenuItem } from '../../../menu/items/CopyAccountId/CopyAccountIdMenuItem';
import { Localizer } from '../../../basic/Localizer';
import { Menu, MenuItem } from '../../../menu/items/MenuItem';
import { WithMessageId, type WithContextMenuId } from '../../../../session/types/with';
import { RetryItem } from '../../../menu/items/RetrySend/RetrySendMenuItem';
import { useBanUserCb } from '../../../menuAndSettingsHooks/useBanUser';
import { useUnbanUserCb } from '../../../menuAndSettingsHooks/useUnbanUser';
import { tr } from '../../../../localization/localeTools';
import { sectionActions } from '../../../../state/ducks/section';
import { useRemoveSenderFromCommunityAdmin } from '../../../menuAndSettingsHooks/useRemoveSenderFromCommunityAdmin';
import { useAddSenderAsCommunityAdmin } from '../../../menuAndSettingsHooks/useAddSenderAsCommunityAdmin';
import { showContextMenu } from '../../../../util/contextMenu';
import { clampNumber } from '../../../../util/maths';
import { LUCIDE_ICONS_UNICODE } from '../../../icon/lucide';
import {
  useMessageCopyCommunityInvitationUrl,
  useMessageCopyText,
  useMessageReply,
  useMessageSaveAttachment,
} from '../../../../hooks/useMessageInteractions';
import { SelectMessageMenuItem } from '../../../menu/items/SelectMessage/SelectMessageMenuItem';
import { DeleteItem } from '../../../menu/items/DeleteMessage/DeleteMessageMenuItem';
import { messageContextMenuID } from '../../SessionMessagesList';
import { MessageInteraction } from '../../../../interactions';
import { useMessageSortedReacts } from '../../../../hooks/useParamSelector';
import { updateReactListModal } from '../../../../state/ducks/modalDialog';

export type MessageContextMenuSelectorProps = Pick<
  MessageRenderingProps,
  'sender' | 'direction' | 'status' | 'isSenderAdmin' | 'text' | 'serverTimestamp' | 'timestamp'
>;

type Props = WithContextMenuId &
  Partial<WithMessageId> & {
    onShow?: MenuOnShowCallback;
    onHide?: MenuOnHideCallback;
    onClickCapture?: (e: MouseEvent<HTMLElement>) => void;
  };

const CONTEXTIFY_MENU_WIDTH_PX = 200;
const SCREEN_RIGHT_MARGIN_PX = 104;

export type ShowMessageContextMenuParams = {
  event: MouseEvent<HTMLElement> | KeyboardEvent<HTMLElement>;
  triggerPosition?: { x: number; y: number };
};

export function showMessageContextMenu({ event, triggerPosition }: ShowMessageContextMenuParams) {
  // this is quite dirty but considering that we want the context menu of the message to show on click on the attachment
  // and the context menu save attachment item to save the right attachment I did not find a better way for now.
  // NOTE: If you change this, also make sure to update the `saveAttachment()`

  const target = event?.target;
  const closestAttachmentIndexStr =
    target instanceof Element
      ? target.closest('[data-attachmentindex]')?.getAttribute('data-attachmentindex')
      : undefined;

  const attachmentIndex =
    isString(closestAttachmentIndexStr) && !isNil(toNumber(closestAttachmentIndexStr))
      ? toNumber(closestAttachmentIndexStr)
      : undefined;

  const triggerUrl =
    target instanceof Element && target?.tagName === 'A' ? target.getAttribute('href') : undefined;

  const MAX_TRIGGER_X = window.innerWidth - CONTEXTIFY_MENU_WIDTH_PX - SCREEN_RIGHT_MARGIN_PX;
  let _triggerPosition = triggerPosition;
  if (!_triggerPosition) {
    if (
      'clientX' in event &&
      'clientY' in event &&
      isNumber(event.clientX) &&
      isNumber(event.clientY)
    ) {
      _triggerPosition = { x: event.clientX, y: event.clientY };
    } else {
      throw new Error(
        '[showMessageContextMenu] when called without a MouseEvent and triggerPosition must be provided'
      );
    }
  }

  // NOTE: contextify seems to have window y overflow avoidance but not window x
  const position = { x: clampNumber(_triggerPosition.x, 0, MAX_TRIGGER_X), y: _triggerPosition.y };

  showContextMenu({
    id: messageContextMenuID,
    event,
    position,
    props: {
      dataAttachmentIndex: attachmentIndex,
      triggerUrl,
    },
  });
}

const StyledMessageContextMenu = styled.div`
  position: relative;
`;

const CommunityAdminActionItems = ({ messageId }: WithMessageId) => {
  const convoId = useSelectedConversationKey();

  const sender = useMessageSender(messageId);
  const isSenderAdmin = useMessageSenderIsAdmin(messageId);

  const banUserCb = useBanUserCb(convoId, sender);
  const unbanUserCb = useUnbanUserCb(convoId, sender);

  const removeSenderFromCommunityAdminCb = useRemoveSenderFromCommunityAdmin({
    conversationId: convoId,
    senderId: sender,
  });

  const addSenderAsCommunityAdminCb = useAddSenderAsCommunityAdmin({
    conversationId: convoId,
    senderId: sender,
  });

  // Note: add/removeSenderFromCommunityAdminCb can be null if we are a moderator only, see below
  if (!convoId || !sender || !banUserCb || !unbanUserCb) {
    return null;
  }

  return (
    <>
      <MenuItem
        onClick={banUserCb}
        iconType={LUCIDE_ICONS_UNICODE.USER_ROUND_X}
        isDangerAction={true}
      >
        {tr('banUser')}
      </MenuItem>
      <MenuItem
        onClick={unbanUserCb}
        iconType={LUCIDE_ICONS_UNICODE.USER_ROUND_CHECK}
        isDangerAction={true}
      >
        {tr('banUnbanUser')}
      </MenuItem>
      {/* only an admin can promote/remove moderators from a community. Another moderator cannot. */}
      {isSenderAdmin ? (
        removeSenderFromCommunityAdminCb ? (
          <MenuItem
            onClick={removeSenderFromCommunityAdminCb}
            iconType="deleteModerator"
            isDangerAction={true}
          >
            {tr('adminRemoveAsAdmin')}
          </MenuItem>
        ) : null
      ) : addSenderAsCommunityAdminCb ? (
        <MenuItem
          onClick={addSenderAsCommunityAdminCb}
          iconType="addModerator"
          isDangerAction={true}
        >
          {tr('adminPromoteToAdmin')}
        </MenuItem>
      ) : null}
    </>
  );
};

export const showMessageInfoOverlay = async ({
  messageId,
  dispatch,
}: WithMessageId & {
  dispatch: Dispatch<any>;
}) => {
  const found = await Data.getMessageById(messageId);
  if (found) {
    dispatch(showMessageInfoView(messageId));
    dispatch(
      sectionActions.setRightOverlayMode({
        type: 'message_info',
        params: { messageId, visibleAttachmentIndex: 0 },
      })
    );
    dispatch(openRightPanel());
  } else {
    window.log.warn(`[showMessageInfoOverlay] Message ${messageId} not found in db`);
  }
};

function SaveAttachmentMenuItem({
  messageId,
  ...internalProps
}: { messageId: string } & InternalProps) {
  const saveAttachment = useMessageSaveAttachment(messageId);
  const dataAttachmentIndex = internalProps?.propsFromTrigger?.dataAttachmentIndex;
  const validAttachmentIndex =
    isNumber(dataAttachmentIndex) && isFinite(dataAttachmentIndex) ? dataAttachmentIndex : null;

  return saveAttachment ? (
    <MenuItem
      // those props are needed to tell the menu what part of the message was clicked (body or attachments etc)
      {...internalProps}
      onClick={e => saveAttachment(e, validAttachmentIndex)}
      iconType={LUCIDE_ICONS_UNICODE.ARROW_DOWN_TO_LINE}
      isDangerAction={false}
    >
      {tr('save')}
    </MenuItem>
  ) : null;
}

function MessageInfoMenuItem({ messageId }: WithMessageId) {
  const dispatch = getAppDispatch();

  return (
    <MenuItem
      onClick={() => {
        void showMessageInfoOverlay({ messageId, dispatch });
      }}
      iconType={LUCIDE_ICONS_UNICODE.INFO}
      isDangerAction={false}
    >
      <Localizer token="info" />
    </MenuItem>
  );
}

function CopyBodyMenuItem({ messageId }: WithMessageId) {
  const copyText = useMessageCopyText(messageId);

  return copyText ? (
    <MenuItem onClick={copyText} iconType={LUCIDE_ICONS_UNICODE.COPY} isDangerAction={false}>
      {tr('copy')}
    </MenuItem>
  ) : null;
}

/**
 * This item is only added to the context menu if the event that triggered the context menu was a link.
 */
function CopyLinkMenuItem({ ...internalProps }: InternalProps) {
  return internalProps.propsFromTrigger?.triggerUrl ? (
    <MenuItem
      onClick={() => {
        void MessageInteraction.copyBodyToClipboard(internalProps.propsFromTrigger.triggerUrl);
      }}
      iconType={LUCIDE_ICONS_UNICODE.COPY}
      isDangerAction={false}
    >
      {tr('urlCopy')}
    </MenuItem>
  ) : null;
}

function CopyCommunityInvitationUrlMenuItem({ messageId }: WithMessageId) {
  const copyText = useMessageCopyCommunityInvitationUrl(messageId);

  return copyText ? (
    <MenuItem onClick={copyText} iconType={LUCIDE_ICONS_UNICODE.COPY} isDangerAction={false}>
      {tr('communityUrlCopy')}
    </MenuItem>
  ) : null;
}

function MessageReplyMenuItem({ messageId }: WithMessageId) {
  const reply = useMessageReply(messageId);
  const canWrite = useSelector(getSelectedCanWrite);

  return reply && canWrite ? (
    <MenuItem onClick={reply} iconType={LUCIDE_ICONS_UNICODE.REPLY} isDangerAction={false}>
      {tr('reply')}
    </MenuItem>
  ) : null;
}

function ShowReactionsMenuItem({ messageId }: WithMessageId) {
  const msgReacts = useMessageSortedReacts(messageId);
  const dispatch = getAppDispatch();

  const onClick = () => {
    dispatch(
      updateReactListModal({
        reaction: msgReacts[0][0],
        messageId,
      })
    );
  };

  return msgReacts.length ? (
    <MenuItem onClick={onClick} iconType={LUCIDE_ICONS_UNICODE.SMILE} isDangerAction={false}>
      {tr('viewReactions')}
    </MenuItem>
  ) : null;
}

export const MessageContextMenu = ({
  messageId,
  contextMenuId,
  onShow,
  onHide,
  onClickCapture,
}: Props) => {
  const dispatch = getAppDispatch();
  const contextMenuRef = useRef<HTMLDivElement | null>(null);
  const isLegacyGroup = useSelectedIsLegacyGroup();
  const convoId = useSelectedConversationKey();
  const isDeleted = useMessageIsDeleted(messageId);
  const isUnsupported = useMessageIsUnsupported(messageId);
  const sender = useMessageSender(messageId);
  const isControlMessage = useMessageIsControlMessage(messageId);

  const _onShow: MenuOnShowCallback = (_, { x, y }) => {
    const triggerHeight = contextMenuRef.current?.clientHeight ?? 0;
    const triggerWidth = contextMenuRef.current?.clientWidth ?? 0;

    // FIXME: there is a bug with react-contexify where the position is just the event position,
    // it does not include changes to prevent the menu from overflowing the window. This temporary
    // fix resolves this by mirroring the y-offset adjustment.
    const yClamped = clampNumber(y, 0, window.innerHeight - triggerHeight);

    const pos = {
      x,
      // Changes the x-anchor from the center to the far left
      offsetX: -triggerWidth / 2,
      y: yClamped,
      height: triggerHeight,
      width: triggerWidth,
    };
    dispatch(setReactionBarTriggerPosition(pos));
    onShow?.(_, { x, y });
  };

  const _onHide: MenuOnHideCallback = fromVisible => {
    onHide?.(fromVisible);
  };

  if (!convoId || isLegacyGroup) {
    return null;
  }

  return (
    <StyledMessageContextMenu>
      <SessionContextMenuContainer>
        <Menu
          ref={contextMenuRef}
          id={contextMenuId}
          onShow={_onShow}
          onHide={_onHide}
          onClickCapture={onClickCapture}
          onContextMenuCapture={onClickCapture}
          viewportMargin={12}
        >
          {!messageId ? null : isUnsupported ? (
            <DeleteItem messageId={messageId} />
          ) : isDeleted || isControlMessage ? (
            <>
              <SelectMessageMenuItem messageId={messageId} />
              <DeleteItem messageId={messageId} />
            </>
          ) : (
            <>
              <RetryItem messageId={messageId} />
              <SaveAttachmentMenuItem messageId={messageId} />
              <MessageReplyMenuItem messageId={messageId} />
              <CopyBodyMenuItem messageId={messageId} />
              <CopyLinkMenuItem />
              <CopyCommunityInvitationUrlMenuItem messageId={messageId} />
              <MessageInfoMenuItem messageId={messageId} />
              <ShowReactionsMenuItem messageId={messageId} />
              <SelectMessageMenuItem messageId={messageId} />
              <CopyAccountIdMenuItem pubkey={sender} messageId={messageId} />
              <DeleteItem messageId={messageId} />
              <CommunityAdminActionItems messageId={messageId} />
            </>
          )}
        </Menu>
      </SessionContextMenuContainer>
    </StyledMessageContextMenu>
  );
};
