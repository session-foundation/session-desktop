import chai from 'chai';
import { beforeEach, describe } from 'mocha';
import Sinon from 'sinon';
import {
  GroupPubkeyType,
  MetaGroupWrapperNode,
  PubkeyType,
  UserGroupsWrapperNode,
} from 'libsession_util_nodejs';

import { ConfigRecovery } from '../../../../session/apis/snode_api/configRecovery';
import {
  MetaGroupWrapperActions,
  UserGroupsWrapperActions,
} from '../../../../webworker/workers/browser/libsession_worker_interface';
import { LibSessionUtil } from '../../../../session/utils/libsession/libsession_utils';
import { MessageSender } from '../../../../session/sending/MessageSender';
import { UserUtils } from '../../../../session/utils';
import {
  DeleteHashesFromGroupNodeSubRequest,
  StoreGroupInfoSubRequest,
  StoreGroupKeysSubRequest,
  StoreGroupMembersSubRequest,
} from '../../../../session/apis/snode_api/SnodeRequestTypes';
import { TestUtils } from '../../../test-utils';
import { ConvoHub } from '../../../../session/conversations';
import { SnodePool } from '../../../../session/apis/snode_api/snodePool';
import { SnodeAPIRetrieve } from '../../../../session/apis/snode_api/retrieveRequest';
import { SnodeNamespaces } from '../../../../session/apis/snode_api/namespaces';
import { ConfigTtlExtensionThrottle } from '../../../../session/apis/snode_api/configTtlExtensionThrottle';
import { BatchRequests } from '../../../../session/apis/snode_api/batchRequest';
import { SwarmPollingGroupConfig } from '../../../../session/apis/snode_api/swarm_polling_config/SwarmPollingGroupConfig';
import * as libsessionWorker from '../../../../webworker/workers/browser/libsession_worker_interface';
import { GroupSync } from '../../../../session/utils/job_runners/jobs/GroupSyncJob';
import { ConfigRecoveryForceRekey } from '../../../../session/apis/snode_api/configRecoveryForceRekey';
import { HexString } from '../../../../node/hexStrings';
import { toFixedUint8ArrayOfLength } from '../../../../types/sqlSharedTypes';
import { fromArrayBufferToBase64 } from '../../../../session/utils/String';

const { expect } = chai;

/**
 * Group recovery: which sub-configs go back, from what, and who may send them.
 *
 * The user-path rules are in configRecovery_test.ts and are NOT repeated here. What is specific
 * to groups is: which sub-config a hash belongs to (GroupKeys goes back only from retained bytes,
 * verbatim), and whether we are an admin or a member (a member cannot delete).
 *
 * ON "ASSERTS THAT X DOES NOT HAPPEN" TESTS — same rule as the user file. Every absence assertion
 * below is also satisfied by the path dying early, so each carries something proving it reached the
 * decision. Where a test's own premise is "it stops at a guard", the reachability anchor is the
 * paired positive test using the SAME fixture, named in the test.
 */

const INFO_HASH = 'infohash1';
const MEMBER_HASH = 'memberhash1';
const KEYS_HASH = 'keyshash1';

