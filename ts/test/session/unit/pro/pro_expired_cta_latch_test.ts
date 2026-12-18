import Sinon from 'sinon';
import { expect } from 'chai';
import { configureStore } from '@reduxjs/toolkit';

import { TestUtils } from '../../../test-utils';
import ProBackendAPI from '../../../../session/apis/pro_backend_api/ProBackendAPI';
import type { ProStatusResultType } from '../../../../session/apis/pro_backend_api/schemas';
import { ProStatus } from '../../../../session/apis/pro_backend_api/types';
import { proBackendDataActions, proBackendDataSlice } from '../../../../state/ducks/proBackendData';
import * as UserConfigInterface from '../../../../webworker/workers/browser/libsession/libsession_worker_userconfig_interface';
import * as SessionCTA from '../../../../components/dialog/SessionCTA';
import { ConvoHub } from '../../../../session/conversations';
import { LibSessionUtil } from '../../../../session/utils/libsession/libsession_utils';
import { Storage } from '../../../../util/storage';
import { NetworkTime } from '../../../../util/NetworkTime';
import { DURATION } from '../../../../session/constants';
import { UserUtils } from '../../../../session/utils';
import { SettingsKey } from '../../../../data/settings-key';

const { UserConfigWrapperActions } = UserConfigInterface;

const now = 1_800_000_000_000;

function expiredResponse(expiryMs: number): ProStatusResultType {
  return {
    status: 'ok',
    errorCode: null,
    error: null,
    userStatus: ProStatus.Expired,
    autoRenewing: false,
    expiryMs,
    gracePeriodDurationMs: 0,
    latestPayment: null,
  } as unknown as ProStatusResultType;
}

// The Expired CTA's latch for an account that lapsed earlier: armed, and already shown.
describe('the Expired CTA latch on a lapsed account', () => {
  let getProStatus: Sinon.SinonStub;
  let storageRemove: Sinon.SinonStub;

  beforeEach(() => {
    TestUtils.stubWindowLog();
    TestUtils.stubWindowFeatureFlags();
    Sinon.stub(NetworkTime, 'now').returns(now);
    getProStatus = Sinon.stub(ProBackendAPI, 'getProStatus');
    Sinon.stub(UserConfigInterface, 'getCachedUserConfig').returns({
      proConfig: null,
    } as unknown as ReturnType<typeof UserConfigInterface.getCachedUserConfig>);
    Sinon.stub(UserConfigWrapperActions, 'removeProConfig').resolves();
    Sinon.stub(UserConfigWrapperActions, 'setProAccessExpiry').resolves();
    Sinon.stub(UserConfigWrapperActions, 'getProAccessExpiry').resolves(null as any);
    Sinon.stub(LibSessionUtil, 'saveDumpsToDb').resolves();
    Sinon.stub(Storage, 'get').callsFake((key: string) =>
      key === SettingsKey.proExpiredCTA ? false : undefined
    );
    Sinon.stub(Storage, 'put').resolves();
    storageRemove = Sinon.stub(Storage, 'remove').resolves();
    Sinon.stub(UserUtils, 'getOurPubKeyStrFromCache').returns(TestUtils.generateFakePubKeyStr());
    Sinon.stub(ConvoHub, 'use').returns({ get: () => undefined } as any);
    TestUtils.stubWindow('inboxStore', undefined);
    // Both are per-process latches; a real call would leave later tests seeing a confirmed status.
    Sinon.stub(SessionCTA, 'markProStatusConfirmedThisRun');
    Sinon.stub(SessionCTA, 'handleTriggeredCTAs').resolves();
  });

  afterEach(() => {
    Sinon.restore();
  });

  async function fetchStatus() {
    const store = configureStore({ reducer: { proBackendData: proBackendDataSlice.reducer } });
    await store.dispatch(
      proBackendDataActions.fetchGetProStatusFromProBackend({ masterPrivKeyHex: '00' }) as any
    );
    expect(store.getState().proBackendData.details.isError).to.eq(false);
  }

  function removedTheLatch() {
    return storageRemove.getCalls().some(call => call.args[0] === SettingsKey.proExpiredCTA);
  }

  it('keeps the latch while the Expired window is open', async () => {
    getProStatus.resolves(expiredResponse(now - 10 * DURATION.DAYS));

    await fetchStatus();

    expect(removedTheLatch()).to.eq(false);
  });

  it('drops the latch once the Expired window has closed', async () => {
    getProStatus.resolves(expiredResponse(now - 40 * DURATION.DAYS));

    await fetchStatus();

    expect(removedTheLatch()).to.eq(true);
  });
});
