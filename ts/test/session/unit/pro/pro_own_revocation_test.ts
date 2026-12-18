import Sinon from 'sinon';
import { expect } from 'chai';

import { TestUtils } from '../../../test-utils';
import ProBackendAPI from '../../../../session/apis/pro_backend_api/ProBackendAPI';
import * as ProBackendData from '../../../../state/ducks/proBackendData';
import { UpdateProRevocationList } from '../../../../session/utils/job_runners/jobs/UpdateProRevocationListJob';
import { ProRevocationCache } from '../../../../session/revocation_list/pro_revocation_list';
import * as UserConfigInterface from '../../../../webworker/workers/browser/libsession/libsession_worker_userconfig_interface';
import { ConvoHub } from '../../../../session/conversations';
import { LibSessionUtil } from '../../../../session/utils/libsession/libsession_utils';
import { UserUtils } from '../../../../session/utils';
import { NetworkTime } from '../../../../util/NetworkTime';
import { DURATION } from '../../../../session/constants';

const { UserConfigWrapperActions } = UserConfigInterface;

const ourTag = 'b3VyLXJldm9rZWQtdGFn';
const replacementTag = 'cmVwbGFjZW1lbnQtdGFn';

// Each test runs a minute of network time after the previous one, so the module's proof-request spacing,
// which persists for the whole mocha process, never holds a test's request back.
let now = 1_800_000_000_000;

function holdProof({ revocationTagB64, expiryMs }: { revocationTagB64: string; expiryMs: number }) {
  Sinon.stub(UserConfigInterface, 'getCachedUserConfig').returns({
    proConfig: {
      rotatingPrivKeyHex: '12'.repeat(64),
      proProof: { revocationTagB64, expiryMs },
    },
    proAccessExpiry: now + 30 * DURATION.DAYS,
    proProfileBitset: 0n,
  } as unknown as ReturnType<typeof UserConfigInterface.getCachedUserConfig>);
}

function stubCommon() {
  now += 2 * DURATION.MINUTES;
  TestUtils.stubWindowLog();
  TestUtils.stubWindow('sessionBooleanFeatureFlags', { proAvailable: true, debug: {} } as any);
  TestUtils.stubWindow('inboxStore', { dispatch: Sinon.stub() } as any);
  Sinon.stub(NetworkTime, 'now').callsFake(() => now);
  Sinon.stub(LibSessionUtil, 'saveDumpsToDb').resolves();
  Sinon.stub(UserUtils, 'getOurPubKeyStrFromCache').returns(TestUtils.generateFakePubKeyStr());
  Sinon.stub(ConvoHub, 'use').returns({ get: () => undefined } as any);
}

