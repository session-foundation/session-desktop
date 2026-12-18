import { ipcRenderer } from 'electron';
import { useEffect, useRef, useState } from 'react';
import { debounce } from 'lodash';

import { useSelector } from 'react-redux';
import useInterval from 'react-use/lib/useInterval';
import useTimeoutFn from 'react-use/lib/useTimeoutFn';

import useMount from 'react-use/lib/useMount';
import useThrottleFn from 'react-use/lib/useThrottleFn';
import styled from 'styled-components';
import { getAppDispatch } from '../../state/dispatch';

import {
  getOurPrimaryConversation,
  useGlobalUnreadMessageCount,
} from '../../state/selectors/conversations';
import { getOurNumber } from '../../state/selectors/user';

import { DecryptedAttachmentsManager } from '../../session/crypto/DecryptedAttachmentsManager';

import { DURATION } from '../../session/constants';

import {
  onionPathModal,
  updateDebugMenuModal,
  updateKeyboardShortcutsMenuModal,
  userSettingsModal,
} from '../../state/ducks/modalDialog';

import { UserUtils } from '../../session/utils';
import { Avatar, AvatarSize } from '../avatar/Avatar';
import { SessionLucideIconButton } from '../icon/SessionIconButton';
import { LeftPaneSectionContainer } from './LeftPaneSectionContainer';

import { SnodePool } from '../../session/apis/snode_api/snodePool';
import { forceSyncConfigurationNowIfNeeded } from '../../session/utils/sync/syncUtils';
import { useFetchLatestReleaseFromFileServer } from '../../hooks/useFetchLatestReleaseFromFileServer';
import { useIsDarkTheme } from '../../state/theme/selectors/theme';
import { switchThemeTo } from '../../themes/switchTheme';
import { getOppositeTheme } from '../../util/theme';

import { useDebugMode } from '../../state/selectors/debug';
import { LUCIDE_ICONS_UNICODE } from '../icon/lucide';
import { themesArray } from '../../themes/constants/colors';
import { isDebugMode, isDevProd } from '../../shared/env_vars';
import { GearAvatarButton } from '../buttons/avatar/GearAvatarButton';
import { useZoomShortcuts } from '../../hooks/useZoomingShortcut';
import { OnionStatusLight } from '../dialog/OnionStatusPathDialog';
import { AvatarReupload } from '../../session/utils/job_runners/jobs/AvatarReuploadJob';
import {
  useDebugMenuModal,
  useKeyboardShortcutsModal,
  useUserSettingsModal,
} from '../../state/selectors/modal';
import {
  getFeatureFlagMemo,
  setFeatureFlag,
} from '../../state/ducks/types/releasedFeaturesReduxTypes';
import { useDebugKey } from '../../hooks/useDebugKey';
import { UpdateProRevocationList } from '../../session/utils/job_runners/jobs/UpdateProRevocationListJob';
import { getIsProAvailableMemo } from '../../hooks/useIsProAvailable';
import { getIsAppFocused, useConversationListCollapsed } from '../../state/selectors/section';
import {
  refreshProStatusOnStartupIfNeeded,
  showProExpiryCTAsDueNow,
} from '../../state/ducks/proBackendData';
import { SettingsKey } from '../../data/settings-key';
import { useKeyboardShortcut } from '../../hooks/useKeyboardShortcut';
import { KbdShortcut } from '../../util/keyboardShortcuts';
import { useNewConversationCallback } from '../buttons/MenuButton';
import { useFocusScope } from '../../state/focus';
import { useOverlayChooseAction } from '../../hooks/useOverlayChooseAction';
import { Flex } from '../basic/Flex';
import { FlexSpacer } from '../basic/Text';
import { focusVisibleOutline } from '../../styles/focusVisible';
import { sectionActions } from '../../state/ducks/section';
import { tr } from '../../localization/localeTools';

const StyledContainerAvatar = styled.button`
  position: relative;
  cursor: pointer;
  border-radius: 50%;

  ${focusVisibleOutline()}
`;

