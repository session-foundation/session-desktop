import Sinon from 'sinon';
import { expect } from 'chai';

import { TestUtils } from '../../../test-utils';
import { UserUtils } from '../../../../session/utils';
import * as UserConfigInterface from '../../../../webworker/workers/browser/libsession/libsession_worker_userconfig_interface';
import { SettingsKey } from '../../../../data/settings-key';

const { UserConfigWrapperActions } = UserConfigInterface;

const storedMasterKeyHex = 'ab'.repeat(64);
const derivedMasterKeyHex = 'cd'.repeat(64);

describe('getProMasterKeyHex', () => {
  let generateProMasterKey: Sinon.SinonStub;
  let createOrUpdateItem: Sinon.SinonStub;

  beforeEach(() => {
    generateProMasterKey = Sinon.stub(UserConfigWrapperActions, 'generateProMasterKey').resolves({
      proMasterKeyHex: derivedMasterKeyHex,
    } as any);
    Sinon.stub(UserUtils, 'getUserEd25519Seed').resolves(new Uint8Array(32));
    createOrUpdateItem = TestUtils.stubData('createOrUpdateItem').resolves();
  });

  afterEach(() => {
    Sinon.restore();
  });

  it('returns the stored key without deriving or writing one', async () => {
    TestUtils.stubData('getItemById').resolves({
      id: SettingsKey.proMasterKeyHex,
      value: storedMasterKeyHex,
    });

    expect(await UserUtils.getProMasterKeyHex()).to.eq(storedMasterKeyHex);
    expect(generateProMasterKey.callCount).to.eq(0);
    expect(createOrUpdateItem.callCount).to.eq(0);
  });

  it('derives and stores the key when none is stored', async () => {
    TestUtils.stubData('getItemById').resolves(undefined);

    expect(await UserUtils.getProMasterKeyHex()).to.eq(derivedMasterKeyHex);
    expect(generateProMasterKey.callCount).to.eq(1);
    expect(
      createOrUpdateItem.calledOnceWith({
        id: SettingsKey.proMasterKeyHex,
        value: derivedMasterKeyHex,
      })
    ).to.eq(true);
  });
});

describe('getProRotatingPrivateKeyHex', () => {
  let deriveProRotatingKey: Sinon.SinonStub;

  beforeEach(() => {
    deriveProRotatingKey = Sinon.stub(UserConfigWrapperActions, 'deriveProRotatingKey').resolves({
      rotatingSeedHex: '00',
      rotatingPrivKeyHex: 'ef'.repeat(64),
    } as any);
  });

  afterEach(() => {
    Sinon.restore();
  });

  function storeProConfig(proConfig: unknown) {
    Sinon.stub(UserConfigInterface, 'getCachedUserConfig').returns({
      proConfig,
    } as unknown as ReturnType<typeof UserConfigInterface.getCachedUserConfig>);
  }

  it('returns the key that the stored proof authorizes', async () => {
    const rotatingPrivKeyHex = '12'.repeat(64);
    storeProConfig({ rotatingPrivKeyHex, proProof: {} });

    expect(await UserUtils.getProRotatingPrivateKeyHex()).to.eq(rotatingPrivKeyHex);
  });

  it('returns no key, and derives none, when no proof is stored', async () => {
    storeProConfig(null);

    expect(await UserUtils.getProRotatingPrivateKeyHex()).to.eq(null);
    expect(deriveProRotatingKey.callCount).to.eq(0);
  });
});
