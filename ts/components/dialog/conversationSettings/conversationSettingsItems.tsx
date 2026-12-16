import {
  useDisappearingMessageSettingText,
  useIsClosedGroup,
  useIsGroupV2,
  useIsPinned,
  useIsPublic,
  useNotificationSetting,
  useWeAreAdmin,
} from '../../../hooks/useParamSelector';
import { useGroupMemberLimit, useOurProofIsStored } from '../../../hooks/useGroupMemberLimit';
import { GroupMemberLimit, type CapacityLevel } from '../../../session/utils/GroupMemberLimit';
import { GroupMemberLimitCopy } from '../../../session/utils/GroupMemberLimitCopy';
import { getIsProAvailableMemo } from '../../../hooks/useIsProAvailable';
import { useCurrentUserHasPro, useCurrentUserHasProAccess } from '../../../hooks/useHasPro';
import { NetworkTime } from '../../../util/NetworkTime';
import { useShowSessionCTACbWithVariant } from '../SessionCTA';
import { CTAVariant } from '../cta/types';
import { PubKey } from '../../../session/types';
import { useShowUpgradeGroupConfirmCb } from '../../menuAndSettingsHooks/useShowUpgradeGroupConfirm';
import { useShowRemoveProConfirmCb } from '../../menuAndSettingsHooks/useShowRemoveProConfirm';
import { ToastUtils } from '../../../session/utils';
import { showUpdateGroupMembersByConvoId } from '../../../interactions/conversationInteractions';
import type { ConversationNotificationSettingType } from '../../../models/conversationAttributes';
import { PanelIconButton } from '../../buttons';
import {
  PanelIconLucideIcon,
  PanelIconProBadge,
  PanelIconSessionLegacyIcon,
} from '../../buttons/panel/PanelIconButton';
import { LUCIDE_ICONS_UNICODE } from '../../icon/lucide';
import { useShowNotificationFor } from '../../menuAndSettingsHooks/useShowNotificationFor';
import type { WithConvoId } from '../../../session/types/with';
import { useLocalisedNotificationOf } from '../../menuAndSettingsHooks/useLocalisedNotificationFor';
import { useShowBlockUnblock } from '../../menuAndSettingsHooks/useShowBlockUnblock';
import { useShowDeletePrivateContactCb } from '../../menuAndSettingsHooks/useShowDeletePrivateContact';
import { useClearAllMessagesCb } from '../../menuAndSettingsHooks/useClearAllMessages';
import { useHideNoteToSelfCb } from '../../menuAndSettingsHooks/useHideNoteToSelf';
import { useShowDeletePrivateConversationCb } from '../../menuAndSettingsHooks/useShowDeletePrivateConversation';
import { useShowInviteContactToCommunity } from '../../menuAndSettingsHooks/useShowInviteContactToCommunity';
import { useShowInviteContactToGroupCb } from '../../menuAndSettingsHooks/useShowInviteContactToGroup';
import { useShowCopyAccountIdCb } from '../../menuAndSettingsHooks/useCopyAccountId';
import { useShowCopyCommunityUrlCb } from '../../menuAndSettingsHooks/useCopyCommunityUrl';
import { useBanUserCb } from '../../menuAndSettingsHooks/useBanUser';
import { useUnbanUserCb } from '../../menuAndSettingsHooks/useUnbanUser';
import { useAddModeratorsCb } from '../../menuAndSettingsHooks/useAddModerators';
import { useRemoveModeratorsCb } from '../../menuAndSettingsHooks/useRemoveModerators';
import { useShowLeaveCommunityCb } from '../../menuAndSettingsHooks/useShowLeaveCommunity';
import {
  useDeleteDestroyedOrKickedGroupCb,
  useShowLeaveOrDeleteGroupCb,
} from '../../menuAndSettingsHooks/useShowLeaveGroup';
import { useShowAttachments } from '../../menuAndSettingsHooks/useShowAttachments';
import { useGroupCommonNoShow } from '../../menuAndSettingsHooks/useGroupCommonNoShow';
import { useShowConversationSettingsFor } from '../../menuAndSettingsHooks/useShowConversationSettingsFor';
import { useShowNoteToSelfCb } from '../../menuAndSettingsHooks/useShowNoteToSelf';
import { useTogglePinConversationHandler } from '../../menuAndSettingsHooks/UseTogglePinConversationHandler';
import { PLURAL_COUNT_OTHER } from '../../../localization/localeTools';

