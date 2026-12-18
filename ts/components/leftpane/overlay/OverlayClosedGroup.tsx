import { useState } from 'react';
import { useSelector } from 'react-redux';
import styled from 'styled-components';
import { List, AutoSizer, ListRowProps } from 'react-virtualized';

import { concat, isEmpty } from 'lodash';
import useBoolean from 'react-use/lib/useBoolean';
import type { PubkeyType } from 'libsession_util_nodejs';
import { getAppDispatch } from '../../../state/dispatch';
import { MemberListItem } from '../../MemberListItem';
import { SessionButton, SessionButtonColor } from '../../basic/SessionButton';

import { ToastUtils } from '../../../session/utils';
import LIBSESSION_CONSTANTS from '../../../session/utils/libsession/libsession_constants';
import { groupInfoActions } from '../../../state/ducks/metaGroups';
import { sectionActions } from '../../../state/ducks/section';
import { useIsCreatingGroupFromUIPending } from '../../../state/selectors/groups';
import { useOurPkStr } from '../../../state/selectors/user';
import { SessionSearchInput } from '../../SessionSearchInput';
import { Flex } from '../../basic/Flex';
import { SessionToggle } from '../../basic/SessionToggle';
import { SpacerLG, SpacerMD } from '../../basic/Text';
import { SessionSpinner } from '../../loading';
import { StyledLeftPaneOverlay } from './OverlayMessage';
import type { StateType } from '../../../state/reducer';
import { PubKey } from '../../../session/types';
import { searchActions } from '../../../state/ducks/search';
import { useContactsToInviteTo } from '../../../hooks/useContactsToInviteToGroup';
import { NoContacts, NoResultsForSearch } from '../../search/NoResults';
import { SimpleSessionTextarea } from '../../inputs/SimpleSessionTextarea';
import { tr } from '../../../localization/localeTools';
import { getFeatureFlag } from '../../../state/ducks/types/releasedFeaturesReduxTypes';
import { useEscBlurThenHandler } from '../../../hooks/useKeyboardShortcut';
import { getIsProAvailableMemo } from '../../../hooks/useIsProAvailable';
import { useCurrentUserHasPro, useCurrentUserHasProAccess } from '../../../hooks/useHasPro';
import { GroupMemberLimit, type PickerButtonState } from '../../../session/utils/GroupMemberLimit';
import { GroupMemberLimitCopy } from '../../../session/utils/GroupMemberLimitCopy';
import { GroupMemberCapacity } from '../../group/GroupMemberCapacity';
import { TextWithProBadge } from '../../group/TextWithProBadge';
import { useShowSessionCTACbWithVariant } from '../../dialog/SessionCTA';
import { CTAVariant } from '../../dialog/cta/types';

const ROW_HEIGHT = 50;

const StyledCreateProGroupLine = styled.div`
  font-size: var(--font-size-sm);
  color: var(--text-secondary-color);
  text-align: center;
  margin-bottom: var(--margins-sm);
`;

const StyledGroupMemberListContainer = styled.div`
  display: flex;
  flex-direction: column;
  flex: 1;
  width: 100%;
  overflow: hidden;
`;

function getSelectedMemberIds(state: StateType) {
  return state.groups.creationMembersSelected || [];
}

function getGroupName(state: StateType) {
  return state.groups.creationGroupName || '';
}

function useSelectedMemberIds() {
  return useSelector(getSelectedMemberIds);
}

function useGroupName() {
  return useSelector(getGroupName);
}

// NOTE: [react-compiler] this convinces the compiler the hook is static
const useOurPkStrInternal = useOurPkStr;
const useIsCreatingGroupFromUIPendingInternal = useIsCreatingGroupFromUIPending;
const useCurrentUserHasProAccessInternal = useCurrentUserHasProAccess;
const useCurrentUserHasProInternal = useCurrentUserHasPro;
const useShowSessionCTACbWithVariantInternal = useShowSessionCTACbWithVariant;

// NOTE: [react-compiler] this convinces the compiler the hook is static
function useContactsToInviteToInternal() {
  return useContactsToInviteTo('create-group');
}

function useGroupNameError() {
  const [groupNameError, setGroupNameError] = useState<string | undefined>();
  return { groupNameError, setGroupNameError };
}

const useEscBlurThenHandlerLocal = useEscBlurThenHandler;

