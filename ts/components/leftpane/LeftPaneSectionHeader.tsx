import styled from 'styled-components';
import { getAppDispatch } from '../../state/dispatch';
import { LeftOverlayType, sectionActions } from '../../state/ducks/section';
import { useLeftOverlayModeType } from '../../state/selectors/section';
import { Flex } from '../basic/Flex';
import { SpacerSM } from '../basic/Text';
import { MenuButton } from '../buttons';
import { H4 } from '../basic/Heading';
import { searchActions } from '../../state/ducks/search';
import { LUCIDE_ICONS_UNICODE } from '../icon/lucide';
import { SessionLucideIconButton } from '../icon/SessionIconButton';
import { tr } from '../../localization/localeTools';
import { LeftPaneAnnouncements } from './LeftPaneAnnoucements';
import { SecureAccountBanner } from './SecureAccountBanner';

const StyledLeftPaneSectionHeader = styled(Flex)`
  height: var(--main-view-header-height);
  padding-inline-end: 7px;
  transition: var(--default-duration);
`;

const SectionTitle = styled(H4)`
  flex-grow: 1;
`;

function getLeftPaneHeaderLabel(leftOverlayMode: LeftOverlayType | undefined): string {
  let label = '';

  switch (leftOverlayMode) {
    case 'open-group':
      label = tr('communityJoin');
      break;
    case 'closed-group':
      label = tr('groupCreate');
      break;
    case 'message':
      label = tr('messageNew', { count: 1 });
      break;
    case 'message-requests':
      label = tr('sessionMessageRequests');
      break;
    case 'invite-a-friend':
      label = tr('sessionInviteAFriend');
      break;
    case 'choose-action':
    default:
      label = tr('messages');
  }

  return label;
}

export const LeftPaneSectionHeader = () => {
  const leftOverlayMode = useLeftOverlayModeType();
  const noOverlayMode = !leftOverlayMode;

  const dispatch = getAppDispatch();
  const goBack = () => {
    if (!leftOverlayMode) {
      return;
    }
    if (leftOverlayMode === 'choose-action') {
      dispatch(sectionActions.resetLeftOverlayMode());

      return;
    }
    if (leftOverlayMode === 'message-requests') {
      dispatch(sectionActions.resetLeftOverlayMode());

      return;
    }
    if (leftOverlayMode === 'closed-group') {
      dispatch(searchActions.clearSearch());
      dispatch(sectionActions.setLeftOverlayMode({ type: 'choose-action', params: null }));

      return;
    }
    dispatch(sectionActions.setLeftOverlayMode({ type: 'choose-action', params: null }));
  };

  const label = getLeftPaneHeaderLabel(leftOverlayMode);

  return (
    <Flex $flexDirection="column">
      <StyledLeftPaneSectionHeader
        $container={true}
        $flexDirection="row"
        $justifyContent="space-between"
        $alignItems="center"
      >
        {leftOverlayMode ? (
          <SessionLucideIconButton
            ariaLabel="Back button"
            iconSize="large"
            unicode={LUCIDE_ICONS_UNICODE.CHEVRON_LEFT}
            onClick={goBack}
            dataTestId="back-button"
            padding="var(--margins-sm)"
          />
        ) : (
          <SpacerSM />
        )}
        <SectionTitle color={'var(--text-primary-color)'} onClick={goBack}>
          {label}
        </SectionTitle>
        {!leftOverlayMode && <MenuButton />}
      </StyledLeftPaneSectionHeader>
      {noOverlayMode ? <SecureAccountBanner /> : null}
      {noOverlayMode ? <LeftPaneAnnouncements /> : null}
    </Flex>
  );
};
