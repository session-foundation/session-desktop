import { ipcRenderer } from 'electron';
import { useState } from 'react';
import styled from 'styled-components';

import { tr } from '../../../localization/localeTools';
import type { TokenSimpleNoArgs } from '../../../localization/generated/locales';
import type { BackupChooseResult, BackupRestoreResult } from '../../../types/backupIpc';
import { Flex } from '../../basic/Flex';
import { SessionButton, SessionButtonType } from '../../basic/SessionButton';
import { SpacerLG, SpacerSM } from '../../basic/Text';
import { SimpleSessionInput } from '../../inputs/SessionInput';
import { SessionSpinner } from '../../loading/spinner/SessionSpinner';
import { ContinueButton, OnboardDescription, OnboardHeading } from '../components';
import { BackButtonWithinContainer } from '../components/BackButton';

const StyledStatus = styled.p<{ $error?: boolean }>`
  margin: 0;
  font-size: var(--font-size-sm);
  line-height: 1.4;
  color: ${props => (props.$error ? 'var(--danger-color)' : 'var(--text-secondary-color)')};
`;

const invalidBackupErrors: Record<
  Extract<BackupChooseResult, { result: 'invalid' }>['reason'],
  TokenSimpleNoArgs
> = {
  'not-a-backup': 'backupNotABackup',
  incomplete: 'backupIncomplete',
  'newer-version': 'backupNewerVersion',
  damaged: 'backupDamaged',
  unreadable: 'backupUnreadable',
};

const restoreErrors: Partial<Record<BackupRestoreResult['result'], TokenSimpleNoArgs>> = {
  'wrong-password': 'passwordIncorrect',
  incomplete: 'backupIncomplete',
  'newer-version': 'backupNewerVersion',
};

type Chosen = { folder: string; createdAt: string };

/** Checking reads every file of the backup, and restoring copies them: both take a while. */
type Progress = 'checking' | 'restoring';

export const RestoreBackup = () => {
  const [chosen, setChosen] = useState<Chosen | undefined>();
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | undefined>();
  const [progress, setProgress] = useState<Progress | undefined>();
  const [restarting, setRestarting] = useState(false);
  const busy = Boolean(progress) || restarting;

  const choose = async () => {
    setProgress('checking');
    setError(undefined);
    try {
      const answer: BackupChooseResult = await ipcRenderer.invoke('backup-choose');
      if (answer.result === 'ok') {
        setChosen({ folder: answer.folder, createdAt: answer.createdAt });
        setPassword('');
      } else if (answer.result === 'invalid') {
        setChosen(undefined);
        setError(tr(invalidBackupErrors[answer.reason]));
      }
    } catch (e) {
      setChosen(undefined);
      setError(tr('backupUnreadable'));
    } finally {
      setProgress(undefined);
    }
  };

  const restore = async () => {
    if (!chosen || !password || busy) {
      return;
    }
    setProgress('restoring');
    setError(undefined);
    try {
      const answer: BackupRestoreResult = await ipcRenderer.invoke(
        'backup-restore',
        chosen.folder,
        password
      );
      if (answer.result === 'restarting') {
        // Session restarts on the password screen.
        setRestarting(true);
        return;
      }
      setError(tr(restoreErrors[answer.result] ?? 'backupRestoreFailed'));
    } catch (e) {
      setError(tr('backupRestoreFailed'));
    } finally {
      setProgress(undefined);
    }
  };

  return (
    <BackButtonWithinContainer
      margin={'6px 0 0 -36px'}
      quitI18nMessageArgs={{ token: 'onboardingBackLoadAccount' }}
    >
      <Flex
        $container={true}
        width="100%"
        $flexDirection="column"
        $justifyContent="flex-start"
        $alignItems="flex-start"
        $margin="0 0 0 8px"
      >
        <OnboardHeading>{tr('backupRestore')}</OnboardHeading>
        <SpacerSM />
        <OnboardDescription>{tr('backupRestoreDescription')}</OnboardDescription>
        <SpacerSM />
        <OnboardDescription style={{ color: 'var(--warning-color)' }}>
          {tr('backupDesktopOnly')}
        </OnboardDescription>
        <SpacerLG />
        {chosen ? (
          <>
            <StyledStatus data-testid="restore-backup-status">
              {tr('backupFrom', { date: new Date(chosen.createdAt).toLocaleString() })}
            </StyledStatus>
            <SpacerSM />
            <SimpleSessionInput
              type="password"
              ariaLabel={tr('backupRestorePasswordPlaceholder')}
              placeholder={tr('backupRestorePasswordPlaceholder')}
              value={password}
              autoFocus={true}
              onValueChanged={value => {
                setPassword(value);
                setError(undefined);
              }}
              onEnterPressed={() => void restore()}
              providedError={undefined}
              errorDataTestId="error-message"
              inputDataTestId="restore-backup-password-input"
              disabled={busy}
            />
          </>
        ) : null}
        {error ? (
          <>
            <SpacerSM />
            <StyledStatus $error={true} data-testid="restore-backup-status">
              {error}
            </StyledStatus>
          </>
        ) : null}
        {busy ? (
          <>
            <SpacerSM />
            <Flex $container={true} $alignItems="center" $flexGap="var(--margins-sm)">
              <SessionSpinner $loading={true} $height="20px" $width="56px" />
              <StyledStatus data-testid="restore-backup-progress">
                {progress === 'checking' ? tr('backupChecking') : tr('backupRestoring')}
              </StyledStatus>
            </Flex>
          </>
        ) : null}
        <SpacerLG />
        {chosen ? (
          <>
            <ContinueButton onClick={restore} disabled={!password || busy} />
            <SpacerSM />
          </>
        ) : null}
        <SessionButton
          ariaLabel={tr('backupChoose')}
          buttonType={chosen ? SessionButtonType.Simple : SessionButtonType.Outline}
          text={chosen ? tr('backupChooseAnother') : tr('backupChoose')}
          onClick={choose}
          disabled={busy}
          dataTestId="restore-backup-choose-button"
        />
      </Flex>
    </BackButtonWithinContainer>
  );
};
