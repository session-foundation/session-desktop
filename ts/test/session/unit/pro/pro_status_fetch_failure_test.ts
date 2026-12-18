import Sinon from 'sinon';
import { expect } from 'chai';
import { configureStore } from '@reduxjs/toolkit';

import { TestUtils } from '../../../test-utils';
import ProBackendAPI from '../../../../session/apis/pro_backend_api/ProBackendAPI';
import type { ProStatusResultType } from '../../../../session/apis/pro_backend_api/schemas';
import { ProStatus } from '../../../../session/apis/pro_backend_api/types';
import {
  proBackendDataActions,
  proBackendDataSlice,
  type ProBackendDataState,
} from '../../../../state/ducks/proBackendData';
import { UserConfigWrapperActions } from '../../../../webworker/workers/browser/libsession/libsession_worker_userconfig_interface';
import * as SessionCTA from '../../../../components/dialog/SessionCTA';
import { ConvoHub } from '../../../../session/conversations';
import { LibSessionUtil } from '../../../../session/utils/libsession/libsession_utils';
import { Storage } from '../../../../util/storage';
import { DURATION } from '../../../../session/constants';
import { UserUtils } from '../../../../session/utils';
import { TaskTimedOutError } from '../../../../session/utils/Promise';

const earlierResponse: ProStatusResultType = {
  status: 'ok',
  errorCode: null,
  error: null,
  userStatus: ProStatus.Active,
  autoRenewing: true,
  expiryMs: Date.now() + 10 * DURATION.DAYS,
  gracePeriodDurationMs: DURATION.HOURS,
  latestPayment: null,
} as unknown as ProStatusResultType;

const lastFetchedMs = Date.now() - DURATION.MINUTES;

function storeHoldingEarlierResponse() {
  const details: ProBackendDataState['details'] = {
    isFetching: false,
    isLoading: false,
    isError: false,
    isEnabled: true,
    error: null,
    lastFetchedMs,
    data: earlierResponse,
  };
  return configureStore({
    reducer: { proBackendData: proBackendDataSlice.reducer },
    preloadedState: { proBackendData: { details } },
  });
}

async function fetchStatus(store: ReturnType<typeof storeHoldingEarlierResponse>) {
  await store.dispatch(
    proBackendDataActions.fetchGetProStatusFromProBackend({ masterPrivKeyHex: '00' }) as any
  );
}