describe('handleOwnProofOnRevocationList', () => {
  let requestReplacement: Sinon.SinonStub;
  let removeProConfig: Sinon.SinonStub;
  let isListed: Sinon.SinonStub;
  let pendingMs: Sinon.SinonStub;
  let clock: Sinon.SinonFakeTimers;

  beforeEach(() => {
    stubCommon();
    clock = Sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    requestReplacement = Sinon.stub(ProBackendData, 'requestReplacementForListedProof').returns(
      true
    );
    removeProConfig = Sinon.stub(UserConfigWrapperActions, 'removeProConfig').resolves();
    isListed = Sinon.stub(ProRevocationCache, 'isB64HashListed').returns(false);
    pendingMs = Sinon.stub(ProRevocationCache, 'pendingRevocationMsForB64Hash').returns(null);
    holdProof({ revocationTagB64: ourTag, expiryMs: now + 20 * DURATION.DAYS });
  });

  afterEach(() => {
    clock.restore();
    Sinon.restore();
  });

  it('does nothing when our tag is not listed', async () => {
    await UpdateProRevocationList.handleOwnProofOnRevocationList();

    expect(requestReplacement.callCount).to.eq(0);
    expect(removeProConfig.callCount).to.eq(0);
  });

  it('requests a replacement and keeps the proof while the revocation is not yet effective', async () => {
    isListed.returns(true);
    pendingMs.returns(now + DURATION.DAYS);

    await UpdateProRevocationList.handleOwnProofOnRevocationList();

    expect(requestReplacement.calledOnceWith(ourTag)).to.eq(true);
    expect(removeProConfig.callCount).to.eq(0);
  });

  it('clears the proof at the effective time when it was not replaced', async () => {
    isListed.returns(true);
    pendingMs.returns(now + DURATION.DAYS);
    await UpdateProRevocationList.handleOwnProofOnRevocationList();

    // At the effective time the entry is effective, which the cache reports as no pending instant.
    pendingMs.returns(null);
    await clock.tickAsync(DURATION.DAYS);

    expect(removeProConfig.callCount).to.eq(1);
    expect(window.inboxStore?.dispatch).to.have.property('callCount', 1);
  });

  it('clears an effectively revoked proof without requesting a replacement', async () => {
    isListed.returns(true);

    await UpdateProRevocationList.handleOwnProofOnRevocationList();

    expect(removeProConfig.callCount).to.eq(1);
    expect(requestReplacement.callCount).to.eq(0);
  });

  it('leaves our proof alone when Pro is off', async () => {
    TestUtils.stubWindow('sessionBooleanFeatureFlags', { proAvailable: false, debug: {} } as any);
    isListed.returns(true);

    await UpdateProRevocationList.handleOwnProofOnRevocationList();

    expect(removeProConfig.callCount).to.eq(0);
    expect(requestReplacement.callCount).to.eq(0);
  });
});

describe('replacing our listed proof', () => {
  let generateProProof: Sinon.SinonStub;
  let getProRenewalTarget: Sinon.SinonStub;
  let setProConfig: Sinon.SinonStub;
  let removeProConfig: Sinon.SinonStub;
  let isListed: Sinon.SinonStub;
  let pendingMs: Sinon.SinonStub;

  beforeEach(() => {
    stubCommon();
    Sinon.stub(UserUtils, 'getProMasterKeyHex').resolves('ab'.repeat(64));
    Sinon.stub(UserUtils, 'deriveCurrentProRotatingKey').resolves({
      rotatingSeedHex: '00',
      rotatingPrivKeyHex: 'ef'.repeat(64),
    } as any);
    generateProProof = Sinon.stub(ProBackendAPI, 'generateProProof');
    getProRenewalTarget = Sinon.stub(UserConfigWrapperActions, 'getProRenewalTarget').resolves(
      null
    );
    setProConfig = Sinon.stub(UserConfigWrapperActions, 'setProConfig').resolves();
    removeProConfig = Sinon.stub(UserConfigWrapperActions, 'removeProConfig').resolves();
    Sinon.stub(UserConfigWrapperActions, 'setProAccessExpiry').resolves();
    Sinon.stub(UserConfigWrapperActions, 'setProAutoRenewing').resolves();
    Sinon.stub(UserConfigWrapperActions, 'setProGracePeriod').resolves();
    isListed = Sinon.stub(ProRevocationCache, 'isB64HashListed').callsFake(
      (tag: string) => tag === ourTag
    );
    pendingMs = Sinon.stub(ProRevocationCache, 'pendingRevocationMsForB64Hash').returns(
      now + DURATION.DAYS
    );
    holdProof({ revocationTagB64: ourTag, expiryMs: now + 20 * DURATION.DAYS });
  });

  afterEach(() => {
    Sinon.restore();
  });

  // The request is fire-and-forget; it ends by re-running the renewal loop, which asks for the target.
  async function requestSettled() {
    for (let i = 0; i < 50 && !getProRenewalTarget.called; i++) {
      // eslint-disable-next-line no-await-in-loop
      await new Promise(resolve => {
        setImmediate(resolve);
      });
    }
    expect(getProRenewalTarget.called).to.eq(true);
  }

  function okWithProofExpiringSooner() {
    generateProProof.resolves({
      status: 'ok',
      errorCode: null,
      error: null,
      proof: { revocationTagB64: replacementTag, expiryMs: now + 5 * DURATION.DAYS },
      accountExpiryMs: null,
      accountAutoRenewing: false,
      accountGracePeriodMs: 0,
    });
  }

  it('sends one request per listed tag per process', async () => {
    okWithProofExpiringSooner();
    const tag = `${ourTag}-once`;

    expect(ProBackendData.requestReplacementForListedProof(tag)).to.eq(true);
    await requestSettled();
    now += 2 * DURATION.MINUTES;
    expect(ProBackendData.requestReplacementForListedProof(tag)).to.eq(false);
    expect(generateProProof.callCount).to.eq(1);
  });

  it('accepts a replacement that expires sooner than the listed proof it replaces', async () => {
    okWithProofExpiringSooner();

    ProBackendData.requestReplacementForListedProof(`${ourTag}-accept`);
    await requestSettled();

    expect(setProConfig.callCount).to.eq(1);
    expect(setProConfig.firstCall.args[0].proProof.revocationTagB64).to.eq(replacementTag);
  });

  it('refuses a proof that expires sooner when the proof it would replace is not listed', async () => {
    // The control for the test above: the strictly-later upgrade guard still applies.
    isListed.returns(false);
    okWithProofExpiringSooner();

    ProBackendData.requestReplacementForListedProof(`${ourTag}-refuse`);
    await requestSettled();

    expect(setProConfig.callCount).to.eq(0);
  });

  it('keeps the listed proof when the backend refuses a replacement before the effective time', async () => {
    generateProProof.resolves({ status: 'fail', errorCode: 'revoked', error: 'revoked' });

    ProBackendData.requestReplacementForListedProof(`${ourTag}-keep`);
    await requestSettled();

    expect(removeProConfig.callCount).to.eq(0);
  });

  it('clears the proof on a revoked answer when no revocation of it is pending', async () => {
    // The control for the test above: the existing clear still runs.
    pendingMs.returns(null);
    generateProProof.resolves({ status: 'fail', errorCode: 'revoked', error: 'revoked' });

    ProBackendData.requestReplacementForListedProof(`${ourTag}-clear`);
    await requestSettled();

    expect(removeProConfig.callCount).to.eq(1);
  });
});

