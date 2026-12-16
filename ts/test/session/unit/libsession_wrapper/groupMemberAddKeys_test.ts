import chai from 'chai';
import { afterEach, beforeEach, describe } from 'mocha';
import Sinon from 'sinon';
import {
  GroupPubkeyType,
  MetaGroupWrapperNode,
  PubkeyType,
  UserGroupsWrapperNode,
} from 'libsession_util_nodejs';

import { TestUtils } from '../../../test-utils';
import { UserUtils } from '../../../../session/utils';
import * as libsessionWorker from '../../../../webworker/workers/browser/libsession_worker_interface';
import { UserGroupsWrapperActions } from '../../../../webworker/workers/browser/libsession_worker_interface';
import { LibSessionUtil } from '../../../../session/utils/libsession/libsession_utils';
import { ConvoHub } from '../../../../session/conversations';
import { ClosedGroup } from '../../../../session/group/closed-group';
import { DisappearingMessages } from '../../../../session/disappearing_messages';
import { GroupUpdateMessageFactory } from '../../../../session/messages/message_factory/group/groupUpdateMessageFactory';
import { StoreGroupRequestFactory } from '../../../../session/apis/snode_api/factories/StoreGroupRequestFactory';
import { GroupPendingRemovals } from '../../../../session/utils/job_runners/jobs/GroupPendingRemovalsJob';
import { GroupInvite } from '../../../../session/utils/job_runners/jobs/GroupInviteJob';
import { GroupSync } from '../../../../session/utils/job_runners/jobs/GroupSyncJob';
import { RunJobResult } from '../../../../session/utils/job_runners/PersistedJob';
import { StoreGroupKeysSubRequest } from '../../../../session/apis/snode_api/SnodeRequestTypes';
import { groupInfoActions } from '../../../../state/ducks/metaGroups';
import { GroupMemberLimitStatusFetcher } from '../../../../session/group/groupMemberLimitStatus';
import { HexString } from '../../../../node/hexStrings';
import { toFixedUint8ArrayOfLength } from '../../../../types/sqlSharedTypes';

const { expect } = chai;

/**
 * These tests check which keys messages an admin's device makes when it adds members to a group.
 *
 * The group's wrapper here is the real libSession wrapper, and every call the app makes to it goes
 * through, so what the wrapper would push afterwards is what libSession itself holds pending. The
 * rest of the app around the change is stubbed.
 */
