import { expect } from 'chai';

import {
  APP_PASSWORD_SNOOZE_MS,
  getSecureAccountPages,
  getSecureAccountProgress,
  snoozeAppPasswordPage,
  type SecureAccountInputs,
} from '../../../../components/leftpane/secureAccountBannerState';

const NOW = 1_800_000_000_000;

function inputs(overrides: Partial<SecureAccountInputs> = {}): SecureAccountInputs {
  return {
    promptUnlocked: true,
    recoveryPasswordDone: false,
    hasAppPassword: false,
    appPasswordSnoozeCount: 0,
    appPasswordSnoozedUntil: 0,
    now: NOW,
    ...overrides,
  };
}

describe('secure account banner', () => {
  it('waits, for a new account, until it has sent enough messages', () => {
    expect(getSecureAccountPages(inputs({ promptUnlocked: false }))).to.deep.eq([]);
  });

  it('shows both pages, recovery password first, when nothing is done', () => {
    expect(getSecureAccountPages(inputs())).to.deep.eq(['recovery-password', 'app-password']);
  });

  it('shows only the password page once the recovery password is done (or the account restored)', () => {
    expect(getSecureAccountPages(inputs({ recoveryPasswordDone: true }))).to.deep.eq([
      'app-password',
    ]);
  });

  it('shows only the recovery password page once a password is set', () => {
    expect(getSecureAccountPages(inputs({ hasAppPassword: true }))).to.deep.eq([
      'recovery-password',
    ]);
  });

  it('hides when both are done', () => {
    expect(
      getSecureAccountPages(inputs({ recoveryPasswordDone: true, hasAppPassword: true }))
    ).to.deep.eq([]);
  });

  describe('snoozing the password page', () => {
    it('drops it for 30 days, falling back to the recovery password page', () => {
      const snoozed = snoozeAppPasswordPage(inputs());
      expect(snoozed).to.deep.eq({
        appPasswordSnoozeCount: 1,
        appPasswordSnoozedUntil: NOW + APP_PASSWORD_SNOOZE_MS,
      });

      expect(getSecureAccountPages(inputs(snoozed))).to.deep.eq(['recovery-password']);
      expect(getSecureAccountPages(inputs({ ...snoozed, recoveryPasswordDone: true }))).to.deep.eq(
        []
      );
    });

    it('brings it back once after the 30 days', () => {
      const snoozed = snoozeAppPasswordPage(inputs());
      const later = { ...snoozed, now: snoozed.appPasswordSnoozedUntil + 1 };

      expect(getSecureAccountPages(inputs({ ...later, recoveryPasswordDone: true }))).to.deep.eq([
        'app-password',
      ]);
    });

    it('drops it for good the second time', () => {
      const first = snoozeAppPasswordPage(inputs());
      const second = snoozeAppPasswordPage(
        inputs({ ...first, now: first.appPasswordSnoozedUntil + 1 })
      );
      const muchLater = { ...second, now: second.appPasswordSnoozedUntil * 2 };

      expect(second.appPasswordSnoozeCount).to.eq(2);
      expect(
        getSecureAccountPages(inputs({ ...muchLater, recoveryPasswordDone: true }))
      ).to.deep.eq([]);
    });
  });

  it('fills the progress bar by steps done', () => {
    expect(getSecureAccountProgress(inputs())).to.eq(0);
    expect(getSecureAccountProgress(inputs({ recoveryPasswordDone: true }))).to.eq(0.5);
    expect(
      getSecureAccountProgress(inputs({ recoveryPasswordDone: true, hasAppPassword: true }))
    ).to.eq(1);
  });
});
