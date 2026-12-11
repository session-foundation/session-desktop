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
      setStatus({ state: 'error', message: tr('backupExportFailed') });
      return;
    }
    switch (answer.result) {
      case 'saved':
        setPassword('');
        setStatus({ state: 'saved', folder: answer.folder });
        break;
      case 'wrong-password':
        setStatus({ state: 'error', message: tr('passwordIncorrect') });
        break;
      case 'cancelled':
        setStatus({ state: 'idle' });
        break;
      default:
        setStatus({
          state: 'error',
          message: answer.noSpace ? tr('backupExportNoSpace') : tr('backupExportFailed'),
        });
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
            text={exporting ? tr('backupExporting') : tr('export')}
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
          text={{ token: 'backupExportHeading' }}
          subText={{ token: 'backupExportPageDescription' }}
          textDataTestId="invalid-data-testid"
          subTextDataTestId="invalid-data-testid"
        />
        <Flex $container={true} $flexDirection="column" $flexGap="var(--margins-sm)">
          <StyledWarning>{tr('backupKeepSafe')}</StyledWarning>
          <StyledWarning>{tr('backupDesktopOnly')}</StyledWarning>
          <SimpleSessionInput
            type="password"
            padding="var(--margins-sm) var(--margins-md)"
            textSize="md"
            placeholder={tr('backupPasswordPlaceholder')}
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
              {tr('backupSavedTo')} {status.folder}
            </StyledResult>
          ) : null}
        </Flex>
      </PanelButtonGroup>
    </UserSettingsModalContainer>
  );
}
