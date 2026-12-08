import { useEffect, useRef } from 'react';
import styled from 'styled-components';
import { SessionToastContainer } from '../SessionToastContainer';
import { CallInFullScreenContainer } from '../calling/CallInFullScreenContainer';
import { DraggableCallContainer } from '../calling/DraggableCallContainer';
import { IncomingCallDialog } from '../calling/IncomingCallDialog';
import { ModalContainer } from '../dialog/ModalContainer';
import { ActionsPanel } from './ActionsPanel';
import { LeftPaneMessageSection } from './LeftPaneMessageSection';
import { useIsRtl } from '../../util/i18n/rtlSupport';
import { useConversationListCollapsed } from '../../state/selectors/settings';
import { useLeftOverlayModeType } from '../../state/selectors/section';
import { setConversationListCollapsed } from '../../state/ducks/settings';

export const leftPaneListWidth = 300; // var(--left-panel-width) without the 80px of the action gutter

const StyledLeftPane = styled.div<{ $isRtl: boolean; $collapsed: boolean }>`
  width: ${() => `${leftPaneListWidth}px`};
  height: 100%;
  // kept mounted when collapsed, so that the search and the scroll position survive
  display: ${({ $collapsed }) => ($collapsed ? 'none' : 'inline-flex')};
  flex-direction: column;
  position: relative;
  flex-shrink: 0;
  border-left: var(--default-borders);
  border-right: var(--default-borders);
  direction: ${({ $isRtl }) => ($isRtl ? 'rtl' : 'ltr')};
`;

const LeftPaneSection = () => {
  return <LeftPaneMessageSection />;
};

const CallContainer = () => {
  return (
    <>
      <DraggableCallContainer />
      <IncomingCallDialog />
      <CallInFullScreenContainer />
    </>
  );
};

const StyledLeftPaneSession = styled.div`
  display: flex;
  height: 100%;
`;

export const LeftPane = () => {
  const isRtl = useIsRtl();
  const conversationListCollapsed = useConversationListCollapsed();
  const leftOverlayModeType = useLeftOverlayModeType();

  const previousLeftOverlayModeType = useRef(leftOverlayModeType);

  // an overlay (new message, create group...) lives in the list: show it again when one opens,
  // but only then, so that the list can still be collapsed while an overlay stays open
  useEffect(() => {
    const overlayJustOpened =
      !!leftOverlayModeType && leftOverlayModeType !== previousLeftOverlayModeType.current;
    previousLeftOverlayModeType.current = leftOverlayModeType;
    if (overlayJustOpened && conversationListCollapsed) {
      void setConversationListCollapsed(false);
    }
  }, [leftOverlayModeType, conversationListCollapsed]);

  return (
    <StyledLeftPaneSession>
      <ModalContainer />
      <CallContainer />
      <SessionToastContainer />
      <ActionsPanel />

      <StyledLeftPane $isRtl={isRtl} $collapsed={conversationListCollapsed}>
        <LeftPaneSection />
      </StyledLeftPane>
    </StyledLeftPaneSession>
  );
};