describe('ConfigRecovery (groups)', () => {
  let groupPk: GroupPubkeyType;
  let us: PubkeyType;
  let sendStub: Sinon.SinonStub;
  let queueGroupPushStub: Sinon.SinonStub;

  /** a clean group we are an ADMIN of, holding one hash in each of the three sub-configs */
  function stubGroup({
    secretKey = new Uint8Array(64).fill(7) as any,
    authData = null as any,
    kicked = false,
    destroyed = false,
    needsPush = false,
    infoHashes = [INFO_HASH],
    memberHashes = [MEMBER_HASH],
    keysHashes = [KEYS_HASH],
    infoParts = [new Uint8Array([1])],
    memberParts = [new Uint8Array([2])],
    infoObsolete = [] as Array<string>,
    memberObsolete = [] as Array<string>,
    retainedKeyMessages = {} as Record<string, Uint8Array>,
  } = {}) {
    Sinon.stub(UserGroupsWrapperActions, 'getGroup').resolves({
      pubkeyHex: groupPk,
      secretKey,
      authData,
      kicked,
      destroyed,
      name: 'g',
      invitePending: false,
    } as any);
    Sinon.stub(MetaGroupWrapperActions, 'needsPush').resolves(needsPush);
    Sinon.stub(MetaGroupWrapperActions, 'activeHashesByConfig').resolves({
      groupInfo: infoHashes,
      groupMember: memberHashes,
      groupKeys: keysHashes,
    });
    // Must be stubbed even for tests that are not about keys. Without it the call throws, the
    // inspection reports "could not inspect" and every keys assertion below passes through the
    // error path instead of the rule it names.
    Sinon.stub(MetaGroupWrapperActions, 'activeKeyMessages').resolves(retainedKeyMessages);
    Sinon.stub(MetaGroupWrapperActions, 'pushForRecovery').resolves({
      groupInfo: { data: infoParts, seqno: 5, hashes: infoObsolete, namespace: 12 },
      groupMember: { data: memberParts, seqno: 5, hashes: memberObsolete, namespace: 13 },
    } as any);
  }

  function stubExpiredFlag() {
    const setExpired = Sinon.stub();
    Sinon.stub(ConvoHub, 'use').returns({
      get: () => ({
        getIsExpired03Group: () => false,
        setIsExpired03Group: setExpired,
        commit: Sinon.stub().resolves(),
      }),
    } as any);
    return setExpired;
  }

  function allSubRequestsSent() {
    return sendStub.getCalls().flatMap(c => c.args[0].sortedSubRequests as Array<unknown>);
  }

  function infoStoresSent() {
    return allSubRequestsSent().filter(r => r instanceof StoreGroupInfoSubRequest);
  }

  function memberStoresSent() {
    return allSubRequestsSent().filter(r => r instanceof StoreGroupMembersSubRequest);
  }

  function keysStoresSent() {
    return allSubRequestsSent().filter(
      (r): r is StoreGroupKeysSubRequest => r instanceof StoreGroupKeysSubRequest
    );
  }

  function deleteRequestSent() {
    return allSubRequestsSent().find(
      (r): r is DeleteHashesFromGroupNodeSubRequest =>
        r instanceof DeleteHashesFromGroupNodeSubRequest
    );
  }

  beforeEach(() => {
    TestUtils.stubWindowLog();
    ConfigRecovery.resetForTesting();
    // module state keyed by swarm; without this, one test's successful extension throttles the next
    ConfigTtlExtensionThrottle.resetForTesting();
    us = TestUtils.generateFakePubKeyStr();
    groupPk = TestUtils.generateFakeClosedGroupV2PkStr();
    Sinon.stub(UserUtils, 'getOurPubKeyStrFromCache').returns(us);
    Sinon.stub(UserUtils, 'isUsFromCache').callsFake(pk => pk === us);
    Sinon.stub(LibSessionUtil, 'saveDumpsToDb').resolves();
    queueGroupPushStub = Sinon.stub(GroupSync, 'queueNewJobIfNeeded').resolves();
    // By default libSession has dropped no keys message bytes, and a returned keys hash matches the
    // one stored, so neither call changes anything.
    Sinon.stub(MetaGroupWrapperActions, 'keysUnretainedHashes').resolves([]);
    Sinon.stub(MetaGroupWrapperActions, 'keysReplaceMessageHash').resolves(false);
    sendStub = Sinon.stub(MessageSender, 'sendEncryptedDataToSnode').callsFake(
      async ({ sortedSubRequests }: any) =>
        sortedSubRequests.map(() => ({ code: 200, body: { hash: 'newhash' } })) as any
    );
  });

  afterEach(() => {
    Sinon.restore();
  });

  function detectMissing(hashes: Array<string>) {
    ConfigRecovery.recordDetection(groupPk, { status: 'conclusive', missingHashes: hashes });
  }

  it('a missing GroupInfo hash is re-stored, and GroupKeys is not flagged expired', async () => {
    // The point is that a missing groupInfo hash says nothing about the keys. An
    // implementation that treats "any group hash missing" as "the group is gone" passes nothing
    // else in this file and fails here.
    const setExpired = stubExpiredFlag();
    stubGroup();
    detectMissing([INFO_HASH]);
    ConfigRecovery.markLocalStateLevelWithSwarm(groupPk);

    const ran = await ConfigRecovery.recoverIfNeeded(groupPk);

    expect(ran, 'the group config was put back').to.be.true;
    expect(infoStoresSent().length, 'groupInfo re-stored').to.be.eq(1);
    expect(
      memberStoresSent().length,
      'and groupMember was NOT, it claimed no missing hash'
    ).to.be.eq(0);
    expect(setExpired.calledWith(true), 'and the keys hash is still there, so not expired').to.be
      .false;
  });

  it('one GroupKeys hash missing while another is PRESENT — no re-store, group not expired', async () => {
    // The reason is "we retain no bytes for it", NOT "a keys message can never be put back" —
    // this fixture holds none. A device that DOES hold them re-stores instead, which the
    // bytes-held test covers. Kept as the no-bytes case because groups predating retention are
    // real.
    stubGroup({ keysHashes: [KEYS_HASH, 'keyshash2'] });
    detectMissing([KEYS_HASH]);
    ConfigRecovery.markLocalStateLevelWithSwarm(groupPk);

    const ran = await ConfigRecovery.recoverIfNeeded(groupPk);

    expect(ran, 'nothing was restorable').to.be.false;
    expect(sendStub.called, 'and nothing was SENT — this fixture retains no bytes to send').to.be
      .false;
  });

  it('EVERY GroupKeys hash missing and NO retained bytes — no re-store attempted', async () => {
    // The group predates keys retention, so there is nothing to push back. Unchanged behaviour, but
    // note the reason: not "impossible to recover" — "not recoverable BY THIS DEVICE". A peer that
    // holds the bytes can still repair it.
    stubGroup({ retainedKeyMessages: {} });
    detectMissing([KEYS_HASH]);
    ConfigRecovery.markLocalStateLevelWithSwarm(groupPk);

    const ran = await ConfigRecovery.recoverIfNeeded(groupPk);

    expect(ran).to.be.false;
    expect(sendStub.called, 'nothing held, so nothing to send').to.be.false;
  });

  it('a missing keys hash libSession lists as unretained is not logged as unrepairable', async () => {
    // libSession drops the bytes of an older generation's keys message on purpose, so no device can
    // put it back once the swarm loses it, and the backfill never asks for it.
    const unretainedHash = 'keyshash2';
    stubGroup({ retainedKeyMessages: {}, keysHashes: [KEYS_HASH, unretainedHash] });
    (MetaGroupWrapperActions.keysUnretainedHashes as unknown as Sinon.SinonStub).resolves([
      unretainedHash,
    ]);
    stubExpiredFlag();
    detectMissing([KEYS_HASH, unretainedHash]);
    ConfigRecovery.markLocalStateLevelWithSwarm(groupPk);
    const warn = Sinon.spy(window.log, 'warn');

    await ConfigRecovery.recoverIfNeeded(groupPk);

    const unrepairable = warn
      .getCalls()
      .map(c => String(c.args[0]))
      .filter(line => line.includes('cannot repair from here'));
    expect(
      unrepairable,
      'only the hash libSession does not list as unretained is logged'
    ).to.have.length(1);
    expect(unrepairable[0]).to.match(/^ConfigRecovery: 1 GroupKeys hash/);
  });

  it('every GroupKeys hash missing but the bytes ARE held — re-store them', async () => {
    // This pins BYTES-HELD as the term, not the missing-ness: the no-bytes test above has the
    // identical missing set and does nothing. The only difference between them is the retained map.
    stubGroup({ retainedKeyMessages: { [KEYS_HASH]: new Uint8Array([9, 9]) } });
    detectMissing([KEYS_HASH]);
    ConfigRecovery.markLocalStateLevelWithSwarm(groupPk);

    const ran = await ConfigRecovery.recoverIfNeeded(groupPk);

    expect(ran, 'a member CAN put keys back, because it pushes the bytes verbatim').to.be.true;
    expect(keysStoresSent().length, 'the keys message went out').to.be.eq(1);
    expect(
      keysStoresSent()[0].encryptedData,
      'and VERBATIM — re-signing is impossible, so any transformation breaks it'
    ).to.deep.eq(new Uint8Array([9, 9]));
  });

  it('a non-admin with retained bytes repairs the keys', async () => {
    // The point of the whole change. A member cannot sign a keys message, so this only works
    // because the bytes are pushed back unchanged.
    stubGroup({
      secretKey: null,
      authData: new Uint8Array(100).fill(3),
      retainedKeyMessages: { [KEYS_HASH]: new Uint8Array([9]) },
    });
    detectMissing([KEYS_HASH]);
    ConfigRecovery.markLocalStateLevelWithSwarm(groupPk);

    expect(await ConfigRecovery.recoverIfNeeded(groupPk)).to.be.true;
    expect(keysStoresSent().length).to.be.eq(1);
    expect(deleteRequestSent(), 'a keys message supersedes nothing, so no delete ever').to.be
      .undefined;
  });

  it('a supplemental is retained and re-stored too, not dropped', async () => {
    // Storage is hash-keyed, not generation-keyed, and a generation is the full rekey PLUS every
    // supplemental issued against it — a member receiving only one of them does not get the key.
    // We cannot group by generation (the accessor carries none), so EVERY retained message goes
    // back. That is a superset of the affected generation, which is what the rule protects.
    stubGroup({
      keysHashes: [KEYS_HASH, 'supplemental1'],
      retainedKeyMessages: {
        [KEYS_HASH]: new Uint8Array([1]),
        supplemental1: new Uint8Array([2]),
      },
    });
    detectMissing([KEYS_HASH]); // only ONE reported missing

    ConfigRecovery.markLocalStateLevelWithSwarm(groupPk);
    await ConfigRecovery.recoverIfNeeded(groupPk);

    expect(
      keysStoresSent().length,
      'both go back though only one was missing — a partial generation is unusable'
    ).to.be.eq(2);
  });

  it('a FAILED keys re-store is not banked as success', async () => {
    stubGroup({ retainedKeyMessages: { [KEYS_HASH]: new Uint8Array([9]) } });
    detectMissing([KEYS_HASH]);
    ConfigRecovery.markLocalStateLevelWithSwarm(groupPk);
    sendStub.callsFake(async ({ sortedSubRequests }: any) =>
      sortedSubRequests.map(() => ({ code: 500, body: {} }))
    );

    const ran = await ConfigRecovery.recoverIfNeeded(groupPk);

    expect(ran, 'a 500 is not a repair').to.be.false;
    expect(keysStoresSent().length, 'but it was attempted — this is not an early return').to.be.eq(
      1
    );
  });

  describe('the hash the storage server returns for a re-stored keys message', () => {
    function replaceStub() {
      return MetaGroupWrapperActions.keysReplaceMessageHash as unknown as Sinon.SinonStub;
    }

    /**
     * Two keys messages are missing, and each store's answer depends on the first byte it stores.
     */
    function twoKeysMessagesAnswering(answer: (firstByte: number) => object) {
      stubGroup({
        keysHashes: [KEYS_HASH, 'supplemental1'],
        retainedKeyMessages: {
          [KEYS_HASH]: new Uint8Array([1]),
          supplemental1: new Uint8Array([2]),
        },
      });
      detectMissing([KEYS_HASH, 'supplemental1']);
      ConfigRecovery.markLocalStateLevelWithSwarm(groupPk);
      sendStub.callsFake(async ({ sortedSubRequests }: any) =>
        sortedSubRequests.map((r: StoreGroupKeysSubRequest) => answer(r.encryptedData[0]))
      );
    }

    it('is given to libSession in place of the hash that was stored, and persisted', async () => {
      stubGroup({ retainedKeyMessages: { [KEYS_HASH]: new Uint8Array([9]) } });
      detectMissing([KEYS_HASH]);
      ConfigRecovery.markLocalStateLevelWithSwarm(groupPk);
      replaceStub().resolves(true);
      const save = LibSessionUtil.saveDumpsToDb as unknown as Sinon.SinonStub;

      expect(await ConfigRecovery.recoverIfNeeded(groupPk), 'PREMISE: the keys went back').to.be
        .true;

      expect(replaceStub().args).to.be.deep.eq([[groupPk, KEYS_HASH, 'newhash']]);
      expect(save.calledAfter(replaceStub()), 'and the dump is saved after it').to.be.true;
    });

    it('is paired with the message whose store returned it', async () => {
      twoKeysMessagesAnswering(firstByte => ({
        code: 200,
        body: { hash: `returned${firstByte}` },
      }));

      await ConfigRecovery.recoverIfNeeded(groupPk);

      expect(replaceStub().args).to.have.deep.members([
        [groupPk, KEYS_HASH, 'returned1'],
        [groupPk, 'supplemental1', 'returned2'],
      ]);
    });

    it('is not given when the store returned no hash', async () => {
      twoKeysMessagesAnswering(firstByte =>
        firstByte === 1 ? { code: 200, body: {} } : { code: 200, body: { hash: '' } }
      );

      expect(await ConfigRecovery.recoverIfNeeded(groupPk), 'PREMISE: both stores landed').to.be
        .true;
      expect(replaceStub().called).to.be.false;
    });

    it('is not given for a store that failed', async () => {
      twoKeysMessagesAnswering(() => ({ code: 500, body: { hash: 'newhash' } }));

      await ConfigRecovery.recoverIfNeeded(groupPk);

      expect(keysStoresSent().length, 'PREMISE: both stores were sent').to.be.eq(2);
      expect(replaceStub().called).to.be.false;
    });

    it('is persisted even when another store in the round failed', async () => {
      // Nothing landed in full here, so the save made for a config that landed does not happen,
      // and the replaced hash would be lost with the process.
      twoKeysMessagesAnswering(firstByte =>
        firstByte === 1 ? { code: 200, body: { hash: 'returned1' } } : { code: 500, body: {} }
      );
      replaceStub().resolves(true);
      const save = LibSessionUtil.saveDumpsToDb as unknown as Sinon.SinonStub;

      expect(await ConfigRecovery.recoverIfNeeded(groupPk), 'PREMISE: not a full repair').to.be
        .false;

      expect(replaceStub().args, 'PREMISE').to.be.deep.eq([[groupPk, KEYS_HASH, 'returned1']]);
      expect(save.calledWith(groupPk)).to.be.true;
    });

    it('a failure to record it does not make the store look unsent', async () => {
      stubGroup({ retainedKeyMessages: { [KEYS_HASH]: new Uint8Array([9]) } });
      detectMissing([KEYS_HASH]);
      ConfigRecovery.markLocalStateLevelWithSwarm(groupPk);
      replaceStub().rejects(new Error('worker gone'));

      expect(await ConfigRecovery.recoverIfNeeded(groupPk)).to.be.true;
      expect(replaceStub().calledOnce, 'PREMISE: it was tried').to.be.true;
    });
  });

  it('the device holds NO GroupKeys hashes at all, so no keys question was asked', async () => {
    // Distinct from every keys hash going missing: there, the keys hashes exist and are gone.
    // Here we never had any, so a missing groupInfo hash must still be recovered normally rather
    // than the absence of keys hashes being read as "the keys are missing".
    const setExpired = stubExpiredFlag();
    stubGroup({ keysHashes: [] });
    detectMissing([INFO_HASH]);
    ConfigRecovery.markLocalStateLevelWithSwarm(groupPk);

    const ran = await ConfigRecovery.recoverIfNeeded(groupPk);

    expect(ran, 'holding no keys hashes must not block an unrelated recovery').to.be.true;
    expect(infoStoresSent().length).to.be.eq(1);
    expect(
      setExpired.calledWith(true),
      'no keys hashes held is not every keys hash missing, so no banner'
    ).to.be.false;
  });

  it('a non-admin MEMBER re-stores a clean GroupInfo whose hash is missing', async () => {
    // The trap this test exists for is asserting the store is skipped for a member. It is not:
    // a member's subaccount token carries Read+Write, and this is the whole point of member-driven
    // recovery. Assert it SUCCEEDS.
    stubGroup({ secretKey: null, authData: new Uint8Array(100).fill(3) });
    detectMissing([INFO_HASH]);
    ConfigRecovery.markLocalStateLevelWithSwarm(groupPk);

    const ran = await ConfigRecovery.recoverIfNeeded(groupPk);

    expect(ran, 'a member CAN put its own copy back').to.be.true;
    expect(infoStoresSent().length, 'the store went out').to.be.eq(1);
  });

  it('a member with an EMPTY obsolete-hash list still succeeds, and issues no delete', async () => {
    // Two traps in one test. push() hands the superseded hashes back only if !is_readonly(), so
    // an empty list is EXPECTED for a member — asserting a non-empty one would be asserting a bug.
    // And a member could not delete anyway: its token has no Delete permission.
    stubGroup({ secretKey: null, authData: new Uint8Array(100).fill(3), infoObsolete: [] });
    detectMissing([INFO_HASH]);
    ConfigRecovery.markLocalStateLevelWithSwarm(groupPk);

    const ran = await ConfigRecovery.recoverIfNeeded(groupPk);

    expect(ran, 'the re-store still succeeds').to.be.true;
    expect(
      infoStoresSent().length,
      'proving we got past the store, not that we never tried'
    ).to.be.eq(1);
    expect(deleteRequestSent(), 'and no delete is attempted').to.be.undefined;
  });

  it('a MEMBER never deletes, even given a non-empty obsolete list', async () => {
    // The test above cannot see this rule. Its fixture has an EMPTY obsolete list, so "no delete"
    // is true there whether the admin check exists or not — found by mutation: removing the check
    // left that test green. push() should never hand a member a non-empty list, so this state is
    // not reachable through the wrapper today; the check is what stops it becoming a 401 storm if
    // that ever changes. Asserting it needs a fixture the real path cannot produce, which is the
    // point: an unreachable state is exactly what a defence-in-depth check is for.
    stubGroup({
      secretKey: null,
      authData: new Uint8Array(100).fill(3),
      infoObsolete: ['oldinfo1'],
    });
    detectMissing([INFO_HASH]);
    ConfigRecovery.markLocalStateLevelWithSwarm(groupPk);

    const ran = await ConfigRecovery.recoverIfNeeded(groupPk);

    expect(ran, 'the re-store still succeeds').to.be.true;
    expect(
      infoStoresSent().length,
      'and we got past the store rather than stopping short'
    ).to.be.eq(1);
    expect(deleteRequestSent(), 'but a member has no Delete permission, so no delete goes out').to
      .be.undefined;
  });

  it('an ADMIN with a non-empty obsolete list DOES delete', async () => {
    // The reachability control for the assertion above: without this, "no delete" would also pass
    // against a group delete path that was never wired at all.
    stubGroup({ infoObsolete: ['oldinfo1'] });
    detectMissing([INFO_HASH]);
    ConfigRecovery.markLocalStateLevelWithSwarm(groupPk);

    await ConfigRecovery.recoverIfNeeded(groupPk);

    expect(
      deleteRequestSent()?.messageHashes,
      'the admin prunes what it superseded'
    ).to.have.members(['oldinfo1']);
  });

  it('a successful keys re-store CLEARS an existing expired flag, eagerly', async () => {
    // Not left to the poller's reactive clear. That fires when config messages are RECEIVED — but
    // we just re-stored messages we already hold, so we may never receive or re-handle them, and
    // the flag would sit set forever over keys that are back on the swarm.
    const setExpired = Sinon.stub();
    const commit = Sinon.stub().resolves();
    Sinon.stub(ConvoHub, 'use').returns({
      get: () => ({ getIsExpired03Group: () => true, setIsExpired03Group: setExpired, commit }),
    } as any);

    stubGroup({ retainedKeyMessages: { [KEYS_HASH]: new Uint8Array([9]) } });
    detectMissing([KEYS_HASH]);
    ConfigRecovery.markLocalStateLevelWithSwarm(groupPk);

    await ConfigRecovery.recoverIfNeeded(groupPk);

    expect(keysStoresSent().length, 'the re-store happened').to.be.eq(1);
    expect(setExpired.calledOnceWith(false), 'and the flag was cleared by it').to.be.true;
    expect(commit.called, 'and persisted').to.be.true;
  });

  it('a FAILED keys re-store leaves the expired flag alone', async () => {
    // The reachability control for the assertion above: without it, "cleared" would also pass
    // against an implementation that cleared the flag unconditionally on every attempt.
    const setExpired = Sinon.stub();
    Sinon.stub(ConvoHub, 'use').returns({
      get: () => ({
        getIsExpired03Group: () => true,
        setIsExpired03Group: setExpired,
        commit: Sinon.stub().resolves(),
      }),
    } as any);

    stubGroup({ retainedKeyMessages: { [KEYS_HASH]: new Uint8Array([9]) } });
    detectMissing([KEYS_HASH]);
    ConfigRecovery.markLocalStateLevelWithSwarm(groupPk);
    sendStub.callsFake(async ({ sortedSubRequests }: any) =>
      sortedSubRequests.map(() => ({ code: 500, body: {} }))
    );

    await ConfigRecovery.recoverIfNeeded(groupPk);

    expect(keysStoresSent().length, 'it was attempted').to.be.eq(1);
    expect(setExpired.called, 'but nothing landed, so the group is still expired').to.be.false;
  });

  it('canRepairGroupKeys: true only when bytes are actually held', async () => {
    // What the poller asks before flagging a group expired. The flag means "not recoverable by this
    // device", so holding the bytes must defer it rather than raise-then-clear.
    stubGroup({ retainedKeyMessages: { [KEYS_HASH]: new Uint8Array([9]) } });
    expect(await ConfigRecovery.canRepairGroupKeys(groupPk)).to.be.true;
    Sinon.restore();

    TestUtils.stubWindowLog();
    stubGroup({ retainedKeyMessages: {} });
    expect(await ConfigRecovery.canRepairGroupKeys(groupPk)).to.be.false;
  });

  it('all keys hashes gone and NO retained bytes -> the group is flagged EXPIRED', async () => {
    // Detection is the only thing that can raise the flag for this case. The poller's empty-fetch
    // branch cannot reach it by construction: that branch requires holding NO config hashes, and a
    // device in this state holds plenty — the hashes are exactly what told us they were missing.
    const setExpired = Sinon.stub();
    Sinon.stub(ConvoHub, 'use').returns({
      get: () => ({
        getIsExpired03Group: () => false,
        setIsExpired03Group: setExpired,
        commit: Sinon.stub().resolves(),
      }),
    } as any);

    stubGroup({ retainedKeyMessages: {} });
    detectMissing([KEYS_HASH]);
    ConfigRecovery.markLocalStateLevelWithSwarm(groupPk);

    await ConfigRecovery.recoverIfNeeded(groupPk);

    expect(setExpired.calledOnceWith(true), 'the banner is raised').to.be.true;
  });

  it('only SOME keys hashes gone -> NOT expired, even with no bytes', async () => {
    // The reachability control for the assertion above, and the point of the rule: one surviving
    // keys hash still lets a new device in, so a partial miss is not an expired group.
    const setExpired = Sinon.stub();
    Sinon.stub(ConvoHub, 'use').returns({
      get: () => ({
        getIsExpired03Group: () => false,
        setIsExpired03Group: setExpired,
        commit: Sinon.stub().resolves(),
      }),
    } as any);

    stubGroup({ keysHashes: [KEYS_HASH, 'keyshash2'], retainedKeyMessages: {} });
    detectMissing([KEYS_HASH]); // one of two
    ConfigRecovery.markLocalStateLevelWithSwarm(groupPk);

    await ConfigRecovery.recoverIfNeeded(groupPk);

    expect(setExpired.called, 'one surviving keys hash is not an expired group').to.be.false;
  });

  it('bytes held but the keys re-store FAILS -> expired after all', async () => {
    // The banner is deferred while we hold a repair in hand. Once that repair fails the keys are
    // still gone and still not back, so the user needs to know.
    const setExpired = Sinon.stub();
    Sinon.stub(ConvoHub, 'use').returns({
      get: () => ({
        getIsExpired03Group: () => false,
        setIsExpired03Group: setExpired,
        commit: Sinon.stub().resolves(),
      }),
    } as any);

    stubGroup({ retainedKeyMessages: { [KEYS_HASH]: new Uint8Array([9]) } });
    detectMissing([KEYS_HASH]);
    ConfigRecovery.markLocalStateLevelWithSwarm(groupPk);
    sendStub.callsFake(async ({ sortedSubRequests }: any) =>
      sortedSubRequests.map(() => ({ code: 500, body: {} }))
    );

    await ConfigRecovery.recoverIfNeeded(groupPk);

    expect(keysStoresSent().length, 'the repair was attempted').to.be.eq(1);
    expect(setExpired.calledWith(true), 'and having failed, the banner goes up').to.be.true;
  });

  it('a failed keys re-store does not raise the banner while a keys hash survives', async () => {
    // Expired means EVERY keys hash is gone. One still on the swarm lets a new device in, whatever
    // happened to the re-store of the other.
    const setExpired = stubExpiredFlag();
    stubGroup({
      keysHashes: [KEYS_HASH, 'keyshash2'],
      retainedKeyMessages: { [KEYS_HASH]: new Uint8Array([9]) },
    });
    detectMissing([KEYS_HASH]);
    ConfigRecovery.markLocalStateLevelWithSwarm(groupPk);
    sendStub.callsFake(async ({ sortedSubRequests }: any) =>
      sortedSubRequests.map(() => ({ code: 500, body: {} }))
    );

    await ConfigRecovery.recoverIfNeeded(groupPk);

    expect(keysStoresSent().length, 'PREMISE: the keys re-store was attempted').to.be.eq(1);
    expect(setExpired.calledWith(true), 'keyshash2 is still on the swarm').to.be.false;
  });

  it('keys that LANDED do not raise the banner because another config in the round failed', async () => {
    const setExpired = stubExpiredFlag();
    stubGroup({ retainedKeyMessages: { [KEYS_HASH]: new Uint8Array([9]) } });
    detectMissing([INFO_HASH, KEYS_HASH]);
    ConfigRecovery.markLocalStateLevelWithSwarm(groupPk);
    sendStub.callsFake(async ({ sortedSubRequests }: any) =>
      sortedSubRequests.map((r: unknown) => ({
        code: r instanceof StoreGroupKeysSubRequest ? 200 : 500,
        body: { hash: 'newhash' },
      }))
    );

    const stored = await ConfigRecovery.recoverIfNeeded(groupPk);

    expect(keysStoresSent().length, 'PREMISE: keys went back').to.be.eq(1);
    expect(infoStoresSent().length, 'PREMISE: and so did groupInfo').to.be.eq(1);
    expect(stored, 'PREMISE: the round as a whole did not store').to.be.false;
    expect(setExpired.calledWith(true), 'the keys are back on the swarm').to.be.false;
  });

  it('a batch the sender answers with nothing is inconclusive: no banner, nothing recorded', async () => {
    // The real sender, not a stub of it. A non-200 row anywhere in a batch makes the layer below
    // throw; the sender retries the whole batch and then returns nothing for it, so keys stores
    // that landed beside a failed groupInfo store come back looking like keys that did not.
    const setExpired = stubExpiredFlag();
    stubGroup({ retainedKeyMessages: { [KEYS_HASH]: new Uint8Array([9]) } });
    detectMissing([INFO_HASH, KEYS_HASH]);
    ConfigRecovery.markLocalStateLevelWithSwarm(groupPk);
    sendStub.restore();
    Sinon.stub(MessageSender, 'getMinRetryTimeout').returns(0);
    const belowSender = Sinon.stub(MessageSender, 'sendMessagesDataToSnode').rejects(
      new Error('500 for the groupInfo store')
    );

    const stored = await ConfigRecovery.recoverIfNeeded(groupPk);

    const sent = belowSender.getCalls().flatMap(c => c.args[0].sortedSubRequests as Array<unknown>);
    expect(
      sent.some(r => r instanceof StoreGroupKeysSubRequest) &&
        sent.some(r => r instanceof StoreGroupInfoSubRequest),
      'PREMISE: the keys and groupInfo stores went out in one batch'
    ).to.be.true;
    expect(stored, 'PREMISE: the round did not store').to.be.false;
    expect(setExpired.calledWith(true), 'no banner from a batch that returned nothing').to.be.false;
    expect(ConfigRecovery.barredHashCountForTesting(), 'no store recorded as landed').to.be.eq(0);
    expect(ConfigRecovery.getMissingHashes(groupPk), 'both stay to be retried').to.have.members([
      INFO_HASH,
      KEYS_HASH,
    ]);
  });

  it('bytes held only for keys messages that are NOT missing: nothing is re-sent', async () => {
    // Those bytes cannot put back the hash that is gone. Sending them anyway lands every time, so
    // it counts as progress, the backoff never grows, and the same stores go out on every poll.
    stubGroup({
      keysHashes: [KEYS_HASH, 'keyshash2'],
      retainedKeyMessages: { keyshash2: new Uint8Array([9]) },
    });
    detectMissing([KEYS_HASH]);
    ConfigRecovery.markLocalStateLevelWithSwarm(groupPk);

    await ConfigRecovery.recoverIfNeeded(groupPk);
    await ConfigRecovery.recoverIfNeeded(groupPk);

    expect(
      (MetaGroupWrapperActions.activeKeyMessages as unknown as Sinon.SinonStub).called,
      'PREMISE: the keys inspection ran and saw the retained bytes'
    ).to.be.true;
    expect(keysStoresSent().length, 'nothing that could repair the missing hash').to.be.eq(0);
  });

  it('a keys hash seen back on the swarm stops raising the banner', async () => {
    // Driven through the real retrieve and its expire sub-response, so the detection is recorded
    // by the production path. The expire body is the recursive `swarm` dict a snode returns for an
    // `extend` request: per member, `updated` hashes and an `unchanged` map, which is present
    // (possibly empty) whenever `extend` was set.
    const setExpired = stubExpiredFlag();
    stubGroup({ retainedKeyMessages: {} });
    ConfigRecovery.markLocalStateLevelWithSwarm(groupPk);
    const node = { pubkey_ed25519: 'ed', ip: '1', port: 1 } as any;

    const pollWithExpireSaying = async (held: boolean) => {
      Sinon.stub(BatchRequests, 'doUnsignedSnodeBatchRequestNoRetries').resolves([
        { code: 200, body: { messages: [], more: false, t: 1 } },
        {
          code: 200,
          body: {
            swarm: {
              snodeA: {
                expiry: 1,
                signature: 'sig',
                updated: [],
                unchanged: held ? { [KEYS_HASH]: 2 } : {},
              },
            },
          },
        },
      ]);
      await SnodeAPIRetrieve.retrieveNextMessagesNoRetries(
        node,
        groupPk,
        [{ lastHash: '', namespace: SnodeNamespaces.ClosedGroupKeys }],
        us,
        [KEYS_HASH],
        true
      );
      (BatchRequests.doUnsignedSnodeBatchRequestNoRetries as unknown as Sinon.SinonStub).restore();
      await ConfigRecovery.recoverIfNeeded(groupPk);
    };

    await pollWithExpireSaying(false);
    expect(setExpired.callCount, 'PREMISE: missing on the swarm, so the banner went up').to.be.eq(
      1
    );

    // A peer has put the keys back. The next poll that learns it is the next one to extend, an hour
    // on: reset the throttle to stand for that hour passing.
    ConfigTtlExtensionThrottle.resetForTesting();
    await pollWithExpireSaying(true);

    expect(ConfigRecovery.getMissingHashes(groupPk), 'the detection is forgotten').to.be.deep.eq(
      []
    );
    expect(setExpired.callCount, 'and the banner is not raised again').to.be.eq(1);
  });

  it('a dirty groupInfo does NOT block KEYS recovery', async () => {
    // The clean-only gate exists so local state cannot overwrite newer remote state.
    // Keys recovery replays the exact bytes the swarm already had, so it cannot overwrite anything,
    // and a pending rekey produces a NEW message at a NEW generation — which says nothing about
    // whether the retained ones are stale. Gating keys on a dirty groupInfo excluded groups in
    // active use, which is the population most likely to need them.
    stubGroup({ needsPush: true, retainedKeyMessages: { [KEYS_HASH]: new Uint8Array([9]) } });
    detectMissing([KEYS_HASH]);
    ConfigRecovery.markLocalStateLevelWithSwarm(groupPk);

    const ran = await ConfigRecovery.recoverIfNeeded(groupPk);

    expect(ran, 'keys go back even though the group is dirty').to.be.true;
    expect(keysStoresSent().length).to.be.eq(1);
  });

  it('a dirty group still blocks groupInfo/groupMember', async () => {
    // The exemption is keys-only. Info and members are re-serialised from local state, so the gate
    // is doing real work for them — without this, "dirty blocks nothing" would pass the test above.
    stubGroup({ needsPush: true });
    detectMissing([INFO_HASH]);
    ConfigRecovery.markLocalStateLevelWithSwarm(groupPk);

    const ran = await ConfigRecovery.recoverIfNeeded(groupPk);

    expect(ran).to.be.false;
    expect(infoStoresSent().length, 'GroupSync will push it under a new hash anyway').to.be.eq(0);
  });

  describe('keys backfill', () => {
    /**
     * One item of a retrieve response as the snode sends it: `timestamp`, not `storedAt`. The
     * production poller parses every item it receives against a schema that requires exactly these
     * fields and throws without them, so a poller that works on the network is the evidence for
     * this shape. `storedAt` exists only on the parsed type; a fixture written to that type passes
     * against code that reads the raw body and keeps nothing from a real snode.
     */
    type WireRetrieveItem = { hash: string; data: string; timestamp: number; expiration: number };

    // The backfill exists to capture BYTES for keys messages the swarm still holds, so that this
    // device can repair the group later. It runs proactively — by the time detection fires, the
    // message it would have fetched is gone.

    function stubBackfill({
      keysHashes = [KEYS_HASH],
      retained = {} as Record<string, Uint8Array>,
      retainedAfterMerge = null as Record<string, Uint8Array> | null,
      fetched = [] as Array<WireRetrieveItem>,
    } = {}) {
      // one node, and the network lists the same one, so every node answered means that one did
      const swarm = [{ pubkey_ed25519: 'ed', ip: '1', port: 1 }] as any;
      Sinon.stub(SnodePool, 'getSwarmFor').resolves(swarm);
      Sinon.stub(SnodePool, 'getFreshSwarmFor').resolves(swarm);
      const hashesStub = Sinon.stub(MetaGroupWrapperActions, 'activeHashesByConfig').resolves({
        groupInfo: [],
        groupMember: [],
        groupKeys: keysHashes,
      });
      // second call (after the merge) reports the post-merge state when one is given
      const keysStub = Sinon.stub(MetaGroupWrapperActions, 'activeKeyMessages');
      keysStub.onFirstCall().resolves(retained);
      keysStub.resolves(retainedAfterMerge ?? retained);
      const mergeStub = Sinon.stub(MetaGroupWrapperActions, 'metaMerge').resolves(undefined as any);
      const retrieveStub = Sinon.stub(SnodeAPIRetrieve, 'retrieveNextMessagesNoRetries').resolves([
        { code: 200, namespace: SnodeNamespaces.ClosedGroupKeys, messages: { messages: fetched } },
      ] as any);
      return { hashesStub, keysStub, mergeStub, retrieveStub };
    }

    it('bytes the backfill captured are what recovery re-stores once the swarm loses them', async () => {
      // Two production steps, nothing fed to a store by hand. The backfill fetches the message
      // while the swarm still holds it; a later poll's expire response reports it gone; the
      // recovery round then pushes back exactly the bytes the backfill captured.
      const node = { pubkey_ed25519: 'ed', ip: '1', port: 1 } as any;
      const retained: Record<string, Uint8Array> = {};
      Sinon.stub(UserGroupsWrapperActions, 'getGroup').resolves({
        pubkeyHex: groupPk,
        secretKey: new Uint8Array(64).fill(7),
        authData: null,
        kicked: false,
        destroyed: false,
      } as any);
      Sinon.stub(MetaGroupWrapperActions, 'needsPush').resolves(false);
      Sinon.stub(MetaGroupWrapperActions, 'activeHashesByConfig').resolves({
        groupInfo: [],
        groupMember: [],
        groupKeys: [KEYS_HASH],
      });
      Sinon.stub(MetaGroupWrapperActions, 'activeKeyMessages').callsFake(async () => ({
        ...retained,
      }));
      Sinon.stub(MetaGroupWrapperActions, 'metaMerge').callsFake(async (_pk, args) => {
        args.groupKeys?.forEach(m => {
          retained[m.hash] = m.data;
        });
        return args.groupKeys?.length ?? 0;
      });
      Sinon.stub(SnodePool, 'getSwarmFor').resolves([node]);
      Sinon.stub(SnodePool, 'getFreshSwarmFor').resolves([node]);
      Sinon.stub(ConvoHub, 'use').returns({ get: () => undefined } as any);
      const batchStub = Sinon.stub(BatchRequests, 'doUnsignedSnodeBatchRequestNoRetries');

      // 1. the swarm still holds it: a wire-shaped retrieve body
      batchStub.resolves([
        {
          code: 200,
          body: {
            messages: [
              { hash: KEYS_HASH, data: 'CQkJ', timestamp: 1_700_000_000_000, expiration: 2e12 },
            ],
            more: false,
            t: 1,
          },
        },
      ]);
      expect(await ConfigRecovery.backfillGroupKeysIfNeeded(groupPk), 'captured').to.be.eq(
        'captured'
      );

      // 2. a later poll: the expire response says the swarm no longer has it
      batchStub.resolves([
        { code: 200, body: { messages: [], more: false, t: 1 } },
        {
          code: 200,
          body: { swarm: { snodeA: { expiry: 1, signature: 'sig', updated: [], unchanged: {} } } },
        },
      ]);
      await SnodeAPIRetrieve.retrieveNextMessagesNoRetries(
        node,
        groupPk,
        [{ lastHash: '', namespace: SnodeNamespaces.ClosedGroupKeys }],
        us,
        [KEYS_HASH],
        true
      );
      ConfigRecovery.markLocalStateLevelWithSwarm(groupPk);
      await ConfigRecovery.recoverIfNeeded(groupPk);

      expect(
        keysStoresSent().map(r => [...r.encryptedData]),
        'the captured bytes, verbatim'
      ).to.be.deep.eq([[9, 9, 9]]);
    });

    it('does nothing when we already hold bytes for every active keys hash', async () => {
      const { retrieveStub } = stubBackfill({ retained: { [KEYS_HASH]: new Uint8Array([1]) } });

      const outcome = await ConfigRecovery.backfillGroupKeysIfNeeded(groupPk);

      expect(retrieveStub.called, 'no fetch when there is nothing to capture').to.be.false;
      expect(outcome).to.be.eq('captured');
    });

    it('fetches the keys namespace with NO last_hash and merges what comes back', async () => {
      const { retrieveStub, mergeStub } = stubBackfill({
        fetched: [{ hash: KEYS_HASH, data: 'AQID', timestamp: 111, expiration: 222 }],
        retainedAfterMerge: { [KEYS_HASH]: new Uint8Array([1]) },
      });

      await ConfigRecovery.backfillGroupKeysIfNeeded(groupPk);

      expect(retrieveStub.calledOnce, 'it fetched').to.be.true;
      const namespaces = retrieveStub.firstCall.args[2];
      expect(namespaces, 'the keys namespace, and only that').to.be.deep.eq([
        { lastHash: '', namespace: SnodeNamespaces.ClosedGroupKeys },
      ]);
      expect(mergeStub.calledOnce, 'and merged').to.be.true;
      expect(
        mergeStub.firstCall.args[1].groupKeys!.length,
        'the fetched keys message went into the merge'
      ).to.be.eq(1);
    });

    it('captures bytes from a wire-shaped retrieve body, through the real retrieve', async () => {
      // Only the network call is stubbed. The retrieve, the parse and the merge input are the
      // production code, so the body below is what the backfill really reads.
      Sinon.stub(SnodePool, 'getSwarmFor').resolves([
        { pubkey_ed25519: 'ed', ip: '1', port: 1 },
      ] as any);
      Sinon.stub(UserGroupsWrapperActions, 'getGroup').resolves({
        pubkeyHex: groupPk,
        secretKey: new Uint8Array(64).fill(7),
        authData: null,
      } as any);
      Sinon.stub(MetaGroupWrapperActions, 'activeHashesByConfig').resolves({
        groupInfo: [],
        groupMember: [],
        groupKeys: [KEYS_HASH],
      });
      const keysStub = Sinon.stub(MetaGroupWrapperActions, 'activeKeyMessages');
      keysStub.onFirstCall().resolves({});
      keysStub.resolves({ [KEYS_HASH]: new Uint8Array([1, 2, 3]) });
      const mergeStub = Sinon.stub(MetaGroupWrapperActions, 'metaMerge').resolves(1);
      const wireItem: WireRetrieveItem = {
        hash: KEYS_HASH,
        data: 'AQID',
        timestamp: 1_700_000_000_123,
        expiration: 1_702_592_000_123,
      };
      const batchStub = Sinon.stub(BatchRequests, 'doUnsignedSnodeBatchRequestNoRetries').resolves([
        { code: 200, body: { messages: [wireItem], more: false, t: 1_700_000_000_500 } },
      ]);

      const outcome = await ConfigRecovery.backfillGroupKeysIfNeeded(groupPk);

      expect(batchStub.calledOnce, 'PREMISE: the real retrieve reached the network call').to.be
        .true;
      expect(mergeStub.calledOnce, 'the wire item survived the parse and was merged').to.be.true;
      const merged = mergeStub.firstCall.args[1].groupKeys!;
      expect(merged.map(m => ({ hash: m.hash, timestampMs: m.timestampMs }))).to.be.deep.eq([
        { hash: KEYS_HASH, timestampMs: wireItem.timestamp },
      ]);
      expect([...merged[0].data], 'the bytes, decoded from base64').to.be.deep.eq([1, 2, 3]);
      expect(outcome).to.be.eq('captured');
    });

    it('PERSISTS the dump — a merge that only captures in memory dies with the process', async () => {
      // iOS hit this: retention lives in the config dump, so bytes captured by a merge that never
      // persists are gone on restart. It passes every in-process assertion either way.
      //
      // On Desktop the hazard is worse: saveDumpsToDb is stubbed in this file's beforeEach for an
      // unrelated reason, so an implementation that never persists passes the whole suite silently.
      // Hence the PREMISE assertion first — without it "saveDumpsToDb was called" is also satisfied
      // by a path that exited before the merge.
      const { mergeStub } = stubBackfill({
        fetched: [{ hash: KEYS_HASH, data: 'AQID', timestamp: 111, expiration: 222 }],
        retainedAfterMerge: { [KEYS_HASH]: new Uint8Array([1]) },
      });
      const saveStub = LibSessionUtil.saveDumpsToDb as unknown as Sinon.SinonStub;

      await ConfigRecovery.backfillGroupKeysIfNeeded(groupPk);

      expect(mergeStub.called, 'PREMISE: the merge ran at all').to.be.true;
      expect(saveStub.calledWith(groupPk), 'and the dump was persisted for this group').to.be.true;
    });

    it('fails when the fetch comes back EMPTY', async () => {
      stubBackfill({ fetched: [] });

      expect(await ConfigRecovery.backfillGroupKeysIfNeeded(groupPk)).to.be.eq('failed');
    });

    it('fails when messages ARRIVE but the bytes are still absent', async () => {
      // The one that separates "attempted and still absent" from "the fetch was empty". Both look
      // identical in any fixture where the swarm has nothing — which is the fixture above, and the
      // first one anyone writes. An implementation that only records the empty case passes that one
      // and fails this, and without this test it would refetch the same useless messages forever.
      const { mergeStub } = stubBackfill({
        fetched: [{ hash: 'someotherhash', data: 'AQID', timestamp: 111, expiration: 222 }],
        retained: {},
        retainedAfterMerge: {}, // merged something, still hold no bytes for KEYS_HASH
      });

      const outcome = await ConfigRecovery.backfillGroupKeysIfNeeded(groupPk);

      expect(mergeStub.called, 'PREMISE: it got as far as merging').to.be.true;
      expect(outcome, 'a merge that did not restore the bytes is still a failed attempt').to.be.eq(
        'failed'
      );
    });

    it('after the bar, a failed group is attempted again and can be captured', async () => {
      stubBackfill({ fetched: [] });
      expect(await ConfigRecovery.backfillGroupKeysIfNeeded(groupPk), 'failed first').to.be.eq(
        'failed'
      );

      Sinon.restore();
      TestUtils.stubWindowLog();
      Sinon.stub(LibSessionUtil, 'saveDumpsToDb').resolves();
      Sinon.stub(MetaGroupWrapperActions, 'keysUnretainedHashes').resolves([]);
      ConfigRecovery.setNowForTesting(() => Date.now() + 2 * 60 * 60 * 1000);
      stubBackfill({ retained: { [KEYS_HASH]: new Uint8Array([1]) } });

      expect(await ConfigRecovery.backfillGroupKeysIfNeeded(groupPk)).to.be.eq('captured');
    });

    it('an empty swarm is not a failure', async () => {
      // We asked nobody, so we never learned whether the bytes are obtainable. Calling it a failure
      // would let the rekey act on evidence we do not have.
      Sinon.stub(SnodePool, 'getSwarmFor').resolves([] as any);
      Sinon.stub(MetaGroupWrapperActions, 'activeHashesByConfig').resolves({
        groupInfo: [],
        groupMember: [],
        groupKeys: [KEYS_HASH],
      });
      Sinon.stub(MetaGroupWrapperActions, 'activeKeyMessages').resolves({});

      expect(await ConfigRecovery.backfillGroupKeysIfNeeded(groupPk)).to.be.eq('inconclusive');
    });

    it('does not re-attempt within the bar', async () => {
      stubBackfill({ fetched: [] });
      await ConfigRecovery.backfillGroupKeysIfNeeded(groupPk);
      const { retrieveStub } = {
        retrieveStub: SnodeAPIRetrieve.retrieveNextMessagesNoRetries as unknown as Sinon.SinonStub,
      };
      expect(retrieveStub.callCount, 'first attempt fetched').to.be.eq(1);

      expect(await ConfigRecovery.backfillGroupKeysIfNeeded(groupPk)).to.be.eq('barred');
      expect(retrieveStub.callCount, 'the second is barred, not retried').to.be.eq(1);
    });
  });

  describe('against the real libSession wrapper', () => {
    const storedAt = 1_700_000_000_000;

    /**
     * This creates a group, an admin wrapper over it, and a full rekey that the wrapper accepts.
     */
    async function realGroup() {
      const adminKeys = await TestUtils.generateUserKeyPairs();
      const created = new UserGroupsWrapperNode(
        adminKeys.ed25519KeyPair.privateKey,
        null
      ).createGroup();
      const wrapper = () =>
        new MetaGroupWrapperNode({
          groupEd25519Pubkey: toFixedUint8ArrayOfLength(
            HexString.fromHexString(created.pubkeyHex.slice(2)),
            32
          ).buffer,
          groupEd25519Secretkey: created.secretKey,
          metaDumped: null,
          userEd25519Secretkey: toFixedUint8ArrayOfLength(adminKeys.ed25519KeyPair.privateKey, 64)
            .buffer,
        });
      const author = wrapper();
      author.keyRekey();
      const rekey = author.push().groupKeys!.data;
      return { wrapper, rekey, secretKey: created.secretKey };
    }

    /** This routes the keys calls that the recovery code makes to a real wrapper. */
    function routeKeysCallsTo(real: MetaGroupWrapperNode) {
      (MetaGroupWrapperActions.keysUnretainedHashes as unknown as Sinon.SinonStub).callsFake(
        async () => real.keysUnretainedHashes()
      );
      (MetaGroupWrapperActions.keysReplaceMessageHash as unknown as Sinon.SinonStub).callsFake(
        async (_pk: GroupPubkeyType, stored: string, returned: string) =>
          real.keysReplaceMessageHash(stored, returned)
      );
      Sinon.stub(MetaGroupWrapperActions, 'activeKeyMessages').callsFake(async () =>
        real.activeKeyMessages()
      );
      Sinon.stub(MetaGroupWrapperActions, 'metaMerge').callsFake(async (_pk, args) =>
        real.metaMerge(args)
      );
    }

    it('a keys message stored again under a new hash is tracked under that hash', async () => {
      const { wrapper, rekey, secretKey } = await realGroup();
      const member = wrapper();
      member.loadKeyMessage('storedhash', rekey, storedAt);
      expect(
        Object.keys(member.activeKeyMessages()),
        'PREMISE: its bytes are retained'
      ).to.be.deep.eq(['storedhash']);
      routeKeysCallsTo(member);
      Sinon.stub(MetaGroupWrapperActions, 'activeHashesByConfig').callsFake(async () =>
        member.activeHashesByConfig()
      );
      Sinon.stub(MetaGroupWrapperActions, 'needsPush').resolves(false);
      Sinon.stub(UserGroupsWrapperActions, 'getGroup').resolves({
        pubkeyHex: groupPk,
        secretKey,
        authData: null,
        kicked: false,
        destroyed: false,
      } as any);
      Sinon.stub(ConvoHub, 'use').returns({ get: () => undefined } as any);
      sendStub.callsFake(async ({ sortedSubRequests }: any) =>
        sortedSubRequests.map(() => ({ code: 200, body: { hash: 'returnedhash' } }))
      );
      detectMissing(['storedhash']);
      ConfigRecovery.markLocalStateLevelWithSwarm(groupPk);

      expect(await ConfigRecovery.recoverIfNeeded(groupPk), 'PREMISE: the keys went back').to.be
        .true;

      expect(member.activeHashesByConfig().groupKeys).to.be.deep.eq(['returnedhash']);
      expect(Object.keys(member.activeKeyMessages()), 'with its bytes').to.be.deep.eq([
        'returnedhash',
      ]);
    });

    it('the backfill loads a keys message that follows one libSession rejects', async () => {
      const { wrapper, rekey } = await realGroup();
      // A rekey for another group fails verification against this group's key.
      const foreign = (await realGroup()).rekey;
      const keysItem = (hash: string, data: Uint8Array) => ({
        hash,
        data: fromArrayBufferToBase64(data),
        timestamp: storedAt,
        expiration: 2e12,
      });

      const member = wrapper();
      routeKeysCallsTo(member);
      // The hash is reported active with no bytes held. A real dump from before retention produces
      // this state, and a new wrapper cannot.
      Sinon.stub(MetaGroupWrapperActions, 'activeHashesByConfig').resolves({
        groupInfo: [],
        groupMember: [],
        groupKeys: ['rekeyhash'],
      });
      const swarm = [{ pubkey_ed25519: 'ed', ip: '1', port: 1 }] as any;
      Sinon.stub(SnodePool, 'getSwarmFor').resolves(swarm);
      Sinon.stub(SnodePool, 'getFreshSwarmFor').resolves(swarm);
      Sinon.stub(SnodeAPIRetrieve, 'retrieveNextMessagesNoRetries').resolves([
        {
          code: 200,
          namespace: SnodeNamespaces.ClosedGroupKeys,
          messages: {
            messages: [keysItem('foreignhash', foreign), keysItem('rekeyhash', rekey)],
          },
        },
      ] as any);

      expect(await ConfigRecovery.backfillGroupKeysIfNeeded(groupPk)).to.be.eq('captured');
      expect(Object.keys(member.activeKeyMessages())).to.be.deep.eq(['rekeyhash']);
    });

    it('a keys hash libSession stops listing as unretained is backfilled on the next attempt', async () => {
      const adminKeys = await TestUtils.generateUserKeyPairs();
      const memberKeys = await TestUtils.generateUserKeyPairs();
      const created = new UserGroupsWrapperNode(
        adminKeys.ed25519KeyPair.privateKey,
        null
      ).createGroup();
      const wrapperFor = (groupSecretKey: Uint8Array | null, userSecretKey: Uint8Array) =>
        new MetaGroupWrapperNode({
          groupEd25519Pubkey: toFixedUint8ArrayOfLength(
            HexString.fromHexString(created.pubkeyHex.slice(2)),
            32
          ).buffer,
          groupEd25519Secretkey: groupSecretKey,
          metaDumped: null,
          userEd25519Secretkey: toFixedUint8ArrayOfLength(userSecretKey, 64).buffer,
        });
      const keysItem = (hash: string, data: Uint8Array) => ({
        hash,
        data: fromArrayBufferToBase64(data),
        timestamp: storedAt,
        expiration: 2e12,
      });

      // The admin makes this device's user a member, so both of its rekeys carry a key for it.
      // It then issues a supplemental against the second rekey for another member only.
      const author = wrapperFor(created.secretKey!, adminKeys.ed25519KeyPair.privateKey);
      author.memberConstructAndSet(memberKeys.x25519KeyPair.pubkeyHex);
      author.keyRekey();
      const firstRekey = author.push().groupKeys!.data;
      author.loadKeyMessage('firstrekeyhash', firstRekey, storedAt);
      author.keyRekey();
      const secondRekey = author.push().groupKeys!.data;
      author.loadKeyMessage('secondrekeyhash', secondRekey, storedAt);
      const supplemental = (
        author as unknown as { generateSupplementKeys: (members: Array<PubkeyType>) => Uint8Array }
      ).generateSupplementKeys([TestUtils.generateFakePubKeyStr()]);

      // This device is the member. An ordinary poll has loaded the first rekey and then the
      // supplemental, whose generation is above the newest key the device holds.
      const member = wrapperFor(null, memberKeys.ed25519KeyPair.privateKey);
      member.loadKeyMessage('firstrekeyhash', firstRekey, storedAt);
      member.loadKeyMessage('supplementhash', supplemental, storedAt);
      expect(
        member.keysUnretainedHashes(),
        'PREMISE: libSession lists the supplemental as unretained'
      ).to.be.deep.eq(['supplementhash']);

      routeKeysCallsTo(member);
      Sinon.stub(MetaGroupWrapperActions, 'activeHashesByConfig').callsFake(async () =>
        member.activeHashesByConfig()
      );
      const swarm = [{ pubkey_ed25519: 'ed', ip: '1', port: 1 }] as any;
      Sinon.stub(SnodePool, 'getSwarmFor').resolves(swarm);
      Sinon.stub(SnodePool, 'getFreshSwarmFor').resolves(swarm);
      const retrieveStub = Sinon.stub(SnodeAPIRetrieve, 'retrieveNextMessagesNoRetries').resolves([
        {
          code: 200,
          namespace: SnodeNamespaces.ClosedGroupKeys,
          messages: {
            messages: [
              keysItem('firstrekeyhash', firstRekey),
              keysItem('supplementhash', supplemental),
              keysItem('secondrekeyhash', secondRekey),
            ],
          },
        },
      ] as any);

      expect(
        await ConfigRecovery.backfillGroupKeysIfNeeded(groupPk),
        'a listed hash leaves nothing to fetch'
      ).to.be.eq('captured');
      expect(retrieveStub.called, 'so nothing is fetched while it is listed').to.be.false;

      // A later ordinary poll loads the second rekey, which carries this device's key for the
      // supplemental's generation, and the poll's cursor moves past both messages.
      member.loadKeyMessage('secondrekeyhash', secondRekey, storedAt);
      expect(
        member.keysUnretainedHashes(),
        'PREMISE: libSession no longer lists the supplemental'
      ).to.be.deep.eq([]);
      expect(
        member.activeKeyMessages(),
        'PREMISE: and still holds no bytes for it'
      ).to.not.have.property('supplementhash');
      // The poll saved its dump, so libSession has no dump pending.
      member.metaDump();
      const save = LibSessionUtil.saveDumpsToDb as unknown as Sinon.SinonStub;
      save.resetHistory();

      expect(await ConfigRecovery.backfillGroupKeysIfNeeded(groupPk)).to.be.eq('captured');
      expect(retrieveStub.calledOnce, 'the next attempt fetches').to.be.true;
      expect(retrieveStub.firstCall.args[2], 'the keys namespace, with no cursor').to.be.deep.eq([
        { lastHash: '', namespace: SnodeNamespaces.ClosedGroupKeys },
      ]);
      expect(member.activeKeyMessages(), 'the bytes are captured').to.have.property(
        'supplementhash'
      );
      expect(member.needsDump(), 'libSession flags a dump').to.be.true;
      expect(save.calledWith(groupPk), 'and the dump is saved').to.be.true;
    });

    /**
     * This sets up an admin device that holds the group's rekey and whose swarm also holds enough
     * supplementals against it to outweigh that rekey. A dump from before retention lists them as
     * active with no bytes, and capturing them makes libSession ask the admin to rekey.
     */
    async function adminWhoseBackfillCapturesSupplementals() {
      const { wrapper, rekey } = await realGroup();
      // Each invite with history issued a supplemental against the rekey's generation.
      const author = wrapper();
      author.loadKeyMessage('rekeyhash', rekey, storedAt);
      const supplementals = Array.from({ length: 16 }, () =>
        (
          author as unknown as {
            generateSupplementKeys: (members: Array<PubkeyType>) => Uint8Array;
          }
        ).generateSupplementKeys([TestUtils.generateFakePubKeyStr()])
      );
      const supplementHashes = supplementals.map((_s, i) => `supplementhash${i}`);
      const keysItem = (hash: string, data: Uint8Array) => ({
        hash,
        data: fromArrayBufferToBase64(data),
        timestamp: storedAt,
        expiration: 2e12,
      });

      const admin = wrapper();
      admin.loadKeyMessage('rekeyhash', rekey, storedAt);
      routeKeysCallsTo(admin);
      const rekeyStub = Sinon.stub(MetaGroupWrapperActions, 'keyRekey').callsFake(async () =>
        admin.keyRekey()
      );
      Sinon.stub(MetaGroupWrapperActions, 'keysNeedsRekey').callsFake(async () =>
        admin.keysNeedsRekey()
      );
      Sinon.stub(MetaGroupWrapperActions, 'keysRekeyPending').callsFake(async () =>
        admin.keysRekeyPending()
      );
      Sinon.stub(MetaGroupWrapperActions, 'activeHashesByConfig').resolves({
        groupInfo: [],
        groupMember: [],
        groupKeys: ['rekeyhash', ...supplementHashes],
      });
      const swarm = [{ pubkey_ed25519: 'ed', ip: '1', port: 1 }] as any;
      Sinon.stub(SnodePool, 'getSwarmFor').resolves(swarm);
      Sinon.stub(SnodePool, 'getFreshSwarmFor').resolves(swarm);
      Sinon.stub(SnodeAPIRetrieve, 'retrieveNextMessagesNoRetries').resolves([
        {
          code: 200,
          namespace: SnodeNamespaces.ClosedGroupKeys,
          messages: {
            messages: [
              keysItem('rekeyhash', rekey),
              ...supplementals.map((s, i) => keysItem(supplementHashes[i], s)),
            ],
          },
        },
      ] as any);
      expect(admin.push().groupKeys, 'PREMISE: no keys message is pending').to.be.null;
      expect(admin.keysNeedsRekey(), 'PREMISE: libSession does not ask for a rekey yet').to.be
        .false;
      return { admin, rekeyStub };
    }

    it('a backfill whose captured supplementals make libSession ask for a rekey rekeys on a level poll, and queues its push', async () => {
      const { admin, rekeyStub } = await adminWhoseBackfillCapturesSupplementals();
      ConfigRecovery.beginPollForSwarm(groupPk);
      ConfigRecovery.markLocalStateLevelWithSwarm(groupPk);

      await ConfigRecoveryForceRekey.backfillKeysThenRekeyIfNeeded(groupPk);

      const merge = MetaGroupWrapperActions.metaMerge as unknown as Sinon.SinonStub;
      expect(merge.called, 'PREMISE: the backfill merged what it fetched').to.be.true;
      expect(rekeyStub.calledOnce, 'the admin rekeys once').to.be.true;
      expect(rekeyStub.calledAfter(merge), 'after the merge').to.be.true;
      expect(admin.push().groupKeys, 'so a rekey is pending').to.not.be.null;
      expect(
        queueGroupPushStub.calledWith(groupPk) && queueGroupPushStub.calledAfter(rekeyStub),
        'and its push is queued after it'
      ).to.be.true;
    });

    it('a backfill that makes libSession ask for a rekey makes none once a newer poll has begun', async () => {
      const { admin, rekeyStub } = await adminWhoseBackfillCapturesSupplementals();
      ConfigRecovery.beginPollForSwarm(groupPk);
      ConfigRecovery.markLocalStateLevelWithSwarm(groupPk);
      // The next poll starts before the backfill has finished, and has not been found level yet.
      ConfigRecovery.beginPollForSwarm(groupPk);

      await ConfigRecoveryForceRekey.backfillKeysThenRekeyIfNeeded(groupPk);

      expect(admin.keysNeedsRekey(), 'PREMISE: libSession asks for a rekey').to.be.true;
      expect(rekeyStub.called, 'but none is made').to.be.false;
      expect(admin.push().groupKeys, 'and no keys message is pending').to.be.null;

      ConfigRecovery.markLocalStateLevelWithSwarm(groupPk);
      expect(
        await ConfigRecoveryForceRekey.rekeyIfLibSessionAsks(groupPk),
        'the poll that is level makes it'
      ).to.be.true;
      expect(admin.push().groupKeys).to.not.be.null;
    });

    it('an admin with its own rekey pending makes no second rekey for a collision, and rekeys once it loads if still asked', async () => {
      const { wrapper, rekey } = await realGroup();
      // Two other admin devices each added a different member and rekeyed from the same
      // generation, so their rekeys collide. With the same members they would make the same key.
      const rekeyFrom = (base: Uint8Array) => {
        const other = wrapper();
        other.loadKeyMessage('rekeyhash', base, storedAt);
        other.memberConstructAndSet(TestUtils.generateFakePubKeyStr());
        other.keyRekey();
        return other.push().groupKeys!.data;
      };
      const device = wrapper();
      device.loadKeyMessage('rekeyhash', rekey, storedAt);
      device.loadKeyMessage('otherrekeyhashB', rekeyFrom(rekey), storedAt);
      device.loadKeyMessage('otherrekeyhashC', rekeyFrom(rekey), storedAt);
      expect(device.keysNeedsRekey(), 'PREMISE: the collision makes libSession ask').to.be.true;

      const rekeyStub = Sinon.stub(MetaGroupWrapperActions, 'keyRekey').callsFake(async () =>
        device.keyRekey()
      );
      Sinon.stub(MetaGroupWrapperActions, 'keysNeedsRekey').callsFake(async () =>
        device.keysNeedsRekey()
      );
      Sinon.stub(MetaGroupWrapperActions, 'keysRekeyPending').callsFake(async () =>
        device.keysRekeyPending()
      );
      const levelPoll = () => {
        ConfigRecovery.beginPollForSwarm(groupPk);
        ConfigRecovery.markLocalStateLevelWithSwarm(groupPk);
      };

      levelPoll();
      expect(await ConfigRecoveryForceRekey.rekeyIfLibSessionAsks(groupPk), 'the admin rekeys').to
        .be.true;
      const ownRekey = device.push().groupKeys!.data;
      expect(
        device.keysNeedsRekey(),
        'PREMISE: libSession still reports the collision while that rekey is pending'
      ).to.be.true;

      levelPoll();
      expect(
        await ConfigRecoveryForceRekey.rekeyIfLibSessionAsks(groupPk),
        'a later level poll makes no second rekey while the first is pending'
      ).to.be.false;
      expect(rekeyStub.callCount).to.be.eq(1);
      expect(device.push().groupKeys!.data, 'and the pending rekey is unchanged').to.be.deep.eq(
        ownRekey
      );

      // Another admin device had rekeyed into the same next generation, and both messages load.
      const sameNextGeneration = wrapper();
      sameNextGeneration.loadKeyMessage('rekeyhash', rekey, storedAt);
      sameNextGeneration.loadKeyMessage('otherrekeyhashB', rekeyFrom(rekey), storedAt);
      sameNextGeneration.memberConstructAndSet(TestUtils.generateFakePubKeyStr());
      sameNextGeneration.keyRekey();
      device.loadKeyMessage('ownrekeyhash', ownRekey, storedAt);
      device.loadKeyMessage(
        'samegenerationhash',
        sameNextGeneration.push().groupKeys!.data,
        storedAt
      );
      expect(device.keysRekeyPending(), 'PREMISE: the own rekey has loaded').to.be.false;
      expect(device.keysNeedsRekey(), 'PREMISE: the new generation collides').to.be.true;

      levelPoll();
      expect(
        await ConfigRecoveryForceRekey.rekeyIfLibSessionAsks(groupPk),
        'once it has loaded, libSession still asks and the admin rekeys'
      ).to.be.true;
      expect(rekeyStub.callCount).to.be.eq(2);
    });
  });

  it('a group whose details could not be read is inspected again next round, and re-stored', async () => {
    // A throw is not a guard verdict, so it must settle nothing: the hash stays retryable.
    stubGroup();
    (UserGroupsWrapperActions.getGroup as unknown as Sinon.SinonStub)
      .onFirstCall()
      .rejects(new Error('no such group'));
    detectMissing([INFO_HASH]);
    ConfigRecovery.markLocalStateLevelWithSwarm(groupPk);

    expect(await ConfigRecovery.recoverIfNeeded(groupPk), 'PREMISE: round 1 could not inspect').to
      .be.false;
    expect(sendStub.called, 'PREMISE: and sent nothing').to.be.false;

    await ConfigRecovery.recoverIfNeeded(groupPk);

    expect(infoStoresSent().length, 'round 2 re-stores it').to.be.eq(1);
  });

  it('a KICKED group is not re-stored', async () => {
    stubGroup({ kicked: true });
    detectMissing([INFO_HASH]);
    ConfigRecovery.markLocalStateLevelWithSwarm(groupPk);

    const ran = await ConfigRecovery.recoverIfNeeded(groupPk);

    expect(ran).to.be.false;
    expect(sendStub.called, 'we are not entitled to write to this swarm any more').to.be.false;
  });

  it('a DESTROYED group is not re-stored — kicked is FALSE in that case', async () => {
    // Deliberately separate from the kicked test. libsession sets kicked=false when a group was
    // destroyed, so an implementation checking only `kicked` passes the test above and fails here.
    stubGroup({ kicked: false, destroyed: true });
    detectMissing([INFO_HASH]);
    ConfigRecovery.markLocalStateLevelWithSwarm(groupPk);

    const ran = await ConfigRecovery.recoverIfNeeded(groupPk);

    expect(ran).to.be.false;
    expect(sendStub.called).to.be.false;
  });

  it('a group with pending changes is not re-stored', async () => {
    stubGroup({ needsPush: true });
    detectMissing([INFO_HASH]);
    ConfigRecovery.markLocalStateLevelWithSwarm(groupPk);

    const ran = await ConfigRecovery.recoverIfNeeded(groupPk);

    expect(ran).to.be.false;
    expect(sendStub.called, 'GroupSync will push it under a new hash anyway').to.be.false;
  });

  it('a group swarm not level with local state is not recovered', async () => {
    stubGroup();
    detectMissing([INFO_HASH]);
    // deliberately NOT marking level

    const ran = await ConfigRecovery.recoverIfNeeded(groupPk);

    expect(ran).to.be.false;
    expect(sendStub.called).to.be.false;
  });

  it('both sub-configs are re-stored when both claim a missing hash', async () => {
    stubGroup();
    detectMissing([INFO_HASH, MEMBER_HASH]);
    ConfigRecovery.markLocalStateLevelWithSwarm(groupPk);

    const ran = await ConfigRecovery.recoverIfNeeded(groupPk);

    expect(ran).to.be.true;
    expect(infoStoresSent().length).to.be.eq(1);
    expect(memberStoresSent().length).to.be.eq(1);
  });

  it('the in-flight guard: a second round for the same swarm while one is running is refused', async () => {
    // Without this, `void`-ing the call in the poller means the next poll starts a second round
    // over hashes the first has not settled yet — duplicate stores aimed at the swarm already
    // being repaired.
    stubGroup();
    detectMissing([INFO_HASH]);
    ConfigRecovery.markLocalStateLevelWithSwarm(groupPk);

    let releaseSend: () => void = () => {};
    const blocked = new Promise<void>(resolve => {
      releaseSend = resolve;
    });
    sendStub.callsFake(async ({ sortedSubRequests }: any) => {
      await blocked;
      return sortedSubRequests.map(() => ({ code: 200, body: { hash: 'newhash' } }));
    });

    const first = ConfigRecovery.recoverIfNeeded(groupPk);

    // Let the first round get as far as the send before starting the second. It awaits the wrapper
    // several times on the way, so without this the second call races it to an earlier await and
    // the assertion below would be measuring the wrong moment.
    const flush = () =>
      new Promise<void>(resolve => {
        setTimeout(resolve, 0);
      });
    while (!sendStub.called) {
      // eslint-disable-next-line no-await-in-loop
      await flush();
    }

    // the first round is now parked inside the send, so this one must be turned away
    const second = await ConfigRecovery.recoverIfNeeded(groupPk);

    expect(second, 'the overlapping round is refused').to.be.false;
    expect(sendStub.callCount, 'and it sent nothing — one round is in flight, not two').to.be.eq(1);

    releaseSend();
    expect(await first, 'the original round still completes normally').to.be.true;
  });

  it('the in-flight guard releases after a FAILING round, or the swarm is withdrawn forever', async () => {
    // The guard must clear on the failure path too. A marker that leaks there would be a permanent
    // exclusion of exactly the swarm that needs repairing.
    stubGroup();
    detectMissing([INFO_HASH]);
    ConfigRecovery.markLocalStateLevelWithSwarm(groupPk);
    sendStub.rejects(new Error('network gone'));

    expect(await ConfigRecovery.recoverIfNeeded(groupPk), 'first round fails').to.be.false;

    // same swarm, a later round must still be admitted
    sendStub.callsFake(async ({ sortedSubRequests }: any) =>
      sortedSubRequests.map(() => ({ code: 200, body: { hash: 'newhash' } }))
    );
    ConfigRecovery.setNowForTesting(() => Date.now() + 60 * 60 * 1000);
    detectMissing([INFO_HASH]);

    expect(
      await ConfigRecovery.recoverIfNeeded(groupPk),
      'the guard released, so the retry is admitted'
    ).to.be.true;
  });
  describe('the group merge verdict', () => {
    // What the poller reads to decide whether this swarm is level. A merge that throws is caught
    // and reported; one that silently takes in fewer messages than it was given has to be caught
    // from metaMerge's count, which is the number of messages it took in.
    function stubMergeTookIn(count: number) {
      Sinon.stub(ConvoHub, 'use').returns({ get: () => undefined } as any);
      const answers: Record<string, unknown> = {
        metaMerge: count,
        infoGet: { isDestroyed: false },
        memberGetAllPendingRemovals: [],
        memberGetAll: [],
        memberGet: null,
        keysAdmin: false,
      };
      return Sinon.stub(libsessionWorker, 'callLibSessionWorker').callsFake(
        async ([, fn]: any) => answers[fn]
      );
    }

    const info = (hash: string) => ({
      hash,
      data: 'AQID',
      storedAt: 1,
      expiration: 2,
      namespace: SnodeNamespaces.ClosedGroupInfo,
    });

    it('everything fetched was taken in: level', async () => {
      const worker = stubMergeTookIn(2);

      const verdict = await SwarmPollingGroupConfig.handleGroupSharedConfigMessages(
        [info('i1'), info('i2')],
        groupPk
      );

      expect(
        worker.getCalls().some(c => (c.args[0] as any)[1] === 'metaMerge'),
        'PREMISE: the merge ran'
      ).to.be.true;
      expect(verdict).to.be.true;
    });

    it('a merge that took in 1 of 2 without throwing: NOT level', async () => {
      stubMergeTookIn(1);

      const verdict = await SwarmPollingGroupConfig.handleGroupSharedConfigMessages(
        [info('i1'), info('i2')],
        groupPk
      );

      expect(verdict, 'one message was dropped, so the swarm holds config we never read').to.be
        .false;
    });

    it('a full rekey and a supplemental that gives this device no key: both taken in, level', async () => {
      // Built and merged by the real libSession wrapper, not stubbed: an admin rekeys, then issues a
      // supplemental to another member. A second admin device merges both. The supplemental carries
      // no key for it, so a count of messages that "did something" would come up one short; the
      // library counts every keys message it is handed, and the verdict must agree.
      const adminKeys = await TestUtils.generateUserKeyPairs();
      const created = new UserGroupsWrapperNode(
        adminKeys.ed25519KeyPair.privateKey,
        null
      ).createGroup();
      const adminWrapper = () =>
        new MetaGroupWrapperNode({
          groupEd25519Pubkey: toFixedUint8ArrayOfLength(
            HexString.fromHexString(created.pubkeyHex.slice(2)),
            32
          ).buffer,
          groupEd25519Secretkey: created.secretKey,
          metaDumped: null,
          userEd25519Secretkey: toFixedUint8ArrayOfLength(adminKeys.ed25519KeyPair.privateKey, 64)
            .buffer,
        });
      const author = adminWrapper();
      author.keyRekey();
      const rekey = author.push().groupKeys?.data;
      // the new key is pending until the author loads its own rekey back, as after a real push
      author.loadKeyMessage('rekeyhash', rekey!, 1_700_000_000_000);
      // the native class has it; the wrapper's declaration of the class leaves it out
      const supplemental = (
        author as unknown as { generateSupplementKeys: (members: Array<PubkeyType>) => Uint8Array }
      ).generateSupplementKeys([TestUtils.generateFakePubKeyStr()]);
      expect(rekey?.length, 'PREMISE: the library produced a full rekey').to.be.greaterThan(0);
      expect(supplemental.length, 'PREMISE: and a supplemental').to.be.greaterThan(0);

      const merger = adminWrapper();
      let realCount: number | undefined;
      const worker = stubMergeTookIn(0);
      worker.callsFake(async ([, fn, args]: any) => {
        if (fn === 'metaMerge') {
          realCount = merger.metaMerge(args);
          return realCount;
        }
        return {
          infoGet: { isDestroyed: false },
          memberGetAllPendingRemovals: [],
          memberGetAll: [],
        }[fn as string];
      });
      const keys = (hash: string, data: Uint8Array) => ({
        hash,
        data: fromArrayBufferToBase64(data),
        storedAt: 1_700_000_000_000,
        expiration: 2e12,
        namespace: SnodeNamespaces.ClosedGroupKeys,
      });

      const verdict = await SwarmPollingGroupConfig.handleGroupSharedConfigMessages(
        [keys('rekeyhash', rekey!), keys('supplementhash', supplemental)],
        groupPk
      );

      expect(realCount, 'PREMISE: the real merge ran and counted both').to.be.eq(2);
      expect(verdict, 'a supplemental that gave no key was still taken in').to.be.true;
    });
  });
  it('expiredFlagAfterGroupPoll: the whole table', () => {
    const verdict = (
      swarmEmptyBothSides: boolean,
      anotherSnodeHadKeys: boolean,
      canRepairKeys: boolean,
      recoveryHoldsExpired: boolean
    ) =>
      ConfigRecovery.expiredFlagAfterGroupPoll({
        swarmEmptyBothSides,
        anotherSnodeHadKeys,
        canRepairKeys,
        recoveryHoldsExpired,
      });

    // nothing held, nothing fetched
    expect(verdict(true, false, false, false), 'nobody has anything').to.be.eq('raise');
    expect(verdict(true, true, false, false), 'the snode polled is out of sync').to.be.eq('leave');
    expect(verdict(true, false, true, false), 'we can repair it ourselves').to.be.eq('leave');
    expect(verdict(true, false, false, true), 'recovery agrees it is expired').to.be.eq('raise');
    // config hashes held or just fetched
    expect(verdict(false, false, false, false), 'nothing says the keys are gone').to.be.eq('clear');
    expect(verdict(false, false, false, true), 'the expire response says they are').to.be.eq(
      'leave'
    );
  });
});