describe('a failed Pro status fetch', () => {
  let getProStatus: Sinon.SinonStub;
  let setProAccessExpiry: Sinon.SinonStub;
  let setProAutoRenewing: Sinon.SinonStub;
  let setProGracePeriod: Sinon.SinonStub;
  let markConfirmed: Sinon.SinonStub;

  beforeEach(() => {
    TestUtils.stubWindowLog();
    TestUtils.stubWindowFeatureFlags();
    getProStatus = Sinon.stub(ProBackendAPI, 'getProStatus');
    setProAccessExpiry = Sinon.stub(UserConfigWrapperActions, 'setProAccessExpiry').resolves();
    setProAutoRenewing = Sinon.stub(UserConfigWrapperActions, 'setProAutoRenewing').resolves();
    setProGracePeriod = Sinon.stub(UserConfigWrapperActions, 'setProGracePeriod').resolves();
    Sinon.stub(UserConfigWrapperActions, 'getProAccessExpiry').resolves(null as any);
    Sinon.stub(LibSessionUtil, 'saveDumpsToDb').resolves();
    Sinon.stub(Storage, 'get').returns(undefined);
    Sinon.stub(Storage, 'put').resolves();
    Sinon.stub(Storage, 'remove').resolves();
    Sinon.stub(UserUtils, 'getOurPubKeyStrFromCache').returns(TestUtils.generateFakePubKeyStr());
    Sinon.stub(ConvoHub, 'use').returns({ get: () => undefined } as any);
    TestUtils.stubWindow('inboxStore', undefined);
    // Both are per-process latches; a real call would leave later tests seeing a confirmed status.
    markConfirmed = Sinon.stub(SessionCTA, 'markProStatusConfirmedThisRun');
    Sinon.stub(SessionCTA, 'handleTriggeredCTAs').resolves();
  });

  afterEach(() => {
    Sinon.restore();
  });

  it('writes a fresh response into synced config', async () => {
    // The control for the tests below: "not written" would also pass if the stubs were never reached.
    getProStatus.resolves({
      ...earlierResponse,
      expiryMs: earlierResponse.expiryMs + DURATION.DAYS,
    });
    const store = storeHoldingEarlierResponse();

    await fetchStatus(store);

    expect(setProAccessExpiry.calledOnceWith(earlierResponse.expiryMs + DURATION.DAYS)).to.eq(true);
    expect(setProAutoRenewing.callCount).to.eq(1);
    expect(setProGracePeriod.callCount).to.eq(1);
    expect(markConfirmed.callCount).to.eq(1);
    expect(store.getState().proBackendData.details.isError).to.eq(false);
  });

  it('does not write the previous response back into synced config on an error response', async () => {
    getProStatus.resolves({
      ...earlierResponse,
      status: 'error',
      errorCode: 'internal',
      error: 'backend fault',
    });
    const store = storeHoldingEarlierResponse();

    await fetchStatus(store);

    expect(setProAccessExpiry.callCount).to.eq(0);
    expect(setProAutoRenewing.callCount).to.eq(0);
    expect(setProGracePeriod.callCount).to.eq(0);
    expect(markConfirmed.callCount).to.eq(0);
    const { details } = store.getState().proBackendData;
    expect(details.isError).to.eq(true);
    expect(details.data).to.deep.eq(earlierResponse);
    expect(details.lastFetchedMs).to.eq(lastFetchedMs);
  });

  it('keeps the last good status and its time on a transport failure', async () => {
    getProStatus.resolves(null);
    const store = storeHoldingEarlierResponse();
    const clock = Sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    try {
      const fetched = fetchStatus(store);
      await clock.tickAsync(10 * DURATION.SECONDS);
      await fetched;
    } finally {
      clock.restore();
    }

    expect(setProAccessExpiry.callCount).to.eq(0);
    expect(markConfirmed.callCount).to.eq(0);
    const { details } = store.getState().proBackendData;
    expect(details.isError).to.eq(true);
    expect(details.data).to.deep.eq(earlierResponse);
    expect(details.lastFetchedMs).to.eq(lastFetchedMs);
  });
});