/**
 * The colour of a group's member count in its settings, matching the members dialog's progress bar.
 */
const capacityTextColor: Record<CapacityLevel, string | undefined> = {
  normal: undefined,
  nearlyFull: 'var(--warning-color)',
  full: 'var(--danger-color)',
};

type WithAsAdmin = { asAdmin: boolean };

export const LeaveCommunityPanelButton = ({ conversationId }: WithConvoId) => {
  const cb = useShowLeaveCommunityCb(conversationId);

  if (!cb) {
    return null;
  }

  return (
    <PanelIconButton
      text={{ token: 'communityLeave' }}
      dataTestId="leave-community-menu-option"
      onClick={cb}
      color={'var(--danger-color)'}
      iconElement={<PanelIconLucideIcon unicode={LUCIDE_ICONS_UNICODE.LOG_OUT} />}
    />
  );
};

export const DeleteGroupPanelButton = ({ conversationId }: WithConvoId) => {
  const cb = useShowLeaveOrDeleteGroupCb('delete', conversationId);

  if (!cb || !conversationId) {
    return null;
  }

  return (
    <PanelIconButton
      text={{ token: 'groupDelete' }}
      dataTestId="leave-group-button"
      onClick={cb}
      color={'var(--danger-color)'}
      iconElement={<PanelIconLucideIcon unicode={LUCIDE_ICONS_UNICODE.TRASH2} />}
    />
  );
};

export function DeleteDestroyedOrKickedGroupButton({ conversationId }: WithConvoId) {
  const cb = useDeleteDestroyedOrKickedGroupCb(conversationId);

  if (!cb) {
    return null;
  }

  return (
    <PanelIconButton
      iconElement={<PanelIconLucideIcon unicode={LUCIDE_ICONS_UNICODE.TRASH2} />}
      text={{ token: 'groupDelete' }}
      onClick={cb}
      dataTestId="delete-conversation-menu-option"
      color="var(--danger-color)"
    />
  );
}

export const LeaveGroupPanelButton = ({ conversationId }: WithConvoId) => {
  const cb = useShowLeaveOrDeleteGroupCb('leave', conversationId);

  if (!conversationId || !cb) {
    return null;
  }

  return (
    <PanelIconButton
      text={{ token: 'groupLeave' }}
      dataTestId="leave-group-button"
      onClick={cb}
      color={'var(--danger-color)'}
      iconElement={<PanelIconLucideIcon unicode={LUCIDE_ICONS_UNICODE.LOG_OUT} />}
    />
  );
};

export const NotificationPanelIconButton = (notification: ConversationNotificationSettingType) => {
  switch (notification) {
    case 'mentions_only':
      return LUCIDE_ICONS_UNICODE.AT_SIGN;
    case 'disabled':
      return LUCIDE_ICONS_UNICODE.VOLUME_OFF;
    case 'all':
    default:
      return LUCIDE_ICONS_UNICODE.VOLUME_2;
  }
};

export const NotificationPanelButton = ({ convoId }: { convoId: string }) => {
  const showNotificationFor = useShowNotificationFor(convoId);

  const notification = useNotificationSetting(convoId);

  const subText = useLocalisedNotificationOf(notification, 'state');
  const showConvoSettingsCb = useShowConversationSettingsFor(convoId);

  if (!showNotificationFor || !showConvoSettingsCb) {
    return null;
  }

  return (
    <PanelIconButton
      iconElement={<PanelIconLucideIcon unicode={NotificationPanelIconButton(notification)} />}
      text={{ token: 'sessionNotifications' }}
      onClick={() => {
        showConvoSettingsCb({
          settingsModalPage: 'notifications',
          standalonePage: false,
        });
      }}
      subText={{ token: subText }}
      subTextDataTestId="notifications-details-menu-option"
      dataTestId="notifications-menu-option"
    />
  );
};

