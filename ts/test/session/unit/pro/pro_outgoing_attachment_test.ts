import Sinon from 'sinon';
import { expect } from 'chai';

import { SignalService } from '../../../../protobuf';
import { VisibleMessage } from '../../../../session/messages/outgoing/visibleMessage/VisibleMessage';
import { TypingMessage } from '../../../../session/messages/outgoing/controlMessage/TypingMessage';
import { OutgoingUserProfile } from '../../../../types/message';
import { UserUtils } from '../../../../session/utils';
import * as UserConfigInterface from '../../../../webworker/workers/browser/libsession/libsession_worker_userconfig_interface';
import { uuidV4 } from '../../../../util/uuid';
import { buildSyncMessage } from '../../../../session/utils/sync/syncUtils';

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

  describe('sync copy', () => {
    const ourPubkey = `05${'00'.repeat(32)}`;

    function syncCopy(
      userProfile: OutgoingUserProfile | null,
      sentProMessage: SignalService.ProMessage | null = proMessage({
        profileBitset: 1,
        messageBitset: 0,
      })
    ) {
      const copy = buildSyncMessage(
        uuidV4(),
        new SignalService.DataMessage({ body: 'body' }),
        ourPubkey,
        Date.now(),
        { expirationType: 'unknown', expirationTimer: 0, messageExpirationFromRetrieve: null },
        sentProMessage,
        userProfile
      );
      if (!copy) {
        throw new Error('expected a sync copy');
      }
      return SignalService.Content.decode(copy.plainTextBuffer());
    }

    it('carries our profile and its Pro features when it is a message to Note to Self', () => {
      const content = syncCopy(profile);
      expect(content.dataMessage?.profile?.displayName).to.eq('Jane');
      expect(content.proMessage?.proof).to.not.eq(null);
      expect(Number(content.proMessage?.profileBitset)).to.eq(1);
    });

    it('carries no profile but keeps the Pro data of a message sent to someone else', () => {
      const content = syncCopy(null);
      expect(content.dataMessage?.profile ?? null).to.eq(null);
      expect(content.proMessage?.proof).to.not.eq(null);
      expect(Number(content.proMessage?.profileBitset)).to.eq(1);
      expect(Number(content.proMessage?.messageBitset)).to.eq(0);
    });

    it('carries no Pro data when the message sent to someone else had none', () => {
      const content = syncCopy(null, null);
      expect(content.proMessage ?? null).to.eq(null);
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
