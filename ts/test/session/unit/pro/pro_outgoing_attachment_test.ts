import Sinon from 'sinon';
import { expect } from 'chai';

import { SignalService } from '../../../../protobuf';
import { VisibleMessage } from '../../../../session/messages/outgoing/visibleMessage/VisibleMessage';
import { TypingMessage } from '../../../../session/messages/outgoing/controlMessage/TypingMessage';
import { OutgoingUserProfile } from '../../../../types/message';
import { UserUtils } from '../../../../session/utils';
import * as UserConfigInterface from '../../../../webworker/workers/browser/libsession/libsession_worker_userconfig_interface';
import { uuidV4 } from '../../../../util/uuid';

function proMessage({
  profileBitset,
  messageBitset,
}: {
  profileBitset: number;
  messageBitset: number;
}) {
  return new SignalService.ProMessage({
    profileBitset,
    messageBitset,
    proof: {
      expiryUnixTs: 1,
      revocationTag: new Uint8Array(32),
      rotatingPublicKey: new Uint8Array(32),
      sig: new Uint8Array(64),
    },
  });
}

const profile = new OutgoingUserProfile({
  displayName: 'Jane',
  profilePic: { url: null, key: null },
  updatedAtSeconds: 1,
});

function visibleMessage(args: {
  userProfile: OutgoingUserProfile | null;
  outgoingProMessageDetails: SignalService.ProMessage | null;
}) {
  return new VisibleMessage({
    createAtNetworkTimestamp: Date.now(),
    dbMessageIdentifier: uuidV4(),
    expirationType: 'unknown',
    expireTimer: 0,
    body: 'body',
    ...args,
  });
}

function decodedProMessage(message: { plainTextBuffer: () => Uint8Array }) {
  return SignalService.Content.decode(message.plainTextBuffer()).proMessage ?? null;
}

describe('Outgoing Pro data', () => {
  afterEach(() => {
    Sinon.restore();
  });

  describe('proof attachment', () => {
    it('includes the proof on a message carrying a profile with only profile features', () => {
      const message = visibleMessage({
        userProfile: profile,
        outgoingProMessageDetails: proMessage({ profileBitset: 1, messageBitset: 0 }),
      });
      expect(decodedProMessage(message)?.proof).to.not.eq(null);
    });

    it('drops the proof from a message without a profile that uses no Pro message feature', () => {
      const message = visibleMessage({
        userProfile: null,
        outgoingProMessageDetails: proMessage({ profileBitset: 1, messageBitset: 0 }),
      });
      expect(decodedProMessage(message)).to.eq(null);
    });

    it('includes the proof on a message without a profile that uses a Pro message feature', () => {
      const message = visibleMessage({
        userProfile: null,
        outgoingProMessageDetails: proMessage({ profileBitset: 1, messageBitset: 1 }),
      });
      const decoded = decodedProMessage(message);
      expect(decoded?.proof).to.not.eq(null);
      expect(Number(decoded?.messageBitset)).to.eq(1);
    });
  });

  describe('getProRotatingPrivateKeyHexForContent', () => {
    const rotatingPrivKeyHex = '12'.repeat(64);

    beforeEach(() => {
      Sinon.stub(UserConfigInterface, 'getCachedUserConfig').returns({
        proConfig: { rotatingPrivKeyHex, proProof: { rotatingPubkeyHex: '00'.repeat(32) } },
      } as unknown as ReturnType<typeof UserConfigInterface.getCachedUserConfig>);
    });

    it('returns the key for content that carries a proof', async () => {
      const message = visibleMessage({
        userProfile: profile,
        outgoingProMessageDetails: proMessage({ profileBitset: 1, messageBitset: 0 }),
      });
      expect(
        await UserUtils.getProRotatingPrivateKeyHexForContent(message.plainTextBuffer())
      ).to.eq(rotatingPrivKeyHex);
    });

    it('returns no key for content without a proof, even when a proof is stored', async () => {
      const visible = visibleMessage({ userProfile: profile, outgoingProMessageDetails: null });
      const typing = new TypingMessage({
        createAtNetworkTimestamp: Date.now(),
        dbMessageIdentifier: uuidV4(),
        isTyping: true,
      });
      expect(
        await UserUtils.getProRotatingPrivateKeyHexForContent(visible.plainTextBuffer())
      ).to.eq(null);
      expect(await UserUtils.getProRotatingPrivateKeyHexForContent(typing.plainTextBuffer())).to.eq(
        null
      );
    });
  });
});
