import { useState } from 'react';
import useKey from 'react-use/lib/useKey';
import { clone } from 'lodash';
import styled from 'styled-components';

import { PubkeyType } from 'libsession_util_nodejs';
import { getAppDispatch } from '../../state/dispatch';
import { ConvoHub } from '../../session/conversations';
import {
  updateGroupMembersModal,
  updateInviteContactModal,
  updateSessionCTA,
} from '../../state/ducks/modalDialog';
import { SpacerLG } from '../basic/Text';

import { useIsPrivate, useIsPublic, useWeAreAdmin } from '../../hooks/useParamSelector';
import { useSet } from '../../hooks/useSet';
import { PubKey } from '../../session/types';
import { SessionUtilUserGroups } from '../../session/utils/libsession/libsession_utils_user_groups';
import { groupInfoActions } from '../../state/ducks/metaGroups';
import { useSelectedIsGroupV2 } from '../../state/selectors/selectedConversation';
import { MemberListItem } from '../MemberListItem';
import { SessionButton, SessionButtonColor, SessionButtonType } from '../basic/SessionButton';
import { SessionToggle } from '../basic/SessionToggle';
import { ConversationTypeEnum } from '../../models/types';
import { Localizer } from '../basic/Localizer';
import { tr } from '../../localization/localeTools';
import { useContactsToInviteTo } from '../../hooks/useContactsToInviteToGroup';
import { SessionSearchInput } from '../SessionSearchInput';
import { NoResultsForSearch } from '../search/NoResults';
import {
  ModalBasicHeader,
  ModalActionsContainer,
  SessionWrapperModal,
} from '../SessionWrapperModal';
import { searchActions } from '../../state/ducks/search';
import { ToastUtils } from '../../session/utils';
import { StyledContactListInModal } from '../list/StyledContactList';
import { getFeatureFlag } from '../../state/ducks/types/releasedFeaturesReduxTypes';
import { isEnterKey } from '../../util/keyboardShortcuts';
import {
  useCanRaiseGroupMemberLimit,
  useCanUpgradeGroupWithOurPro,
  useGroupMemberLimit,
  useOurProIsLoading,
} from '../../hooks/useGroupMemberLimit';
import { useShowUpgradeGroupConfirmCb } from '../menuAndSettingsHooks/useShowUpgradeGroupConfirm';
import { GroupMemberLimit, type PickerButtonState } from '../../session/utils/GroupMemberLimit';
import { GroupMemberLimitCopy } from '../../session/utils/GroupMemberLimitCopy';
import { GroupMemberCapacity } from '../group/GroupMemberCapacity';
import { TextWithProBadge } from '../group/TextWithProBadge';
import { CTAVariant } from './cta/types';
import { selectGroupMemberLimitOutsideRedux } from '../../state/selectors/groups';
import { selectWeAreProUser, selectWeHaveProAccess } from '../../hooks/useHasPro';
import { getIsProAvailableMemo } from '../../hooks/useIsProAvailable';
import { NetworkTime } from '../../util/NetworkTime';

type Props = {
  conversationId: string;
};

async function submitForOpenGroup(convoId: string, pubkeys: Array<string>) {
  const convo = ConvoHub.use().get(convoId);
  if (!convo || !convo.isOpenGroupV2()) {
    throw new Error('submitForOpenGroup group not found');
  }
  try {
    const roomDetails = await SessionUtilUserGroups.getCommunityByConvoIdNotCached(convo.id);
    if (!roomDetails) {
      throw new Error(`getCommunityByFullUrl returned no result for ${convo.id}`);
    }
    const communityInvitation = {
      url: roomDetails.fullUrlWithPubkey,
      name: convo.getNicknameOrRealUsernameOrPlaceholder(),
    };
    ToastUtils.pushToastInfo('sendingInvites', tr('groupInviteSending', { count: pubkeys.length }));
    // eslint-disable-next-line @typescript-eslint/no-misused-promises
    pubkeys.forEach(async pubkeyStr => {
      const privateConvo = await ConvoHub.use().getOrCreateAndWait(
        pubkeyStr,
        ConversationTypeEnum.PRIVATE
      );

      if (privateConvo) {
        void privateConvo.sendMessage({
          conversationId: convoId,
          body: '',
          attachments: undefined,
          communityInvitation,
          preview: undefined,
          quote: undefined,
        });
      }
    });
  } catch (e) {
    window.log.warn('submitForOpenGroup failed with:', e.message);
  }
}

