import chai from 'chai';
import { beforeEach, describe } from 'mocha';
import Sinon from 'sinon';
import { GroupPubkeyType } from 'libsession_util_nodejs';

import { ConfigRecoveryForceRekey } from '../../../../session/apis/snode_api/configRecoveryForceRekey';
import { ConfigRecovery } from '../../../../session/apis/snode_api/configRecovery';
import {
  MetaGroupWrapperActions,
  UserGroupsWrapperActions,
} from '../../../../webworker/workers/browser/libsession_worker_interface';
import { LibSessionUtil } from '../../../../session/utils/libsession/libsession_utils';
import { GroupSync } from '../../../../session/utils/job_runners/jobs/GroupSyncJob';
import { TestUtils } from '../../../test-utils';
import { SnodePool } from '../../../../session/apis/snode_api/snodePool';
import { SnodeAPIRetrieve } from '../../../../session/apis/snode_api/retrieveRequest';
import { SnodeNamespaces } from '../../../../session/apis/snode_api/namespaces';
import { BatchRequests } from '../../../../session/apis/snode_api/batchRequest';
import { sleepFor } from '../../../../session/utils/Promise';
import { stubData } from '../../../test-utils/utils';
import { ConvoHub } from '../../../../session/conversations';
import { MessageSender } from '../../../../session/sending/MessageSender';
import { StoreGroupKeysSubRequest } from '../../../../session/apis/snode_api/SnodeRequestTypes';
import { ConversationTypeEnum } from '../../../../models/types';

const { expect } = chai;

/**
 * The force rekey — the only irreversible, universally visible write in config recovery.
 *
 * Every assertion below is about NOT doing it, which makes them all vulnerable to passing because
 * the path died early rather than because a rule held. Each therefore starts from a fixture that
 * WOULD rekey, and changes exactly one thing; the first test proves that fixture actually rekeys,
 * so every later refusal is measured against a known-live baseline.
 */
