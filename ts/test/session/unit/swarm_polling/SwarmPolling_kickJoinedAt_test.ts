import { expect } from 'chai';
import { describe } from 'mocha';
import Sinon from 'sinon';
import {
  GroupPubkeyType,
  MultiEncryptWrapperNode,
  PubkeyType,
  UserGroupsWrapperNode,
} from 'libsession_util_nodejs';

import { ConversationTypeEnum } from '../../../../models/types';
import { getSwarmPollingInstance } from '../../../../session/apis/snode_api';
import { SnodeNamespaces } from '../../../../session/apis/snode_api/namespaces';
import { ConvoHub } from '../../../../session/conversations';
import { getSodiumNode } from '../../../../node/sodiumNode';
import { UserUtils } from '../../../../session/utils';
import { LibSessionUtil } from '../../../../session/utils/libsession/libsession_utils';
import { SessionUtilConvoInfoVolatile } from '../../../../session/utils/libsession/libsession_utils_convo_info_volatile';
import { concatUInt8Array } from '../../../../session/crypto';
import { fromArrayBufferToBase64, stringToUint8Array } from '../../../../session/utils/String';
import { GroupV2Receiver } from '../../../../receiver/groupv2/handleGroupV2Message';
import * as conversationInteractions from '../../../../interactions/conversationInteractions';
import * as libsessionWorker from '../../../../webworker/workers/browser/libsession_worker_interface';
import { BlockedNumberController } from '../../../../util';
import { TestUtils } from '../../../test-utils';

/**
 * A kick is stored in the group's revoked namespace and stamped with the keys generation it was
 * made at. Handling it clears the group's fetched hashes, so once the member is invited back the
 * poll fetches the same kick again. If the re-invite was made while a rekey was pending, it rekeys
 * into the generation the kick was stamped with, and the generation check alone would remove the
 * member again. These tests drive the kick through the poller's revoked-message handler, with the
 * real multi-encryption and the real user groups config, and the invite through the receiver.
 */