export const AttachmentsButton = (_props: WithConvoId) => {
  const showAttachmentsCb = useShowAttachments({ conversationId: _props.conversationId });

  if (!showAttachmentsCb) {
    return null;
  }
  return (
    <PanelIconButton
      iconElement={<PanelIconLucideIcon unicode={LUCIDE_ICONS_UNICODE.FILE} />}
      text={{ token: 'attachments' }}
      onClick={showAttachmentsCb}
      dataTestId="attachments-menu-option"
    />
  );
};

export const CopyAccountIdButton = ({ conversationId }: WithConvoId) => {
  const showCopyAccountId = useShowCopyAccountIdCb({
    sender: conversationId,
    messageId: undefined,
  });

  if (!showCopyAccountId) {
    return null;
  }

  return (
    <PanelIconButton
      iconElement={<PanelIconLucideIcon unicode={LUCIDE_ICONS_UNICODE.COPY} />}
      text={{ token: 'accountIDCopy' }}
      onClick={showCopyAccountId}
      dataTestId="copy-account-id-menu-option"
    />
  );
};

export const PinUnpinButton = ({ conversationId }: WithConvoId) => {
  const isPinned = useIsPinned(conversationId);
  const togglePinConversation = useTogglePinConversationHandler(conversationId);

  if (!togglePinConversation) {
    return null;
  }

  return (
    <PanelIconButton
      iconElement={
        <PanelIconLucideIcon
          unicode={isPinned ? LUCIDE_ICONS_UNICODE.PIN_OFF : LUCIDE_ICONS_UNICODE.PIN}
        />
      }
      text={{ token: isPinned ? 'pinUnpinConversation' : 'pinConversation' }}
      onClick={togglePinConversation}
      dataTestId="pin-conversation-menu-option"
    />
  );
};

export function UpdateGroupMembersButton({
  conversationId,
  asAdmin,
}: WithConvoId & { asAdmin: boolean }) {
  const isGroup = useIsClosedGroup(conversationId);

  const commonNoShow = useGroupCommonNoShow(conversationId);
  const showUpdateGroupMembersButton = isGroup && !commonNoShow;

  const weAreAdmin = useWeAreAdmin(conversationId);
  const memberLimit = useGroupMemberLimit(
    showUpdateGroupMembersButton ? conversationId : undefined
  );

  if (!showUpdateGroupMembersButton) {
    return null;
  }

  if (weAreAdmin && !asAdmin) {
    return null;
  }
  if (!weAreAdmin && asAdmin) {
    return null;
  }
  const commonProps = {
    iconElement: <PanelIconLucideIcon unicode={LUCIDE_ICONS_UNICODE.USER_ROUND} />,
    text: { token: asAdmin ? 'manageMembers' : 'groupMembers' } as const,
    onClick: () => {
      void showUpdateGroupMembersByConvoId(conversationId);
    },
    dataTestId: asAdmin
      ? ('manage-members-menu-option' as const)
      : ('group-members-menu-option' as const),
  };
  if (!memberLimit) {
    return <PanelIconButton {...commonProps} />;
  }
  return (
    <PanelIconButton
      {...commonProps}
      subText={{
        rawText: GroupMemberLimitCopy.groupMemberCount(memberLimit.count, memberLimit.limit),
      }}
      subTextDataTestId="group-member-count"
      // Orange once nearly full and red once full, like the members dialog's bar. A group left over
      // its limit when its Pro lapsed is red too.
      subTextColorOverride={
        capacityTextColor[GroupMemberLimit.capacityLevel(memberLimit.count, memberLimit.limit)]
      }
    />
  );
}

/**
 * Shows in a group that isn't Pro: first in "Admin Settings" for an admin, and under the members
 * row for a member who isn't one. For an admin with Pro, it upgrades the group after a confirmation;
 * with an active plan whose proof is still loading, it says so in a toast; without an active plan,
 * it opens the larger-groups Pro CTA. Once the group is nearly full, a member who isn't an admin
 * gets a CTA saying to ask an admin. Hidden while Pro is off.
 */