describe('ConfigRecovery force rekey', () => {
  let groupPk: GroupPubkeyType;
  let rekeyStub: Sinon.SinonStub;

  /**
   * the state in which a rekey IS warranted: admin, keys all gone from the swarm, no bytes here;
   * the call passes `'failed'` for this poll's backfill
   *
   * `detectedMissing` goes through the real detection store rather than a stub, so the rekey reads
   * exactly what the banner path reads.
   */
  function stubWarranted({
    secretKey = new Uint8Array(64).fill(7) as any,
    kicked = false,
    destroyed = false,
    keysHashes = ['keyshash1'],
    retained = {} as Record<string, Uint8Array>,
    detectedMissing = null as Array<string> | null,
  } = {}) {
    const missing = detectedMissing ?? keysHashes;
    if (missing.length) {
      ConfigRecovery.recordDetection(groupPk, { status: 'conclusive', missingHashes: missing });
    }
    Sinon.stub(UserGroupsWrapperActions, 'getGroup').resolves({
      pubkeyHex: groupPk,
      secretKey,
      authData: null,
      kicked,
      destroyed,
      name: 'g',
      invitePending: false,
    } as any);
    Sinon.stub(MetaGroupWrapperActions, 'activeHashesByConfig').resolves({
      groupInfo: [],
      groupMember: [],
      groupKeys: keysHashes,
    });
    Sinon.stub(MetaGroupWrapperActions, 'activeKeyMessages').resolves(retained);
  }

  beforeEach(() => {
    TestUtils.stubWindowLog();
    ConfigRecoveryForceRekey.resetForTesting();
    ConfigRecovery.resetForTesting();
    groupPk = TestUtils.generateFakeClosedGroupV2PkStr();
    rekeyStub = Sinon.stub(MetaGroupWrapperActions, 'keyRekey').resolves(undefined as any);
    Sinon.stub(LibSessionUtil, 'saveDumpsToDb').resolves();
    Sinon.stub(GroupSync, 'queueNewJobIfNeeded').resolves();
    // By default libSession has dropped no keys message bytes, and a returned keys hash matches the
    // one stored, so neither call changes anything.
    Sinon.stub(MetaGroupWrapperActions, 'keysUnretainedHashes').resolves([]);
    Sinon.stub(MetaGroupWrapperActions, 'keysReplaceMessageHash').resolves(false);
  });

  afterEach(() => {
    Sinon.restore();
  });

  /** put the store into "level as of the poll running now" */
  function levelNow() {
    ConfigRecovery.beginPollForSwarm(groupPk);
    ConfigRecovery.markLocalStateLevelWithSwarm(groupPk);
  }

  it('rekeys when nothing here can restore the keys — the baseline every refusal is measured against', async () => {
    stubWarranted();
    levelNow();

    const did = await ConfigRecoveryForceRekey.forceRekeyIfPossible(groupPk, 'failed');

    expect(did, 'the fixture genuinely rekeys').to.be.true;
    expect(rekeyStub.calledOnceWith(groupPk)).to.be.true;
    expect(
      (LibSessionUtil.saveDumpsToDb as unknown as Sinon.SinonStub).calledWith(groupPk),
      'and the new generation is persisted, or it dies with the process'
    ).to.be.true;
    expect(
      (GroupSync.queueNewJobIfNeeded as unknown as Sinon.SinonStub).called,
      'and queued for push, or nobody else ever sees it'
    ).to.be.true;
  });

  it('REFUSES a stale members view, even though everything else warrants it', async () => {
    // The rekey encrypts to this device's view of the members. If that view is behind, whoever was
    // added since is silently left out — and this fires precisely on devices whose config state is
    // known to be degraded, so "behind" is the expected condition rather than the unlucky one.
    stubWarranted();

    // no mark for the current poll — the store answers false
    const did = await ConfigRecoveryForceRekey.forceRekeyIfPossible(groupPk, 'failed');

    expect(did).to.be.false;
    expect(rekeyStub.called, 'nothing minted from a members list we know may be behind').to.be
      .false;
  });

  it("REFUSES unless this poll's backfill FAILED", async () => {
    // "We hold no bytes" cannot distinguish "the whole swarm was asked and nobody has it" from a
    // backfill that never ran, was barred, or could not reach a node. Only the first justifies this.
    stubWarranted();
    levelNow();

    for (const outcome of ['barred', 'inconclusive', 'captured'] as const) {
      // eslint-disable-next-line no-await-in-loop
      expect(await ConfigRecoveryForceRekey.forceRekeyIfPossible(groupPk, outcome), outcome).to.be
        .false;
    }
    expect(rekeyStub.called).to.be.false;
  });

  it('REFUSES when the backfill failed but detection never saw the keys go', async () => {
    // The state every group that predates byte retention is in on its second level poll: no bytes
    // held and a backfill that could not get them, while the keys sit on the swarm untouched.
    // Everything this device knows about itself says rekey; only the swarm says the group is fine.
    stubWarranted({ detectedMissing: [] });
    levelNow();
    const detectionSpy = Sinon.spy(ConfigRecovery, 'detectionSaysEveryKeysHashMissing');

    expect(await ConfigRecoveryForceRekey.forceRekeyIfPossible(groupPk, 'failed')).to.be.false;
    expect(detectionSpy.calledOnce, 'PREMISE: and reached the detection check').to.be.true;
    expect(rekeyStub.called, 'no generation minted over keys the swarm still holds').to.be.false;
  });

  it('REFUSES when detection saw only SOME of the keys hashes go', async () => {
    stubWarranted({ keysHashes: ['keyshash1', 'keyshash2'], detectedMissing: ['keyshash1'] });
    levelNow();
    const detectionSpy = Sinon.spy(ConfigRecovery, 'detectionSaysEveryKeysHashMissing');

    expect(await ConfigRecoveryForceRekey.forceRekeyIfPossible(groupPk, 'failed')).to.be.false;
    expect(detectionSpy.calledOnce, 'PREMISE: it reached the detection check').to.be.true;
    expect(rekeyStub.called, 'one keys hash on the swarm still lets a new device in').to.be.false;
  });

  it("the rekey reads THIS poll's backfill verdict, not the previous one", async () => {
    // A failure more than an hour ago, so this poll's backfill runs again, and this time the swarm
    // hands back the bytes. A rekey acting on the earlier failure, or run beside this backfill,
    // would mint a generation for a group this device just repaired.
    const keysHash = 'keyshash1';
    let merged = false;
    Sinon.stub(UserGroupsWrapperActions, 'getGroup').resolves({
      pubkeyHex: groupPk,
      secretKey: new Uint8Array(64).fill(7),
      authData: null,
      kicked: false,
      destroyed: false,
    } as any);
    Sinon.stub(MetaGroupWrapperActions, 'activeHashesByConfig').resolves({
      groupInfo: [],
      groupMember: [],
      groupKeys: [keysHash],
    });
    Sinon.stub(MetaGroupWrapperActions, 'activeKeyMessages').callsFake(
      async (): Promise<Record<string, Uint8Array>> =>
        merged ? { [keysHash]: new Uint8Array([1]) } : {}
    );
    Sinon.stub(MetaGroupWrapperActions, 'metaMerge').callsFake(async () => {
      merged = true;
      return 1;
    });
    const swarm = [{ pubkey_ed25519: 'ed', ip: '1', port: 1 }] as any;
    Sinon.stub(SnodePool, 'getSwarmFor').resolves(swarm);
    Sinon.stub(SnodePool, 'getFreshSwarmFor').resolves(swarm);
    const retrieveStub = Sinon.stub(SnodeAPIRetrieve, 'retrieveNextMessagesNoRetries');
    ConfigRecovery.recordDetection(groupPk, { status: 'conclusive', missingHashes: [keysHash] });

    // an earlier poll's backfill: the swarm had nothing
    retrieveStub.resolves([
      { code: 200, namespace: SnodeNamespaces.ClosedGroupKeys, messages: { messages: [] } },
    ] as any);
    expect(await ConfigRecovery.backfillGroupKeysIfNeeded(groupPk), 'PREMISE: it failed').to.be.eq(
      'failed'
    );

    // past the backfill's bar, and the swarm now has the message, a little later than instantly
    ConfigRecovery.setNowForTesting(() => Date.now() + 2 * 60 * 60 * 1000);
    retrieveStub.callsFake(async () => {
      await sleepFor(5);
      return [
        {
          code: 200,
          namespace: SnodeNamespaces.ClosedGroupKeys,
          messages: { messages: [{ hash: keysHash, data: 'AQ==', timestamp: 1, expiration: 2 }] },
        },
      ] as any;
    });
    levelNow();

    const did = await ConfigRecoveryForceRekey.backfillKeysThenRekeyIfNeeded(groupPk);
    // outlast the slow retrieve, so a backfill left running beside the rekey has finished too and
    // the assertions below separate the two orders rather than catching one of them mid-flight
    await sleepFor(20);

    expect(merged, "PREMISE: this poll's backfill captured the bytes").to.be.true;
    expect(rekeyStub.called, 'no generation minted over a group this poll repaired').to.be.false;
    expect(did).to.be.false;
  });

  it('REFUSES when one keys message is still recoverable', async () => {
    // A single surviving keys hash still lets a new device in, so the group is not stuck.
    stubWarranted({
      keysHashes: ['keyshash1', 'keyshash2'],
      retained: { keyshash2: new Uint8Array([1]) },
    });
    levelNow();

    expect(await ConfigRecoveryForceRekey.forceRekeyIfPossible(groupPk, 'failed')).to.be.false;
    expect(rekeyStub.called).to.be.false;
  });

  it('REFUSES for a member — only an admin can mint a key', async () => {
    stubWarranted({ secretKey: null });
    levelNow();

    expect(await ConfigRecoveryForceRekey.forceRekeyIfPossible(groupPk, 'failed')).to.be.false;
    expect(rekeyStub.called).to.be.false;
  });

  it('REFUSES for a destroyed group', async () => {
    stubWarranted({ destroyed: true });
    levelNow();

    expect(await ConfigRecoveryForceRekey.forceRekeyIfPossible(groupPk, 'failed')).to.be.false;
    expect(rekeyStub.called).to.be.false;
  });

  it('REFUSES for a kicked group', async () => {
    // Tested apart from destroyed: libSession sets kicked=false on a destroyed group, so each flag
    // is the only thing that can refuse its own case.
    stubWarranted({ kicked: true });
    levelNow();

    expect(await ConfigRecoveryForceRekey.forceRekeyIfPossible(groupPk, 'failed')).to.be.false;
    expect(rekeyStub.called).to.be.false;
  });

  it('refuses when the level mark is from a PREVIOUS poll', async () => {
    // The whole point of the poll token. A device that was level yesterday and has not completed a
    // poll since still answers true to the sticky question, and its members list may be behind by
    // exactly the member a rekey would drop. Three states, one fixture, asserting on the rekey
    // count rather than the return value so a refusal cannot be confused with a throw.
    stubWarranted();

    // 1. a poll has begun, nothing marked -> nothing to be level from
    ConfigRecovery.beginPollForSwarm(groupPk);
    await ConfigRecoveryForceRekey.forceRekeyIfPossible(groupPk, 'failed');
    expect(rekeyStub.callCount, 'unmarked poll: refuse').to.be.eq(0);

    // 2. marked during THIS poll -> proceed
    ConfigRecovery.markLocalStateLevelWithSwarm(groupPk);
    await ConfigRecoveryForceRekey.forceRekeyIfPossible(groupPk, 'failed');
    expect(rekeyStub.callCount, 'marked this poll: proceed').to.be.eq(1);

    // 3. a NEW poll begins, so the mark is now from the previous one -> refuse
    ConfigRecoveryForceRekey.resetForTesting(); // clear the once-per-session guard, isolating this rule
    ConfigRecovery.beginPollForSwarm(groupPk);
    await ConfigRecoveryForceRekey.forceRekeyIfPossible(groupPk, 'failed');
    expect(
      rekeyStub.callCount,
      'a new poll makes the earlier mark stale, even though the sticky question still says level'
    ).to.be.eq(1);

    // and the sticky question DOES still say level — otherwise this test passes for the wrong reason
    expect(
      ConfigRecovery.localStateIsLevelWithSwarm(groupPk),
      'PREMISE: the sticky reading is still true, so only the poll-scoped one refused'
    ).to.be.true;
  });

  /** This holds the wait for running recovery rounds open until the returned function is called. */
  function aRecoveryRoundIsRunning() {
    let roundEnds: () => void = () => {};
    const roundEnded = new Promise<void>(resolve => {
      roundEnds = resolve;
    });
    Sinon.stub(ConfigRecovery, 'waitForNoRecoveryRound').returns(roundEnded);
    return roundEnds;
  }

  it('waits for a running recovery round before it rekeys', async () => {
    stubWarranted();
    levelNow();
    const roundEnds = aRecoveryRoundIsRunning();

    const rekeyed = ConfigRecoveryForceRekey.forceRekeyIfPossible(groupPk, 'failed');
    await sleepFor(10);
    expect(rekeyStub.called, 'no rekey while the round runs').to.be.false;

    roundEnds();
    expect(await rekeyed).to.be.true;
    expect(rekeyStub.calledOnceWith(groupPk), 'the rekey is made once the round ends').to.be.true;
  });

  it('makes no rekey after waiting for a recovery round if a newer poll has begun', async () => {
    stubWarranted();
    levelNow();
    const roundEnds = aRecoveryRoundIsRunning();

    const rekeyed = ConfigRecoveryForceRekey.forceRekeyIfPossible(groupPk, 'failed');
    await sleepFor(10);
    ConfigRecovery.beginPollForSwarm(groupPk);
    roundEnds();

    expect(await rekeyed).to.be.false;
    expect(rekeyStub.called).to.be.false;
  });

  it("another swarm's poll does not make this swarm's mark stale", async () => {
    // The poll token is per swarm. A global one would refuse every rekey on a device polling more
    // than one swarm, since some other poll almost always starts between this mark and this rekey.
    stubWarranted();
    levelNow();

    ConfigRecovery.beginPollForSwarm(TestUtils.generateFakeClosedGroupV2PkStr());

    expect(await ConfigRecoveryForceRekey.forceRekeyIfPossible(groupPk, 'failed')).to.be.true;
    expect(rekeyStub.callCount).to.be.eq(1);
  });

  it('rekeys a group ONCE — a second call in the same session is refused', async () => {
    // Without this, every poll that still sees the old preconditions mints another generation, and
    // each one is a write every member on every version has to process.
    stubWarranted();
    levelNow();

    let now = 1_000_000;
    ConfigRecoveryForceRekey.setNowForTesting(() => now);

    expect(await ConfigRecoveryForceRekey.forceRekeyIfPossible(groupPk, 'failed')).to.be.true;
    // Past the 24h cooldown, so the cooldown cannot be what refuses the second call: only the
    // record of a successful rekey this session can.
    now += 25 * 60 * 60 * 1000;
    levelNow();
    expect(await ConfigRecoveryForceRekey.forceRekeyIfPossible(groupPk, 'failed')).to.be.false;
    expect(rekeyStub.callCount, 'exactly one generation minted').to.be.eq(1);
  });

  it('the rekey cooldown does not hold after the clock moves backwards', async () => {
    stubWarranted();
    levelNow();
    let now = 100 * 24 * 60 * 60 * 1000;
    ConfigRecoveryForceRekey.setNowForTesting(() => now);
    rekeyStub.rejects(new Error('swarm unreachable'));
    await ConfigRecoveryForceRekey.forceRekeyIfPossible(groupPk, 'failed');
    expect(rekeyStub.callCount, 'PREMISE: attempted, and the cooldown stamped').to.be.eq(1);

    rekeyStub.resolves(undefined as any);
    now -= 25 * 60 * 60 * 1000;
    await ConfigRecoveryForceRekey.forceRekeyIfPossible(groupPk, 'failed');

    expect(rekeyStub.callCount, 'a clock moved back a day did not hold it').to.be.eq(2);
  });

  it('the 24h cooldown lapses — a failed rekey is retried, but not before 24h', async () => {
    // The cooldown is a SEPARATE guard from the once-per-session set above, and it is the only one
    // of the two that can lapse: the session set is only written on success, so the cooldown's
    // reachable job is throttling RETRIES after a rekey that threw. Untested, a guard that never
    // lapses would leave such a group unable to ever try again, and — because the interval is a
    // full day — would be indistinguishable from a working guard for that whole day.
    stubWarranted();
    levelNow();

    let now = 1_000_000;
    ConfigRecoveryForceRekey.setNowForTesting(() => now);

    // an attempt that FAILS: the cooldown is stamped before the call, the session set is not
    rekeyStub.rejects(new Error('swarm unreachable'));
    expect(await ConfigRecoveryForceRekey.forceRekeyIfPossible(groupPk, 'failed')).to.be.false;
    expect(rekeyStub.callCount, 'PREMISE: it genuinely attempted').to.be.eq(1);

    rekeyStub.resolves(undefined as any);

    // immediately after, and repeatedly: refused
    await ConfigRecoveryForceRekey.forceRekeyIfPossible(groupPk, 'failed');
    await ConfigRecoveryForceRekey.forceRekeyIfPossible(groupPk, 'failed');
    expect(rekeyStub.callCount, 'inside the window, however many polls run').to.be.eq(1);

    // 2 hours later: still refused. This step is what pins the interval at 24h — without it a
    // silent regression to a one-hour cooldown passes every other assertion here.
    now += 2 * 60 * 60 * 1000;
    await ConfigRecoveryForceRekey.forceRekeyIfPossible(groupPk, 'failed');
    expect(rekeyStub.callCount, 'two hours is not a lapse').to.be.eq(1);

    // a further 23 hours: the guard lapses and the failed rekey is retried.
    // This step also discriminates WHICH guard refused above — the once-per-session set never
    // lapses, so if it had been the blocker this would still read 1.
    now += 23 * 60 * 60 * 1000;
    await ConfigRecoveryForceRekey.forceRekeyIfPossible(groupPk, 'failed');
    expect(rekeyStub.callCount, 'past 24h the group gets another chance').to.be.eq(2);
  });
  describe('the backfill asks the whole swarm before a rekey is considered', () => {
    // Driven through the entry point the poller calls, with only the network call stubbed: the
    // retrieve, the parse, the merge input, the outcome record and the rekey are production code.
    //
    // Per-node answers are what `doUnsignedSnodeBatchRequestNoRetries` resolves to: one entry per
    // sub-request, `body` being the snode's JSON. A retrieve item on the wire carries `timestamp`
    // and `expiration` (the production poller's schema requires both). A node that errors or
    // times out makes that call throw, since it throws on anything but a 200 batch.
    const keysHash = 'keyshash1';
    const nodes = ['nodeA', 'nodeB', 'nodeC'];
    let merged: boolean;
    let batchStub: Sinon.SinonStub;
    let outcomeSpy: Sinon.SinonSpy;
    /** what SnodePool's cached swarm list currently holds; the network's list is always `nodes` */
    let cachedNodes: Array<string>;
    const asSnodes = (names: Array<string>) =>
      names.map((pubkey_ed25519, i) => ({ pubkey_ed25519, ip: `${i}`, port: i })) as any;

    /**
     * This names a keys message libSession rejects, such as one whose signature does not verify.
     */
    const rejectedHash = 'rejectedhash';
    /**
     * This names a keys message whose merge fails for a reason other than libSession rejecting it.
     */
    const failingHash = 'failinghash';

    /**
     * `rejected` holds only a message libSession rejects, and `rejected-then-message` holds that
     * message followed by the one we lack, in that order. `merge-fails` holds a message whose merge
     * fails for another reason.
     */
    type NodeAnswer =
      | 'empty'
      | 'has-message'
      | 'timeout'
      | 'rejected'
      | 'rejected-then-message'
      | 'merge-fails';

    function answer(kind: NodeAnswer) {
      if (kind === 'timeout') {
        throw new Error('timeout');
      }
      const item = (hash: string) => ({
        hash,
        data: 'AQID',
        timestamp: 1_700_000_000_000,
        expiration: 2e12,
      });
      const messages = {
        empty: [],
        'has-message': [item(keysHash)],
        rejected: [item(rejectedHash)],
        'rejected-then-message': [item(rejectedHash), item(keysHash)],
        'merge-fails': [item(failingHash)],
      }[kind];
      return [{ code: 200, body: { messages, more: false, t: 1_700_000_000_000 } }];
    }

    function stubSwarm(answers: Record<string, NodeAnswer>, { admin = true } = {}) {
      merged = false;
      Sinon.stub(UserGroupsWrapperActions, 'getGroup').resolves({
        pubkeyHex: groupPk,
        secretKey: admin ? new Uint8Array(64).fill(7) : null,
        authData: admin ? null : new Uint8Array(100).fill(3),
        kicked: false,
        destroyed: false,
      } as any);
      Sinon.stub(MetaGroupWrapperActions, 'activeHashesByConfig').resolves({
        groupInfo: [],
        groupMember: [],
        groupKeys: [keysHash],
      });
      Sinon.stub(MetaGroupWrapperActions, 'activeKeyMessages').callsFake(
        async (): Promise<Record<string, Uint8Array>> =>
          merged ? { [keysHash]: new Uint8Array([1, 2, 3]) } : {}
      );
      // As in the wrapper, a keys message libSession rejects is skipped and counted, the messages
      // after it still load, and any other failure throws.
      Sinon.stub(MetaGroupWrapperActions, 'metaMerge').callsFake(async (_pk, args) => {
        const keys = args.groupKeys ?? [];
        for (let i = 0; i < keys.length; i++) {
          if (keys[i].hash === failingHash) {
            throw new Error('the merge itself failed');
          }
          merged = merged || keys[i].hash === keysHash;
        }
        return keys.length;
      });
      cachedNodes = nodes;
      Sinon.stub(SnodePool, 'getSwarmFor').callsFake(async () => asSnodes(cachedNodes));
      Sinon.stub(SnodePool, 'getFreshSwarmFor').callsFake(async () => asSnodes(nodes));
      outcomeSpy = Sinon.spy(ConfigRecovery, 'backfillGroupKeysIfNeeded');
      batchStub = Sinon.stub(BatchRequests, 'doUnsignedSnodeBatchRequestNoRetries').callsFake(
        async ({ targetNode }: any) => answer(answers[targetNode.pubkey_ed25519]) as any
      );
      // the rest of what a rekey needs: detection saw the keys go, and this poll is level
      ConfigRecovery.recordDetection(groupPk, { status: 'conclusive', missingHashes: [keysHash] });
      levelNow();
    }

    async function lastOutcome() {
      return outcomeSpy.lastCall.returnValue;
    }

    function nodesAsked() {
      return batchStub.getCalls().map(c => c.args[0].targetNode.pubkey_ed25519);
    }

    it('node A has nothing, node B has the message: bytes captured and persisted, no rekey', async () => {
      stubSwarm({ nodeA: 'empty', nodeB: 'has-message', nodeC: 'empty' });

      const did = await ConfigRecoveryForceRekey.backfillKeysThenRekeyIfNeeded(groupPk);

      expect(
        nodesAsked(),
        'asked past the empty node, and stopped once it had the bytes'
      ).to.be.deep.eq(['nodeA', 'nodeB']);
      expect(merged, 'the bytes from node B were merged').to.be.true;
      expect(
        (LibSessionUtil.saveDumpsToDb as unknown as Sinon.SinonStub).calledWith(groupPk),
        'and persisted'
      ).to.be.true;
      expect(await lastOutcome()).to.be.eq('captured');
      expect(did).to.be.false;
      expect(rekeyStub.called, 'a message still on the swarm is re-stored, not replaced').to.be
        .false;
    });

    it('every node that answered is empty and one timed out: no failure, no rekey', async () => {
      stubSwarm({ nodeA: 'empty', nodeB: 'timeout', nodeC: 'empty' });

      const did = await ConfigRecoveryForceRekey.backfillKeysThenRekeyIfNeeded(groupPk);

      expect(nodesAsked(), 'PREMISE: every node was asked').to.be.deep.eq(nodes);
      expect(await lastOutcome(), 'the node that timed out may be the one holding it').to.be.eq(
        'inconclusive'
      );
      expect(did).to.be.false;
      expect(rekeyStub.called).to.be.false;
    });

    it("a node the cached list dropped is asked again from the network's list", async () => {
      // attempt 1: B times out, and the pool sheds it from the cached list
      stubSwarm({ nodeA: 'empty', nodeB: 'timeout', nodeC: 'empty' });
      await ConfigRecovery.backfillGroupKeysIfNeeded(groupPk);
      expect(await lastOutcome(), 'PREMISE: attempt 1 was inconclusive').to.be.eq('inconclusive');
      cachedNodes = ['nodeA', 'nodeC'];

      // attempt 2, past the bar: every node on the CACHED list answers empty, and B still does not
      ConfigRecovery.setNowForTesting(() => Date.now() + 2 * 60 * 60 * 1000);
      batchStub.resetHistory();
      levelNow();

      const did = await ConfigRecoveryForceRekey.backfillKeysThenRekeyIfNeeded(groupPk);

      expect(nodesAsked(), "B is back on the network's list, so it is asked").to.include('nodeB');
      expect(await lastOutcome(), 'B did not answer, so this is not a failure').to.be.eq(
        'inconclusive'
      );
      expect(did).to.be.false;
      expect(rekeyStub.called).to.be.false;
    });

    it('once the dropped node answers too, the failure stands', async () => {
      stubSwarm({ nodeA: 'empty', nodeB: 'empty', nodeC: 'empty' });
      cachedNodes = ['nodeA', 'nodeC'];

      const did = await ConfigRecoveryForceRekey.backfillKeysThenRekeyIfNeeded(groupPk);

      expect(nodesAsked(), "every node on the network's list, each once").to.be.deep.eq([
        'nodeA',
        'nodeC',
        'nodeB',
      ]);
      expect(await lastOutcome()).to.be.eq('failed');
      expect(did).to.be.true;
      expect(rekeyStub.callCount).to.be.eq(1);
    });

    it('a failure from an earlier poll never authorises a rekey in a later one', async () => {
      // poll N: the backfill FAILS, but this poll is not level, so the rekey refuses
      stubSwarm({ nodeA: 'empty', nodeB: 'empty', nodeC: 'empty' });
      ConfigRecovery.beginPollForSwarm(groupPk);
      await ConfigRecoveryForceRekey.backfillKeysThenRekeyIfNeeded(groupPk);
      expect(await lastOutcome(), 'PREMISE: poll N failed').to.be.eq('failed');
      expect(rekeyStub.called, 'PREMISE: and a different guard refused').to.be.false;
      const fetchesAfterPollN = batchStub.callCount;

      // poll N+1, inside the bar: no attempt is made, and every other guard now passes
      ConfigRecovery.beginPollForSwarm(groupPk);
      ConfigRecovery.markLocalStateLevelWithSwarm(groupPk);

      const did = await ConfigRecoveryForceRekey.backfillKeysThenRekeyIfNeeded(groupPk);

      expect(await lastOutcome(), 'PREMISE: barred').to.be.eq('barred');
      expect(batchStub.callCount, 'PREMISE: nothing fetched in poll N+1').to.be.eq(
        fetchesAfterPollN
      );
      expect(did).to.be.false;
      expect(rekeyStub.called, 'a peer may have re-stored the keys since poll N').to.be.false;
    });

    it('every node answered empty, detection says missing, admin: exactly one rekey', async () => {
      stubSwarm({ nodeA: 'empty', nodeB: 'empty', nodeC: 'empty' });

      const did = await ConfigRecoveryForceRekey.backfillKeysThenRekeyIfNeeded(groupPk);

      expect(nodesAsked(), 'PREMISE: every node was asked').to.be.deep.eq(nodes);
      expect(await lastOutcome()).to.be.eq('failed');
      expect(did).to.be.true;
      expect(rekeyStub.callCount).to.be.eq(1);
    });

    it('every node empty: a failure, and the next poll does not fetch again', async () => {
      stubSwarm({ nodeA: 'empty', nodeB: 'empty', nodeC: 'empty' });

      expect(await ConfigRecovery.backfillGroupKeysIfNeeded(groupPk)).to.be.eq('failed');
      expect(batchStub.callCount, 'PREMISE: the first attempt asked every node').to.be.eq(3);

      expect(await ConfigRecovery.backfillGroupKeysIfNeeded(groupPk)).to.be.eq('barred');
      expect(batchStub.callCount, 'barred, not re-fetched').to.be.eq(3);
    });

    it('a member whose group is flagged expired: no rekey, and the flag stays raised', async () => {
      const setExpired = Sinon.stub();
      Sinon.stub(ConvoHub, 'use').returns({
        get: () => ({ getIsExpired03Group: () => true, setIsExpired03Group: setExpired }),
      } as any);
      stubSwarm({ nodeA: 'empty', nodeB: 'empty', nodeC: 'empty' }, { admin: false });

      const did = await ConfigRecoveryForceRekey.backfillKeysThenRekeyIfNeeded(groupPk);

      expect(await lastOutcome(), 'PREMISE: every other precondition holds').to.be.eq('failed');
      expect(did).to.be.false;
      expect(rekeyStub.called, 'a member cannot mint a key').to.be.false;
      expect(setExpired.called, 'and nothing on this path touches the flag').to.be.false;
    });

    it('the backfill never writes the poll cursor, across a fetch from two nodes', async () => {
      // The backfill asks with no last_hash, so a cursor written from its results would jump past
      // messages the poll never consumed. The stubs below are what the poller's own fetch path
      // needs, so a backfill routed through it would write here rather than fail elsewhere.
      stubSwarm({ nodeA: 'empty', nodeB: 'has-message', nodeC: 'empty' });
      Sinon.stub(MetaGroupWrapperActions, 'activeHashes').resolves([]);
      stubData('getLastHashBySnode').resolves(undefined);
      const cursorWrites = stubData('updateLastHash').resolves();

      await ConfigRecovery.backfillGroupKeysIfNeeded(groupPk);

      expect(nodesAsked(), 'PREMISE: two nodes were asked').to.be.deep.eq(['nodeA', 'nodeB']);
      expect(merged, 'PREMISE: and the bytes were captured').to.be.true;
      expect(cursorWrites.called, 'no cursor written by the backfill').to.be.false;
    });

    it('a keys message libSession rejects does not stop the rest of that response from loading', async () => {
      stubSwarm({ nodeA: 'rejected-then-message', nodeB: 'empty', nodeC: 'empty' });

      const did = await ConfigRecoveryForceRekey.backfillKeysThenRekeyIfNeeded(groupPk);

      expect(merged, 'the message after the rejected one was loaded').to.be.true;
      expect(nodesAsked(), 'and node A was enough').to.be.deep.eq(['nodeA']);
      expect(await lastOutcome()).to.be.eq('captured');
      expect(did).to.be.false;
    });

    it('a node whose response held a message libSession rejects has still answered', async () => {
      // Every node answered and none gave us the bytes we lack, which is a failed attempt. Counting
      // those nodes as silent would make it inconclusive, and the rekey could never act on it.
      stubSwarm({ nodeA: 'rejected', nodeB: 'rejected', nodeC: 'rejected' });

      const did = await ConfigRecoveryForceRekey.backfillKeysThenRekeyIfNeeded(groupPk);

      expect(nodesAsked(), 'PREMISE: every node was asked').to.be.deep.eq(nodes);
      expect(merged, 'PREMISE: nothing we lack was loaded').to.be.false;
      expect(await lastOutcome()).to.be.eq('failed');
      expect(did, 'and the rekey may act on it').to.be.true;
      expect(rekeyStub.callCount).to.be.eq(1);
    });

    it('a merge that fails for another reason ends the attempt inconclusive', async () => {
      // A failure of the merge itself says nothing about what the swarm holds, so it must never let
      // the attempt end as failed and authorise a rekey.
      stubSwarm({ nodeA: 'merge-fails', nodeB: 'empty', nodeC: 'empty' });

      const did = await ConfigRecoveryForceRekey.backfillKeysThenRekeyIfNeeded(groupPk);

      expect(await lastOutcome()).to.be.eq('inconclusive');
      expect(did).to.be.false;
      expect(rekeyStub.called).to.be.false;
    });

    it('a partial capture is inconclusive, and barred', async () => {
      // Two keys hashes we lack; the swarm returns only one of them.
      const otherHash = 'keyshash2';
      stubSwarm({ nodeA: 'has-message', nodeB: 'empty', nodeC: 'empty' });
      (MetaGroupWrapperActions.activeHashesByConfig as Sinon.SinonStub).resolves({
        groupInfo: [],
        groupMember: [],
        groupKeys: [keysHash, otherHash],
      });

      const did = await ConfigRecoveryForceRekey.backfillKeysThenRekeyIfNeeded(groupPk);

      expect(merged, 'PREMISE: one of the two was captured').to.be.true;
      expect(nodesAsked(), 'PREMISE: every node was asked for the other').to.be.deep.eq(nodes);
      expect(await lastOutcome(), 'some bytes obtained is not a failure').to.be.eq('inconclusive');
      expect(did).to.be.false;
      expect(rekeyStub.called).to.be.false;
      expect(await ConfigRecovery.backfillGroupKeysIfNeeded(groupPk), 'and barred').to.be.eq(
        'barred'
      );
    });

    it('a fresh swarm fetch that throws is inconclusive, never a failure', async () => {
      stubSwarm({ nodeA: 'empty', nodeB: 'empty', nodeC: 'empty' });
      (SnodePool.getFreshSwarmFor as Sinon.SinonStub).rejects(new Error('no route'));

      const did = await ConfigRecoveryForceRekey.backfillKeysThenRekeyIfNeeded(groupPk);

      expect(nodesAsked(), 'PREMISE: the cached list was asked in full').to.be.deep.eq(nodes);
      expect(await lastOutcome(), 'the live swarm was never seen').to.be.eq('inconclusive');
      expect(did).to.be.false;
      expect(rekeyStub.called).to.be.false;
    });

    it('the backfill bar does not hold after the clock moves backwards', async () => {
      stubSwarm({ nodeA: 'empty', nodeB: 'empty', nodeC: 'empty' });
      const t0 = 1_700_000_000_000;
      ConfigRecovery.setNowForTesting(() => t0);
      expect(await ConfigRecovery.backfillGroupKeysIfNeeded(groupPk), 'PREMISE').to.be.eq('failed');
      const fetches = batchStub.callCount;

      ConfigRecovery.setNowForTesting(() => t0 - 2 * 60 * 60 * 1000);

      expect(await ConfigRecovery.backfillGroupKeysIfNeeded(groupPk)).to.be.eq('failed');
      expect(batchStub.callCount, 'it fetched again').to.be.greaterThan(fetches);
    });

    describe('with the rekey entry replaced by a no-op', () => {
      // The backfill has to be correct and shippable with the rekey deleted. Every outcome below is
      // one the backfill alone must produce, so a side effect that only happens on the rekey path
      // shows up here as a missing effect.
      beforeEach(() => {
        Sinon.stub(ConfigRecoveryForceRekey, 'forceRekeyIfPossible').resolves(false);
      });

      it('another node has the message: captured and persisted', async () => {
        stubSwarm({ nodeA: 'empty', nodeB: 'has-message', nodeC: 'empty' });

        await ConfigRecoveryForceRekey.backfillKeysThenRekeyIfNeeded(groupPk);

        expect(await lastOutcome()).to.be.eq('captured');
        expect(merged).to.be.true;
        expect(
          (LibSessionUtil.saveDumpsToDb as unknown as Sinon.SinonStub).calledWith(groupPk),
          'the dump is saved by the backfill itself'
        ).to.be.true;
      });

      it('gone from every node: a failure, and the next poll does not fetch again', async () => {
        stubSwarm({ nodeA: 'empty', nodeB: 'empty', nodeC: 'empty' });

        await ConfigRecoveryForceRekey.backfillKeysThenRekeyIfNeeded(groupPk);
        expect(await lastOutcome()).to.be.eq('failed');
        const fetches = batchStub.callCount;

        await ConfigRecoveryForceRekey.backfillKeysThenRekeyIfNeeded(groupPk);

        expect(await lastOutcome()).to.be.eq('barred');
        expect(batchStub.callCount, 'barred by the backfill itself').to.be.eq(fetches);
      });

      it('bytes already held: nothing fetched', async () => {
        stubSwarm({ nodeA: 'has-message', nodeB: 'has-message', nodeC: 'has-message' });
        merged = true;

        await ConfigRecoveryForceRekey.backfillKeysThenRekeyIfNeeded(groupPk);

        expect(await lastOutcome()).to.be.eq('captured');
        expect(batchStub.called).to.be.false;
      });

      it('captured bytes are what a later recovery round re-stores', async () => {
        stubSwarm({ nodeA: 'has-message', nodeB: 'empty', nodeC: 'empty' });
        Sinon.stub(MetaGroupWrapperActions, 'needsPush').resolves(false);
        const sendStub = Sinon.stub(MessageSender, 'sendEncryptedDataToSnode').callsFake(
          async ({ sortedSubRequests }: any) =>
            sortedSubRequests.map(() => ({ code: 200, body: { hash: 'newhash' } })) as any
        );
        Sinon.stub(ConvoHub, 'use').returns({ get: () => undefined } as any);

        await ConfigRecoveryForceRekey.backfillKeysThenRekeyIfNeeded(groupPk);
        expect(await lastOutcome(), 'PREMISE: captured').to.be.eq('captured');
        ConfigRecovery.markLocalStateLevelWithSwarm(groupPk);
        await ConfigRecovery.recoverIfNeeded(groupPk);

        const keysStores = sendStub
          .getCalls()
          .flatMap(c => c.args[0].sortedSubRequests)
          .filter((r: unknown) => r instanceof StoreGroupKeysSubRequest);
        expect(keysStores.length).to.be.eq(1);
      });
    });

    it('an inconclusive attempt is barred too, or a dead node means every node every poll', async () => {
      stubSwarm({ nodeA: 'timeout', nodeB: 'empty', nodeC: 'empty' });

      await ConfigRecovery.backfillGroupKeysIfNeeded(groupPk);
      await ConfigRecovery.backfillGroupKeysIfNeeded(groupPk);

      expect(batchStub.callCount, 'one attempt across the swarm, not two').to.be.eq(3);
    });

    describe('the backfill gives up on a hash every node has twice said it lacks', () => {
      // After a forced rekey the old generation's keys hash stays active with no bytes anywhere,
      // so without giving up every member would ask the whole swarm for it every hour.
      const HOUR = 60 * 60 * 1000;
      const t0 = 1_700_000_000_000;
      /** what Storage holds; it outlives resetForTesting, which stands in for a restart */
      let stored: Record<string, unknown>;

      beforeEach(() => {
        stored = {};
        TestUtils.stubStorage('get').callsFake((key: string) => stored[key] as any);
        TestUtils.stubStorage('put').callsFake(async (key: string, value: unknown) => {
          stored[key] = value;
        });
        TestUtils.stubStorage('remove').callsFake(async (key: string) => {
          delete stored[key];
        });
      });

      function at(ms: number) {
        ConfigRecovery.setNowForTesting(() => ms);
      }

      function restart() {
        ConfigRecovery.resetForTesting();
        ConfigRecoveryForceRekey.resetForTesting();
      }

      /** two FAILED attempts a bar apart, for a member */
      async function giveUpAsMember(answers: Record<string, NodeAnswer>) {
        stubSwarm(answers, { admin: false });
        at(t0);
        expect(await ConfigRecovery.backfillGroupKeysIfNeeded(groupPk), 'PREMISE').to.be.eq(
          'failed'
        );
        at(t0 + HOUR);
        expect(await ConfigRecovery.backfillGroupKeysIfNeeded(groupPk), 'PREMISE').to.be.eq(
          'failed'
        );
      }

      it('a member: two failures a bar apart, then no further fetch, before or after a restart', async () => {
        const answers: Record<string, NodeAnswer> = {
          nodeA: 'empty',
          nodeB: 'empty',
          nodeC: 'empty',
        };
        await giveUpAsMember(answers);
        expect(ConfigRecovery.givenUpKeysHashesForTesting(groupPk)).to.be.deep.eq([keysHash]);
        const fetches = batchStub.callCount;

        at(t0 + 2 * HOUR);
        expect(await ConfigRecovery.backfillGroupKeysIfNeeded(groupPk)).to.be.eq('barred');
        expect(batchStub.callCount, 'no fetch for a given-up hash').to.be.eq(fetches);

        restart();
        at(t0 + 3 * HOUR);
        expect(await ConfigRecovery.backfillGroupKeysIfNeeded(groupPk)).to.be.eq('barred');
        expect(batchStub.callCount, 'nor after a restart').to.be.eq(fetches);
      });

      it('a hash whose bytes libSession dropped is never fetched, and never counted as a failure', async () => {
        stubSwarm({ nodeA: 'empty', nodeB: 'empty', nodeC: 'empty' }, { admin: false });
        (MetaGroupWrapperActions.keysUnretainedHashes as Sinon.SinonStub).resolves([keysHash]);

        at(t0);
        await ConfigRecovery.backfillGroupKeysIfNeeded(groupPk);
        at(t0 + HOUR);
        await ConfigRecovery.backfillGroupKeysIfNeeded(groupPk);

        expect(batchStub.called, 'no fetch for it').to.be.false;
        expect(ConfigRecovery.givenUpKeysHashesForTesting(groupPk)).to.be.deep.eq([]);
        expect(stored, 'and no failure recorded for it').to.be.deep.eq({});
      });

      it('a dropped hash stays out of the record while a hash we lack is given up on', async () => {
        const droppedHash = 'droppedhash';
        stubSwarm({ nodeA: 'empty', nodeB: 'empty', nodeC: 'empty' }, { admin: false });
        (MetaGroupWrapperActions.activeHashesByConfig as Sinon.SinonStub).resolves({
          groupInfo: [],
          groupMember: [],
          groupKeys: [keysHash, droppedHash],
        });
        (MetaGroupWrapperActions.keysUnretainedHashes as Sinon.SinonStub).resolves([droppedHash]);

        at(t0);
        expect(await ConfigRecovery.backfillGroupKeysIfNeeded(groupPk), 'PREMISE').to.be.eq(
          'failed'
        );
        at(t0 + HOUR);
        expect(await ConfigRecovery.backfillGroupKeysIfNeeded(groupPk), 'PREMISE').to.be.eq(
          'failed'
        );

        expect(ConfigRecovery.givenUpKeysHashesForTesting(groupPk)).to.be.deep.eq([keysHash]);
        expect(JSON.stringify(stored), 'the dropped hash is in no record').to.not.include(
          droppedHash
        );
      });

      it('two failures less than a bar apart do not give up', async () => {
        // the bar itself is in memory, so a restart is the way two attempts come closer together
        stubSwarm({ nodeA: 'empty', nodeB: 'empty', nodeC: 'empty' }, { admin: false });
        at(t0);
        expect(await ConfigRecovery.backfillGroupKeysIfNeeded(groupPk), 'PREMISE').to.be.eq(
          'failed'
        );
        restart();
        at(t0 + HOUR / 2);
        expect(await ConfigRecovery.backfillGroupKeysIfNeeded(groupPk), 'PREMISE').to.be.eq(
          'failed'
        );

        expect(ConfigRecovery.givenUpKeysHashesForTesting(groupPk)).to.be.deep.eq([]);
      });

      it('an inconclusive attempt does not count towards giving up', async () => {
        const answers: Record<string, NodeAnswer> = {
          nodeA: 'timeout',
          nodeB: 'empty',
          nodeC: 'empty',
        };
        stubSwarm(answers, { admin: false });
        at(t0);
        expect(await ConfigRecovery.backfillGroupKeysIfNeeded(groupPk), 'PREMISE').to.be.eq(
          'inconclusive'
        );
        answers.nodeA = 'empty';
        at(t0 + HOUR);
        expect(await ConfigRecovery.backfillGroupKeysIfNeeded(groupPk), 'PREMISE').to.be.eq(
          'failed'
        );

        expect(ConfigRecovery.givenUpKeysHashesForTesting(groupPk)).to.be.deep.eq([]);
      });

      it('an admin whose every keys hash is missing keeps backfilling, and the rekey fires', async () => {
        stubSwarm({ nodeA: 'empty', nodeB: 'empty', nodeC: 'empty' });
        // two polls whose rekey is refused for being behind: a later poll has begun since the mark
        const behind = () => ConfigRecovery.beginPollForSwarm(groupPk);
        at(t0);
        behind();
        expect(await ConfigRecoveryForceRekey.backfillKeysThenRekeyIfNeeded(groupPk)).to.be.false;
        at(t0 + HOUR);
        expect(await ConfigRecoveryForceRekey.backfillKeysThenRekeyIfNeeded(groupPk)).to.be.false;
        expect(await lastOutcome(), 'PREMISE: the second failure').to.be.eq('failed');
        expect(
          ConfigRecovery.givenUpKeysHashesForTesting(groupPk),
          'PREMISE: given up as far as the record goes'
        ).to.be.deep.eq([keysHash]);
        const fetches = batchStub.callCount;

        at(t0 + 2 * HOUR);
        levelNow();
        const did = await ConfigRecoveryForceRekey.backfillKeysThenRekeyIfNeeded(groupPk);

        expect(batchStub.callCount, 'it fetched again').to.be.greaterThan(fetches);
        expect(await lastOutcome()).to.be.eq('failed');
        expect(did).to.be.true;
        expect(rekeyStub.callCount).to.be.eq(1);
      });

      it('a given-up hash seen held on the swarm is forgotten, and backfilled again', async () => {
        await giveUpAsMember({ nodeA: 'empty', nodeB: 'empty', nodeC: 'empty' });
        const fetches = batchStub.callCount;

        ConfigRecovery.beginPollForSwarm(groupPk);
        ConfigRecovery.recordHeld(groupPk, [keysHash]);
        await sleepFor(0);

        expect(ConfigRecovery.givenUpKeysHashesForTesting(groupPk)).to.be.deep.eq([]);
        expect(stored, 'and forgotten in storage').to.be.deep.eq({});

        at(t0 + 2 * HOUR);
        await ConfigRecovery.backfillGroupKeysIfNeeded(groupPk);
        expect(batchStub.callCount, 'a later loss is backfilled again').to.be.greaterThan(fetches);
      });

      it('a given-up hash that leaves the active keys hashes is forgotten', async () => {
        await giveUpAsMember({ nodeA: 'empty', nodeB: 'empty', nodeC: 'empty' });

        (MetaGroupWrapperActions.activeHashesByConfig as unknown as Sinon.SinonStub).resolves({
          groupInfo: [],
          groupMember: [],
          groupKeys: [],
        });
        at(t0 + 2 * HOUR);
        await ConfigRecovery.backfillGroupKeysIfNeeded(groupPk);

        expect(ConfigRecovery.givenUpKeysHashesForTesting(groupPk)).to.be.deep.eq([]);
        expect(stored, 'and forgotten in storage').to.be.deep.eq({});
      });

      it('a given-up hash is not logged every round, and still holds the banner up', async () => {
        await giveUpAsMember({ nodeA: 'empty', nodeB: 'empty', nodeC: 'empty' });
        Sinon.stub(MetaGroupWrapperActions, 'needsPush').resolves(false);
        const setExpired = Sinon.stub();
        Sinon.stub(ConvoHub, 'use').returns({
          get: () => ({
            getIsExpired03Group: () => false,
            setIsExpired03Group: setExpired,
            commit: Sinon.stub().resolves(),
          }),
        } as any);
        const warn = Sinon.spy(window.log, 'warn');

        await ConfigRecovery.recoverIfNeeded(groupPk);
        await ConfigRecovery.recoverIfNeeded(groupPk);

        expect(
          warn.getCalls().some(c => String(c.args[0]).includes('cannot repair from here')),
          'no per-round warning for a hash given up on'
        ).to.be.false;
        expect(setExpired.calledWith(true), 'PREMISE: the round reached the banner').to.be.true;
        expect(
          await ConfigRecovery.recoveryHoldsGroupExpired(groupPk),
          'the hash is still the evidence the banner is held up by'
        ).to.be.true;
      });

      it('deleting the group drops its record', async () => {
        await giveUpAsMember({ nodeA: 'empty', nodeB: 'empty', nodeC: 'empty' });
        expect(stored, 'PREMISE: the record was persisted').to.not.be.deep.eq({});
        TestUtils.stubWindowFeatureFlags();
        stubData('getAllConversations').resolves([]);
        stubData('saveConversation').resolves();
        await ConvoHub.use().load();
        ConvoHub.use().getOrCreate(groupPk, ConversationTypeEnum.GROUPV2);
        // the rest of the deletion is not this test's business: it stops at its first wrapper read
        (UserGroupsWrapperActions.getGroup as unknown as Sinon.SinonStub).rejects(
          new Error('stop here')
        );

        await ConvoHub.use()
          .deleteGroup(groupPk, {
            sendLeaveMessage: false,
            fromSyncMessage: false,
            deletionType: 'keepAsKicked',
            deleteAllMessagesOnSwarm: false,
            forceDestroyForAllMembers: false,
            clearFetchedHashes: false,
          })
          .catch(() => undefined);

        expect(stored).to.be.deep.eq({});
        expect(ConfigRecovery.givenUpKeysHashesForTesting(groupPk)).to.be.deep.eq([]);
        ConvoHub.use().reset();
      });
    });
  });
});
