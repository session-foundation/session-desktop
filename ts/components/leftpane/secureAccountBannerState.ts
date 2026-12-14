import { DURATION } from '../../session/constants';

export type SecureAccountPage = 'recovery-password' | 'app-password';

/** The app password page can be snoozed once for this long, then dismissed for good. */
export const APP_PASSWORD_SNOOZE_MS = 30 * DURATION.DAYS;

export type SecureAccountInputs = {
  /**
   * A new account waits until it has sent a few messages, so the banner doesn't land on someone
   * still finding their way around. A restored account doesn't wait.
   */
  promptUnlocked: boolean;
  /** Viewed, hidden permanently, or entered to restore the account. */
  recoveryPasswordDone: boolean;
  hasAppPassword: boolean;
  appPasswordSnoozeCount: number;
  appPasswordSnoozedUntil: number;
  now: number;
};

export function isAppPasswordPagePending({
  hasAppPassword,
  appPasswordSnoozeCount,
  appPasswordSnoozedUntil,
  now,
}: SecureAccountInputs) {
  if (hasAppPassword || appPasswordSnoozeCount >= 2) {
    return false;
  }
  return !(appPasswordSnoozeCount === 1 && now < appPasswordSnoozedUntil);
}

/**
 * The pages of the Secure your account banner still to do, in order. Empty when there is nothing
 * left and the banner hides. A snoozed password page drops out, leaving the recovery password page
 * on its own if that isn't done.
 */
export function getSecureAccountPages(inputs: SecureAccountInputs): Array<SecureAccountPage> {
  const pages: Array<SecureAccountPage> = [];
  if (!inputs.promptUnlocked) {
    return pages;
  }
  if (!inputs.recoveryPasswordDone) {
    pages.push('recovery-password');
  }
  if (isAppPasswordPagePending(inputs)) {
    pages.push('app-password');
  }
  return pages;
}

/** What the banner's progress bar shows: the share of the two steps that are done. */
export function getSecureAccountProgress({
  recoveryPasswordDone,
  hasAppPassword,
}: Pick<SecureAccountInputs, 'recoveryPasswordDone' | 'hasAppPassword'>) {
  return (Number(recoveryPasswordDone) + Number(hasAppPassword)) / 2;
}

/** The snooze state after the user snoozes the password page once more. */
export function snoozeAppPasswordPage({
  appPasswordSnoozeCount,
  now,
}: Pick<SecureAccountInputs, 'appPasswordSnoozeCount' | 'now'>) {
  const count = appPasswordSnoozeCount + 1;
  return { appPasswordSnoozeCount: count, appPasswordSnoozedUntil: now + APP_PASSWORD_SNOOZE_MS };
}
