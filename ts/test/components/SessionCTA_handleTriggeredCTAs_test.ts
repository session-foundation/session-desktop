import Sinon from 'sinon';
import { expect } from 'chai';

import { TestUtils } from '../test-utils';
import {
  automaticDonationCTA,
  handleTriggeredCTAs,
  markProStatusConfirmedThisRun,
} from '../../components/dialog/SessionCTA';
import { CTAVariant } from '../../components/dialog/cta/types';
import { SettingsKey } from '../../data/settings-key';
import { APP_URL, DURATION } from '../../session/constants';
import { URLInteraction } from '../../util/urlHistory';

function dispatchedVariants(dispatch: Sinon.SinonSpy) {
  return dispatch.getCalls().map(call => call.args[0]?.payload?.variant);
}

describe('handleTriggeredCTAs', () => {
  let storedItems: Record<string, any>;
  let storageGet: Sinon.SinonStub;
  let storagePut: Sinon.SinonStub;
  let getDBCreationTimestampMs: Sinon.SinonStub;
  let dispatch: Sinon.SinonSpy;
  // stubWindow does not restore, and later suites break on a leftover inboxStore without `dispatch`.
  let previousInboxStore: Window['inboxStore'];
  let previousFeatureFlags: Window['sessionBooleanFeatureFlags'];

  beforeEach(() => {
    previousInboxStore = window.inboxStore;
    previousFeatureFlags = window.sessionBooleanFeatureFlags;
    TestUtils.stubWindowLog();
    TestUtils.stubURLCanParse();
    TestUtils.stubWindow('sessionBooleanFeatureFlags', { proAvailable: true } as any);
    TestUtils.stubWindow('inboxStore', { getState: () => ({ modals: {} }) } as any);

    storedItems = {};
    storageGet = TestUtils.stubStorage('get').callsFake((key: string) => storedItems[key]);
    storagePut = TestUtils.stubStorage('put').resolves();
    getDBCreationTimestampMs = TestUtils.stubData('getDBCreationTimestampMs').resolves(
      Date.now() - 30 * DURATION.DAYS
    );
    dispatch = Sinon.spy();
  });

  afterEach(() => {
    Sinon.restore();
    TestUtils.stubWindow('inboxStore', previousInboxStore);
    TestUtils.stubWindow('sessionBooleanFeatureFlags', previousFeatureFlags);
  });

  describe('donate appeal, switch off', () => {
    it('is off by default', () => {
      expect(automaticDonationCTA.enabled).to.eq(false);
    });

    it('does not show at app start, and reads or writes nothing it uses', async () => {
      await handleTriggeredCTAs(dispatch, true);

      expect(dispatch.callCount).to.eq(0);
      expect(storagePut.callCount).to.eq(0);
      expect(getDBCreationTimestampMs.callCount).to.eq(0);
      const keysRead = storageGet.getCalls().map(call => call.args[0]);
      expect(keysRead).to.not.include(SettingsKey.ctaInteractions);
      expect(keysRead).to.not.include(SettingsKey.urlInteractions);
    });

    it('does not show or touch the history of an appeal already shown fewer than 4 times', async () => {
      storedItems[SettingsKey.ctaInteractions] = [
        { variant: CTAVariant.DONATE_APPEAL, lastUpdated: Date.now() - DURATION.DAYS, open: 2 },
      ];

      await handleTriggeredCTAs(dispatch, true);

      expect(dispatch.callCount).to.eq(0);
      expect(storagePut.callCount).to.eq(0);
      expect(getDBCreationTimestampMs.callCount).to.eq(0);
      const keysRead = storageGet.getCalls().map(call => call.args[0]);
      expect(keysRead).to.not.include(SettingsKey.ctaInteractions);
    });
  });

  // A successful show latches for the rest of the process, so the one case that expects the appeal
  // must run after every case that expects it not to.
  describe('donate appeal, switch on', () => {
    beforeEach(() => {
      Sinon.replace(automaticDonationCTA, 'enabled', true);
    });

    it('does not show when not from app start', async () => {
      await handleTriggeredCTAs(dispatch, false);

      expect(dispatch.callCount).to.eq(0);
      expect(getDBCreationTimestampMs.callCount).to.eq(0);
    });

    it('does not show when the database is less than 7 days old', async () => {
      getDBCreationTimestampMs.resolves(Date.now() - 6 * DURATION.DAYS);

      await handleTriggeredCTAs(dispatch, true);

      expect(dispatch.callCount).to.eq(0);
    });

    it('does not show once it has been opened 4 times', async () => {
      storedItems[SettingsKey.ctaInteractions] = [
        { variant: CTAVariant.DONATE_APPEAL, lastUpdated: Date.now(), open: 4 },
      ];

      await handleTriggeredCTAs(dispatch, true);

      expect(dispatch.callCount).to.eq(0);
    });

    it('does not show once shown and the donate url was opened', async () => {
      storedItems[SettingsKey.ctaInteractions] = [
        { variant: CTAVariant.DONATE_APPEAL, lastUpdated: Date.now(), open: 1 },
      ];
      storedItems[SettingsKey.urlInteractions] = [
        { url: APP_URL.DONATE, lastUpdated: Date.now(), interactions: [URLInteraction.OPEN] },
      ];

      await handleTriggeredCTAs(dispatch, true);

      expect(dispatch.callCount).to.eq(0);
    });

    it('shows at app start when the database is over 7 days old, then not again this run', async () => {
      await handleTriggeredCTAs(dispatch, true);
      expect(dispatchedVariants(dispatch)).to.deep.eq([CTAVariant.DONATE_APPEAL]);

      await handleTriggeredCTAs(dispatch, true);
      expect(dispatch.callCount).to.eq(1);
    });
  });

  [false, true].forEach(enabled => {
    describe(`pro expiry CTAs, donate switch ${enabled ? 'on' : 'off'}`, () => {
      beforeEach(() => {
        Sinon.replace(automaticDonationCTA, 'enabled', enabled);
        markProStatusConfirmedThisRun();
      });

      it('shows expiring soon and clears its mark', async () => {
        storedItems[SettingsKey.proExpiringSoonCTA] = true;

        await handleTriggeredCTAs(dispatch, false);

        expect(dispatchedVariants(dispatch)).to.deep.eq([CTAVariant.PRO_EXPIRING_SOON]);
        expect(storagePut.calledOnceWithExactly(SettingsKey.proExpiringSoonCTA, false)).to.eq(true);
      });

      it('shows expired and clears its mark', async () => {
        storedItems[SettingsKey.proExpiredCTA] = true;

        await handleTriggeredCTAs(dispatch, false);

        expect(dispatchedVariants(dispatch)).to.deep.eq([CTAVariant.PRO_EXPIRED]);
        expect(storagePut.calledOnceWithExactly(SettingsKey.proExpiredCTA, false)).to.eq(true);
      });

      it('waits while a Pro settings screen is open', async () => {
        storedItems[SettingsKey.proExpiredCTA] = true;
        TestUtils.stubWindow('inboxStore', {
          getState: () => ({ modals: { userSettingsModal: { userSettingsPage: 'pro' } } }),
        } as any);

        await handleTriggeredCTAs(dispatch, false);

        expect(dispatch.callCount).to.eq(0);
        expect(storagePut.callCount).to.eq(0);
      });
    });
  });
});
