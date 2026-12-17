import useUpdate from 'react-use/lib/useUpdate';

import { type UserSettingsModalState } from '../../../../state/ducks/modalDialog';
import {
  PanelButtonGroup,
  PanelButtonText,
  PanelButtonTextWithSubText,
  PanelLabelWithDescription,
} from '../../../buttons/panel/PanelButton';
import { PanelToggleButton } from '../../../buttons/panel/PanelToggleButton';
import { isSimpleTokenNoArgs, tr } from '../../../../localization/localeTools';
import { ModalBasicHeader } from '../../../SessionWrapperModal';
import { ModalBackButton } from '../../shared/ModalBackButton';
import {
  useUserSettingsBackAction,
  useUserSettingsCloseAction,
  useUserSettingsTitle,
} from './userSettingsHooks';
import { SettingsToggleBasic } from '../components/SettingsToggleBasic';
import { SettingsKey } from '../../../../data/settings-key';
import { ToastUtils } from '../../../../session/utils';
import { PanelRadioButton } from '../../../buttons/panel/PanelRadioButton';
import { useHasEnterSendEnabled } from '../../../../state/selectors/settings';
import { UserSettingsModalContainer } from '../components/UserSettingsModalContainer';
import { fetchLatestReleaseFromFileServerIfEnabled } from '../../../../hooks/useFetchLatestReleaseFromFileServer';

async function toggleStartInTray() {
  try {
    const newValue = !(await window.getStartInTray());

    // make sure to write it here too, as this is the value used on the UI to mark the toggle as true/false
    await window.setSettingValue(SettingsKey.settingsStartInTray, newValue);
    await window.setStartInTray(newValue);
    if (!newValue) {
      ToastUtils.pushRestartNeeded();
    }
  } catch (e) {
    window.log.warn('start in tray change error:', e);
  }
}

/**
 * There is no string for this setting on Crowdin yet. Until there is one under this name, the label
 * is in English, whatever the language in use.
 */
function getStartMinimizedLabel() {
  const token = 'startMinimizedDesktop';
  return isSimpleTokenNoArgs(token) ? tr(token) : 'Start Minimized';
}

function SendWithShiftEnter() {
  const initialSetting = useHasEnterSendEnabled();
  const selectedWithSettingTrue = 'enterForNewLine';
  const selectedWithSettingFalse = 'enterForSend';
  const forceUpdate = useUpdate();

  const selected = initialSetting ? selectedWithSettingTrue : selectedWithSettingFalse;

  const items = [
    {
      text: 'conversationsSendWithEnterKey',
      subText: 'conversationsEnterSends',
      value: selectedWithSettingFalse,
    },
    {
      text: 'conversationsSendWithShiftEnter',
      subText: 'conversationsEnterNewLine',
      value: selectedWithSettingTrue,
    },
  ] as const;

  return (
    <>
      <PanelLabelWithDescription
        title={{ token: 'conversationsEnter' }}
        description={{ token: 'conversationsEnterDescription' }}
      />
      <PanelButtonGroup>
        {items.map(({ value, text, subText }) => {
          return (
            <PanelRadioButton
              key={value}
              textElement={
                <PanelButtonTextWithSubText
                  text={{ token: text }}
                  subText={{ token: subText }}
                  textDataTestId={`send-with-${value}-settings-text`}
                  subTextDataTestId={`send-with-${value}-settings-sub-text`}
                />
              }
              value={value}
              isSelected={selected === value}
              // eslint-disable-next-line @typescript-eslint/no-misused-promises
              onSelect={async () => {
                await window.setSettingValue(
                  SettingsKey.hasShiftSendEnabled,
                  value === selectedWithSettingTrue
                );
                forceUpdate();
              }}
              rowDataTestId={`send-with-${value}-settings-row`}
              radioInputDataTestId={`send-with-${value}-settings-radio`}
            />
          );
        })}
      </PanelButtonGroup>
    </>
  );
}

export function PreferencesSettingsPage(modalState: UserSettingsModalState) {
  const backAction = useUserSettingsBackAction(modalState);
  const closeAction = useUserSettingsCloseAction(modalState);
  const title = useUserSettingsTitle(modalState);
  const isStartInTrayActive = Boolean(window.getSettingValue(SettingsKey.settingsStartInTray));
  const forceUpdate = useUpdate();

  return (
    <UserSettingsModalContainer
      headerChildren={
        <ModalBasicHeader
          title={title}
          bigHeader={true}
          showExitIcon={true}
          extraLeftButton={backAction ? <ModalBackButton onClick={backAction} /> : undefined}
        />
      }
      onClose={closeAction || undefined}
    >
      <PanelLabelWithDescription title={{ token: 'updates' }} />
      <PanelButtonGroup>
        <SettingsToggleBasic
          baseDataTestId="auto-update"
          text={{ token: 'permissionsAutoUpdate' }}
          subText={{ token: 'permissionsAutoUpdateDescription' }}
          onClick={async () => {
            const old = Boolean(window.getSettingValue(SettingsKey.settingsAutoUpdate));
            const enabled = !old;
            await window.setSettingValue(SettingsKey.settingsAutoUpdate, enabled);
            if (enabled) {
              await fetchLatestReleaseFromFileServerIfEnabled();
            }
            forceUpdate();
          }}
          active={Boolean(window.getSettingValue(SettingsKey.settingsAutoUpdate))}
        />
      </PanelButtonGroup>
      <PanelLabelWithDescription title={{ token: 'tray' }} />
      <PanelButtonGroup>
        <SettingsToggleBasic
          baseDataTestId="auto-update"
          text={{ token: 'permissionsKeepInSystemTray' }}
          subText={{ token: 'permissionsKeepInSystemTrayDescription' }}
          onClick={async () => {
            await toggleStartInTray();
            forceUpdate();
          }}
          active={isStartInTrayActive}
        />
        <PanelToggleButton
          textElement={
            <PanelButtonText
              label={getStartMinimizedLabel()}
              textDataTestId="start-minimized-settings-text"
            />
          }
          // the tray icon is the way to get the window back, so this needs it
          disabled={!isStartInTrayActive}
          active={isStartInTrayActive && window.getStartMinimized()}
          onClick={async () => {
            window.setStartMinimized(!window.getStartMinimized());
            forceUpdate();
          }}
          toggleDataTestId="start-minimized-settings-toggle"
          rowDataTestId="start-minimized-settings-row"
        />
      </PanelButtonGroup>
      <SendWithShiftEnter />
    </UserSettingsModalContainer>
  );
}
