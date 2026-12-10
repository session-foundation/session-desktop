import { ipcRenderer } from 'electron';
import { useState } from 'react';
import styled from 'styled-components';

import { tr } from '../../../../localization/localeTools';
import type { UserSettingsModalState } from '../../../../state/ducks/modalDialog';
import type { BackupExportResult } from '../../../../types/backupIpc';
import { Flex } from '../../../basic/Flex';
import { SessionButton, SessionButtonColor, SessionButtonType } from '../../../basic/SessionButton';
import { PanelButtonGroup, PanelButtonTextWithSubText } from '../../../buttons/panel/PanelButton';
import { SimpleSessionInput } from '../../../inputs/SessionInput';
import { ModalActionsContainer, ModalBasicHeader } from '../../../SessionWrapperModal';
import { ModalBackButton } from '../../shared/ModalBackButton';
import { UserSettingsModalContainer } from '../components/UserSettingsModalContainer';
import {
  useUserSettingsBackAction,
  useUserSettingsCloseAction,
  useUserSettingsTitle,
} from './userSettingsHooks';

/** English only for now: these go through Crowdin before this is released, then become tokens. */
const copy = {
  heading: 'Back up this device',
  description:
    'Saves a folder with your messages and attachments from this device, locked with your app password. To load it again, on this computer or another one, use Restore Backup when setting up Session Desktop.',
  keepSafe: 'Keep this folder safe: anyone with it and your app password can access your account.',
  desktopOnly: 'Backups only work with Session Desktop, not the mobile apps.',
  passwordPlaceholder: 'Enter your app password',
  export: 'Export',
  exporting: 'Exporting…',
  wrongPassword: 'Incorrect password',
  failed: 'The backup could not be saved.',
  noSpace: 'The backup could not be saved: there is not enough space where you are saving it.',
  saved: 'Backup saved to:',
};

const StyledWarning = styled.p`
  margin: 0;
  font-size: var(--font-size-sm);
  line-height: 1.4;
  color: var(--warning-color);
`;

const StyledResult = styled.p<{ $error?: boolean }>`
  margin: 0;
  font-size: var(--font-size-sm);
  line-height: 1.4;
  word-break: break-all;
  color: ${props => (props.$error ? 'var(--danger-color)' : 'var(--text-primary-color)')};
`;

type ExportState =
  | { state: 'idle' }
  | { state: 'exporting' }
  | { state: 'saved'; folder: string }
  | { state: 'error'; message: string };

export function ExportBackupSettingsPage(modalState: UserSettingsModalState) {
  const backAction = useUserSettingsBackAction(modalState);
  const closeAction = useUserSettingsCloseAction(modalState);
  const title = useUserSettingsTitle(modalState);
  const [password, setPassword] = useState('');
  const [status, setStatus] = useState<ExportState>({ state: 'idle' });

  const exporting = status.state === 'exporting';

  async function doExport() {
    if (!password || exporting) {
      return;
    }
    setStatus({ state: 'exporting' });
    let answer: BackupExportResult;
    try {
      answer = await ipcRenderer.invoke('backup-export', password);
    } catch (e) {
      setStatus({ state: 'error', message: copy.failed });
      return;
    }
    switch (answer.result) {
      case 'saved':
        setPassword('');
        setStatus({ state: 'saved', folder: answer.folder });
        break;
      case 'wrong-password':
        setStatus({ state: 'error', message: copy.wrongPassword });
        break;
      case 'cancelled':
        setStatus({ state: 'idle' });
        break;
      default:
        setStatus({ state: 'error', message: answer.noSpace ? copy.noSpace : copy.failed });
    }
  }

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
      buttonChildren={
        <ModalActionsContainer buttonType={SessionButtonType.Outline}>
          <SessionButton
            text={exporting ? copy.exporting : copy.export}
            dataTestId="export-backup-button"
            buttonType={SessionButtonType.Outline}
            buttonColor={SessionButtonColor.PrimaryDark}
            onClick={doExport}
            disabled={!password || exporting}
          />
        </ModalActionsContainer>
      }
    >
      <PanelButtonGroup
        style={{
          padding: 'var(--margins-lg) var(--margins-lg) var(--margins-md) var(--margins-lg)',
        }}
        containerStyle={{ gap: 'var(--margins-md)' }}
      >
        <PanelButtonTextWithSubText
          label={copy.heading}
          subTextLabel={copy.description}
          textDataTestId="invalid-data-testid"
          subTextDataTestId="invalid-data-testid"
        />
        <Flex $container={true} $flexDirection="column" $flexGap="var(--margins-sm)">
          <StyledWarning>{copy.keepSafe}</StyledWarning>
          <StyledWarning>{copy.desktopOnly}</StyledWarning>
          <SimpleSessionInput
            type="password"
            padding="var(--margins-sm) var(--margins-md)"
            textSize="md"
            placeholder={copy.passwordPlaceholder}
            ariaLabel={tr('password')}
            value={password}
            autoFocus={true}
            onValueChanged={value => {
              setPassword(value);
              if (status.state === 'error') {
                setStatus({ state: 'idle' });
              }
            }}
            onEnterPressed={() => void doExport()}
            providedError={undefined}
            errorDataTestId="error-message"
            inputDataTestId="export-backup-password-input"
            disabled={exporting}
          />
          {status.state === 'error' ? (
            <StyledResult $error={true} data-testid="export-backup-result">
              {status.message}
            </StyledResult>
          ) : null}
          {status.state === 'saved' ? (
            <StyledResult data-testid="export-backup-result">
              {copy.saved} {status.folder}
            </StyledResult>
          ) : null}
        </Flex>
      </PanelButtonGroup>
    </UserSettingsModalContainer>
  );
}