describe('rateLimitedRetryDelayMs', () => {
  it('waits 60, 60, 300 and 600 seconds, then 3600 seconds for every later refusal', () => {
    const delaysS = [1, 2, 3, 4, 5, 6, 20].map(
      refusals => ProBackendData.rateLimitedRetryDelayMs(refusals) / DURATION.SECONDS
    );
    expect(delaysS).to.deep.eq([60, 60, 300, 600, 3600, 3600, 3600]);
  });
});

describe('rate_limited proof requests', () => {
  let generateProProof: Sinon.SinonStub;
  let setProConfig: Sinon.SinonStub;
  let removeProConfig: Sinon.SinonStub;
  let clock: Sinon.SinonFakeTimers;

  const rateLimited = { status: 'fail', errorCode: 'rate_limited', error: 'rate limited' };
  const ok = () => ({
    status: 'ok',
    errorCode: null,
    error: null,
    proof: { revocationTagB64: ourTag, expiryMs: now + 20 * DURATION.DAYS },
    accountExpiryMs: null,
    accountAutoRenewing: false,
    accountGracePeriodMs: 0,
  });

  // Runs the renewal loop once, with the renewal target always due, and lets any request it sends finish.
  // Returns whether a request was sent.
  async function reconcile() {
    const requestsBefore = generateProProof.callCount;
    await ProBackendData.reconcileProProof();
    for (let i = 0; i < 20; i++) {
      // eslint-disable-next-line no-await-in-loop
      await new Promise(resolve => {
        setImmediate(resolve);
      });
    }
    return generateProProof.callCount > requestsBefore;
  }

  beforeEach(() => {
    stubCommon();
    clock = Sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    Sinon.stub(UserUtils, 'getProMasterKeyHex').resolves('ab'.repeat(64));
    Sinon.stub(UserUtils, 'deriveCurrentProRotatingKey').resolves({
      rotatingSeedHex: '00',
      rotatingPrivKeyHex: 'ef'.repeat(64),
    } as any);
    generateProProof = Sinon.stub(ProBackendAPI, 'generateProProof').resolves(rateLimited as any);
    Sinon.stub(UserConfigWrapperActions, 'getProRenewalTarget').callsFake(async () => now - 1);
    setProConfig = Sinon.stub(UserConfigWrapperActions, 'setProConfig').resolves();
    removeProConfig = Sinon.stub(UserConfigWrapperActions, 'removeProConfig').resolves();
    Sinon.stub(UserConfigWrapperActions, 'setProAccessExpiry').resolves();
    Sinon.stub(UserConfigWrapperActions, 'setProAutoRenewing').resolves();
    Sinon.stub(UserConfigWrapperActions, 'setProGracePeriod').resolves();
    Sinon.stub(ProRevocationCache, 'isB64HashListed').returns(false);
    Sinon.stub(ProRevocationCache, 'pendingRevocationMsForB64Hash').returns(null);
    holdProof({ revocationTagB64: ourTag, expiryMs: now + 20 * DURATION.DAYS });
  });

  afterEach(async () => {
    // The backoff is module state that lasts for the whole mocha process, and a success is what ends it.
    now += 2 * DURATION.HOURS;
    generateProProof.resolves(ok());
    await reconcile();
    clock.restore();
    Sinon.restore();
  });

  it('keeps the proof and backs off 60, 60, 300, 600 and then 3600 seconds', async () => {
    expect(await reconcile()).to.eq(true);
    expect(removeProConfig.callCount).to.eq(0);
    expect(setProConfig.callCount).to.eq(0);

    for (const waitS of [60, 60, 300, 600, 3600, 3600]) {
      now += (waitS - 1) * DURATION.SECONDS;
      // eslint-disable-next-line no-await-in-loop
      expect(await reconcile(), `held back before ${waitS}s`).to.eq(false);
      now += DURATION.SECONDS;
      // eslint-disable-next-line no-await-in-loop
      expect(await reconcile(), `sent after ${waitS}s`).to.eq(true);
    }
    expect(removeProConfig.callCount).to.eq(0);
  });

  it('starts the backoff again after a successful proof', async () => {
    await reconcile();
    for (const waitS of [60, 60]) {
      now += waitS * DURATION.SECONDS;
      // eslint-disable-next-line no-await-in-loop
      await reconcile();
    }
    // Three refusals, so the next wait is 300 s. A success then resets it.
    now += 300 * DURATION.SECONDS;
    generateProProof.resolves(ok());
    expect(await reconcile()).to.eq(true);

    generateProProof.resolves(rateLimited);
    now += 60 * DURATION.SECONDS;
    expect(await reconcile()).to.eq(true);
    now += 60 * DURATION.SECONDS;
    expect(await reconcile()).to.eq(true);
  });

  it('holds back a replacement request during the backoff', async () => {
    await reconcile();
    for (const waitS of [60, 60]) {
      now += waitS * DURATION.SECONDS;
      // eslint-disable-next-line no-await-in-loop
      await reconcile();
    }
    // Past the 60 s request spacing, but inside the 300 s backoff.
    now += 120 * DURATION.SECONDS;
    expect(ProBackendData.requestReplacementForListedProof(`${ourTag}-rate-limited`)).to.eq(false);
  });

  it('holds back a proof request for a refused Pro feature during the backoff', async () => {
    await reconcile();
    for (const waitS of [60, 60]) {
      now += waitS * DURATION.SECONDS;
      // eslint-disable-next-line no-await-in-loop
      await reconcile();
    }
    // Past the 60 s request spacing, but inside the 300 s backoff.
    now += 120 * DURATION.SECONDS;
    expect(ProBackendData.requestProProofNow()).to.eq(false);
    now += 180 * DURATION.SECONDS;
    expect(ProBackendData.requestProProofNow()).to.eq(true);
  });
});