export function UpgradeGroupButton({ conversationId, asAdmin }: WithConvoId & WithAsAdmin) {
  const isGroupV2 = useIsGroupV2(conversationId);
  const commonNoShow = useGroupCommonNoShow(conversationId);
  const weAreAdmin = useWeAreAdmin(conversationId);
  const memberLimit = useGroupMemberLimit(isGroupV2 ? conversationId : undefined);
  const proEnabled = getIsProAvailableMemo();
  const weHaveProAccess = useCurrentUserHasProAccess();
  // DISPLAY rather than ACCESS: the upsell is about whether the plan reads active.
  const weHaveActivePlan = useCurrentUserHasPro();
  const showSessionCTA = useShowSessionCTACbWithVariant();
  const showUpgradeGroupConfirm = useShowUpgradeGroupConfirmCb();

  if (!isGroupV2 || commonNoShow || !memberLimit || weAreAdmin !== asAdmin) {
    return null;
  }
  const action = GroupMemberLimit.upgradeGroupAction({
    weAreAdmin,
    proEnabled,
    groupIsPro: GroupMemberLimit.isGroupProAt(memberLimit, NetworkTime.now()),
    weHaveProAccess,
    weHaveActivePlan,
    count: memberLimit.count,
    limit: memberLimit.limit,
  });
  if (!action || !PubKey.is03Pubkey(conversationId)) {
    return null;
  }

  return (
    <PanelIconButton
      iconElement={<PanelIconProBadge dataTestId="group-limit-pro-badge" />}
      text={{ rawText: GroupMemberLimitCopy.proGroupUpgrade }}
      color="var(--primary-color)"
      onClick={() => {
        if (action === 'proLoading') {
          ToastUtils.pushCheckingProStatus();
          return;
        }
        if (action === 'askAnAdmin') {
          showSessionCTA(CTAVariant.PRO_GROUP_NON_ADMIN);
          return;
        }
        if (action === 'adminCta') {
          // The CTA shows its renew variant when our Pro has lapsed.
          showSessionCTA(CTAVariant.PRO_GROUP_ADMIN);
          return;
        }
        showUpgradeGroupConfirm(conversationId);
      }}
      // A member who isn't an admin can only ask for the upgrade, which UI tests tell apart by id.
      dataTestId={asAdmin ? 'upgrade-group-menu-option' : 'request-group-upgrade-menu-option'}
    />
  );
}

/**
 * In "Admin Settings" of a Pro group that holds our own proof: removes it, after a confirmation.
 * The group stays Pro if another admin's proof is stored.
 */
export function RemoveProButton({ conversationId }: WithConvoId) {
  const isGroupV2 = useIsGroupV2(conversationId);
  const commonNoShow = useGroupCommonNoShow(conversationId);
  const weAreAdmin = useWeAreAdmin(conversationId);
  const memberLimit = useGroupMemberLimit(isGroupV2 ? conversationId : undefined);
  const groupIsPro = GroupMemberLimit.isGroupProAt(memberLimit, NetworkTime.now());
  const ourProofIsStored = useOurProofIsStored(
    isGroupV2 && weAreAdmin && groupIsPro ? conversationId : undefined,
    memberLimit
  );
  const showRemoveProConfirm = useShowRemoveProConfirmCb();

  if (
    !isGroupV2 ||
    commonNoShow ||
    !weAreAdmin ||
    !groupIsPro ||
    !ourProofIsStored ||
    !PubKey.is03Pubkey(conversationId)
  ) {
    return null;
  }

  return (
    <PanelIconButton
      iconElement={<PanelIconLucideIcon unicode={LUCIDE_ICONS_UNICODE.CIRCLE_X} />}
      text={{ rawText: GroupMemberLimitCopy.proGroupRemove }}
      color="var(--danger-color)"
      onClick={() => {
        showRemoveProConfirm(conversationId);
      }}
      dataTestId="remove-group-pro-menu-option"
    />
  );
}

