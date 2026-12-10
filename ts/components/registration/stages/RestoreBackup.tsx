import { ipcRenderer } from 'electron';
import { useState } from 'react';
import styled from 'styled-components';

import type { BackupChooseResult, BackupRestoreResult } from '../../../types/backupIpc';
import { Flex } from '../../basic/Flex';
import { SessionButton, SessionButtonType } from '../../basic/SessionButton';
import { SpacerLG, SpacerSM } from '../../basic/Text';
import { SimpleSessionInput } from '../../inputs/SessionInput';
import { SessionSpinner } from '../../loading/spinner/SessionSpinner';
import { ContinueButton, OnboardDescription, OnboardHeading } from '../components';
import { BackButtonWithinContainer } from '../components/BackButton';

/** English only for now: these go through Crowdin before this is released, then become tokens. */
const copy = {
  heading: 'Restore Backup',
  description:
    'Choose a backup folder saved with Export Backup in Session Desktop, then enter the app password the backup was made with.',
  desktopOnly: 'Backups only work with Session Desktop, not the mobile apps.',
  choose: 'Choose Backup',
  chooseAnother: 'Choose Another Backup',
  backupFrom: (date: string) => `Backup from ${date}`,
  passwordPlaceholder: 'Enter the backup password',
  wrongPassword: 'Incorrect password',
  checking: 'Checking backup…',
  restoring: 'Restoring backup… This can take a few minutes with many attachments.',
  invalid: {
    'not-a-backup': "That folder isn't a Session backup.",
    incomplete: 'That backup is incomplete: it may not have finished saving.',
    'newer-version':
      'That backup was made with a newer version of Session. Update Session, then try again.',
    damaged: "That backup is damaged and can't be restored.",
    unreadable: "That backup can't be read.",
  },
  failed: "The backup couldn't be restored.",
};

const StyledStatus = styled.p<{ $error?: boolean }>`
  margin: 0;
  font-size: var(--font-size-sm);
  line-height: 1.4;
  color: ${props => (props.$error ? 'var(--danger-color)' : 'var(--text-secondary-color)')};
`;

const restoreErrors: Partial<Record<BackupRestoreResult['result'], string>> = {
  'wrong-password': copy.wrongPassword,
  incomplete: copy.invalid.incomplete,
  'newer-version': copy.invalid['newer-version'],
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
        setError(copy.invalid[answer.reason]);
      }
    } catch (e) {
      setChosen(undefined);
      setError(copy.invalid.unreadable);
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
      setError(restoreErrors[answer.result] ?? copy.failed);
    } catch (e) {
      setError(copy.failed);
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
        <OnboardHeading>{copy.heading}</OnboardHeading>
        <SpacerSM />
        <OnboardDescription>{copy.description}</OnboardDescription>
        <SpacerSM />
        <OnboardDescription style={{ color: 'var(--warning-color)' }}>
          {copy.desktopOnly}
        </OnboardDescription>
        <SpacerLG />
        {chosen ? (
          <>
            <StyledStatus data-testid="restore-backup-status">
              {copy.backupFrom(new Date(chosen.createdAt).toLocaleString())}
            </StyledStatus>
            <SpacerSM />
            <SimpleSessionInput
              type="password"
              ariaLabel={copy.passwordPlaceholder}
              placeholder={copy.passwordPlaceholder}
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
                {progress === 'checking' ? copy.checking : copy.restoring}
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
          ariaLabel={copy.choose}
          buttonType={chosen ? SessionButtonType.Simple : SessionButtonType.Outline}
          text={chosen ? copy.chooseAnother : copy.choose}
          onClick={choose}
          disabled={busy}
          dataTestId="restore-backup-choose-button"
        />
      </Flex>
    </BackButtonWithinContainer>
  );
};
