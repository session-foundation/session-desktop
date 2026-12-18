import Sinon from 'sinon';
import { expect } from 'chai';

import {
  interfoldAnnouncementSchedule,
  isInterfoldAnnouncementDue,
  showInterfoldAnnouncementIfDue,
} from '../../components/dialog/cta/interfoldAnnouncement';
import { SettingsKey } from '../../data/settings-key';
import { DURATION } from '../../session/constants';
import { TestUtils } from '../test-utils';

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

describe('showInterfoldAnnouncementIfDue', () => {
  const nowMs = interfoldAnnouncementSchedule.endsAtMs - DURATION.DAYS;
  let storedItems: Record<string, any>;
  let clock: Sinon.SinonFakeTimers;
  let show: Sinon.SinonSpy;
  // The order in which the announcement was recorded and shown.
  let events: Array<string>;

  beforeEach(() => {
    clock = Sinon.useFakeTimers({ now: nowMs, toFake: ['Date'] });
    storedItems = {};
    events = [];
    TestUtils.stubStorage('get').callsFake((key: string) => storedItems[key]);
    TestUtils.stubStorage('put').callsFake(async (key: string, value: any) => {
      storedItems[key] = value;
      events.push(`put ${key}`);
    });
    TestUtils.stubData('getDBCreationTimestampMs').resolves(nowMs - 30 * DURATION.DAYS);
    show = Sinon.spy(() => {
      events.push('show');
    });
  });

  afterEach(() => {
    clock.restore();
    Sinon.restore();
  });

  it('records the announcement and then shows it when the reservation succeeds', async () => {
    const shown = await showInterfoldAnnouncementIfDue({ reserve: () => true, show });

    expect(shown).to.eq(true);
    expect(events).to.deep.eq([`put ${SettingsKey.interfoldAnnouncementShown}`, 'show']);
  });

  it('neither records nor shows the announcement when the reservation is refused', async () => {
    const shown = await showInterfoldAnnouncementIfDue({ reserve: () => false, show });

    expect(shown).to.eq(false);
    expect(events).to.deep.eq([]);
    expect(storedItems[SettingsKey.interfoldAnnouncementShown]).to.eq(undefined);
  });

  it('does not ask for a reservation when the announcement is not due', async () => {
    storedItems[SettingsKey.interfoldAnnouncementShown] = true;
    const reserve = Sinon.spy(() => true);

    const shown = await showInterfoldAnnouncementIfDue({ reserve, show });

    expect(shown).to.eq(false);
    expect(reserve.callCount).to.eq(0);
    expect(show.callCount).to.eq(0);
  });
});