describe('Adding members to a group: the keys messages made', () => {
  const storedAt = 1_700_000_000_000;
  let groupPk: GroupPubkeyType;
  let admin: MetaGroupWrapperNode;
  let workerCalls: Array<string>;
  let pushStub: Sinon.SinonStub;

  beforeEach(async () => {
    TestUtils.stubWindowLog();
    // The change schedules a refresh of the conversation's UI on a timer. With real timers it would
    // fire during a later test, after the stubs it relies on are gone.
    Sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const adminKeys = await TestUtils.generateUserKeyPairs();
    const us = adminKeys.x25519KeyPair.pubkeyHex as PubkeyType;
    const created = new UserGroupsWrapperNode(
      adminKeys.ed25519KeyPair.privateKey,
      null
    ).createGroup();
    groupPk = created.pubkeyHex;
    admin = new MetaGroupWrapperNode({
      groupEd25519Pubkey: toFixedUint8ArrayOfLength(HexString.fromHexString(groupPk.slice(2)), 32)
        .buffer,
      groupEd25519Secretkey: created.secretKey,
      metaDumped: null,
      userEd25519Secretkey: toFixedUint8ArrayOfLength(adminKeys.ed25519KeyPair.privateKey, 64)
        .buffer,
    });
    // The admin created the group, and its first rekey has come back from the swarm.
    admin.memberConstructAndSet(us);
    admin.memberSetPromotionAccepted(us);
    admin.keyRekey();
    admin.loadKeyMessage('firstrekeyhash', admin.push().groupKeys!.data, storedAt);
    admin.metaDump();

    const group = {
      pubkeyHex: groupPk,
      secretKey: created.secretKey,
      authData: null,
      name: 'g',
      kicked: false,
      destroyed: false,
      invitePending: false,
    } as any;
    workerCalls = [];
    Sinon.stub(libsessionWorker, 'callLibSessionWorker').callsFake(
      async ([config, fn, ...args]: any) => {
        if (config === `MetaGroupConfig-${groupPk}`) {
          workerCalls.push(fn);
          return (admin as any)[fn](...args);
        }
        if (config === 'UserGroupsConfig' && fn === 'getGroup') {
          return group;
        }
        throw new Error(`no fake for ${config} ${fn}`);
      }
    );
    Sinon.stub(UserGroupsWrapperActions, 'getCachedGroup').returns(group);
    Sinon.stub(UserUtils, 'getOurPubKeyStrFromCache').returns(us);
    Sinon.stub(UserUtils, 'isUsFromCache').callsFake(pk => pk === us);

    const convo = {
      getPrivateProfileDetails: () => ({
        displayName: 'someone',
        toHexProfilePicture: () => ({ key: null, url: null }),
        getUpdatedAtSeconds: () => 0,
      }),
      setActiveAt: Sinon.stub(),
      commit: Sinon.stub().resolves(),
      triggerUIRefresh: Sinon.stub(),
    };
    Sinon.stub(ConvoHub, 'use').returns({ get: () => convo } as any);
    Sinon.stub(LibSessionUtil, 'saveDumpsToDb').resolves();
    Sinon.stub(DisappearingMessages, 'getExpireDetailsForOutgoingMessage').returns({
      expireTimer: 0,
      expirationType: 'unknown',
    } as any);
    Sinon.stub(ClosedGroup, 'addUpdateMessage').resolves({ id: 'msgid' } as any);
    Sinon.stub(GroupUpdateMessageFactory, 'getWithHistoryControlMessage').resolves(null);
    Sinon.stub(GroupUpdateMessageFactory, 'getWithoutHistoryControlMessage').resolves(null);
    Sinon.stub(StoreGroupRequestFactory, 'makeGroupMessageSubRequest').resolves([]);
    Sinon.stub(GroupPendingRemovals, 'getPendingRevokeParams').resolves({
      revokeSubRequest: null,
      unrevokeSubRequest: null,
    } as any);
    Sinon.stub(GroupInvite, 'addJob').resolves();
    // The member limit has its own tests. Checking it here would read the Pro revocation list from
    // the database, which these tests don't have.
    Sinon.stub(GroupMemberLimitStatusFetcher, 'canAdd').resolves(true);
    Sinon.stub(GroupInvite, 'debounceFailedStateForMember');
    pushStub = Sinon.stub(GroupSync, 'pushChangesToGroupSwarmIfNeeded').resolves(
      RunJobResult.Success
    );
  });

  afterEach(() => {
    Sinon.restore();
  });

  /** This is a wrapper for the group on a device of a member that is not an admin. */
  function memberWrapper(userSecretKey: Uint8Array) {
    return new MetaGroupWrapperNode({
      groupEd25519Pubkey: toFixedUint8ArrayOfLength(HexString.fromHexString(groupPk.slice(2)), 32)
        .buffer,
      groupEd25519Secretkey: null,
      metaDumped: null,
      userEd25519Secretkey: toFixedUint8ArrayOfLength(userSecretKey, 64).buffer,
    });
  }

  async function addMembers({
    withHistory,
    withoutHistory,
  }: {
    withHistory: Array<PubkeyType>;
    withoutHistory: Array<PubkeyType>;
  }) {
    const thunk = groupInfoActions.currentDeviceGroupMembersChange({
      groupPk,
      addMembersWithHistory: withHistory,
      addMembersWithoutHistory: withoutHistory,
      removeMembers: [],
      alsoRemoveMessages: false,
    });
    const state = { groups: { infos: { [groupPk]: {} }, members: { [groupPk]: [] } } };
    const result = await thunk(Sinon.stub(), () => state, undefined);
    expect(result.meta.requestStatus, 'PREMISE: the change completed').to.be.eq('fulfilled');
  }

  it('a member invited with history gets a supplemental and the group is not rekeyed', async () => {
    await addMembers({ withHistory: [TestUtils.generateFakePubKeyStr()], withoutHistory: [] });

    expect(pushStub.calledOnce, 'PREMISE: the change was pushed').to.be.true;
    expect(
      pushStub.firstCall.args[0].supplementalKeysSubRequest,
      'the supplemental is pushed'
    ).to.be.instanceOf(StoreGroupKeysSubRequest);
    expect(workerCalls, 'no rekey is asked for').to.not.include('keyRekey');
    expect(admin.push().groupKeys, 'and libSession holds no new keys message to push').to.be.null;
  });

  it('a member invited with history while a rekey is pending gets the supplemental and a rekey', async () => {
    // A removal rekeyed the group, and that rekey has not come back from the swarm yet.
    admin.keyRekey();
    expect(admin.keysRekeyPending(), 'PREMISE: a rekey is pending').to.be.true;
    const invitedKeys = await TestUtils.generateUserKeyPairs();
    const invited = invitedKeys.x25519KeyPair.pubkeyHex as PubkeyType;

    await addMembers({ withHistory: [invited], withoutHistory: [] });

    expect(pushStub.calledOnce, 'PREMISE: the change was pushed').to.be.true;
    const supplemental = pushStub.firstCall.args[0].supplementalKeysSubRequest;
    expect(supplemental, 'the supplemental is pushed').to.be.instanceOf(StoreGroupKeysSubRequest);
    expect(workerCalls, 'and a rekey is asked for').to.include('keyRekey');

    const fromSupplemental = memberWrapper(invitedKeys.ed25519KeyPair.privateKey);
    fromSupplemental.loadKeyMessage('supplementhash', supplemental.encryptedData, storedAt);
    expect(
      fromSupplemental.keyGetCurrentGen(),
      'PREMISE: the supplemental carries only the generation the admin had loaded'
    ).to.be.eq(0);
    const fromRekey = memberWrapper(invitedKeys.ed25519KeyPair.privateKey);
    fromRekey.loadKeyMessage('rekeyhash', admin.push().groupKeys!.data, storedAt);
    expect(
      fromRekey.keyGetCurrentGen(),
      'the rekey gives the invited member the pending generation'
    ).to.be.eq(1);
  });

  it('a member invited without history still rekeys the group', async () => {
    // This is the same fixture with the member added without history. It shows that the test above
    // reached the point where a rekey would be made.
    await addMembers({ withHistory: [], withoutHistory: [TestUtils.generateFakePubKeyStr()] });

    expect(pushStub.calledOnce, 'PREMISE: the change was pushed').to.be.true;
    expect(pushStub.firstCall.args[0].supplementalKeysSubRequest, 'no supplemental').to.be
      .undefined;
    expect(workerCalls, 'a rekey is asked for').to.include('keyRekey');
    expect(admin.push().groupKeys, 'and libSession holds the new keys message to push').to.not.be
      .null;
  });
});
