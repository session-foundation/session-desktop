import { useMemo, useState, type SessionDataTestId } from 'react';
import styled from 'styled-components';
import useMount from 'react-use/lib/useMount';
import useUpdate from 'react-use/lib/useUpdate';

import { SettingsKey } from '../../data/settings-key';
import { isMacOS } from '../../OS';
import { tr } from '../../localization/localeTools';
import { getAppDispatch } from '../../state/dispatch';
import { userSettingsModal } from '../../state/ducks/modalDialog';
import { useUserSettingsModal } from '../../state/selectors/modal';
import {
  useHideRecoveryPasswordEnabled,
  useSentFiveMessages,
  useViewedRecoveryPassword,
} from '../../state/selectors/settings';
import { getPasswordHash, isSignWithRecoveryPhrase, Storage } from '../../util/storage';
import { refreshSentFiveMessages } from '../../util/sentFiveMessages';
import { Flex } from '../basic/Flex';
import { SessionButton, SessionButtonColor, SessionButtonType } from '../basic/SessionButton';
import { SpacerMD, SpacerSM } from '../basic/Text';
import { LUCIDE_ICONS_UNICODE } from '../icon/lucide';
import { LucideIcon } from '../icon/LucideIcon';
import { SessionLucideIconButton } from '../icon/SessionIconButton';
import {
  getSecureAccountPages,
  getSecureAccountProgress,
  isAppPasswordPagePending,
  snoozeAppPasswordPage,
  type SecureAccountInputs,
  type SecureAccountPage,
} from './secureAccountBannerState';

const StyledBanner = styled.div`
  background: var(--background-secondary-color);
  display: flex;
  flex-direction: column;
  border-bottom: var(--default-borders);

  p {
    margin: 0;
    padding: 0;
    line-height: 1.3;
  }

  .session-button {
    width: 100%;
  }
`;

const StyledProgressBar = styled.div`
  width: 100%;
  height: 5px;
  background: var(--borders-color);
`;

const StyledProgress = styled.div<{ $progress: number }>`
  background: var(--primary-color);
  width: ${props => props.$progress * 100}%;
  height: 100%;
  transition: width var(--default-duration) ease-in;
`;

const StyledTitle = styled.p`
  flex-grow: 1;
  font-size: var(--font-size-h8);
  font-weight: 500;
`;

const StyledDescription = styled.p`
  font-size: 12px;
  color: var(--text-primary-color);
`;

const StyledChecklist = styled.ul`
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: var(--margins-xs);
`;

const StyledStep = styled.li<{ $state: StepState }>`
  display: flex;
  align-items: center;
  gap: var(--margins-sm);
  font-size: var(--font-size-sm);
  font-weight: ${props => (props.$state === 'current' ? 600 : 400)};
  color: ${props =>
    props.$state === 'warning'
      ? 'var(--warning-color)'
      : props.$state === 'todo'
        ? 'var(--text-secondary-color)'
        : 'var(--text-primary-color)'};
`;

const StyledCircle = styled.span`
  display: inline-block;
  box-sizing: border-box;
  width: 14px;
  height: 14px;
  flex-shrink: 0;
  border: 1.5px solid currentColor;
  border-radius: 50%;
`;

type StepState = 'done' | 'current' | 'todo' | 'warning';

const Step = ({
  state,
  text,
  dataTestId,
}: {
  state: StepState;
  text: string;
  dataTestId: SessionDataTestId;
}) => (
  <StyledStep $state={state} data-testid={dataTestId} data-state={state}>
    {state === 'done' ? (
      <LucideIcon
        unicode={LUCIDE_ICONS_UNICODE.CIRCLE_CHECK}
        iconSize="small"
        iconColor="var(--primary-color)"
      />
    ) : state === 'warning' ? (
      <LucideIcon
        unicode={LUCIDE_ICONS_UNICODE.TRIANGLE_ALERT}
        iconSize="small"
        iconColor="var(--warning-color)"
      />
    ) : (
      <StyledCircle />
    )}
    {text}
  </StyledStep>
);