describe('a Pro status check that gets no answer', () => {
  let getProStatus: Sinon.SinonStub;
  let markConfirmed: Sinon.SinonStub;
  let markSettled: Sinon.SinonStub;
  let clock: Sinon.SinonFakeTimers;

  const retryDelayMs = 10 * DURATION.SECONDS;

  beforeEach(() => {
    TestUtils.stubWindowLog();
    TestUtils.stubWindowFeatureFlags();
    getProStatus = Sinon.stub(ProBackendAPI, 'getProStatus');
    Sinon.stub(UserConfigWrapperActions, 'setProAccessExpiry').resolves();
    Sinon.stub(UserConfigWrapperActions, 'setProAutoRenewing').resolves();
    Sinon.stub(UserConfigWrapperActions, 'setProGracePeriod').resolves();
    Sinon.stub(UserConfigWrapperActions, 'getProAccessExpiry').resolves(null as any);
    Sinon.stub(LibSessionUtil, 'saveDumpsToDb').resolves();
    Sinon.stub(Storage, 'get').returns(undefined);
    Sinon.stub(Storage, 'put').resolves();
    Sinon.stub(Storage, 'remove').resolves();
    Sinon.stub(UserUtils, 'getOurPubKeyStrFromCache').returns(TestUtils.generateFakePubKeyStr());
    Sinon.stub(ConvoHub, 'use').returns({ get: () => undefined } as any);
    TestUtils.stubWindow('inboxStore', undefined);
    markConfirmed = Sinon.stub(SessionCTA, 'markProStatusConfirmedThisRun');
    markSettled = Sinon.stub(SessionCTA, 'markProStatusSettledThisRun');
    Sinon.stub(SessionCTA, 'handleTriggeredCTAs').resolves();
    clock = Sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  });

  afterEach(() => {
    clock.restore();
    Sinon.restore();
  });

  /** Runs one status fetch to its end, letting the retry's wait pass. */
  async function fetchStatusThroughRetry(store: ReturnType<typeof storeHoldingEarlierResponse>) {
    const fetched = fetchStatus(store);
    await clock.tickAsync(retryDelayMs);
    await fetched;
  }

  it('retries once after the wait and uses the answer', async () => {
    const freshResponse = {
      ...earlierResponse,
      expiryMs: earlierResponse.expiryMs + DURATION.DAYS,
    };
    getProStatus.onFirstCall().resolves(null);
    getProStatus.onSecondCall().resolves(freshResponse);
    const store = storeHoldingEarlierResponse();

    const fetched = fetchStatus(store);
    await clock.tickAsync(retryDelayMs - 1);

    // Until the retry has answered, the fetch is in flight and nothing has settled the status.
    expect(getProStatus.callCount).to.eq(1);
    expect(store.getState().proBackendData.details.isFetching).to.eq(true);
    expect(markSettled.callCount).to.eq(0);

    await clock.tickAsync(1);
    await fetched;

    expect(getProStatus.callCount).to.eq(2);
    expect(markConfirmed.callCount).to.eq(1);
    expect(markSettled.callCount).to.eq(1);
    const { details } = store.getState().proBackendData;
    expect(details.isError).to.eq(false);
    expect(details.isFetching).to.eq(false);
    expect(details.data).to.deep.eq(freshResponse);
  });

  it('retries a timed-out request', async () => {
    getProStatus.onFirstCall().rejects(new TaskTimedOutError());
    getProStatus.onSecondCall().resolves(earlierResponse);
    const store = storeHoldingEarlierResponse();

    await fetchStatusThroughRetry(store);

    expect(getProStatus.callCount).to.eq(2);
    expect(store.getState().proBackendData.details.isError).to.eq(false);
  });

  it('reports the error after the second fetch also gets no answer', async () => {
    getProStatus.resolves(null);
    const store = storeHoldingEarlierResponse();

    await fetchStatusThroughRetry(store);
    await clock.tickAsync(retryDelayMs);

    expect(getProStatus.callCount).to.eq(2);
    expect(markConfirmed.callCount).to.eq(0);
    expect(markSettled.callCount).to.eq(1);
    const { details } = store.getState().proBackendData;
    expect(details.isError).to.eq(true);
    expect(details.isFetching).to.eq(false);
    expect(details.data).to.deep.eq(earlierResponse);
  });

  it('does not retry an error response from the backend', async () => {
    getProStatus.resolves({
      ...earlierResponse,
      status: 'error',
      errorCode: 'internal',
      error: 'backend fault',
    });
    const store = storeHoldingEarlierResponse();

    await fetchStatus(store);
    await clock.tickAsync(retryDelayMs);

    expect(getProStatus.callCount).to.eq(1);
    expect(markSettled.callCount).to.eq(1);
    expect(store.getState().proBackendData.details.isError).to.eq(true);
  });

  it('does not retry a body that could not be parsed', async () => {
    getProStatus.rejects(new Error('parse failure'));
    const store = storeHoldingEarlierResponse();

    await fetchStatus(store);
    await clock.tickAsync(retryDelayMs);

    expect(getProStatus.callCount).to.eq(1);
    expect(store.getState().proBackendData.details.isError).to.eq(true);
  });
});
