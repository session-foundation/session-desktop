import Sinon from 'sinon';
import { expect } from 'chai';
import type { DecodedPro } from 'libsession_util_nodejs';

import { SogsDecodedEnvelope, SwarmDecodedEnvelope } from '../../../../receiver/types';
import { ProRevocationCache } from '../../../../session/revocation_list/pro_revocation_list';
import { DURATION } from '../../../../session/constants';

function decodedPro(expiryMs: number): DecodedPro {
  return {
    proStatus: 'ValidOrExpired',
    proProof: {
      expiryMs,
      revocationTagB64: 'QJGEFg4+FQkDzqeoWW5ghObbGB0IR/TTs4ve1MHzL9I=',
    },
    proMessageBitset: 1n,
    proProfileBitset: 0n,
  } as unknown as DecodedPro;
}

const baseArgs = {
  id: 'id',
  source: '05'.padEnd(66, '0'),
  senderIdentity: '',
  contentDecrypted: new Uint8Array(),
  receivedAtMs: Date.now(),
  messageHash: '',
  messageExpirationFromRetrieve: null,
};

describe('BaseDecodedEnvelope.proProofEntitlesFeaturesAtSentTime', () => {
  let isRevoked: Sinon.SinonStub;

  beforeEach(() => {
    isRevoked = Sinon.stub(ProRevocationCache, 'isB64HashRevokedAtMs').returns(false);
  });

  afterEach(() => {
    Sinon.restore();
  });

  it('entitles a message sent before its proof expired, even though the proof has expired now', () => {
    const expiryMs = Date.now() - 2 * DURATION.DAYS;
    const envelope = new SwarmDecodedEnvelope({
      ...baseArgs,
      sentAtMs: expiryMs - DURATION.DAYS,
      decodedPro: decodedPro(expiryMs),
    });
    expect(envelope.proProofEntitlesFeaturesAtSentTime()).to.eq(true);
  });

  it('does not entitle a message sent after its proof expired', () => {
    const expiryMs = Date.now() - 2 * DURATION.DAYS;
    const envelope = new SwarmDecodedEnvelope({
      ...baseArgs,
      sentAtMs: expiryMs + DURATION.SECONDS,
      decodedPro: decodedPro(expiryMs),
    });
    expect(envelope.proProofEntitlesFeaturesAtSentTime()).to.eq(false);
  });

  it('judges a community message at its posted time', () => {
    const expiryMs = Date.now() - 2 * DURATION.DAYS;
    const postedBefore = new SogsDecodedEnvelope({
      ...baseArgs,
      serverId: 1,
      sentAtMs: expiryMs - DURATION.HOURS,
      decodedPro: decodedPro(expiryMs),
    });
    const postedAfter = new SogsDecodedEnvelope({
      ...baseArgs,
      serverId: 2,
      sentAtMs: expiryMs + DURATION.HOURS,
      decodedPro: decodedPro(expiryMs),
    });
    expect(postedBefore.proProofEntitlesFeaturesAtSentTime()).to.eq(true);
    expect(postedAfter.proProofEntitlesFeaturesAtSentTime()).to.eq(false);
  });

  it('does not entitle a message whose proof is revoked', () => {
    isRevoked.returns(true);
    const envelope = new SwarmDecodedEnvelope({
      ...baseArgs,
      sentAtMs: Date.now(),
      decodedPro: decodedPro(Date.now() + DURATION.DAYS),
    });
    expect(envelope.proProofEntitlesFeaturesAtSentTime()).to.eq(false);
  });

  it('judges revocation at the sent time', () => {
    const sentAtMs = Date.now() - DURATION.HOURS;
    const envelope = new SwarmDecodedEnvelope({
      ...baseArgs,
      sentAtMs,
      decodedPro: decodedPro(Date.now() + DURATION.DAYS),
    });
    envelope.proProofEntitlesFeaturesAtSentTime();
    expect(isRevoked.calledOnceWith(Sinon.match.string, sentAtMs)).to.eq(true);
  });

  it('does not entitle a message whose proof failed to verify', () => {
    const envelope = new SwarmDecodedEnvelope({
      ...baseArgs,
      sentAtMs: Date.now(),
      decodedPro: { ...decodedPro(Date.now() + DURATION.DAYS), proStatus: 'Invalid' },
    });
    expect(envelope.proProofEntitlesFeaturesAtSentTime()).to.eq(false);
  });
});