function handleThemeSwitch() {
  const currentTheme = window.getSettingValue(SettingsKey.settingsTheme);
  let newTheme = getOppositeTheme(currentTheme);
  if (isDebugMode()) {
    // rotate over the 4 themes
    const newThemeIndex = (themesArray.indexOf(currentTheme) + 1) % themesArray.length;
    newTheme = themesArray[newThemeIndex];
  }
  // We want to persist the primary color when using the color mode button
  void switchThemeTo({
    theme: newTheme,
    mainWindow: true,
    usePrimaryColor: true,
    dispatch: window.inboxStore?.dispatch,
  });
}
const debouncedHandleThemeSwitch = debounce(handleThemeSwitch, 100);

const cleanUpMediasInterval = DURATION.MINUTES * 60;

function useUpdateBadgeCount() {
  const globalUnreadMessageCount = useGlobalUnreadMessageCount();

  // Reuse the unreadToShow from the global state to update the badge count
  // Note: useThrottleFn from react-use will run execute trailing edge too.
  useThrottleFn(
    (unreadCount: number) => {
      if (unreadCount !== undefined) {
        ipcRenderer.send('update-badge-count', unreadCount);
      }
    },
    2000,
    [globalUnreadMessageCount]
  );
}

/**
 * Small hook that ticks every minute to add a job to fetch the revocation list.
 * Note: a job will only be added if it wasn't fetched recently, so there is no harm in running this every minute.
 */
function usePeriodicFetchRevocationList() {
  useInterval(
    () => {
      void UpdateProRevocationList.queueNewJobIfNeeded();
    },
    // Note: we tick every 15 minutes in prod, but the job won't be added unless it needs to
    isDevProd() ? 15 * DURATION.SECONDS : 15 * DURATION.MINUTES
  );
}

/**
 * Re-evaluate the Pro expiry CTAs and the cold-launch Pro status gate whenever the app regains focus.
 *
 * Desktop is left running for days, so "at launch" can be a long time ago. The expiring-soon CTA arms
 * seven days before the access expiry and nothing else fires before that window opens, so a subscriber
 * who crosses into it while the window sits in the background would not be warned until a cold start.
 * The CTAs are decided again from this run's confirmed status and the current time, which covers a
 * crossing inside the gate's interval without a fetch.
 *
 * Focus rather than `activate`: `activate` only fires on macOS and only re-shows the window, which
 * raises focus anyway, so focus is the event that covers every platform and every way back in.
 *
 * The gate itself decides whether anything happens — inside the interval it declines before reading
 * anything, so this cannot turn into a fetch per focus.
 */
function useProStatusGateOnAppFocus() {
  // The startup caller suppresses the gate when the mocks have already answered for this run; on this
  // path there is no such caller, so the check belongs here. Without it a focus event lets a real
  // response land on top of a mocked CTA decision, which is the case the startup suppression exists for.
  const proStatusMocked = getFeatureFlagMemo('mockProBackendSuccess');
  const proAvailable = getIsProAvailableMemo();
  const isAppFocused = useSelector(getIsAppFocused);
  const wasAppFocused = useRef(isAppFocused);
  const dispatch = getAppDispatch();

  useEffect(() => {
    const regainedFocus = isAppFocused && !wasAppFocused.current;
    wasAppFocused.current = isAppFocused;

    if (!proAvailable || !regainedFocus) {
      return;
    }
    void showProExpiryCTAsDueNow(dispatch);
    if (proStatusMocked) {
      return;
    }
    void refreshProStatusOnStartupIfNeeded();
  }, [isAppFocused, proAvailable, proStatusMocked, dispatch]);
}

function useKeyboardShortcutsModalKeyboardShortcut() {
  const dispatch = getAppDispatch();
  const modalState = useKeyboardShortcutsModal();
  return useKeyboardShortcut({
    shortcut: KbdShortcut.keyboardShortcutModal,
    handler: () => dispatch(updateKeyboardShortcutsMenuModal(modalState ? null : {})),
  });
}

function useUserSettingsModalKeyboardShortcut() {
  const dispatch = getAppDispatch();
  const modalState = useUserSettingsModal();
  return useKeyboardShortcut({
    shortcut: KbdShortcut.userSettingsModal,
    handler: () => dispatch(userSettingsModal(modalState ? null : { userSettingsPage: 'default' })),
  });
}