export function UpdateDisappearingMessagesButton({
  conversationId,
  asAdmin,
}: WithConvoId & WithAsAdmin) {
  const commonNoShow = useGroupCommonNoShow(conversationId);
  const isPublic = useIsPublic(conversationId);
  const hasDisappearingMessages = !isPublic && !commonNoShow;
  const disappearingMessagesSubtitle = useDisappearingMessageSettingText({
    convoId: conversationId,
  });

  const isGroupV2 = useIsGroupV2(conversationId);
  const weAreAdmin = useWeAreAdmin(conversationId);
  const showConvoSettingsCb = useShowConversationSettingsFor(conversationId);

  if (!hasDisappearingMessages) {
    return null;
  }

  /**
   * UpdateDisappearingMessagesButton is rendered twice, once for the group admins and once for the group members.
   * `asAdmin` is used to know which one we are rendering.
   */

  if (!isGroupV2 && asAdmin) {
    // when this is not a groupv2, we only render the button as part of the "non admins" actions
    return null;
  }
  if (isGroupV2 && asAdmin && !weAreAdmin) {
    return null;
  }
  if (isGroupV2 && !asAdmin && weAreAdmin) {
    return null;
  }

  return (
    <PanelIconButton
      iconElement={<PanelIconLucideIcon unicode={LUCIDE_ICONS_UNICODE.TIMER} />}
      text={{ token: 'disappearingMessages' }}
      subText={disappearingMessagesSubtitle}
      dataTestId="disappearing-messages-menu-option"
      onClick={() => {
        showConvoSettingsCb?.({ settingsModalPage: 'disappearing_message', standalonePage: false });
      }}
    />
  );
}

export function AddAdminCommunityButton({ conversationId }: WithConvoId) {
  const cb = useAddModeratorsCb(conversationId);

  if (!cb) {
    return null;
  }
  return (
    <PanelIconButton
      iconElement={
        <PanelIconSessionLegacyIcon
          iconType={'addModerator'}
          iconColor="var(--text-primary-color)"
        />
      }
      text={{ token: 'addAdmin', count: PLURAL_COUNT_OTHER }}
      onClick={cb}
      dataTestId="add-admins-menu-option"
    />
  );
}
export function RemoveAdminCommunityButton({ conversationId }: WithConvoId) {
  const cb = useRemoveModeratorsCb(conversationId);

  if (!cb) {
    return null;
  }
  return (
    <PanelIconButton
      iconElement={
        <PanelIconSessionLegacyIcon
          iconType={'deleteModerator'}
          iconColor="var(--text-primary-color)"
        />
      }
      text={{ token: 'adminRemove' }}
      onClick={cb}
      dataTestId="remove-admins-menu-option"
    />
  );
}

export function BanFromCommunityButton({ conversationId }: WithConvoId) {
  const showBanUserCb = useBanUserCb(conversationId);

  if (!showBanUserCb) {
    return null;
  }
  return (
    <PanelIconButton
      iconElement={<PanelIconLucideIcon unicode={LUCIDE_ICONS_UNICODE.USER_ROUND_X} />}
      text={{ token: 'banUser' }}
      onClick={showBanUserCb}
      dataTestId="ban-user-menu-option"
    />
  );
}

export function UnbanFromCommunityButton({ conversationId }: WithConvoId) {
  const showUnbanUserCb = useUnbanUserCb(conversationId);

  if (!showUnbanUserCb) {
    return null;
  }
  return (
    <PanelIconButton
      iconElement={<PanelIconLucideIcon unicode={LUCIDE_ICONS_UNICODE.USER_ROUND_CHECK} />}
      text={{ token: 'banUnbanUser' }}
      onClick={showUnbanUserCb}
      dataTestId="unban-user-menu-option"
    />
  );
}

export function InviteContactsToCommunityButton({ conversationId }: WithConvoId) {
  const showInviteContactCb = useShowInviteContactToCommunity(conversationId);

  if (!showInviteContactCb) {
    return null;
  }
  return (
    <PanelIconButton
      iconElement={<PanelIconLucideIcon unicode={LUCIDE_ICONS_UNICODE.USER_ROUND_PLUS} />}
      text={{ token: 'membersInvite' }}
      onClick={showInviteContactCb}
      dataTestId="invite-contacts-menu-option"
    />
  );
}

export function CopyCommunityUrlButton({ conversationId }: WithConvoId) {
  const copyCommunityUrlCb = useShowCopyCommunityUrlCb(conversationId);

  if (!copyCommunityUrlCb) {
    return null;
  }
  return (
    <PanelIconButton
      iconElement={<PanelIconLucideIcon unicode={LUCIDE_ICONS_UNICODE.COPY} />}
      text={{ token: 'communityUrlCopy' }}
      onClick={copyCommunityUrlCb}
      dataTestId="copy-community-url-menu-option"
    />
  );
}