const StyledNoContacts = styled.p`
  text-align: center;
`;

function ContactsToInvite({
  validContactsForInvite,
  selectedContacts,
  selectContact,
  unselectContact,
}: {
  validContactsForInvite: Array<PubkeyType>;
  selectedContacts: Array<string>;
  selectContact: (member: string) => void;
  unselectContact: (member: string) => void;
}) {
  const hasContacts = validContactsForInvite.length > 0;

  return hasContacts ? (
    validContactsForInvite.map((member: string) => (
      <MemberListItem
        key={`contacts-list-${member}`}
        pubkey={member}
        isSelected={selectedContacts.includes(member)}
        onSelect={selectContact}
        onUnselect={unselectContact}
        disableBg={true}
      />
    ))
  ) : (
    <>
      <SpacerLG />
      <StyledNoContacts>
        <Localizer token="contactNone" />
      </StyledNoContacts>
      <SpacerLG />
    </>
  );
}

function InviteButtonContent({ state }: { state: PickerButtonState | null }) {
  if (state?.kind === 'upgrade' || state?.kind === 'upgradeGroup' || state?.kind === 'proLoading') {
    return <TextWithProBadge before={tr('upgradeTo')} badgeDataTestId="group-limit-pro-badge" />;
  }
  if (state?.kind === 'overLimit') {
    return <>{GroupMemberLimitCopy.groupMemberLimitOver(state.over)}</>;
  }
  return <>{tr('membersInviteTitle')}</>;
}