function useNewConversationKeyboardShortcut() {
  const { openNewMessage, openCreateGroup, openJoinCommunity } = useOverlayChooseAction();
  const newConversation = useNewConversationCallback();

  useKeyboardShortcut({ shortcut: KbdShortcut.newConversation, handler: () => newConversation() });
  useKeyboardShortcut({ shortcut: KbdShortcut.newMessage, handler: () => openNewMessage() });
  useKeyboardShortcut({ shortcut: KbdShortcut.createGroup, handler: () => openCreateGroup() });
  useKeyboardShortcut({ shortcut: KbdShortcut.joinCommunity, handler: () => openJoinCommunity() });
}

function useToggleConversationListShortcut() {
  const dispatch = getAppDispatch();
  const collapsed = useConversationListCollapsed();

  useKeyboardShortcut({
    shortcut: KbdShortcut.toggleConversationList,
    handler: () => dispatch(sectionActions.setConversationListCollapsed(!collapsed)),
  });
}

export const conversationListElementId = 'conversation-list';

/**
 * The button unmounts once the list is shown, so keyboard focus is moved into the list
 * rather than dropped on the body.
 */
function focusConversationList() {
  const list = document.getElementById(conversationListElementId);
  const searchInput = list?.querySelector('input');
  (searchInput ?? list)?.focus();
}

/**
 * Only drawn while the conversation list is collapsed: collapsing it is done with the shortcut.
 */
function ShowConversationListButton() {
  const dispatch = getAppDispatch();
  const collapsed = useConversationListCollapsed();

  if (!collapsed) {
    return null;
  }

  return (
    <SessionLucideIconButton
      margin="0 0 0 0"
      iconSize="medium"
      padding="var(--margins-md)"
      unicode={LUCIDE_ICONS_UNICODE.PANEL_LEFT_OPEN}
      ariaLabel={tr('toggleConversationList')}
      title={tr('toggleConversationList')}
      dataTestId="show-conversation-list"
      onClick={e => {
        dispatch(sectionActions.setConversationListCollapsed(false));
        // Enter calls onClick without an event, Space clicks with a detail of 0
        const fromKeyboard = !e || e.detail === 0;
        if (fromKeyboard) {
          requestAnimationFrame(focusConversationList);
        }
      }}
    />
  );
}

function useDebugThemeSwitch() {
  useDebugKey({
    withCtrl: true,
    key: 't',
    callback: debouncedHandleThemeSwitch,
  });
}

function useDebugToggleLocalizerKeys() {
  const enabled = getFeatureFlagMemo('replaceLocalizedStringsWithKeys');
  useDebugKey({
    withCtrl: true,
    key: 'l',
    callback: () => setFeatureFlag('replaceLocalizedStringsWithKeys', !enabled),
  });
}

function useDebugFocusScope() {
  const debugFocusScope = getFeatureFlagMemo('debugFocusScope');
  const focusScope = useFocusScope();

  useEffect(() => {
    if (debugFocusScope) {
      window.log.debug(`[debugFocusScope] focus scope changed to`, focusScope);
    }
  }, [debugFocusScope, focusScope]);
}

function DebugMenuModalButton() {
  const dispatch = getAppDispatch();
  const debugMenuModalState = useDebugMenuModal();

  useDebugKey({
    withCtrl: true,
    key: 'd',
    callback: () => {
      dispatch(updateDebugMenuModal(debugMenuModalState ? null : {}));
    },
  });

  return (
    <SessionLucideIconButton
      iconSize="medium"
      padding="var(--margins-md)"
      unicode={LUCIDE_ICONS_UNICODE.SQUARE_CODE}
      dataTestId="debug-menu-section"
      onClick={e => {
        if (e?.shiftKey) {
          ipcRenderer.send('__qa_action');
          return;
        }
        dispatch(updateDebugMenuModal({}));
      }}
    />
  );
}

