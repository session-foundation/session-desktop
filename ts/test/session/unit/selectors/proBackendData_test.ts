import Sinon from 'sinon';
import { expect } from 'chai';

import * as UserConfigInterface from '../../../../webworker/workers/browser/libsession/libsession_worker_userconfig_interface';
import {
  getProBackendCurrentUserStatus,
  getProBackendProStatus,
} from '../../../../state/selectors/proBackendData';
import { ProPaymentProvider, ProStatus } from '../../../../session/apis/pro_backend_api/types';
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

describe('getProBackendProStatus auto-renewing flag from synced config', () => {
  beforeEach(() => {
    Sinon.stub(NetworkTime, 'now').returns(now);
    Sinon.stub(Storage, 'get').returns(undefined);
  });

  afterEach(() => {
    Sinon.restore();
  });

  function seedAutoRenewing(proAutoRenewing: boolean) {
    Sinon.stub(UserConfigInterface, 'getCachedUserConfig').returns({
      proAccessExpiry: now + DURATION.DAYS,
      proGracePeriod: 0,
      proAutoRenewing,
      proConfig: null,
      refundRequested: null,
    } as unknown as ReturnType<typeof UserConfigInterface.getCachedUserConfig>);
  }

  it('is not auto-renewing before any response when config says so, whatever the default', () => {
    seedAutoRenewing(false);
    const { data } = getProBackendProStatus(stateWithoutResponse);
    expect(data.autoRenew).to.eq(true);
    expect(data.autoRenewFromConfig).to.eq(false);
  });

  it('is auto-renewing before any response when config says so', () => {
    seedAutoRenewing(true);
    expect(getProBackendProStatus(stateWithoutResponse).data.autoRenewFromConfig).to.eq(true);
  });
});

describe('getProBackendProStatus refund window on a cold launch', () => {
  beforeEach(() => {
    Sinon.stub(NetworkTime, 'now').returns(now);
    Sinon.stub(UserConfigInterface, 'getCachedUserConfig').returns({
      proAccessExpiry: now + DURATION.DAYS,
      proGracePeriod: 0,
      proAutoRenewing: true,
      proConfig: null,
      refundRequested: null,
    } as unknown as ReturnType<typeof UserConfigInterface.getCachedUserConfig>);
  });

  afterEach(() => {
    Sinon.restore();
  });

  // The response saved by an earlier run, as `putProStatusInStorage` writes it, without the plan, which
  // would need the locale to format.
  function storeResponseWithRefundWindowUntil(platformRefundExpiryTsMs: number) {
    Sinon.stub(Storage, 'get').returns({
      userStatus: ProStatus.Active,
      latestPayment: {
        paymentProvider: 'app_store',
        platformRefundExpiryTsMs,
      },
    } as any);
  }

  it('reads an open refund window from the stored payment before any response', () => {
    storeResponseWithRefundWindowUntil(now + DURATION.DAYS);
    const { data } = getProBackendProStatus(stateWithoutResponse);
    expect(data.provider).to.eq('app_store');
    expect(data.isPlatformRefundAvailable).to.eq(true);
  });

  it('reads a closed refund window from the stored payment before any response', () => {
    storeResponseWithRefundWindowUntil(now - DURATION.HOURS);
    expect(getProBackendProStatus(stateWithoutResponse).data.isPlatformRefundAvailable).to.eq(
      false
    );
  });
});

describe('getProBackendProStatus refund-requested flag', () => {
  beforeEach(() => {
    Sinon.stub(NetworkTime, 'now').returns(now);
    Sinon.stub(UserConfigInterface, 'getCachedUserConfig').returns({
      proAccessExpiry: now + DURATION.DAYS,
      proGracePeriod: 0,
      proAutoRenewing: true,
      proConfig: null,
      refundRequested: now - DURATION.HOURS,
    } as unknown as ReturnType<typeof UserConfigInterface.getCachedUserConfig>);
  });

  afterEach(() => {
    Sinon.restore();
  });

  function storeLatestPaymentFrom(paymentProvider: string | null) {
    Sinon.stub(Storage, 'get').returns(
      paymentProvider === null
        ? undefined
        : ({ userStatus: ProStatus.Active, latestPayment: { paymentProvider } } as any)
    );
  }

  it('is honoured while the latest payment is from the App Store', () => {
    storeLatestPaymentFrom(ProPaymentProvider.AppStore);
    expect(getProBackendProStatus(stateWithoutResponse).data.isProcessingRefund).to.eq(true);
  });

  it('is honoured while no payment is known yet', () => {
    storeLatestPaymentFrom(null);
    expect(getProBackendProStatus(stateWithoutResponse).data.isProcessingRefund).to.eq(true);
  });

  it('is ignored once the latest payment is a Google plan', () => {
    storeLatestPaymentFrom(ProPaymentProvider.GooglePlay);
    expect(getProBackendProStatus(stateWithoutResponse).data.isProcessingRefund).to.eq(false);
  });

  it('is ignored once the latest payment is a grant', () => {
    storeLatestPaymentFrom(ProPaymentProvider.Stf);
    expect(getProBackendProStatus(stateWithoutResponse).data.isProcessingRefund).to.eq(false);
  });

  it('is ignored when a response this run names a Google plan', () => {
    storeLatestPaymentFrom(null);
    const stateWithGoogleResponse = {
      proBackendData: {
        details: {
          isLoading: false,
          isFetching: false,
          isError: false,
          lastFetchedMs: now,
          data: {
            userStatus: ProStatus.Active,
            autoRenewing: true,
            // No expiry, so the selector formats no date, which would need the locale.
            expiryMs: 0,
            gracePeriodDurationMs: 0,
            latestPayment: { paymentProvider: ProPaymentProvider.GooglePlay },
          },
        },
      },
    } as unknown as StateType;
    expect(getProBackendProStatus(stateWithGoogleResponse).data.isProcessingRefund).to.eq(false);
  });
});
