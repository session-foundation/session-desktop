import Sinon from 'sinon';
import { expect } from 'chai';
import { from_hex } from 'libsodium-wrappers-sumo';

import { SignalService } from '../../../../protobuf';
import { UserUtils } from '../../../../session/utils';
import { DURATION } from '../../../../session/constants';
import { SettingsKey } from '../../../../data/settings-key';
import { TestUtils } from '../../../test-utils';
import * as UserConfigInterface from '../../../../webworker/workers/browser/libsession/libsession_worker_userconfig_interface';

const { UserConfigWrapperActions } = UserConfigInterface;

const PERIOD_MS = DURATION.WEEKS;
const proMasterKeyHex = 'ab'.repeat(64);

// A stand-in for libsession's derivation: one key pair per 7-day period, whose public key encodes the
// period number so a test can tell which period a key came from.
function pubkeyHexForPeriod(period: number) {
  return period.toString(16).padStart(64, '0');
}
function privKeyHexForPeriod(period: number) {
  return `${'5e'.repeat(32)}${pubkeyHexForPeriod(period)}`;
}
function periodOf(ms: number) {
  return Math.floor(ms / PERIOD_MS);
}

// Three days into period 2900, so earlier periods are reached by stepping back whole weeks.
const sigTimestampMs = 2900 * PERIOD_MS + 3 * DURATION.DAYS;
const sigPeriod = periodOf(sigTimestampMs);

function contentWithProofFrom(proofPeriod: number) {
  return SignalService.Content.encode(
    new SignalService.Content({
      sigTimestamp: sigTimestampMs,
      proMessage: new SignalService.ProMessage({
        profileBitset: 1,
        messageBitset: 0,
        proof: {
          expiryUnixTs: 1,
          revocationTag: new Uint8Array(32),
          rotatingPublicKey: from_hex(pubkeyHexForPeriod(proofPeriod)),
          sig: new Uint8Array(64),
        },
      }),
    })
  ).finish();
}

describe('getProRotatingPrivateKeyHexForContent on a resend', () => {
  let deriveProRotatingKey: Sinon.SinonStub;

  beforeEach(() => {
    deriveProRotatingKey = Sinon.stub(UserConfigWrapperActions, 'deriveProRotatingKey').callsFake(
      async ({ nowMs }: { nowMs: number }) =>
        ({
          rotatingSeedHex: '5e'.repeat(32),
          rotatingPrivKeyHex: privKeyHexForPeriod(periodOf(nowMs)),
        }) as any
    );
    TestUtils.stubData('getItemById').resolves({
      id: SettingsKey.proMasterKeyHex,
      value: proMasterKeyHex,
    });
  });

  afterEach(() => {
    Sinon.restore();
  });

  function storeProofFrom(period: number | null) {
    Sinon.stub(UserConfigInterface, 'getCachedUserConfig').returns({
      proConfig:
        period === null
          ? null
          : {
              rotatingPrivKeyHex: privKeyHexForPeriod(period),
              proProof: { rotatingPubkeyHex: pubkeyHexForPeriod(period) },
            },
    } as unknown as ReturnType<typeof UserConfigInterface.getCachedUserConfig>);
  }

  it('signs with the stored key, deriving none, when the content carries the stored proof', async () => {
    storeProofFrom(sigPeriod - 1);

    expect(
      await UserUtils.getProRotatingPrivateKeyHexForContent(contentWithProofFrom(sigPeriod - 1))
    ).to.eq(privKeyHexForPeriod(sigPeriod - 1));
    expect(deriveProRotatingKey.callCount).to.eq(0);
  });

  it('signs with the key of the proof in the content after the stored proof was renewed', async () => {
    storeProofFrom(sigPeriod + 4);

    expect(
      await UserUtils.getProRotatingPrivateKeyHexForContent(contentWithProofFrom(sigPeriod - 2))
    ).to.eq(privKeyHexForPeriod(sigPeriod - 2));
    expect(deriveProRotatingKey.args.map(([args]) => args)).to.deep.eq([
      { proMasterKeyHex, nowMs: sigTimestampMs },
      { proMasterKeyHex, nowMs: sigTimestampMs - PERIOD_MS },
      { proMasterKeyHex, nowMs: sigTimestampMs - 2 * PERIOD_MS },
    ]);
  });

  it('still signs with the matching key after our proof was cleared', async () => {
    storeProofFrom(null);

    expect(
      await UserUtils.getProRotatingPrivateKeyHexForContent(contentWithProofFrom(sigPeriod))
    ).to.eq(privKeyHexForPeriod(sigPeriod));
  });

  it('finds a key five periods before the message, and no earlier', async () => {
    storeProofFrom(null);

    expect(
      await UserUtils.getProRotatingPrivateKeyHexForContent(contentWithProofFrom(sigPeriod - 5))
    ).to.eq(privKeyHexForPeriod(sigPeriod - 5));

    deriveProRotatingKey.resetHistory();
    expect(
      await UserUtils.getProRotatingPrivateKeyHexForContent(contentWithProofFrom(sigPeriod - 6))
    ).to.eq(null);
    expect(deriveProRotatingKey.callCount).to.eq(6);
  });

  it('does not look in periods after the message was composed', async () => {
    storeProofFrom(null);

    expect(
      await UserUtils.getProRotatingPrivateKeyHexForContent(contentWithProofFrom(sigPeriod + 1))
    ).to.eq(null);
  });
});