// NOTE: [react-compiler] this has to live here for the hook to be identified as static
function useActionsPanelInternal() {
  const [startCleanUpMedia, setStartCleanUpMedia] = useState(false);
  const ourPrimaryConversation = useSelector(getOurPrimaryConversation);
  const showDebugMenu = useDebugMode();
  const ourNumber = useSelector(getOurNumber);
  const isDarkTheme = useIsDarkTheme();

  useFetchLatestReleaseFromFileServer();
  // setup our own shortcuts so that it changes show in the appearance tab too
  useZoomShortcuts();
  useInterval(
    DecryptedAttachmentsManager.cleanUpOldDecryptedMedias,
    startCleanUpMedia ? cleanUpMediasInterval : null
  );

  // wait for cleanUpMediasInterval and then start cleaning up medias
  // this would be way easier to just be able to not trigger a call with the setInterval
  useMount(() => {
    const timeout = setTimeout(() => setStartCleanUpMedia(true), cleanUpMediasInterval);

    return () => clearTimeout(timeout);
  });

  return {
    ourPrimaryConversation,
    ourNumber,
    showDebugMenu,
    isDarkTheme,
  };
}

/**
 * ActionsPanel is the far left banner (not the left pane).
 * The panel with buttons to switch between the message/contact/settings/theme views
 */
export const ActionsPanel = () => {
  const dispatch = getAppDispatch();
  const { ourPrimaryConversation, ourNumber, showDebugMenu, isDarkTheme } =
    useActionsPanelInternal();

  const fsTTL30sEnabled = getFeatureFlagMemo('fsTTL30s');
  useDebugThemeSwitch();
  useDebugToggleLocalizerKeys();
  useDebugFocusScope();
  useUpdateBadgeCount();
  usePeriodicFetchRevocationList();
  useProStatusGateOnAppFocus();
  useKeyboardShortcutsModalKeyboardShortcut();
  useUserSettingsModalKeyboardShortcut();
  useNewConversationKeyboardShortcut();
  useToggleConversationListShortcut();

  useInterval(() => {
    if (!ourPrimaryConversation) {
      return;
    }
    void forceSyncConfigurationNowIfNeeded();
  }, DURATION.DAYS * 2);

  useInterval(() => {
    if (!ourPrimaryConversation) {
      return;
    }

    // trigger an updates from the snodes and swarm every hour
    void SnodePool.forceRefreshRandomSnodePool();
    void SnodePool.getFreshSwarmFor(UserUtils.getOurPubKeyStrFromCache());
  }, DURATION.HOURS * 1);

  useTimeoutFn(() => {
    if (!ourPrimaryConversation) {
      return;
    }
    // trigger an updates from the snodes after 5 minutes, once
    void SnodePool.forceRefreshRandomSnodePool();
  }, DURATION.MINUTES * 5);

  useInterval(
    () => {
      if (!ourPrimaryConversation) {
        return;
      }
      void AvatarReupload.addAvatarReuploadJob();
    },
    fsTTL30sEnabled ? DURATION.SECONDS * 1 : DURATION.DAYS * 1
  );

  if (!ourPrimaryConversation) {
    window?.log?.warn('ActionsPanel: ourPrimaryConversation is not set');
    return null;
  }

  return (
    <>
      <LeftPaneSectionContainer data-testid="leftpane-section-container">
        <Flex
          $container={true}
          $alignItems="center"
          $flexGap="var(--margins-lg)"
          $flexDirection="column"
        >
          <StyledContainerAvatar
            onClick={() => {
              dispatch(userSettingsModal({ userSettingsPage: 'default' }));
            }}
            tabIndex={0}
          >
            <Avatar
              size={AvatarSize.S}
              pubkey={ourNumber}
              dataTestId="leftpane-primary-avatar"
              imageDataTestId={`img-leftpane-primary-avatar`}
            />
            <GearAvatarButton />
          </StyledContainerAvatar>
          {showDebugMenu ? <DebugMenuModalButton /> : null}
        </Flex>
        <FlexSpacer />
        <Flex
          $container={true}
          $alignItems="center"
          $flexGap="var(--margins-lg)"
          $flexDirection="column"
        >
          <ShowConversationListButton />
          <OnionStatusLight
            handleClick={() => {
              dispatch(onionPathModal({}));
            }}
            inActionPanel={true}
          />
          <SessionLucideIconButton
            margin="0 0 0 0"
            iconSize="medium"
            padding="var(--margins-md)"
            unicode={isDarkTheme ? LUCIDE_ICONS_UNICODE.MOON : LUCIDE_ICONS_UNICODE.SUN_MEDIUM}
            dataTestId="theme-section"
            onClick={debouncedHandleThemeSwitch}
          />
        </Flex>
      </LeftPaneSectionContainer>
    </>
  );
};
