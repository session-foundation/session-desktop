import Sinon from 'sinon';
import { expect } from 'chai';

import { TestUtils } from '../../../test-utils';
import ProBackendAPI from '../../../../session/apis/pro_backend_api/ProBackendAPI';
import type { ProStatusResultType } from '../../../../session/apis/pro_backend_api/schemas';
import { ProStatus } from '../../../../session/apis/pro_backend_api/types';
import { showProExpiryCTAsDueNow } from '../../../../state/ducks/proBackendData';
import {
  markProStatusConfirmedThisRun,
  markProStatusSettledThisRun,
  resetAutomaticCTAsForTesting,
} from '../../../../components/dialog/SessionCTA';
import { CTAVariant } from '../../../../components/dialog/cta/types';
import { NetworkTime } from '../../../../util/NetworkTime';
import { DURATION } from '../../../../session/constants';
import { SettingsKey } from '../../../../data/settings-key';

const startMs = 1_800_000_000_000;
const expiryMs = startMs + 8 * DURATION.DAYS;
const insideExpiringWindowMs = expiryMs - 6 * DURATION.DAYS;

const confirmedResponse: ProStatusResultType = {
  status: 'ok',
  errorCode: null,
  error: null,
  userStatus: ProStatus.Active,
  autoRenewing: false,
  expiryMs,
  gracePeriodDurationMs: 0,
  latestPayment: null,
} as unknown as ProStatusResultType;

describe('showProExpiryCTAsDueNow', () => {
  let now: number;
  let storedItems: Record<string, any>;
  let storagePut: Sinon.SinonStub;
  let getProStatus: Sinon.SinonStub;
  let dispatch: Sinon.SinonSpy;
  let details: { isFetching: boolean; data: ProStatusResultType | null };
  // stubWindow does not restore, and later suites break on a leftover inboxStore without `dispatch`.
  let previousInboxStore: Window['inboxStore'];
  let previousFeatureFlags: Window['sessionBooleanFeatureFlags'];

  beforeEach(() => {
    previousInboxStore = window.inboxStore;
    previousFeatureFlags = window.sessionBooleanFeatureFlags;
    TestUtils.stubWindowLog();
    TestUtils.stubWindow('sessionBooleanFeatureFlags', { proAvailable: true } as any);
    now = startMs;
    Sinon.stub(NetworkTime, 'now').callsFake(() => now);
    details = { isFetching: false, data: confirmedResponse };
    TestUtils.stubWindow('inboxStore', {
      getState: () => ({ proBackendData: { details }, modals: { modalStack: [] } }),
    } as any);
    storedItems = {};
    TestUtils.stubStorage('get').callsFake((key: string) => storedItems[key]);
    storagePut = TestUtils.stubStorage('put').callsFake(async (key: string, value: any) => {
      storedItems[key] = value;
    });
    TestUtils.stubStorage('remove').callsFake(async (key: string) => {
      delete storedItems[key];
    });
    getProStatus = Sinon.stub(ProBackendAPI, 'getProStatus');
    dispatch = Sinon.spy();
    resetAutomaticCTAsForTesting();
    markProStatusSettledThisRun();
  });

  afterEach(() => {
    Sinon.restore();
    resetAutomaticCTAsForTesting();
    TestUtils.stubWindow('inboxStore', previousInboxStore);
    TestUtils.stubWindow('sessionBooleanFeatureFlags', previousFeatureFlags);
  });

  function shownVariants() {
    return dispatch.getCalls().map(call => call.args[0]?.payload?.variant);
  }

  function armedExpiringSoon() {
    return storagePut
      .getCalls()
      .some(call => call.args[0] === SettingsKey.proExpiringSoonCTA && call.args[1] === true);
  }

  it('shows Expiring Soon once the window opens, without a fetch', async () => {
    markProStatusConfirmedThisRun();

    await showProExpiryCTAsDueNow(dispatch);
    expect(shownVariants()).to.deep.eq([]);

    now = insideExpiringWindowMs;
    await showProExpiryCTAsDueNow(dispatch);

    expect(shownVariants()).to.deep.eq([CTAVariant.PRO_EXPIRING_SOON]);
    expect(storedItems[SettingsKey.proExpiringSoonCTA]).to.eq(false);
    expect(getProStatus.callCount).to.eq(0);
  });

  it('does nothing without a status confirmed in this run', async () => {
    now = insideExpiringWindowMs;

    await showProExpiryCTAsDueNow(dispatch);

    expect(shownVariants()).to.deep.eq([]);
    expect(armedExpiringSoon()).to.eq(false);
  });

  it('does not show Expiring Soon again once shown in this cycle', async () => {
    markProStatusConfirmedThisRun();
    storedItems[SettingsKey.proExpiringSoonCTA] = false;
    now = insideExpiringWindowMs;

    await showProExpiryCTAsDueNow(dispatch);
    now += DURATION.DAYS;
    await showProExpiryCTAsDueNow(dispatch);

    expect(shownVariants()).to.deep.eq([]);
    expect(armedExpiringSoon()).to.eq(false);
    expect(storedItems[SettingsKey.proExpiringSoonCTA]).to.eq(false);
  });

  it('shows Expiring Soon only once across repeated checks', async () => {
    markProStatusConfirmedThisRun();
    now = insideExpiringWindowMs;

    await showProExpiryCTAsDueNow(dispatch);
    now += DURATION.HOURS;
    await showProExpiryCTAsDueNow(dispatch);

    expect(shownVariants()).to.deep.eq([CTAVariant.PRO_EXPIRING_SOON]);
    expect(storagePut.getCalls().filter(call => call.args[1] === true).length).to.eq(1);
  });

  it('leaves the decision to a status fetch that is in flight', async () => {
    markProStatusConfirmedThisRun();
    details = { isFetching: true, data: confirmedResponse };
    now = insideExpiringWindowMs;

    await showProExpiryCTAsDueNow(dispatch);

    expect(shownVariants()).to.deep.eq([]);
    expect(armedExpiringSoon()).to.eq(false);
  });
});
