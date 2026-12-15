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
