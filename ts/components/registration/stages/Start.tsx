import { useState } from 'react';
import useMount from 'react-use/lib/useMount';
import styled from 'styled-components';
import { getAppDispatch } from '../../../state/dispatch';
import { sleepFor } from '../../../session/utils/Promise';
import {
  AccountCreation,
  AccountRestoration,
  Onboarding,
  resetOnboardingState,
  setAccountCreationStep,
  setAccountRestorationStep,
  setDirection,
  setOnboardingStep,
} from '../../../state/onboarding/ducks/registration';
import { SessionButton, SessionButtonType } from '../../basic/SessionButton';
import { SpacerLG, SpacerSM } from '../../basic/Text';
import { resetRegistration } from '../RegistrationStages';
import { TermsAndConditions } from '../TermsAndConditions';
import { tr } from '../../../localization/localeTools';

// NOTE we want to prevent the buttons from flashing when the app starts
const StyledStart = styled.div<{ $ready: boolean }>`
  ${props =>
    !props.$ready &&
    `.session-button {
    transition: none;
  }`}
`;

export const Start = () => {
  const [ready, setReady] = useState(false);

  const dispatch = getAppDispatch();

  useMount(() => {
    dispatch(resetOnboardingState());
    void resetRegistration();

    // eslint-disable-next-line more/no-then
    void sleepFor(500).then(() => setReady(true));
  });

  return (
    <StyledStart $ready={ready}>
      <SessionButton
        ariaLabel={'Create account button'}
        onClick={() => {
          dispatch(setDirection('forward'));
          dispatch(setAccountCreationStep(AccountCreation.DisplayName));
          dispatch(setOnboardingStep(Onboarding.CreateAccount));
        }}
        text={tr('onboardingAccountCreate')}
        dataTestId="create-account-button"
      />
      <SpacerLG />
      <SessionButton
        ariaLabel={'Restore account button'}
        onClick={() => {
          dispatch(setDirection('forward'));
          dispatch(setOnboardingStep(Onboarding.RestoreAccount));
          dispatch(setAccountRestorationStep(AccountRestoration.RecoveryPassword));
        }}
        text={tr('onboardingAccountExists')}
        dataTestId="existing-account-button"
      />
      <SpacerSM />
      <SessionButton
        ariaLabel={'Restore backup button'}
        buttonType={SessionButtonType.Simple}
        onClick={() => {
          dispatch(setDirection('forward'));
          dispatch(setOnboardingStep(Onboarding.RestoreBackup));
        }}
        // Secondary text, as Export Logs on the mobile clients' start up error screens.
        style={{ color: 'var(--text-secondary-color)' }}
        // English only for now: goes through Crowdin before release.
        text="Restore Backup"
        dataTestId="restore-backup-button"
      />
      <SpacerSM />
      <TermsAndConditions />
    </StyledStart>
  );
};