describe('a kick stored before this device last joined the group', () => {
  const minute = 60 * 1000;
  let userGroups: UserGroupsWrapperNode;
  let groupPk: GroupPubkeyType;
  let groupSecretKey: Uint8Array;
  let memberPk: PubkeyType;
  let memberX25519: Uint8Array;
  let inviterPk: PubkeyType;
  let currentGen: number;
  let deleteGroup: Sinon.SinonStub;

  /** A kick for the member at `gen`, as the swarm returns it, stored at `storedAt`. */
  function kickStoredAt(storedAt: number | undefined, gen: number) {
    const encrypted = MultiEncryptWrapperNode.multiEncrypt({
      messages: [concatUInt8Array(memberX25519, stringToUint8Array(`${gen}`))],
      recipients: [memberX25519],
      ed25519SecretKey: groupSecretKey,
      domain: 'SessionGroupKickedMessage',
    });
    return {
      hash: `kick-${gen}-${storedAt}`,
      expiration: Date.now() + 14 * 24 * 60 * minute,
      data: fromArrayBufferToBase64(encrypted),
      storedAt: storedAt as number,
      namespace: SnodeNamespaces.ClosedGroupRevokedRetrievableMessages,
    };
  }

  async function poll(kick: ReturnType<typeof kickStoredAt>) {
    await getSwarmPollingInstance().handleRevokedMessages({
      revokedMessages: [kick],
      groupPk,
      type: ConversationTypeEnum.GROUPV2,
    });
  }

  /** An invite from the inviter, signed by the group at `signedAt`, received by the member. */
  async function inviteSignedAt(signedAt: number) {
    const sodium = await getSodiumNode();
    const adminSignature = sodium.crypto_sign_detached(
      stringToUint8Array(`INVITE${memberPk}${signedAt}`),
      groupSecretKey
    );
    await GroupV2Receiver.handleGroupUpdateMessage({
      updateMessage: {
        inviteMessage: {
          groupSessionId: groupPk,
          name: 'group',
          memberAuthData: new Uint8Array(100),
          adminSignature,
        },
      },
      source: inviterPk,
      senderIdentity: '',
      signatureTimestamp: signedAt,
      messageHash: '',
      expireUpdate: null,
    } as any);
  }

  function joinedAtSeconds() {
    return userGroups.getGroup(groupPk)?.joinedAtSeconds;
  }

  beforeEach(async () => {
    TestUtils.stubWindowLog();
    TestUtils.stubWindow('inboxStore', undefined);
    const member = await TestUtils.generateUserKeyPairs();
    const admin = await TestUtils.generateUserKeyPairs();
    memberPk = member.x25519KeyPair.pubkeyHex;
    memberX25519 = member.x25519KeyPair.pubKey.slice(1);
    inviterPk = admin.x25519KeyPair.pubkeyHex;
    const created = new UserGroupsWrapperNode(admin.ed25519KeyPair.privateKey, null).createGroup();
    groupPk = created.pubkeyHex;
    groupSecretKey = created.secretKey!;
    userGroups = new UserGroupsWrapperNode(member.ed25519KeyPair.privateKey, null);
    currentGen = 0;

    Sinon.stub(UserUtils, 'getOurPubKeyStrFromCache').returns(memberPk);
    Sinon.stub(UserUtils, 'getUserED25519KeyPairBytes').resolves({
      pubKeyBytes: member.ed25519KeyPair.publicKey,
      privKeyBytes: member.ed25519KeyPair.privateKey,
    });
    Sinon.stub(libsessionWorker, 'callLibSessionWorker').callsFake(
      async ([wrapper, fn, ...args]: any) => {
        if (wrapper === 'UserGroupsConfig') {
          return (userGroups as any)[fn](...args);
        }
        if (wrapper === 'MultiEncrypt') {
          return (MultiEncryptWrapperNode as any)[fn](...args);
        }
        if (fn === 'keyGetCurrentGen') {
          return currentGen;
        }
        if (fn === 'swarmVerifySubAccount') {
          return true;
        }
        return undefined;
      }
    );

    // Applying a kick removes the group and keeps it in the user groups config marked kicked.
    deleteGroup = Sinon.stub().callsFake(async (pk: GroupPubkeyType) => {
      userGroups.markGroupKicked(pk);
    });
    const convo = {
      setActiveAt: Sinon.stub(),
      setDidApproveMe: Sinon.stub().resolves(),
      setOriginConversationID: Sinon.stub().resolves(),
      getRealSessionUsername: Sinon.stub().returns('group'),
      setNonPrivateNameNoCommit: Sinon.stub(),
      markAsUnread: Sinon.stub().resolves(),
      commit: Sinon.stub().resolves(),
    };
    Sinon.stub(ConvoHub, 'use').returns({
      get: () => undefined,
      getOrCreateAndWait: async () => convo,
      deleteGroup,
    } as any);
    Sinon.stub(BlockedNumberController, 'isBlocked').returns(false);
    Sinon.stub(LibSessionUtil, 'saveDumpsToDb').resolves();
    Sinon.stub(SessionUtilConvoInfoVolatile, 'insertConvoFromDBIntoWrapperAndRefresh').resolves();
    Sinon.stub(conversationInteractions, 'deleteAllMessagesByConvoIdNoConfirmation').resolves();
  });

  afterEach(() => {
    Sinon.restore();
  });

  /** The member is in the group, joined at `joinedAt`, holding keys generation `gen`. */
  function memberJoinedAt(joinedAt: number, gen: number) {
    userGroups.setGroup({
      pubkeyHex: groupPk,
      joinedAtSeconds: Math.floor(joinedAt / 1000),
      name: 'group',
      priority: 0,
      secretKey: null,
      authData: new Uint8Array(100),
      invitePending: false,
      disappearingTimerSeconds: null,
    });
    currentGen = gen;
  }

  it('ignores a kick stored before the join time even when its generation would apply it', async () => {
    const joinedAt = Date.now() - 10 * minute;
    memberJoinedAt(joinedAt, 1);

    await poll(kickStoredAt(joinedAt - minute, 1));

    expect(deleteGroup.callCount).to.eq(0);
  });

  it('applies a kick stored after the join time', async () => {
    const joinedAt = Date.now() - 10 * minute;
    memberJoinedAt(joinedAt, 1);

    await poll(kickStoredAt(joinedAt + minute, 1));

    expect(deleteGroup.callCount).to.eq(1);
  });

  it('applies a kick when the swarm gave no stored time', async () => {
    const joinedAt = Date.now() - 10 * minute;
    memberJoinedAt(joinedAt, 1);

    await poll(kickStoredAt(undefined, 1));

    expect(deleteGroup.callCount).to.eq(1);
  });

  it('applies a kick when there is no join time', async () => {
    memberJoinedAt(0, 1);
    expect(joinedAtSeconds(), 'PREMISE: no join time').to.eq(0);

    await poll(kickStoredAt(Date.now() - 10 * minute, 1));

    expect(deleteGroup.callCount).to.eq(1);
  });

  it('a re-invite after a kick sets the join time, so the old kick fetched again is ignored while the invite is pending', async () => {
    const firstInvite = Date.now() - 30 * minute;
    await inviteSignedAt(firstInvite);
    expect(joinedAtSeconds()).to.eq(Math.floor(firstInvite / 1000));
    currentGen = 1;

    const oldKick = kickStoredAt(firstInvite + 10 * minute, 1);
    await poll(oldKick);
    expect(deleteGroup.callCount, 'PREMISE: the kick applies the first time').to.eq(1);
    expect(userGroups.getGroup(groupPk)?.kicked).to.eq(true);

    // The re-invite comes from someone this device has not approved, so it stays pending. The new
    // keys have not been merged yet, so the old kick's generation is not below the current one.
    const reInvite = Date.now() - 5 * minute;
    await inviteSignedAt(reInvite);
    currentGen = 0;
    expect(joinedAtSeconds()).to.eq(Math.floor(reInvite / 1000));
    expect(userGroups.getGroup(groupPk)?.invitePending).to.eq(true);

    await poll(oldKick);
    expect(deleteGroup.callCount, 'the old kick is ignored').to.eq(1);

    await poll(kickStoredAt(reInvite + minute, 1));
    expect(deleteGroup.callCount, 'a kick after the re-invite applies').to.eq(2);
  });

  it('takes the join time from when the invite was signed, so a kick stored before the invite arrived still applies', async () => {
    const signedAt = Date.now() - 10 * minute;
    await inviteSignedAt(signedAt);
    currentGen = 1;

    await poll(kickStoredAt(signedAt + minute, 1));

    expect(deleteGroup.callCount).to.eq(1);
  });
});
