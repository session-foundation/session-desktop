import Sinon from 'sinon';
import { expect } from 'chai';
import { ProWrapperNode, UserConfigWrapperNode, type ProConfig } from 'libsession_util_nodejs';

import { TestUtils } from '../../../test-utils';
import { SignalService } from '../../../../protobuf';
import { UserUtils } from '../../../../session/utils';
import { VisibleMessage } from '../../../../session/messages/outgoing/visibleMessage/VisibleMessage';
import { OutgoingUserProfile } from '../../../../types/message';
import { ProWrapperActions } from '../../../../webworker/workers/browser/libsession_worker_interface';
import * as UserConfigInterface from '../../../../webworker/workers/browser/libsession/libsession_worker_userconfig_interface';
import { MockProProofOptions } from '../../../../state/ducks/types/releasedFeaturesReduxTypes';
import { uuidV4 } from '../../../../util/uuid';
import { ProRevocationCache } from '../../../../session/revocation_list/pro_revocation_list';

const { UserConfigWrapperActions } = UserConfigInterface;

const proConfig: ProConfig = {
  rotatingPrivKeyHex: '12'.repeat(64),
  proProof: {
    expiryMs: Date.now() + 86_400_000,
    revocationTagB64: Buffer.alloc(32, 7).toString('base64'),
    rotatingPubkeyHex: '12'.repeat(32),
    signatureHex: '34'.repeat(64),
  },
};

const profile = new OutgoingUserProfile({
  displayName: 'Jane',
  profilePic: { url: null, key: null },
  updatedAtSeconds: 1,
});

// A body longer than the standard character limit, so the message itself uses a Pro feature.
const longBody = 'a'.repeat(5000);

describe('Pro badge turned off', () => {
  let wrapper: UserConfigWrapperNode;

  beforeEach(async () => {
    TestUtils.stubWindowLog();
    TestUtils.stubWindow('sessionBooleanFeatureFlags', { proAvailable: true, debug: {} } as any);
    TestUtils.stubWindow('sessionDataFeatureFlags', {
      mockProProof: MockProProofOptions.Valid,
    } as any);

    const userKeys = await TestUtils.generateUserKeyPairs();
    wrapper = new UserConfigWrapperNode(userKeys.ed25519KeyPair.privKeyBytes, null);

    Sinon.stub(UserConfigWrapperActions, 'getProConfig').resolves(proConfig);
    Sinon.stub(UserConfigWrapperActions, 'getProProfileBitset').callsFake(async () =>
      wrapper.getProProfileBitset()
    );
    Sinon.stub(ProWrapperActions, 'proFeaturesForMessage').callsFake(async args =>
      ProWrapperNode.proFeaturesForMessage(args)
    );
    Sinon.stub(ProRevocationCache, 'isB64HashEffectivelyRevoked').returns(false);
    Sinon.stub(UserConfigInterface, 'getCachedUserConfig').returns({
      proConfig,
    } as unknown as ReturnType<typeof UserConfigInterface.getCachedUserConfig>);
  });

  afterEach(() => {
    Sinon.restore();
  });

  async function sentContent(body: string) {
    const message = new VisibleMessage({
      createAtNetworkTimestamp: Date.now(),
      dbMessageIdentifier: uuidV4(),
      expirationType: 'unknown',
      expireTimer: 0,
      body,
      userProfile: profile,
      outgoingProMessageDetails: await UserUtils.getOutgoingProMessageDetails({ utf16: body }),
    });
    const plaintext = message.plainTextBuffer();
    return {
      content: SignalService.Content.decode(plaintext),
      signingKey: await UserUtils.getProRotatingPrivateKeyHexForContent(plaintext),
    };
  }

  it('leaves the profile bitset empty once the badge is turned off', () => {
    wrapper.setProBadge(true);
    expect(wrapper.getProProfileBitset()).to.eq(1n);

    wrapper.setProBadge(false);
    expect(wrapper.getProProfileBitset()).to.eq(0n);
  });

  it('sends a message with our profile with no proof and no signature', async () => {
    wrapper.setProBadge(true);
    wrapper.setProBadge(false);

    const { content, signingKey } = await sentContent('hello');

    expect(content.dataMessage?.profile?.displayName).to.eq('Jane');
    expect(content.proMessage ?? null).to.eq(null);
    expect(signingKey).to.eq(null);
  });

  it('still sends the proof and signature when the message uses a Pro message feature', async () => {
    const { content, signingKey } = await sentContent(longBody);

    expect(content.proMessage?.proof).to.not.eq(null);
    expect(Number(content.proMessage?.profileBitset)).to.eq(0);
    expect(Number(content.proMessage?.messageBitset)).to.not.eq(0);
    expect(signingKey).to.eq(proConfig.rotatingPrivKeyHex);
  });

  it('sends the proof and signature while the badge is on', async () => {
    wrapper.setProBadge(true);

    const { content, signingKey } = await sentContent('hello');

    expect(Number(content.proMessage?.profileBitset)).to.eq(1);
    expect(content.proMessage?.proof).to.not.eq(null);
    expect(signingKey).to.eq(proConfig.rotatingPrivKeyHex);
  });
});