function CreateButtonContent({ state }: { state: PickerButtonState }) {
  switch (state.kind) {
    case 'submitPro':
    case 'proLoading': {
      const [before, after] = GroupMemberLimitCopy.proGroupCreate.split('{icon}');
      return (
        <TextWithProBadge
          before={before.trim()}
          after={after.trim()}
          badgeDataTestId="create-group-pro-badge"
        />
      );
    }
    case 'upgrade':
      return <TextWithProBadge before={tr('upgradeTo')} badgeDataTestId="group-limit-pro-badge" />;
    case 'overLimit':
      return <>{GroupMemberLimitCopy.groupMemberLimitOver(state.over)}</>;
    default:
      return <>{tr('create')}</>;
  }
}

export const OverlayClosedGroupV2 = () => {
  const dispatch = getAppDispatch();
  const us = useOurPkStrInternal();
  const { contactsToInvite, searchTerm } = useContactsToInviteToInternal();
  const isCreatingGroup = useIsCreatingGroupFromUIPendingInternal();
  const groupName = useGroupName();
  const [inviteAsAdmin, setInviteAsAdmin] = useBoolean(false);
  const { groupNameError, setGroupNameError } = useGroupNameError();

  const selectedMemberIds = useSelectedMemberIds();
  const proEnabled = getIsProAvailableMemo();
  const weHaveProAccess = useCurrentUserHasProAccessInternal();
  const weHaveActivePlan = useCurrentUserHasProInternal();
  const showSessionCTA = useShowSessionCTACbWithVariantInternal();
  // Selecting past the limit is allowed, so that the button can say by how much, or offer Pro when
  // it would raise the limit.
  const memberLimit = GroupMemberLimit.createScreenLimit({
    selectedCount: selectedMemberIds.length,
    proEnabled,
    weHaveProAccess:
      weHaveProAccess ||
      GroupMemberLimit.ourProIsLoading({ proEnabled, weHaveProAccess, weHaveActivePlan }),
  });
  const buttonState = GroupMemberLimit.createButtonState({
    selectedCount: selectedMemberIds.length,
    proEnabled,
    weHaveProAccess,
    weHaveActivePlan,
  });
  const proLine = GroupMemberLimit.createScreenProLine({
    selectedCount: selectedMemberIds.length,
    proEnabled,
    weHaveProAccess,
    weHaveActivePlan,
  });

  const addMemberToSelection = (member: PubkeyType) => {
    dispatch(groupInfoActions.addSelectedGroupMember({ memberToAdd: member }));
  };

  const removeMemberFromSelection = (member: PubkeyType) => {
    dispatch(groupInfoActions.removeSelectedGroupMember({ memberToRemove: member }));
  };

  function goBack() {
    dispatch(searchActions.clearSearch());
    dispatch(sectionActions.setLeftOverlayMode({ type: 'choose-action', params: null }));
    return true;
  }

  function onValueChanged(value: string) {
    dispatch(groupInfoActions.updateGroupCreationName({ name: value }));
  }

  function onEnterPressed() {
    setGroupNameError(undefined);
    if (isCreatingGroup) {
      window?.log?.warn('Closed group creation already in progress');
      return;
    }

    if (groupName.length === 0) {
      ToastUtils.pushToastError('invalidGroupName', tr('groupNameEnterPlease'));
      return;
    }
    if (groupName.length > LIBSESSION_CONSTANTS.BASE_GROUP_MAX_NAME_LENGTH) {
      setGroupNameError(tr('groupNameEnterShorter'));
      return;
    }

    if (selectedMemberIds.length < 1) {
      ToastUtils.pushToastError('pickClosedGroupMember', tr('groupCreateErrorNoMembers'));
      return;
    }
    if (buttonState.kind === 'upgrade') {
      showSessionCTA(CTAVariant.PRO_GROUP_ADMIN);
      return;
    }
    if (buttonState.kind === 'proLoading') {
      ToastUtils.pushCheckingProStatus();
      return;
    }
    if (buttonState.kind === 'overLimit') {
      // The button is disabled, but Enter in the name field still gets here.
      return;
    }

    dispatch(
      groupInfoActions.initNewGroupInWrapper({
        members: concat(selectedMemberIds, [us]),
        groupName,
        us,
        inviteAsAdmin,
      }) as any
    );
  }

  useEscBlurThenHandlerLocal(goBack);

  const noContactsForClosedGroup = isEmpty(searchTerm) && contactsToInvite.length === 0;
  const disableCreateButton =
    isCreatingGroup ||
    (!selectedMemberIds.length && !groupName.length) ||
    buttonState.kind === 'overLimit';

  const rowRenderer = ({ index, key, style }: ListRowProps) => {
    const memberPubkey = contactsToInvite[index];

    if (!PubKey.is05Pubkey(memberPubkey)) {
      throw new Error('Invalid member rendered in member list');
    }

    return (
      <div key={key} style={style}>
        <MemberListItem
          pubkey={memberPubkey}
          isSelected={selectedMemberIds.includes(memberPubkey)}
          onSelect={addMemberToSelection}
          onUnselect={removeMemberFromSelection}
          withBorder={false}
          disabled={isCreatingGroup}
        />
      </div>
    );
  };

  return (
    <StyledLeftPaneOverlay
      $container={true}
      $flexDirection={'column'}
      $flexGrow={1}
      $alignItems={'center'}
    >
      <Flex
        $container={true}
        width={'100%'}
        $flexDirection="column"
        $alignItems="center"
        $padding={'var(--margins-md)'}
      >
        <SimpleSessionTextarea
          // not monospaced. This is a plain text input for a group name
          autoFocus={true}
          placeholder={tr('groupNameEnter')}
          value={groupName}
          onValueChanged={onValueChanged}
          singleLine={true}
          onEnterPressed={onEnterPressed}
          providedError={groupNameError}
          disabled={isCreatingGroup || noContactsForClosedGroup}
          maxLength={LIBSESSION_CONSTANTS.BASE_GROUP_MAX_NAME_LENGTH}
          textSize="md"
          inputDataTestId="new-closed-group-name"
          errorDataTestId="error-message"
          allowEscapeKeyPassthrough={true}
        />
        <SpacerMD />
        {getFeatureFlag('useClosedGroupV2QAButtons') && (
          <>
            <span
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                width: '100%',
              }}
            >
              Invite as admin?{'  '}
              <SessionToggle
                active={inviteAsAdmin}
                onClick={() => {
                  setInviteAsAdmin(!inviteAsAdmin);
                }}
              />
            </span>
          </>
        )}
        <SessionSpinner $loading={isCreatingGroup} />
        <SpacerLG />
      </Flex>

      {/* We are a member of the group we create, so it starts at 1. */}
      <GroupMemberCapacity total={selectedMemberIds.length + 1} limit={memberLimit} />
      <SessionSearchInput searchType="create-group" />

      <StyledGroupMemberListContainer>
        {noContactsForClosedGroup ? (
          <NoContacts />
        ) : searchTerm && !contactsToInvite.length ? (
          <NoResultsForSearch searchTerm={searchTerm} />
        ) : (
          <AutoSizer>
            {({ width, height }) => (
              <List
                width={width}
                height={height}
                rowCount={contactsToInvite.length}
                rowHeight={ROW_HEIGHT}
                rowRenderer={rowRenderer}
                // NOTE: These are passed as props to trigger a re-render when they change
                selectedMemberIds={selectedMemberIds}
                isCreatingGroup={isCreatingGroup}
                tabIndex={-1}
              />
            )}
          </AutoSizer>
        )}
      </StyledGroupMemberListContainer>

      <SpacerLG style={{ flexShrink: 0 }} />
      <Flex $container={true} width={'100%'} $flexDirection="column" $padding={'var(--margins-md)'}>
        {proLine === 'description' ? (
          <StyledCreateProGroupLine data-testid="create-pro-group-description">
            {GroupMemberLimitCopy.proGroupCreateDescription}
          </StyledCreateProGroupLine>
        ) : null}
        {proLine === 'hint' ? (
          <StyledCreateProGroupLine data-testid="create-pro-group-hint">
            {GroupMemberLimitCopy.proGroupCreateHint(
              LIBSESSION_CONSTANTS.GROUP_MEMBER_LIMIT_STANDARD
            )}
          </StyledCreateProGroupLine>
        ) : null}
        <SessionButton
          disabled={disableCreateButton}
          onClick={onEnterPressed}
          dataTestId="create-group-button"
          buttonColor={SessionButtonColor.PrimaryDark}
          margin="auto 0 0" // just to keep that button at the bottom of the overlay (even with an empty list)
        >
          <CreateButtonContent state={buttonState} />
        </SessionButton>
      </Flex>
      <SpacerLG />
    </StyledLeftPaneOverlay>
  );
};
