import Sinon from 'sinon';
import { expect } from 'chai';

import * as UserConfigInterface from '../../../../webworker/workers/browser/libsession/libsession_worker_userconfig_interface';
import { getProBackendCurrentUserStatus } from '../../../../state/selectors/proBackendData';
import { ProStatus } from '../../../../session/apis/pro_backend_api/types';
import { NetworkTime } from '../../../../util/NetworkTime';
import { Storage } from '../../../../util/storage';
import { DURATION } from '../../../../session/constants';
import type { StateType } from '../../../../state/reducer';

const now = 1_800_000_000_000;

// A state with no status response this run, so the displayed status is seeded from synced config.
const stateWithoutResponse = {
  proBackendData: {
    details: {
      isLoading: false,
      isFetching: false,
      isError: false,
      lastFetchedMs: 0,
      data: null,
    },
  },
} as unknown as StateType;

function seedConfig({ accessExpiryMs, graceMs }: { accessExpiryMs: number; graceMs: number }) {
  Sinon.stub(UserConfigInterface, 'getCachedUserConfig').returns({
    proAccessExpiry: accessExpiryMs,
    proGracePeriod: graceMs,
    proConfig: null,
    refundRequested: null,
  } as unknown as ReturnType<typeof UserConfigInterface.getCachedUserConfig>);
}

describe('getProBackendCurrentUserStatus seeded from synced config', () => {
  beforeEach(() => {
    Sinon.stub(NetworkTime, 'now').returns(now);
    Sinon.stub(Storage, 'get').returns(undefined);
  });

  afterEach(() => {
    Sinon.restore();
  });

  it('is active before the access expiry', () => {
    seedConfig({ accessExpiryMs: now + DURATION.DAYS, graceMs: 0 });
    expect(getProBackendCurrentUserStatus(stateWithoutResponse)).to.eq(ProStatus.Active);
  });

  it('is active inside the grace window, past the access expiry but before coverage ends', () => {
    seedConfig({ accessExpiryMs: now - DURATION.HOURS, graceMs: 3 * DURATION.DAYS });
    expect(getProBackendCurrentUserStatus(stateWithoutResponse)).to.eq(ProStatus.Active);
  });

  it('is expired once coverage has ended', () => {
    seedConfig({ accessExpiryMs: now - 3 * DURATION.DAYS, graceMs: DURATION.DAYS });
    expect(getProBackendCurrentUserStatus(stateWithoutResponse)).to.eq(ProStatus.Expired);
  });

  it('is expired past the access expiry when there is no grace period', () => {
    seedConfig({ accessExpiryMs: now - DURATION.HOURS, graceMs: 0 });
    expect(getProBackendCurrentUserStatus(stateWithoutResponse)).to.eq(ProStatus.Expired);
  });
});