describe('retrying the replacement of our listed proof', () => {
  let generateProProof: Sinon.SinonStub;
  let pendingMs: Sinon.SinonStub;
  let clock: Sinon.SinonFakeTimers;
  let heldConfig: Sinon.SinonStub;
  let tag: string;
  let testIndex = 0;

  const ok = () => ({
    status: 'ok',
    errorCode: null,
    error: null,
    proof: { revocationTagB64: replacementTag, expiryMs: now + 5 * DURATION.DAYS },
    accountExpiryMs: null,
    accountAutoRenewing: false,
    accountGracePeriodMs: 0,
  });

  function holdProofWithTag(revocationTagB64: string) {
    heldConfig.returns({
      proConfig: {
        rotatingPrivKeyHex: '12'.repeat(64),
        proProof: { revocationTagB64, expiryMs: now + 20 * DURATION.DAYS },
      },
      proAccessExpiry: now + 30 * DURATION.DAYS,
      proProfileBitset: 0n,
    } as unknown as ReturnType<typeof UserConfigInterface.getCachedUserConfig>);
  }

  async function settle() {
    for (let i = 0; i < 20; i++) {
      // eslint-disable-next-line no-await-in-loop
      await new Promise(resolve => {
        setImmediate(resolve);
      });
    }
  }

  // Network time is stubbed separately from the fake timers, so both move together here.
  async function advance(ms: number) {
    now += ms;
    await clock.tickAsync(ms);
    await settle();
  }

  beforeEach(() => {
    stubCommon();
    testIndex += 1;
    // The set of tags already being replaced lasts for the whole mocha process, so each test uses its own.
    tag = `${ourTag}-retry-${testIndex}`;
    clock = Sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    Sinon.stub(UserUtils, 'getProMasterKeyHex').resolves('ab'.repeat(64));
    Sinon.stub(UserUtils, 'deriveCurrentProRotatingKey').resolves({
      rotatingSeedHex: '00',
      rotatingPrivKeyHex: 'ef'.repeat(64),
    } as any);
    generateProProof = Sinon.stub(ProBackendAPI, 'generateProProof').resolves(null as any);
    Sinon.stub(UserConfigWrapperActions, 'getProRenewalTarget').resolves(null);
    Sinon.stub(UserConfigWrapperActions, 'setProConfig').resolves();
    Sinon.stub(UserConfigWrapperActions, 'removeProConfig').resolves();
    Sinon.stub(UserConfigWrapperActions, 'setProAccessExpiry').resolves();
    Sinon.stub(UserConfigWrapperActions, 'setProAutoRenewing').resolves();
    Sinon.stub(UserConfigWrapperActions, 'setProGracePeriod').resolves();
    Sinon.stub(ProRevocationCache, 'isB64HashListed').callsFake((t: string) => t === tag);
    pendingMs = Sinon.stub(ProRevocationCache, 'pendingRevocationMsForB64Hash').returns(
      now + DURATION.DAYS
    );
    heldConfig = Sinon.stub(UserConfigInterface, 'getCachedUserConfig');
    holdProofWithTag(tag);
  });

  afterEach(() => {
    clock.restore();
    Sinon.restore();
  });

  it('retries a failed request on the rate_limited schedule until the proof is replaced', async () => {
    expect(ProBackendData.requestReplacementForListedProof(tag)).to.eq(true);
    await settle();
    expect(generateProProof.callCount).to.eq(1);

    await advance(59 * DURATION.SECONDS);
    expect(generateProProof.callCount).to.eq(1);
    await advance(DURATION.SECONDS);
    expect(generateProProof.callCount).to.eq(2);

    await advance(60 * DURATION.SECONDS);
    expect(generateProProof.callCount).to.eq(3);

    // The third failure waits 300 s. The proof is replaced in the meantime, so nothing more is sent.
    await advance(299 * DURATION.SECONDS);
    expect(generateProProof.callCount).to.eq(3);
    holdProofWithTag(replacementTag);
    await advance(DURATION.HOURS);
    expect(generateProProof.callCount).to.eq(3);
  });

  it('stops retrying once the revocation takes effect', async () => {
    ProBackendData.requestReplacementForListedProof(tag);
    await settle();

    pendingMs.returns(null);
    await advance(DURATION.HOURS);
    expect(generateProProof.callCount).to.eq(1);
  });

  it('does not retry after the backend refuses the replacement', async () => {
    generateProProof.resolves({ status: 'fail', errorCode: 'revoked', error: 'revoked' });

    ProBackendData.requestReplacementForListedProof(tag);
    await settle();
    await advance(DURATION.HOURS);
    expect(generateProProof.callCount).to.eq(1);
  });

  it('sends a request held back by the request spacing once the spacing allows it', async () => {
    generateProProof.resolves(ok());
    expect(ProBackendData.requestReplacementForListedProof(`${tag}-first`)).to.eq(true);
    await settle();

    expect(ProBackendData.requestReplacementForListedProof(tag)).to.eq(false);
    await advance(60 * DURATION.SECONDS);
    expect(generateProProof.callCount).to.eq(2);
  });
});

