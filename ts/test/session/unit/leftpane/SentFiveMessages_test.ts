import { expect } from 'chai';
import Sinon from 'sinon';

import { SettingsKey } from '../../../../data/settings-key';
import { refreshSentFiveMessages } from '../../../../util/sentFiveMessages';
import { TestUtils } from '../../../test-utils';

describe('sent five messages', () => {
  let stored: Record<string, unknown>;
  let inDatabase: number;
  let setSettingValue: Sinon.SinonStub;
  let countQuery: (upTo: number) => Promise<number>;

  beforeEach(() => {
    stored = {};
    inDatabase = 0;
    countQuery = async upTo => Math.min(inDatabase, upTo);
    TestUtils.stubWindowLog();
    setSettingValue = Sinon.stub().callsFake(async (key: string, value: unknown) => {
      stored[key] = value;
    });
    TestUtils.stubWindow('setSettingValue', setSettingValue as any);
    TestUtils.stubStorage('get').callsFake((key: string) => stored[key] as any);
    TestUtils.stubStorage('getBoolOr').callsFake(
      (key: string, fallback: boolean) => (stored[key] as boolean | undefined) ?? fallback
    );
    TestUtils.stubStorage('put').callsFake(async (key: string, value: any) => {
      stored[key] = value;
    });
    TestUtils.stubData('getOutgoingMessageCountOutsideCommunities').callsFake(
      async (upTo: number) => countQuery(upTo)
    );
  });

  afterEach(() => {
    Sinon.restore();
  });

  it('is reached by 5 messages in the database, as for an account that sent them before updating', async () => {
    inDatabase = 5;
    await refreshSentFiveMessages();
    expect(stored[SettingsKey.sentFiveMessages]).to.eq(true);
  });

  it('is reached by 5 sends even when none of them are left in the database', async () => {
    for (let i = 0; i < 4; i++) {
      // eslint-disable-next-line no-await-in-loop
      await refreshSentFiveMessages({ justSent: true });
    }
    expect(stored[SettingsKey.sentFiveMessages]).to.eq(undefined);
    await refreshSentFiveMessages({ justSent: true });
    expect(stored[SettingsKey.sentFiveMessages]).to.eq(true);
    expect(stored[SettingsKey.sentMessagesCounted]).to.eq(5);
  });

  it('counts sends that happen at the same time', async () => {
    await Promise.all([1, 2, 3, 4, 5].map(() => refreshSentFiveMessages({ justSent: true })));
    expect(stored[SettingsKey.sentMessagesCounted]).to.eq(5);
    expect(stored[SettingsKey.sentFiveMessages]).to.eq(true);
  });

  it('sees the fifth send when it lands while an earlier check is still counting', async () => {
    let releaseQuery: () => void = () => {};
    const slowQuery = new Promise<void>(resolve => {
      releaseQuery = resolve;
    });
    stored[SettingsKey.sentMessagesCounted] = 3;
    countQuery = async () => {
      await slowQuery;
      return 0;
    };

    const fourth = refreshSentFiveMessages({ justSent: true });
    // The fourth send's check is now waiting on the database count.
    await new Promise(resolve => {
      setImmediate(resolve);
    });
    const fifth = refreshSentFiveMessages({ justSent: true });
    releaseQuery();
    await Promise.all([fourth, fifth]);

    expect(stored[SettingsKey.sentMessagesCounted]).to.eq(5);
    expect(stored[SettingsKey.sentFiveMessages]).to.eq(true);
  });

  it('does not add the two counts together', async () => {
    inDatabase = 3;
    await refreshSentFiveMessages({ justSent: true });
    await refreshSentFiveMessages({ justSent: true });
    expect(stored[SettingsKey.sentFiveMessages]).to.eq(undefined);
  });

  it('does not count a send without a body or attachment, and stops counting once reached', async () => {
    await refreshSentFiveMessages({ justSent: false });
    expect(stored[SettingsKey.sentMessagesCounted]).to.eq(undefined);

    stored[SettingsKey.sentFiveMessages] = true;
    await refreshSentFiveMessages({ justSent: true });
    expect(stored[SettingsKey.sentMessagesCounted]).to.eq(undefined);
  });
});