const InviteContactsDialogInner = (props: Props) => {
  const { conversationId } = props;
  const dispatch = getAppDispatch();

  const { contactsToInvite, isSearch, searchTerm, hasSearchResults } = useContactsToInviteTo(
    'invite-contact-to',
    conversationId
  );
  const isPrivate = useIsPrivate(conversationId);
  const isPublic = useIsPublic(conversationId);
  const isGroupV2 = useSelectedIsGroupV2();
  const [shareHistory, setShareHistory] = useState(false);

  const { uniqueValues: selectedContacts, addTo, removeFrom, empty } = useSet<string>();
  // Undefined for a community, which has no member limit.
  const memberLimit = useGroupMemberLimit(conversationId);
  const canRaiseLimit = useCanRaiseGroupMemberLimit(conversationId, memberLimit);
  const canUpgradeGroup = useCanUpgradeGroupWithOurPro(conversationId, memberLimit);
  const proLoading = useOurProIsLoading();
  const weAreAdmin = useWeAreAdmin(conversationId);
  const showUpgradeGroupConfirm = useShowUpgradeGroupConfirmCb();
  // Selecting past the limit is allowed, so that the button can say by how much, or offer Pro, or an
  // upgrade of the group, when that would make the selection fit. Every contact listed here is not a
  // member yet.
  const buttonState = memberLimit
    ? GroupMemberLimit.inviteButtonStateWithUpgrade({
        selectedCount: selectedContacts.length,
        count: memberLimit.count,
        limit: memberLimit.limit,
        canRaise: canRaiseLimit,
        canUpgrade: canUpgradeGroup,
        proLoading,
      })
    : null;

  if (isPrivate) {
    throw new Error('InviteContactsDialogInner must be a group');
  }

  const closeDialog = () => {
    dispatch(updateInviteContactModal(null));
    dispatch(searchActions.clearSearch());
  };

  /**
   * Runs once we are back from the Pro settings the larger-groups CTA opened. It reads our Pro and
   * the group's status from the store, as they may have changed since the button was pressed.
   */
  const continueAfterProCta = (selectedCount: number, inviteSelection: () => void) => {
    const status = selectGroupMemberLimitOutsideRedux(conversationId);
    const state = window.inboxStore?.getState();
    if (!status || !state || !PubKey.is03Pubkey(conversationId)) {
      return;
    }
    const proEnabled = getIsProAvailableMemo();
    const action = GroupMemberLimit.inviteAfterProCta({
      selectedCount,
      count: status.count,
      limit: status.limit,
      weAreAdmin,
      proEnabled,
      groupIsPro: GroupMemberLimit.isGroupProAt(status, NetworkTime.now()),
      weHaveProAccess: proEnabled && selectWeHaveProAccess(state),
      weHaveActivePlan: proEnabled && selectWeAreProUser(state),
    });
    if (action === 'upgradeThenInvite') {
      showUpgradeGroupConfirm(conversationId, inviteSelection);
    } else if (action === 'proLoading') {
      ToastUtils.pushCheckingProStatus();
    } else if (action === 'invite') {
      inviteSelection();
    }
  };

  const onClickOK = () => {
    if (selectedContacts.length <= 0) {
      closeDialog();
      return;
    }
    if (buttonState?.kind === 'overLimit') {
      // The button is disabled, but Enter still gets here.
      return;
    }
    if (buttonState?.kind === 'proLoading') {
      ToastUtils.pushCheckingProStatus();
      return;
    }
    if (isPublic) {
      void submitForOpenGroup(conversationId, clone(selectedContacts));
      empty();
      // for a community, we want to keep that dialog open until the user is done with his invitations

      return;
    }
    if (!PubKey.is03Pubkey(conversationId)) {
      throw new Error('Only communities and 03-groups are allowed here');
    }
    const forcedAsPubkeys = selectedContacts as Array<PubkeyType>;
    const inviteSelection = () => {
      const action = groupInfoActions.currentDeviceGroupMembersChange({
        addMembersWithoutHistory: shareHistory ? [] : forcedAsPubkeys,
        addMembersWithHistory: shareHistory ? forcedAsPubkeys : [],
        removeMembers: [],
        groupPk: conversationId,
        alsoRemoveMessages: false,
      });
      dispatch(action as any);
      empty();
      // We want to show the dialog where "invite sending" is visible (i.e. the current group members) instead of this one
      // once we hit "invite"
      closeDialog();
      dispatch(updateGroupMembersModal({ conversationId }));
    };
    if (buttonState?.kind === 'upgrade') {
      // The CTA and the Pro settings it leads to open in their own modal slots, so the selection is
      // still here when they close. If we bought Pro meanwhile, the invite carries on with it.
      dispatch(
        updateSessionCTA({
          variant: CTAVariant.PRO_GROUP_ADMIN,
          actionButtonNextModalAfterCloseCallback: () => {
            continueAfterProCta(forcedAsPubkeys.length, inviteSelection);
          },
        })
      );
      return;
    }
    if (buttonState?.kind === 'upgradeGroup') {
      // The selection only fits once the group is upgraded, so the invite waits for the upgrade.
      showUpgradeGroupConfirm(conversationId, inviteSelection);
      return;
    }
    inviteSelection();
  };

  useKey((event: KeyboardEvent) => {
    return isEnterKey(event);
  }, onClickOK);

  const hasContacts = contactsToInvite.length > 0;

  return (
    <SessionWrapperModal
      modalId="inviteContactModal"
      onClose={closeDialog}
      headerChildren={<ModalBasicHeader title={tr('membersInvite')} showExitIcon={true} />}
      modalDataTestId="invite-contacts-dialog"
      buttonChildren={
        <ModalActionsContainer buttonType={SessionButtonType.Simple}>
          <SessionButton
            buttonType={SessionButtonType.Simple}
            disabled={!hasContacts || buttonState?.kind === 'overLimit'}
            onClick={onClickOK}
            dataTestId="session-confirm-ok-button"
          >
            <InviteButtonContent state={buttonState} />
          </SessionButton>
          <SessionButton
            text={tr('cancel')}
            buttonColor={SessionButtonColor.Danger}
            buttonType={SessionButtonType.Simple}
            onClick={closeDialog}
            dataTestId="session-confirm-cancel-button"
          />
        </ModalActionsContainer>
      }
    >
      <SpacerLG />

      {isGroupV2 && getFeatureFlag('useClosedGroupV2QAButtons') && (
        <>
          <span
            style={{
              display: 'flex',
              justifyContent: 'space-evenly',
              alignItems: 'center',
              width: '400px',
            }}
          >
            Share History?{'  '}
            <SessionToggle active={shareHistory} onClick={() => setShareHistory(!shareHistory)} />
          </span>
        </>
      )}
      {memberLimit ? (
        <GroupMemberCapacity
          total={memberLimit.count + selectedContacts.length}
          limit={memberLimit.limit}
        />
      ) : null}
      <SessionSearchInput searchType="invite-contact-to" />
      {isSearch && !hasSearchResults ? (
        <NoResultsForSearch searchTerm={searchTerm || ''} />
      ) : (
        <StyledContactListInModal>
          <ContactsToInvite
            validContactsForInvite={contactsToInvite}
            selectedContacts={selectedContacts}
            selectContact={addTo}
            unselectContact={removeFrom}
          />
        </StyledContactListInModal>
      )}
    </SessionWrapperModal>
  );
};

export const InviteContactsDialog = InviteContactsDialogInner;