describe('requesting a proof for a refused Pro feature', () => {
  let generateProProof: Sinon.SinonStub;
  let setProConfig: Sinon.SinonStub;

  async function settle() {
    for (let i = 0; i < 20; i++) {
      // eslint-disable-next-line no-await-in-loop
      await new Promise(resolve => {
        setImmediate(resolve);
      });
    }
  }

  beforeEach(() => {
    stubCommon();
    Sinon.stub(UserUtils, 'getProMasterKeyHex').resolves('ab'.repeat(64));
    Sinon.stub(UserUtils, 'deriveCurrentProRotatingKey').resolves({
      rotatingSeedHex: '00',
      rotatingPrivKeyHex: 'ef'.repeat(64),
    } as any);
    generateProProof = Sinon.stub(ProBackendAPI, 'generateProProof');
    generateProProof.resolves({
      status: 'ok',
      errorCode: null,
      error: null,
      proof: { revocationTagB64: replacementTag, expiryMs: now + 20 * DURATION.DAYS },
      accountExpiryMs: null,
      accountAutoRenewing: true,
      accountGracePeriodMs: 0,
    });
    // The renewal target asks for nothing, as it does for a device holding no usable proof once the
    // access expiry has passed.
    Sinon.stub(UserConfigWrapperActions, 'getProRenewalTarget').resolves(null);
    setProConfig = Sinon.stub(UserConfigWrapperActions, 'setProConfig').resolves();
    Sinon.stub(UserConfigWrapperActions, 'setProAccessExpiry').resolves();
    Sinon.stub(UserConfigWrapperActions, 'setProAutoRenewing').resolves();
    Sinon.stub(UserConfigWrapperActions, 'setProGracePeriod').resolves();
    Sinon.stub(ProRevocationCache, 'isB64HashListed').returns(false);
    holdProof({ revocationTagB64: ourTag, expiryMs: now - DURATION.DAYS });
  });

  afterEach(() => {
    Sinon.restore();
  });

  it('requests and stores a proof when the renewal target asks for none', async () => {
    expect(ProBackendData.requestProProofNow()).to.eq(true);
    await settle();

    expect(generateProProof.callCount).to.eq(1);
    expect(setProConfig.callCount).to.eq(1);
  });

  it('sends at most one request a minute', async () => {
    expect(ProBackendData.requestProProofNow()).to.eq(true);
    await settle();
    now += 59 * DURATION.SECONDS;
    expect(ProBackendData.requestProProofNow()).to.eq(false);
    now += DURATION.SECONDS;
    expect(ProBackendData.requestProProofNow()).to.eq(true);
    await settle();

    expect(generateProProof.callCount).to.eq(2);
  });

  it('sends nothing when Pro is off', () => {
    TestUtils.stubWindow('sessionBooleanFeatureFlags', { proAvailable: false, debug: {} } as any);

    expect(ProBackendData.requestProProofNow()).to.eq(false);
    expect(generateProProof.callCount).to.eq(0);
  });
});