export function InviteContactsToGroupV2Button({ conversationId }: WithConvoId) {
  const showInviteContactToGroupCb = useShowInviteContactToGroupCb(conversationId);

  if (!showInviteContactToGroupCb) {
    return null;
  }
  return (
    <PanelIconButton
      iconElement={<PanelIconLucideIcon unicode={LUCIDE_ICONS_UNICODE.USER_ROUND_PLUS} />}
      text={{ token: 'membersInvite' }}
      onClick={showInviteContactToGroupCb}
      dataTestId="invite-contacts-menu-option"
    />
  );
}

export function ClearAllMessagesButton({ conversationId }: WithConvoId) {
  const clearAllMessagesCb = useClearAllMessagesCb({ conversationId });

  if (!clearAllMessagesCb) {
    return null;
  }
  return (
    <PanelIconButton
      iconElement={
        <PanelIconSessionLegacyIcon iconType={'messageTrash'} iconColor="var(--danger-color)" />
      }
      text={{ token: 'clearMessages' }}
      onClick={clearAllMessagesCb}
      dataTestId="clear-all-messages-menu-option"
      color="var(--danger-color)"
    />
  );
}

export function DeletePrivateConversationButton({ conversationId }: WithConvoId) {
  const showDeleteConversationContactCb = useShowDeletePrivateConversationCb({ conversationId });

  if (!showDeleteConversationContactCb) {
    return null;
  }

  return (
    <PanelIconButton
      iconElement={<PanelIconLucideIcon unicode={LUCIDE_ICONS_UNICODE.TRASH2} />}
      text={{ token: 'conversationsDelete' }}
      onClick={showDeleteConversationContactCb}
      dataTestId="delete-conversation-menu-option"
      color="var(--danger-color)"
    />
  );
}

export function HideNoteToSelfButton({ conversationId }: WithConvoId) {
  const showHideNoteToSelfCb = useHideNoteToSelfCb({ conversationId });

  if (!showHideNoteToSelfCb) {
    return null;
  }

  return (
    <PanelIconButton
      iconElement={<PanelIconLucideIcon unicode={LUCIDE_ICONS_UNICODE.EYE_OFF} />}
      text={{ token: 'noteToSelfHide' }}
      onClick={showHideNoteToSelfCb}
      dataTestId="hide-nts-menu-option"
      color="var(--danger-color)"
    />
  );
}

export function ShowNoteToSelfButton({ conversationId }: WithConvoId) {
  const showShowNoteToSelfCb = useShowNoteToSelfCb({ conversationId });

  if (!showShowNoteToSelfCb) {
    return null;
  }

  return (
    <PanelIconButton
      iconElement={<PanelIconLucideIcon unicode={LUCIDE_ICONS_UNICODE.EYE} />}
      text={{ token: 'showNoteToSelf' }}
      onClick={showShowNoteToSelfCb}
      dataTestId="show-nts-menu-option"
    />
  );
}

export function DeletePrivateContactButton({ conversationId }: WithConvoId) {
  const showDeletePrivateContactCb = useShowDeletePrivateContactCb({ conversationId });

  if (!showDeletePrivateContactCb) {
    return null;
  }

  return (
    <PanelIconButton
      iconElement={
        <PanelIconSessionLegacyIcon iconType={'removeUser'} iconColor="var(--danger-color)" />
      }
      text={{ token: 'contactDelete' }}
      onClick={showDeletePrivateContactCb}
      dataTestId="delete-contact-menu-option"
      color="var(--danger-color)"
    />
  );
}

export function BlockUnblockButton({ conversationId }: WithConvoId) {
  const showBlockUnblock = useShowBlockUnblock(conversationId);

  if (!showBlockUnblock) {
    return null;
  }

  return (
    <PanelIconButton
      iconElement={<PanelIconLucideIcon unicode={showBlockUnblock.icon} />}
      text={{ token: showBlockUnblock.token }}
      // eslint-disable-next-line @typescript-eslint/no-misused-promises
      onClick={showBlockUnblock.cb}
      dataTestId="block-user-menu-option"
      color="var(--danger-color)"
    />
  );
}
