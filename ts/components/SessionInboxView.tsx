import { Fragment, type CSSProperties } from 'react';
import { Provider } from 'react-redux';
import styled from 'styled-components';
import { AnimatePresence } from 'framer-motion';
import { LeftPane } from './leftpane/LeftPane';
import { SessionMainPanel } from './SessionMainPanel';
import { SessionTheme } from '../themes/SessionTheme';
import { Flex } from './basic/Flex';
import { UnsupportedMessageBanner } from './UnsupportedMessageBanner';
import { useConversationListCollapsed } from '../state/selectors/section';
import { useCrowdinLocale } from '../util/i18n/languageSetting';

const StyledGutter = styled.div`
  width: var(--left-panel-width) !important;
  transition: none;
`;

/**
 * When the conversation list is collapsed, only the actions panel is left on the side:
 * both width variables are overridden for everything below, so that the conversation takes the rest.
 */
const collapsedConversationListStyle = {
  '--left-panel-width': 'var(--actions-panel-width)',
  '--main-panel-content-width': 'calc(100vw - var(--actions-panel-width))',
} as CSSProperties;

const InboxLayout = () => {
  const conversationListCollapsed = useConversationListCollapsed();

  return (
    <Flex
      $container={true}
      height="0"
      $flexShrink={100}
      $flexGrow={1}
      style={conversationListCollapsed ? collapsedConversationListStyle : undefined}
    >
      <StyledGutter>
        <LeftPane />
      </StyledGutter>
      <SessionMainPanel />
    </Flex>
  );
};

export const SessionInboxView = () => {
  const locale = useCrowdinLocale();

  if (!window.inboxStore) {
    throw new Error('window.inboxStore is undefined in SessionInboxView');
  }

  return (
    <div className="inbox index">
      <Provider store={window.inboxStore}>
        <SessionTheme>
          {/* Strings are localized while rendering and nothing subscribes to the locale, so a change
              of language draws everything again. The state lives in the store, which stays. */}
          <Fragment key={locale}>
            <UnsupportedMessageBanner />
            <AnimatePresence>
              <InboxLayout />
            </AnimatePresence>
          </Fragment>
        </SessionTheme>
      </Provider>
    </div>
  );
};
