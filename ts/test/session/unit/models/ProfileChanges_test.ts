import { expect } from 'chai';
import Sinon from 'sinon';
import { to_hex } from 'libsodium-wrappers-sumo';
import type { ContactInfoGet } from 'libsession_util_nodejs';

import { ConversationModel } from '../../../../models/conversation';
import { ConversationTypeEnum } from '../../../../models/types';
import {
  buildPrivateProfileChangeFromContactUpdate,
  buildPrivateProfileChangeFromSwarmDataMessage,
} from '../../../../models/profile';
import { SignalService } from '../../../../protobuf';
import { ProfileManager } from '../../../../session/profile_manager/ProfileManager';
import { UserUtils } from '../../../../session/utils';
import { AvatarDownload } from '../../../../session/utils/job_runners/jobs/AvatarDownloadJob';
import { TestUtils } from '../../../test-utils';

const olderSeconds = 1797330000;
const profileSeconds = 1797330358;

const newPointer = 'http://filev2.example/file/new-avatar';
const newKey = new Uint8Array(32).fill(7);
const otherPointer = 'http://filev2.example/file/other-avatar';
const otherKey = new Uint8Array(32).fill(9);

function contactEntry(
  id: string,
  profileUpdatedSeconds: number,
  profilePicture: ContactInfoGet['profilePicture']
): ContactInfoGet {
  return {
    id,
    name: 'Alice',
    priority: 0,
    createdAtSeconds: olderSeconds,
    profileUpdatedSeconds,
    profilePicture,
    approved: true,
    approvedMe: true,
    blocked: false,
    proProfileBitset: BigInt(0),
  };
}

function dataMessageWithProfile(
  lastProfileUpdateSeconds: number,
  pointer: string,
  key: Uint8Array
): SignalService.DataMessage {
  return SignalService.DataMessage.create({
    body: 'hello',
    profile: { displayName: 'Alice', profilePicture: pointer, lastProfileUpdateSeconds },
    profileKey: key,
  });
}

describe('Contact profile changes and avatar downloads', () => {
  let convo: ConversationModel;
  let addAvatarDownloadJob: Sinon.SinonStub;
  let commit: Sinon.SinonStub;

  beforeEach(() => {
    TestUtils.stubWindowLog();
    Sinon.stub(UserUtils, 'getOurPubKeyStrFromCache').returns(TestUtils.generateFakePubKeyStr());
    addAvatarDownloadJob = Sinon.stub(AvatarDownload, 'addAvatarDownloadJob').resolves();

    convo = new ConversationModel({
      id: TestUtils.generateFakePubKeyStr(),
      type: ConversationTypeEnum.PRIVATE,
      displayNameInProfile: 'Alice',
      profileUpdatedSeconds: olderSeconds,
    } as any);
    commit = Sinon.stub(convo, 'commit').resolves();
  });

  afterEach(() => {
    Sinon.restore();
  });

  async function applyContactsConfig(entry: ContactInfoGet) {
    await ProfileManager.updateProfileOfContact(
      buildPrivateProfileChangeFromContactUpdate({
        convo,
        contact: entry,
        convoVolatileDetails: null,
      })
    );
  }

  async function applyDataMessage(dataMessage: SignalService.DataMessage) {
    const profile = buildPrivateProfileChangeFromSwarmDataMessage({
      convo,
      dataMessage,
      decodedPro: null,
    });
    if (!profile) {
      throw new Error('expected the data message to carry a profile');
    }
    await ProfileManager.updateProfileOfContact(profile);
  }

  it('queues a download when the message lands before the contacts config', async () => {
    await applyDataMessage(dataMessageWithProfile(profileSeconds, newPointer, newKey));
    // Another linked device can push the same profile timestamp before it has the new picture.
    await applyContactsConfig(contactEntry(convo.id, profileSeconds, { url: null, key: null }));

    expect(convo.getAvatarPointer()).to.eq(newPointer);
    expect(convo.getProfileKeyHex()).to.eq(to_hex(newKey));
    expect(addAvatarDownloadJob.callCount).to.eq(1);
    expect(addAvatarDownloadJob.firstCall.args[0]).to.deep.eq({ conversationId: convo.id });
  });

  it('queues a download when a contacts config without the picture lands before the message', async () => {
    // A linked device pushes the new profile timestamp before it has downloaded the new picture,
    // so the contacts config carries the timestamp from the message but no picture.
    await applyContactsConfig(contactEntry(convo.id, profileSeconds, { url: null, key: null }));
    expect(convo.getProfileUpdatedSeconds()).to.eq(profileSeconds);

    await applyDataMessage(dataMessageWithProfile(profileSeconds, newPointer, newKey));

    expect(convo.getAvatarPointer()).to.eq(newPointer);
    expect(convo.getProfileKeyHex()).to.eq(to_hex(newKey));
    expect(addAvatarDownloadJob.callCount).to.eq(1);
    expect(addAvatarDownloadJob.firstCall.args[0]).to.deep.eq({ conversationId: convo.id });
  });

  it('queues a download when the picture only arrives in a later contacts config with the same timestamp', async () => {
    await applyContactsConfig(contactEntry(convo.id, profileSeconds, { url: null, key: null }));
    await applyContactsConfig(
      contactEntry(convo.id, profileSeconds, { url: newPointer, key: newKey })
    );

    expect(convo.getAvatarPointer()).to.eq(newPointer);
    expect(addAvatarDownloadJob.callCount).to.eq(1);
  });

  it('does not replace an existing picture with a different one at the same timestamp', async () => {
    await applyDataMessage(dataMessageWithProfile(profileSeconds, newPointer, newKey));
    await applyContactsConfig(
      contactEntry(convo.id, profileSeconds, { url: otherPointer, key: otherKey })
    );

    expect(convo.getAvatarPointer()).to.eq(newPointer);
    expect(convo.getProfileKeyHex()).to.eq(to_hex(newKey));
    expect(addAvatarDownloadJob.callCount).to.eq(1);
  });

  it('does not apply a picture from an older profile', async () => {
    await applyContactsConfig(contactEntry(convo.id, profileSeconds, { url: null, key: null }));
    await applyDataMessage(dataMessageWithProfile(olderSeconds + 1, newPointer, newKey));

    expect(convo.getAvatarPointer()).to.eq(undefined);
    expect(addAvatarDownloadJob.callCount).to.eq(0);
  });

  it('does not save a contact whose profile without a picture is unchanged', async () => {
    const entry = contactEntry(convo.id, profileSeconds, { url: null, key: null });
    await applyContactsConfig(entry);
    commit.resetHistory();

    await applyContactsConfig(entry);

    expect(commit.callCount).to.eq(0);
  });

  it('does not save a contact whose profile with a picture is unchanged', async () => {
    const entry = contactEntry(convo.id, profileSeconds, { url: newPointer, key: newKey });
    await applyContactsConfig(entry);
    commit.resetHistory();
    addAvatarDownloadJob.resetHistory();

    await applyContactsConfig(entry);

    expect(commit.callCount).to.eq(0);
    expect(addAvatarDownloadJob.callCount).to.eq(0);
  });

  it('saves a newer profile timestamp even when the name and picture are unchanged', async () => {
    await applyContactsConfig(contactEntry(convo.id, profileSeconds, { url: null, key: null }));
    commit.resetHistory();

    await applyContactsConfig(contactEntry(convo.id, profileSeconds + 1, { url: null, key: null }));

    expect(convo.getProfileUpdatedSeconds()).to.eq(profileSeconds + 1);
    expect(commit.callCount).to.eq(1);
  });
});
