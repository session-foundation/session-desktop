import Sinon from 'sinon';
import { expect } from 'chai';

import { TestUtils } from '../test-utils';
import {
  automaticDonationCTA,
  handleTriggeredCTAs,
  markProStatusConfirmedThisRun,
  markProStatusSettledThisRun,
  resetAutomaticCTAsForTesting,
} from '../../components/dialog/SessionCTA';
import { CTAVariant } from '../../components/dialog/cta/types';
import { interfoldAnnouncementSchedule } from '../../components/dialog/cta/interfoldAnnouncement';
import { SettingsKey } from '../../data/settings-key';
import { APP_URL, DURATION } from '../../session/constants';
import { URLInteraction } from '../../util/urlHistory';

function dispatchedVariants(dispatch: Sinon.SinonSpy) {
  return dispatch.getCalls().map(call => call.args[0]?.payload?.variant);
}

/** Lets every pending promise callback run, so that a case can see what a waiting trigger has done. */
async function flushPromises() {
  await new Promise(resolve => {
    setImmediate(resolve);
  });
}

/** Lets the check that runs once no modal is open start and finish. */
async function afterModalsCloseCheck() {
  await new Promise(resolve => {
    setTimeout(resolve, 0);
  });
  await flushPromises();
}

describe('handleTriggeredCTAs', () => {
  let storedItems: Record<string, any>;
  let storageGet: Sinon.SinonStub;
  let storagePut: Sinon.SinonStub;
  let getDBCreationTimestampMs: Sinon.SinonStub;
  let dispatch: Sinon.SinonSpy;
  // The modal state the fake store reports. Dispatching a CTA opens it here, as the real reducer does.
  let modals: Record<string, any>;
  let storeListeners: Array<() => void>;
  // stubWindow does not restore, and later suites break on a leftover inboxStore without `dispatch`.
  let previousInboxStore: Window['inboxStore'];
  let previousFeatureFlags: Window['sessionBooleanFeatureFlags'];

  beforeEach(() => {
    previousInboxStore = window.inboxStore;
    previousFeatureFlags = window.sessionBooleanFeatureFlags;
    TestUtils.stubWindowLog();
    TestUtils.stubURLCanParse();
    TestUtils.stubWindow('sessionBooleanFeatureFlags', { proAvailable: true } as any);
    modals = { modalStack: [] };
    storeListeners = [];
    TestUtils.stubWindow('inboxStore', {
      getState: () => ({ modals }),
      subscribe: (listener: () => void) => {
        storeListeners.push(listener);
        return () => {
          storeListeners = storeListeners.filter(l => l !== listener);
        };
      },
    } as any);
    resetAutomaticCTAsForTesting();
    // Most cases are not about waiting for the Pro status, so it is settled unless a case says otherwise.
    markProStatusSettledThisRun();

    storedItems = {};
    storageGet = TestUtils.stubStorage('get').callsFake((key: string) => storedItems[key]);
    storagePut = TestUtils.stubStorage('put').resolves();
    getDBCreationTimestampMs = TestUtils.stubData('getDBCreationTimestampMs').resolves(
      Date.now() - 30 * DURATION.DAYS
    );
    dispatch = Sinon.spy((action: any) => {
      if (action?.payload?.variant) {
        setModal('sessionProInfoModal', action.payload);
      }
    });
    // The Interfold announcement has been shown already unless a case clears this, so that it stays out
    // of the way of the cases about the other CTAs.
    storedItems[SettingsKey.interfoldAnnouncementShown] = true;
  });

  /** Opens or closes a modal in the fake store, and notifies its subscribers as the real store does. */
  function setModal(modalId: string, value: any) {
    const stack: Array<string> = modals.modalStack.filter((id: string) => id !== modalId);
    if (value) {
      modals[modalId] = value;
      stack.push(modalId);
    } else {
      delete modals[modalId];
    }
    modals.modalStack = stack;
    storeListeners.slice().forEach(listener => listener());
  }

  afterEach(() => {
    Sinon.restore();
    TestUtils.stubWindow('inboxStore', previousInboxStore);
    TestUtils.stubWindow('sessionBooleanFeatureFlags', previousFeatureFlags);
  });

  // These run before the donate appeal cases that latch it, so that a case where the announcement
  // takes priority would fail if the appeal showed instead.
  describe('Interfold announcement', () => {
    // The clock is fixed a day before the cutoff, so these cases do not depend on when they run.
    const nowMs = interfoldAnnouncementSchedule.endsAtMs - DURATION.DAYS;
    let clock: Sinon.SinonFakeTimers;

    beforeEach(() => {
      clock = Sinon.useFakeTimers({ now: nowMs, toFake: ['Date'] });
      getDBCreationTimestampMs.resolves(nowMs - 30 * DURATION.DAYS);
      delete storedItems[SettingsKey.interfoldAnnouncementShown];
      storagePut.callsFake(async (key: string, value: any) => {
        storedItems[key] = value;
      });
    });

    afterEach(() => {
      clock.restore();
    });

    it('does nothing when not from app start', async () => {
      await handleTriggeredCTAs(dispatch, false);

      expect(dispatch.callCount).to.eq(0);
      expect(storagePut.callCount).to.eq(0);
    });

    it('does not show when the database is 7 days old or less', async () => {
      getDBCreationTimestampMs.resolves(nowMs - 7 * DURATION.DAYS);

      await handleTriggeredCTAs(dispatch, true);

      expect(dispatch.callCount).to.eq(0);
      expect(storagePut.callCount).to.eq(0);
    });

    it('does not show at or after the cutoff', async () => {
      clock.setSystemTime(interfoldAnnouncementSchedule.endsAtMs);

      await handleTriggeredCTAs(dispatch, true);

      expect(dispatch.callCount).to.eq(0);
      expect(storedItems[SettingsKey.interfoldAnnouncementShown]).to.eq(undefined);
    });

    it('shows once when the database is over 7 days old, and never again', async () => {
      await handleTriggeredCTAs(dispatch, true);

      expect(dispatchedVariants(dispatch)).to.deep.eq([CTAVariant.INTERFOLD_ANNOUNCEMENT]);
      expect(storedItems[SettingsKey.interfoldAnnouncementShown]).to.eq(true);

      await handleTriggeredCTAs(dispatch, true);

      expect(dispatch.callCount).to.eq(1);
    });

    it('takes priority over a donate appeal that is due', async () => {
      Sinon.replace(automaticDonationCTA, 'enabled', true);

      await handleTriggeredCTAs(dispatch, true);

      expect(dispatchedVariants(dispatch)).to.deep.eq([CTAVariant.INTERFOLD_ANNOUNCEMENT]);
      const keysRead = storageGet.getCalls().map(call => call.args[0]);
      expect(keysRead).to.not.include(SettingsKey.ctaInteractions);
    });

    it('waits behind a Pro expiry CTA', async () => {
      markProStatusConfirmedThisRun();
      storedItems[SettingsKey.proExpiredCTA] = true;

      await handleTriggeredCTAs(dispatch, true);

      expect(dispatchedVariants(dispatch)).to.deep.eq([CTAVariant.PRO_EXPIRED]);
      expect(storedItems[SettingsKey.interfoldAnnouncementShown]).to.eq(undefined);
    });
  });

  // At most one automatic prompt opens per app start, chosen in priority order, and the others wait for
  // a later occasion. These cases cover each pair that can meet at app start.
  describe('one automatic prompt per app start', () => {
    const nowMs = interfoldAnnouncementSchedule.endsAtMs - DURATION.DAYS;
    let clock: Sinon.SinonFakeTimers;

    beforeEach(() => {
      clock = Sinon.useFakeTimers({ now: nowMs, toFake: ['Date'] });
      getDBCreationTimestampMs.resolves(nowMs - 30 * DURATION.DAYS);
      delete storedItems[SettingsKey.interfoldAnnouncementShown];
      storagePut.callsFake(async (key: string, value: any) => {
        storedItems[key] = value;
      });
      // App start waits for the Pro status in these cases until the case settles it.
      resetAutomaticCTAsForTesting();
    });

    afterEach(() => {
      clock.restore();
    });

    /**
     * Does what the first status fetch of a run does once it has armed or cleared the expiry marks. A
     * failed fetch confirms nothing, so it only settles the status.
     */
    function firstStatusFetchFinishes({ succeeded }: { succeeded: boolean }) {
      if (succeeded) {
        markProStatusConfirmedThisRun();
        void handleTriggeredCTAs(dispatch, false);
      }
      markProStatusSettledThisRun();
    }

    function closeTheOpenCTA() {
      setModal('sessionProInfoModal', null);
    }

    it('holds the announcement back until the Pro status is settled', async () => {
      const appStart = handleTriggeredCTAs(dispatch, true);
      await flushPromises();

      expect(dispatch.callCount).to.eq(0);
      expect(getDBCreationTimestampMs.callCount).to.eq(0);

      firstStatusFetchFinishes({ succeeded: true });
      await appStart;

      expect(dispatchedVariants(dispatch)).to.deep.eq([CTAVariant.INTERFOLD_ANNOUNCEMENT]);
      expect(storedItems[SettingsKey.interfoldAnnouncementShown]).to.eq(true);
    });

    it('shows an expiry CTA armed by the status it waited for, and the announcement at the next start', async () => {
      const appStart = handleTriggeredCTAs(dispatch, true);
      await flushPromises();

      storedItems[SettingsKey.proExpiredCTA] = true;
      firstStatusFetchFinishes({ succeeded: true });
      await appStart;

      expect(dispatchedVariants(dispatch)).to.deep.eq([CTAVariant.PRO_EXPIRED]);
      expect(storedItems[SettingsKey.proExpiredCTA]).to.eq(false);
      expect(storedItems[SettingsKey.interfoldAnnouncementShown]).to.eq(undefined);

      closeTheOpenCTA();
      await handleTriggeredCTAs(dispatch, true);

      expect(dispatchedVariants(dispatch)).to.deep.eq([
        CTAVariant.PRO_EXPIRED,
        CTAVariant.INTERFOLD_ANNOUNCEMENT,
      ]);
      expect(storedItems[SettingsKey.interfoldAnnouncementShown]).to.eq(true);
    });

    it('opens nothing more at app start after an expiry CTA shown before it, even once that is closed', async () => {
      storedItems[SettingsKey.proExpiringSoonCTA] = true;
      firstStatusFetchFinishes({ succeeded: true });
      closeTheOpenCTA();

      await handleTriggeredCTAs(dispatch, true);

      expect(dispatchedVariants(dispatch)).to.deep.eq([CTAVariant.PRO_EXPIRING_SOON]);
      expect(storedItems[SettingsKey.interfoldAnnouncementShown]).to.eq(undefined);
    });

    it('shows the announcement when the status fetch fails, leaving an armed expiry CTA armed', async () => {
      storedItems[SettingsKey.proExpiredCTA] = true;

      const appStart = handleTriggeredCTAs(dispatch, true);
      await flushPromises();
      firstStatusFetchFinishes({ succeeded: false });
      await appStart;

      expect(dispatchedVariants(dispatch)).to.deep.eq([CTAVariant.INTERFOLD_ANNOUNCEMENT]);
      expect(storedItems[SettingsKey.proExpiredCTA]).to.eq(true);
    });

    it('holds the announcement back while an expiry CTA waits for the Pro settings screen', async () => {
      storedItems[SettingsKey.proExpiredCTA] = true;
      setModal('userSettingsModal', { userSettingsPage: 'pro' });
      firstStatusFetchFinishes({ succeeded: true });

      await handleTriggeredCTAs(dispatch, true);

      expect(dispatch.callCount).to.eq(0);
      expect(storedItems[SettingsKey.proExpiredCTA]).to.eq(true);
      expect(storedItems[SettingsKey.interfoldAnnouncementShown]).to.eq(undefined);
    });

    it('defers an expiry CTA that arrives while the announcement is open to a later trigger', async () => {
      // The startup gate decided not to fetch, so app start does not wait.
      markProStatusSettledThisRun();
      await handleTriggeredCTAs(dispatch, true);
      expect(dispatchedVariants(dispatch)).to.deep.eq([CTAVariant.INTERFOLD_ANNOUNCEMENT]);

      // A status fetch later in the run arms and confirms the Expired CTA.
      storedItems[SettingsKey.proExpiredCTA] = true;
      markProStatusConfirmedThisRun();
      await handleTriggeredCTAs(dispatch, false);

      expect(dispatchedVariants(dispatch)).to.deep.eq([CTAVariant.INTERFOLD_ANNOUNCEMENT]);
      expect(storedItems[SettingsKey.proExpiredCTA]).to.eq(true);

      // The next trigger after the announcement is closed, such as opening a conversation, shows it.
      closeTheOpenCTA();
      await handleTriggeredCTAs(dispatch, false);

      expect(dispatchedVariants(dispatch)).to.deep.eq([
        CTAVariant.INTERFOLD_ANNOUNCEMENT,
        CTAVariant.PRO_EXPIRED,
      ]);
      expect(storedItems[SettingsKey.proExpiredCTA]).to.eq(false);
    });

    it('does not replace a CTA the user opened with an expiry CTA', async () => {
      setModal('sessionProInfoModal', { variant: CTAVariant.PRO_GENERIC });
      storedItems[SettingsKey.proExpiringSoonCTA] = true;
      markProStatusConfirmedThisRun();

      await handleTriggeredCTAs(dispatch, false);

      expect(dispatch.callCount).to.eq(0);
      expect(storedItems[SettingsKey.proExpiringSoonCTA]).to.eq(true);
    });

    it('holds the donate appeal back behind an expiry CTA armed by the status it waited for', async () => {
      Sinon.replace(automaticDonationCTA, 'enabled', true);
      storedItems[SettingsKey.interfoldAnnouncementShown] = true;

      const appStart = handleTriggeredCTAs(dispatch, true);
      await flushPromises();
      storedItems[SettingsKey.proExpiringSoonCTA] = true;
      firstStatusFetchFinishes({ succeeded: true });
      await appStart;

      expect(dispatchedVariants(dispatch)).to.deep.eq([CTAVariant.PRO_EXPIRING_SOON]);
      expect(getDBCreationTimestampMs.callCount).to.eq(0);
    });

    it('does not record the announcement when another CTA is already open', async () => {
      markProStatusSettledThisRun();
      setModal('sessionProInfoModal', { variant: CTAVariant.PRO_GENERIC });

      await handleTriggeredCTAs(dispatch, true);

      expect(dispatch.callCount).to.eq(0);
      expect(storedItems[SettingsKey.interfoldAnnouncementShown]).to.eq(undefined);
    });

    // A Pro expiry CTA never opens while a modal is open. One held that way is checked again once no
    // modal is open, so that it does not wait for a later trigger that may never come.
    describe('a modal closing', () => {
      /** Shows the announcement at app start, then confirms an Expired CTA, which it holds. */
      async function holdExpiredBehindTheAnnouncement() {
        markProStatusSettledThisRun();
        await handleTriggeredCTAs(dispatch, true);
        storedItems[SettingsKey.proExpiredCTA] = true;
        markProStatusConfirmedThisRun();
        await handleTriggeredCTAs(dispatch, false);
        expect(dispatchedVariants(dispatch)).to.deep.eq([CTAVariant.INTERFOLD_ANNOUNCEMENT]);
      }

      it('shows an expiry CTA held behind the announcement once the announcement closes', async () => {
        await holdExpiredBehindTheAnnouncement();

        closeTheOpenCTA();
        await afterModalsCloseCheck();

        expect(dispatchedVariants(dispatch)).to.deep.eq([
          CTAVariant.INTERFOLD_ANNOUNCEMENT,
          CTAVariant.PRO_EXPIRED,
        ]);
        expect(storedItems[SettingsKey.proExpiredCTA]).to.eq(false);
        expect(storeListeners).to.have.length(0);
      });

      it('waits for the link warning that Read more opens, and shows once it closes', async () => {
        await holdExpiredBehindTheAnnouncement();

        // Read more opens the link warning and then closes the announcement, in one click.
        setModal('openUrlModal', { urlToOpen: APP_URL.INTERFOLD_ANNOUNCEMENT });
        closeTheOpenCTA();
        await afterModalsCloseCheck();

        expect(dispatchedVariants(dispatch)).to.deep.eq([CTAVariant.INTERFOLD_ANNOUNCEMENT]);
        expect(storedItems[SettingsKey.proExpiredCTA]).to.eq(true);

        setModal('openUrlModal', null);
        await afterModalsCloseCheck();

        expect(dispatchedVariants(dispatch)).to.deep.eq([
          CTAVariant.INTERFOLD_ANNOUNCEMENT,
          CTAVariant.PRO_EXPIRED,
        ]);
        expect(storedItems[SettingsKey.proExpiredCTA]).to.eq(false);
      });

      it('waits for a Pro settings screen that the closing CTA opens, and shows once it closes', async () => {
        await holdExpiredBehindTheAnnouncement();

        // A Pro CTA's action button closes the CTA and then opens the Pro settings screen, in one click.
        closeTheOpenCTA();
        setModal('userSettingsModal', { userSettingsPage: 'pro' });
        await afterModalsCloseCheck();

        expect(dispatchedVariants(dispatch)).to.deep.eq([CTAVariant.INTERFOLD_ANNOUNCEMENT]);
        expect(storedItems[SettingsKey.proExpiredCTA]).to.eq(true);

        setModal('userSettingsModal', null);
        await afterModalsCloseCheck();

        expect(dispatchedVariants(dispatch)).to.deep.eq([
          CTAVariant.INTERFOLD_ANNOUNCEMENT,
          CTAVariant.PRO_EXPIRED,
        ]);
      });

      it('does not open over a CTA that opened in the same event', async () => {
        await holdExpiredBehindTheAnnouncement();

        closeTheOpenCTA();
        setModal('sessionProInfoModal', { variant: CTAVariant.PRO_PINNED_CONVERSATION_LIMIT });
        await afterModalsCloseCheck();

        expect(dispatchedVariants(dispatch)).to.deep.eq([CTAVariant.INTERFOLD_ANNOUNCEMENT]);
        expect(storedItems[SettingsKey.proExpiredCTA]).to.eq(true);
      });

      it('shows an expiry CTA held at app start behind a CTA the user opened once that closes', async () => {
        setModal('sessionProInfoModal', { variant: CTAVariant.PRO_GENERIC });
        const appStart = handleTriggeredCTAs(dispatch, true);
        await flushPromises();
        storedItems[SettingsKey.proExpiringSoonCTA] = true;
        firstStatusFetchFinishes({ succeeded: true });
        await appStart;
        expect(dispatch.callCount).to.eq(0);

        closeTheOpenCTA();
        await afterModalsCloseCheck();

        expect(dispatchedVariants(dispatch)).to.deep.eq([CTAVariant.PRO_EXPIRING_SOON]);
        expect(storedItems[SettingsKey.interfoldAnnouncementShown]).to.eq(undefined);
      });

      it('holds an expiry CTA confirmed while a dialog is open until the dialog closes', async () => {
        markProStatusSettledThisRun();
        setModal('confirmModal', { title: 'any dialog' });
        storedItems[SettingsKey.proExpiredCTA] = true;
        markProStatusConfirmedThisRun();

        await handleTriggeredCTAs(dispatch, false);

        expect(dispatch.callCount).to.eq(0);

        setModal('confirmModal', null);
        await afterModalsCloseCheck();

        expect(dispatchedVariants(dispatch)).to.deep.eq([CTAVariant.PRO_EXPIRED]);
      });

      it('does not watch the modals while no confirmed expiry CTA is held', async () => {
        markProStatusSettledThisRun();
        setModal('confirmModal', { title: 'any dialog' });

        await handleTriggeredCTAs(dispatch, false);
        expect(storeListeners).to.have.length(0);

        // An armed mark whose status is not confirmed in this run cannot show, so nothing waits for it.
        storedItems[SettingsKey.proExpiredCTA] = true;
        await handleTriggeredCTAs(dispatch, false);
        expect(storeListeners).to.have.length(0);
        expect(dispatch.callCount).to.eq(0);
      });
    });

    describe('Pro off', () => {
      beforeEach(() => {
        TestUtils.stubWindow('sessionBooleanFeatureFlags', { proAvailable: false } as any);
      });

      it('shows the announcement without waiting for a Pro status', async () => {
        await handleTriggeredCTAs(dispatch, true);

        expect(dispatchedVariants(dispatch)).to.deep.eq([CTAVariant.INTERFOLD_ANNOUNCEMENT]);
        expect(storedItems[SettingsKey.interfoldAnnouncementShown]).to.eq(true);
      });

      it('shows no expiry CTA and does not watch the modals', async () => {
        setModal('confirmModal', { title: 'any dialog' });
        storedItems[SettingsKey.proExpiredCTA] = true;
        markProStatusConfirmedThisRun();

        await handleTriggeredCTAs(dispatch, false);
        setModal('confirmModal', null);
        await afterModalsCloseCheck();

        expect(dispatch.callCount).to.eq(0);
        expect(storeListeners).to.have.length(0);
      });

      it('shows the announcement over an expiry CTA left armed, which cannot show', async () => {
        storedItems[SettingsKey.proExpiredCTA] = true;
        markProStatusConfirmedThisRun();

        await handleTriggeredCTAs(dispatch, true);

        expect(dispatchedVariants(dispatch)).to.deep.eq([CTAVariant.INTERFOLD_ANNOUNCEMENT]);
        expect(storedItems[SettingsKey.proExpiredCTA]).to.eq(true);
      });
    });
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
        setModal('userSettingsModal', { userSettingsPage: 'pro' });

        await handleTriggeredCTAs(dispatch, false);

        expect(dispatch.callCount).to.eq(0);
        expect(storagePut.callCount).to.eq(0);
      });
    });
  });
});
