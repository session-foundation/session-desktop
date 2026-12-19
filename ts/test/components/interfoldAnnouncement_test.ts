import { expect } from 'chai';

import {
  interfoldAnnouncementSchedule,
  isInterfoldAnnouncementDue,
} from '../../components/dialog/cta/interfoldAnnouncement';
import { DURATION } from '../../session/constants';

describe('isInterfoldAnnouncementDue', () => {
  const { endsAtMs } = interfoldAnnouncementSchedule;
  const beforeCutoffMs = endsAtMs - DURATION.DAYS;

  function dueWith({
    nowMs = beforeCutoffMs,
    installedDaysAgo,
    shown = false,
  }: {
    nowMs?: number;
    installedDaysAgo: number | null;
    shown?: boolean;
  }) {
    return isInterfoldAnnouncementDue({
      nowMs,
      installedAtMs: installedDaysAgo === null ? null : nowMs - installedDaysAgo * DURATION.DAYS,
      shown,
    });
  }

  it('ends at 2027-01-16 00:00:00 UTC', () => {
    expect(endsAtMs).to.eq(1800057600 * 1000);
  });

  it('is not due when the app was installed 7 days ago or less', () => {
    expect(dueWith({ installedDaysAgo: 0 })).to.eq(false);
    expect(dueWith({ installedDaysAgo: 6 })).to.eq(false);
    expect(dueWith({ installedDaysAgo: 7 })).to.eq(false);
  });

  it('is due when the app was installed more than 7 days ago', () => {
    expect(dueWith({ installedDaysAgo: 7.01 })).to.eq(true);
    expect(dueWith({ installedDaysAgo: 365 })).to.eq(true);
  });

  it('is not due when the install date is unknown', () => {
    expect(dueWith({ installedDaysAgo: null })).to.eq(false);
  });

  it('is never due again once shown', () => {
    expect(dueWith({ installedDaysAgo: 30, shown: true })).to.eq(false);
  });

  it('is due just before the cutoff, and never at or after it', () => {
    expect(dueWith({ nowMs: endsAtMs - 1, installedDaysAgo: 30 })).to.eq(true);
    expect(dueWith({ nowMs: endsAtMs, installedDaysAgo: 30 })).to.eq(false);
    expect(dueWith({ nowMs: endsAtMs + 1, installedDaysAgo: 30 })).to.eq(false);
    expect(dueWith({ nowMs: endsAtMs + 90 * DURATION.DAYS, installedDaysAgo: 365 })).to.eq(false);
  });
});