function readInputs(recoveryPasswordDone: boolean, promptUnlocked: boolean): SecureAccountInputs {
  return {
    promptUnlocked,
    recoveryPasswordDone,
    hasAppPassword: Boolean(getPasswordHash()),
    appPasswordSnoozeCount: Number(Storage.get(SettingsKey.appPasswordPromptSnoozeCount)) || 0,
    appPasswordSnoozedUntil: Number(Storage.get(SettingsKey.appPasswordPromptSnoozedUntil)) || 0,
    now: Date.now(),
  };
}

/**
 * Only the macOS keychain keeps the key from other apps, which it asks the user about. Any program
 * running as the user can read it from the Windows (DPAPI) and Linux (secret service) keychains.
 */
function keychainDescription(keySealed: boolean) {
  if (!keySealed) {
    return tr('secureAccountPasswordDescription');
  }
  return isMacOS()
    ? tr('secureAccountPasswordKeychainDescription')
    : tr('secureAccountPasswordFilesOnlyDescription');
}

/**
 * The recovery password banner, extended into a two step checklist: save the recovery password,
 * then set an app password. Each page is one step; a chevron moves between them so the recovery
 * password doesn't block the password step.
 */
export const SecureAccountBanner = () => {
  const dispatch = getAppDispatch();
  const forceUpdate = useUpdate();
  const viewedRecoveryPassword = useViewedRecoveryPassword();
  const sentFiveMessages = useSentFiveMessages();
  useMount(() => {
    void refreshSentFiveMessages();
  });
  const hideRecoveryPassword = useHideRecoveryPasswordEnabled();
  // A password is set from the settings modal: rendering again when it opens or closes picks it up.
  useUserSettingsModal();
  const hasAppPassword = Boolean(getPasswordHash());
  // With a password no key is kept. Read again when it is removed, which seals a new key.
  const keySealed = useMemo(
    () => !hasAppPassword && Boolean(window.isDatabaseKeySealed?.()),
    [hasAppPassword]
  );
  const [chosenPage, setChosenPage] = useState<SecureAccountPage | null>(null);
  const [confirmingSkip, setConfirmingSkip] = useState(false);

  const recoveryPasswordDone =
    viewedRecoveryPassword || hideRecoveryPassword || Boolean(isSignWithRecoveryPhrase());

  const restoredAccount = Boolean(isSignWithRecoveryPhrase());
  const inputs = readInputs(recoveryPasswordDone, restoredAccount || sentFiveMessages);
  const pages = getSecureAccountPages(inputs);
  if (!pages.length) {
    return null;
  }
  const page = chosenPage && pages.includes(chosenPage) ? chosenPage : pages[0];
  const passwordPending = isAppPasswordPagePending(inputs);
  const progress = getSecureAccountProgress(inputs);

  const openSetPassword = () => {
    setConfirmingSkip(false);
    dispatch(
      userSettingsModal({
        userSettingsPage: 'password',
        passwordAction: 'set',
        // Back, and finishing, return to the inbox rather than to Privacy.
        overrideBackAction: () => dispatch(userSettingsModal(null)),
      })
    );
  };

  const snooze = async () => {
    const next = snoozeAppPasswordPage(inputs);
    await Storage.put(SettingsKey.appPasswordPromptSnoozeCount, next.appPasswordSnoozeCount);
    await Storage.put(SettingsKey.appPasswordPromptSnoozedUntil, next.appPasswordSnoozedUntil);
    setConfirmingSkip(false);
    setChosenPage(null);
    forceUpdate();
  };

  if (confirmingSkip) {
    const lastReminder = inputs.appPasswordSnoozeCount >= 1;
    return (
      <StyledBanner data-testid="secure-account-banner" data-page="skip-app-password">
        <Flex $container={true} $flexDirection="column" $padding="var(--margins-md)">
          <StyledTitle>{tr('secureAccountSkipTitle')}</StyledTitle>
          <SpacerSM />
          <StyledDescription>
            {lastReminder ? tr('secureAccountSkipNoRemind') : tr('secureAccountSkipRemind')}
          </StyledDescription>
          <SpacerMD />
          <SessionButton
            text={tr('passwordSet')}
            onClick={openSetPassword}
            buttonType={SessionButtonType.Solid}
            buttonColor={SessionButtonColor.Primary}
            dataTestId="secure-account-skip-set-password"
          />
          <SpacerSM />
          <SessionButton
            text={lastReminder ? tr('dontRemindMe') : tr('remindMeLater')}
            onClick={snooze}
            buttonType={SessionButtonType.Simple}
            buttonColor={SessionButtonColor.TextPrimary}
            dataTestId="secure-account-skip-snooze"
          />
        </Flex>
      </StyledBanner>
    );
  }

  const onRecoveryPage = page === 'recovery-password';

  return (
    <StyledBanner data-testid="secure-account-banner" data-page={page}>
      <StyledProgressBar>
        <StyledProgress $progress={progress} />
      </StyledProgressBar>
      <Flex $container={true} $flexDirection="column" $padding="var(--margins-md)">
        <Flex $container={true} width="100%" $alignItems="center" $flexGap="var(--margins-xs)">
          <LucideIcon
            unicode={LUCIDE_ICONS_UNICODE.TRIANGLE_ALERT}
            iconSize="small"
            iconColor="var(--warning-color)"
          />
          <StyledTitle>{tr('secureAccountTitle')}</StyledTitle>
          {onRecoveryPage && passwordPending ? (
            <SessionLucideIconButton
              ariaLabel="Next step"
              unicode={LUCIDE_ICONS_UNICODE.CHEVRON_RIGHT}
              iconSize="small"
              onClick={() => setChosenPage('app-password')}
              dataTestId="secure-account-next"
            />
          ) : null}
          {!onRecoveryPage && !recoveryPasswordDone ? (
            <SessionLucideIconButton
              ariaLabel="Previous step"
              unicode={LUCIDE_ICONS_UNICODE.CHEVRON_LEFT}
              iconSize="small"
              onClick={() => setChosenPage('recovery-password')}
              dataTestId="secure-account-previous"
            />
          ) : null}
          {!onRecoveryPage ? (
            <SessionLucideIconButton
              ariaLabel="Close"
              unicode={LUCIDE_ICONS_UNICODE.X}
              iconSize="small"
              onClick={() => setConfirmingSkip(true)}
              dataTestId="secure-account-close"
            />
          ) : null}
        </Flex>
        <SpacerSM />
        <StyledChecklist>
          <Step
            dataTestId="secure-account-step-recovery-password"
            text={tr('recoveryPasswordBannerTitle')}
            state={recoveryPasswordDone ? 'done' : onRecoveryPage ? 'current' : 'warning'}
          />
          <Step
            dataTestId="secure-account-step-app-password"
            text={tr('secureAccountSetAppPassword')}
            state={inputs.hasAppPassword ? 'done' : onRecoveryPage ? 'todo' : 'current'}
          />
        </StyledChecklist>
        <SpacerSM />
        <StyledDescription>
          {onRecoveryPage ? tr('secureAccountRecoveryDescription') : keychainDescription(keySealed)}
        </StyledDescription>
        {!onRecoveryPage && !recoveryPasswordDone ? (
          <>
            <SpacerSM />
            <StyledDescription>{tr('secureAccountSaveRecoveryFirst')}</StyledDescription>
          </>
        ) : null}
        <SpacerMD />
        <SessionButton
          text={onRecoveryPage ? tr('recoveryPasswordView') : tr('passwordSet')}
          onClick={
            onRecoveryPage
              ? () => dispatch(userSettingsModal({ userSettingsPage: 'recovery-password' }))
              : openSetPassword
          }
          buttonType={SessionButtonType.Solid}
          buttonColor={SessionButtonColor.Primary}
          dataTestId={onRecoveryPage ? 'reveal-recovery-phrase' : 'secure-account-set-password'}
        />
      </Flex>
    </StyledBanner>
  );
};
