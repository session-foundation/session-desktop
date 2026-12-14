import chai from 'chai';
import { describe } from 'mocha';
import Sinon from 'sinon';
import {
  GroupPubkeyType,
  MetaGroupWrapperNode,
  PubkeyType,
  UserGroupsWrapperNode,
} from 'libsession_util_nodejs';

import { ConversationTypeEnum } from '../../../../models/types';
import { Convo } from '../../../../models/conversation';
import { getSwarmPollingInstance } from '../../../../session/apis/snode_api';
import { SnodeAPIRetrieve } from '../../../../session/apis/snode_api/retrieveRequest';
import { SnodePool } from '../../../../session/apis/snode_api/snodePool';
import { SwarmPollingUserConfig } from '../../../../session/apis/snode_api/swarm_polling_config/SwarmPollingUserConfig';
import { SwarmPolling } from '../../../../session/apis/snode_api/swarmPolling';
import { ConfigRecovery } from '../../../../session/apis/snode_api/configRecovery';
import { ConvoHub } from '../../../../session/conversations';
import { UserUtils } from '../../../../session/utils';
import { UserSync } from '../../../../session/utils/job_runners/jobs/UserSyncJob';
import { LibSessionUtil } from '../../../../session/utils/libsession/libsession_utils';
import { MessageSender } from '../../../../session/sending/MessageSender';
import {
  ContactsWrapperActions,
  UserGenericWrapperActions,
} from '../../../../webworker/workers/browser/libsession_worker_interface';
import { SnodeNamespaces } from '../../../../session/apis/snode_api/namespaces';
import { BatchRequests } from '../../../../session/apis/snode_api/batchRequest';
import { ConfigTtlExtensionThrottle } from '../../../../session/apis/snode_api/configTtlExtensionThrottle';
import { Data } from '../../../../data/data';
import { sleepFor } from '../../../../session/utils/Promise';
import { ConfigRecoveryForceRekey } from '../../../../session/apis/snode_api/configRecoveryForceRekey';
import { GroupSync } from '../../../../session/utils/job_runners/jobs/GroupSyncJob';
import * as libsessionWorker from '../../../../webworker/workers/browser/libsession_worker_interface';
import { TestUtils } from '../../../test-utils';
import { generateFakeSnodes, stubData } from '../../../test-utils/utils';
import { ReduxOnionSelectors } from '../../../../state/selectors/onions';
import { HexString } from '../../../../node/hexStrings';
import { toFixedUint8ArrayOfLength } from '../../../../types/sqlSharedTypes';
import { fromArrayBufferToBase64, fromBase64ToArray } from '../../../../session/utils/String';
import { StoreGroupInfoSubRequest } from '../../../../session/apis/snode_api/SnodeRequestTypes';

const { expect } = chai;

/**
 * Recovery after an empty poll, which has to be tested through the POLLING PATH rather than
 * through ConfigRecovery directly.
 *
 * A device whose config has expired gets nothing back when it polls, because there is nothing left
 * on the swarm to return. So the level-with-swarm rule must not demand a *merge*: read as "a
 * successful poll AND merge" it can never be satisfied by exactly those devices, and it fails
 * silently — detection runs, the guard declines, no error and no failing test.
 *
 * A unit test against ConfigRecovery cannot catch that, because supplying the precondition in
 * setup is what hides it. So this one drives `pollOnceForKey` with an empty swarm and asserts the
 * re-store actually goes out. Asserting that recovery is skipped here is a FAIL, not a pass.
 */
/**
 * What the real retrieve returns from a swarm holding nothing for us: exactly one result per
 * namespace asked about, in the order asked, each a 200 with no messages. It never returns fewer
 * results than namespaces; it throws instead.
 */
async function emptySwarm(
  _node: unknown,
  _pubkey: unknown,
  namespacesAndLastHashes: Array<{ namespace: SnodeNamespaces }>
) {
  return namespacesAndLastHashes.map(({ namespace }) => ({
    code: 200,
    namespace,
    messages: { messages: [], more: false, t: 1 },
  })) as any;
}

/**
 * The same, with some namespaces answering differently. Every namespace asked about still gets
 * exactly one result.
 */
function swarmAnswering(
  overrides: Partial<Record<SnodeNamespaces, { code?: number; messages?: Array<unknown> }>>
) {
  return async (...args: Parameters<typeof emptySwarm>) =>
    (await emptySwarm(...args)).map((r: any) => {
      const override = overrides[r.namespace as SnodeNamespaces];
      return override
        ? {
            ...r,
            code: override.code ?? r.code,
            messages: { ...r.messages, messages: override.messages ?? [] },
          }
        : r;
    });
}

/**
 * A swarm holding `held` for each namespace, oldest first, that answers like the real one: from the
 * start when asked with no last hash, otherwise only what comes after the last hash, and nothing
 * when it does not know that hash. A namespace listed in `moreFor` says there is more to fetch.
 */
function swarmHolding(
  held: Partial<Record<SnodeNamespaces, Array<{ hash: string }>>>,
  moreFor: Array<SnodeNamespaces> = []
) {
  return async (
    _node: unknown,
    _pubkey: unknown,
    namespacesAndLastHashes: Array<{ namespace: SnodeNamespaces; lastHash: string | null }>
  ) =>
    namespacesAndLastHashes.map(({ namespace, lastHash }) => {
      const all = held[namespace] ?? [];
      const at = all.findIndex(m => m.hash === lastHash);
      const messages = !lastHash ? all : at >= 0 ? all.slice(at + 1) : [];
      return {
        code: 200,
        namespace,
        messages: { messages, more: moreFor.includes(namespace), t: 1 },
      };
    }) as any;
}

/** The last hash each poll's first retrieve asked `namespace` from, one entry per call. */
function lastHashesAskedFor(retrieve: Sinon.SinonStub, namespace: SnodeNamespaces) {
  return retrieve.args.map(
    ([, , namespacesAndLastHashes]: any) =>
      namespacesAndLastHashes.find((m: any) => m.namespace === namespace)?.lastHash
  );
}

describe('SwarmPolling: config recovery on an empty poll', () => {
  const ourPubkey = TestUtils.generateFakePubKey();
  const ourNumber = ourPubkey.key as PubkeyType;
  const missingHash = 'expiredhash1';

  let swarmPolling: SwarmPolling;
  let sendStub: Sinon.SinonStub;
  let retrieveStub: Sinon.SinonStub;

  beforeEach(async () => {
    // Note: these come first because they create `global.window` if it is missing, and
    // ConvoHub.reset() reads it. Other swarm-polling suites get away with the opposite order only
    // because an earlier test file happened to create it.
    TestUtils.stubWindowFeatureFlags();
    TestUtils.stubWindowLog();
    // keyed by swarm, and every test here polls the same one
    ConfigTtlExtensionThrottle.resetForTesting();
    ConvoHub.use().reset();
    ConfigRecovery.resetForTesting();
    Sinon.stub(UserSync, 'queueNewJobIfNeeded').resolves();
    Sinon.stub(UserUtils, 'getOurPubKeyStrFromCache').returns(ourNumber);
    Sinon.stub(UserUtils, 'isUsFromCache').callsFake(pk => pk === ourNumber);
    // a poll that gets past the early return goes on to decrypt, which needs our keypair
    Sinon.stub(UserUtils, 'getUserED25519KeyPairBytes').resolves({
      pubKeyBytes: new Uint8Array(32),
      privKeyBytes: new Uint8Array(64),
    });

    stubData('getAllConversations').resolves([]);
    TestUtils.stubData('getItemById');
    stubData('saveConversation').resolves();
    stubData('getSwarmNodesForPubkey').resolves();
    stubData('getLastHashBySnode').resolves();
    // needed as soon as a poll actually returns a message: pollNodeForKey records its last hash,
    // and an unstubbed failure there makes pollNodeForKey return null — which would make the
    // negative tests below pass for entirely the wrong reason.
    stubData('updateLastHash').resolves();
    stubData('createOrUpdateItem').resolves();
    Sinon.stub(Convo, 'commitConversationAndRefreshWrapper').resolves();

    TestUtils.stubLibSessionWorker(undefined);
    // needed once a poll gets past the early-return branch: pollOnceForKey then reaches
    // shouldLeaveNotPolledGroup, which reads the user-groups wrapper.
    TestUtils.stubUserGroupWrapper('getAllGroups', []);
    TestUtils.stubUserGroupWrapper('getAllLegacyGroups', []);
    Sinon.stub(SnodePool, 'getSwarmFor').resolves(generateFakeSnodes(5));
    Sinon.stub(ReduxOnionSelectors, 'isOnlineOutsideRedux').returns(true);
    TestUtils.stubWindow('inboxStore', undefined);
    TestUtils.stubWindow('isOnline', true);

    // the swarm has nothing for us — this is what an expired-config device sees on every poll
    retrieveStub = Sinon.stub(SnodeAPIRetrieve, 'retrieveNextMessagesNoRetries').callsFake(
      emptySwarm
    );

    // a clean local config that still believes it owns the hash the swarm has lost
    Sinon.stub(UserGenericWrapperActions, 'needsPush').resolves(false);
    Sinon.stub(UserGenericWrapperActions, 'activeHashes').callsFake(async variant =>
      variant === 'ContactsConfig' ? [missingHash] : []
    );
    Sinon.stub(UserGenericWrapperActions, 'push').resolves({
      data: [new Uint8Array([1, 2, 3])],
      seqno: 7,
      hashes: [],
      namespace: SnodeNamespaces.UserContacts,
    });
    Sinon.stub(LibSessionUtil, 'saveDumpsToDb').resolves();

    sendStub = Sinon.stub(MessageSender, 'sendEncryptedDataToSnode').callsFake(
      async ({ sortedSubRequests }: any) =>
        sortedSubRequests.map(() => ({ code: 200, body: { hash: 'newhash' } })) as any
    );

    const convoController = ConvoHub.use();
    await convoController.load();
    ConvoHub.use().getOrCreate(ourPubkey.key, ConversationTypeEnum.PRIVATE);

    swarmPolling = getSwarmPollingInstance();
    swarmPolling.resetSwarmPolling();
  });

  afterEach(() => {
    ConvoHub.use().reset();
    ConfigRecovery.resetForTesting();
    Sinon.restore();
  });

  it('re-stores after a successful poll that returned NO config messages', async () => {
    ConfigRecovery.recordDetection(ourNumber, {
      status: 'conclusive',
      missingHashes: [missingHash],
    });

    await swarmPolling.pollOnceForKey([ourNumber, ConversationTypeEnum.PRIVATE]);
    // the poller deliberately does not await recovery, so wait for the round it started
    await ConfigRecovery.waitForRecoveryForTesting(ourNumber);

    expect(
      ConfigRecovery.localStateIsLevelWithSwarm(ourNumber),
      'an empty poll leaves us level with the swarm — there is nothing unmerged out there'
    ).to.be.true;
    expect(
      sendStub.called,
      'recovery MUST run here; asserting it is skipped would encode the bug this test exists for'
    ).to.be.true;
  });

  it('an all-snodes-failed poll does NOT satisfy the guard, despite looking identical', async () => {
    // The trap: a failed poll and an empty swarm both arrive as an empty result set, so keying off
    // emptiness would treat "we couldn't reach anyone" as "there is nothing out there" and re-store
    // against a swarm we never actually read.
    retrieveStub.rejects(new Error('every snode timed out'));

    ConfigRecovery.recordDetection(ourNumber, {
      status: 'conclusive',
      missingHashes: [missingHash],
    });

    await swarmPolling.pollOnceForKey([ourNumber, ConversationTypeEnum.PRIVATE]);
    // the poller deliberately does not await recovery, so wait for the round it started
    await ConfigRecovery.waitForRecoveryForTesting(ourNumber);

    expect(retrieveStub.called, 'the poll must actually have been attempted').to.be.true;
    expect(
      ConfigRecovery.localStateIsLevelWithSwarm(ourNumber),
      'no snode answered, so we know nothing about the swarm'
    ).to.be.false;
    expect(sendStub.called, 'a failed poll must not license a re-store').to.be.false;
  });

  it('one config namespace failing does NOT satisfy the guard, even though others answered', async () => {
    // A half-fix that checks "some namespace answered" passes the empty-poll and all-snodes-failed
    // tests and fails only here. With one config namespace erroring we do not know the swarm state
    // for the configs in it, so there is nothing level to act on.
    retrieveStub.callsFake(swarmAnswering({ [SnodeNamespaces.UserContacts]: { code: 500 } }));

    ConfigRecovery.recordDetection(ourNumber, {
      status: 'conclusive',
      missingHashes: [missingHash],
    });

    await swarmPolling.pollOnceForKey([ourNumber, ConversationTypeEnum.PRIVATE]);
    // the poller deliberately does not await recovery, so wait for the round it started
    await ConfigRecovery.waitForRecoveryForTesting(ourNumber);

    expect(retrieveStub.called, 'the poll must actually have been attempted').to.be.true;
    expect(
      ConfigRecovery.localStateIsLevelWithSwarm(ourNumber),
      'a partial answer is not a full one'
    ).to.be.false;
    expect(sendStub.called, 'must not re-store on incomplete knowledge of the swarm').to.be.false;
  });

  it('a swallowed MERGE failure does NOT satisfy the guard, though the fetch succeeded', async () => {
    // The merge deliberately swallows and only logs, so its failure is neither a value nor an
    // exception. If the marker is reached anyway we assert "level with the swarm" over a config we
    // just failed to take in — and on Desktop that pairs with recovery to re-store stale state.
    retrieveStub.callsFake(
      swarmAnswering({
        [SnodeNamespaces.UserContacts]: {
          messages: [{ hash: 'h1', expiration: 1, data: 'x', timestamp: 1 }],
        },
      })
    );
    const mergeHandler = Sinon.stub(
      SwarmPollingUserConfig,
      'handleUserSharedConfigMessages'
    ).resolves(false);

    ConfigRecovery.recordDetection(ourNumber, {
      status: 'conclusive',
      missingHashes: [missingHash],
    });

    await swarmPolling.pollOnceForKey([ourNumber, ConversationTypeEnum.PRIVATE]);
    // the poller deliberately does not await recovery, so wait for the round it started
    await ConfigRecovery.waitForRecoveryForTesting(ourNumber);

    // Proves the path reached the decision rather than dying earlier. Without this the assertion
    // below passes over a dead harness, because a poll that never ran also leaves us "not level" —
    // confirmed by deleting a setup stub and watching this test stay green.
    expect(mergeHandler.callCount, 'the merge must actually have been reached').to.be.eq(1);
    expect(
      ConfigRecovery.localStateIsLevelWithSwarm(ourNumber),
      'a fetch we could not merge leaves us behind the swarm, not level with it'
    ).to.be.false;
    expect(sendStub.called, 'must not re-store over a config we failed to merge').to.be.false;
  });

  it('the same path DOES recover when the merge succeeds', async () => {
    // Without this, the swallowed-merge test cannot tell "the guard worked" from "nothing ran" — a
    // negative test cannot validate its own harness.
    retrieveStub.callsFake(
      swarmAnswering({
        [SnodeNamespaces.UserContacts]: {
          messages: [{ hash: 'h1', expiration: 1, data: 'x', timestamp: 1 }],
        },
      })
    );
    Sinon.stub(SwarmPollingUserConfig, 'handleUserSharedConfigMessages').resolves(true);

    ConfigRecovery.recordDetection(ourNumber, {
      status: 'conclusive',
      missingHashes: [missingHash],
    });

    await swarmPolling.pollOnceForKey([ourNumber, ConversationTypeEnum.PRIVATE]);
    // the poller deliberately does not await recovery, so wait for the round it started
    await ConfigRecovery.waitForRecoveryForTesting(ourNumber);

    expect(ConfigRecovery.localStateIsLevelWithSwarm(ourNumber)).to.be.true;
    expect(sendStub.called, 'proves the swallowed-merge path actually runs').to.be.true;
  });

  it('a merge that took in 1 of 2 does NOT satisfy the guard, despite reporting success', async () => {
    // libSession skips what it cannot merge and carries on — correct, and it means a partial merge
    // raises no error. The only way to see it is to compare what came back against what went in.
    const twoMessages = [
      { hash: 'h1', expiration: 1, data: 'a', timestamp: 1, storedAt: 1 },
      { hash: 'h2', expiration: 1, data: 'b', timestamp: 2, storedAt: 2 },
    ];
    retrieveStub.callsFake(
      swarmAnswering({ [SnodeNamespaces.UserContacts]: { messages: twoMessages } })
    );

    // exactly one of the two merges. Asserting "fewer than 2" would also pass if BOTH failed,
    // which is a different case and not the one this test is about.
    const mergeStub = Sinon.stub(ContactsWrapperActions, 'merge').resolves(['h1']);

    ConfigRecovery.recordDetection(ourNumber, {
      status: 'conclusive',
      missingHashes: [missingHash],
    });

    await swarmPolling.pollOnceForKey([ourNumber, ConversationTypeEnum.PRIVATE]);
    // the poller deliberately does not await recovery, so wait for the round it started
    await ConfigRecovery.waitForRecoveryForTesting(ourNumber);

    expect(mergeStub.callCount, 'the merge must actually have been reached').to.be.eq(1);
    expect(
      mergeStub.firstCall.args[0].length,
      'the fixture must really be the partial case: 2 handed in'
    ).to.be.eq(2);
    expect(
      ConfigRecovery.localStateIsLevelWithSwarm(ourNumber),
      '1 of 2 merged is not "we took in what we fetched"'
    ).to.be.false;
    expect(sendStub.called, 'must not re-store having only partly caught up').to.be.false;
  });

  it('merging BOTH does satisfy the guard', async () => {
    const twoMessages = [
      { hash: 'h1', expiration: 1, data: 'a', timestamp: 1, storedAt: 1 },
      { hash: 'h2', expiration: 1, data: 'b', timestamp: 2, storedAt: 2 },
    ];
    retrieveStub.callsFake(
      swarmAnswering({ [SnodeNamespaces.UserContacts]: { messages: twoMessages } })
    );

    Sinon.stub(ContactsWrapperActions, 'merge').resolves(['h1', 'h2']);

    ConfigRecovery.recordDetection(ourNumber, {
      status: 'conclusive',
      missingHashes: [missingHash],
    });

    await swarmPolling.pollOnceForKey([ourNumber, ConversationTypeEnum.PRIVATE]);
    // the poller deliberately does not await recovery, so wait for the round it started
    await ConfigRecovery.waitForRecoveryForTesting(ourNumber);

    expect(ConfigRecovery.localStateIsLevelWithSwarm(ourNumber)).to.be.true;
    expect(sendStub.called, 'proves the partial case above is a real distinction').to.be.true;
  });

  describe('a swarm withdrawn after a failed merge', () => {
    const contact = { hash: 'h1', expiration: 1, data: 'x', timestamp: 1 };
    let mergeHandler: Sinon.SinonStub;
    let now: number;
    /** what Storage holds; it outlives resetForTesting, which stands in for a restart */
    let stored: Record<string, unknown>;

    beforeEach(() => {
      now = 1_700_000_000_000;
      ConfigRecovery.setNowForTesting(() => now);
      stored = {};
      TestUtils.stubStorage('get').callsFake((key: string) => stored[key] as any);
      TestUtils.stubStorage('put').callsFake(async (key: string, value: unknown) => {
        stored[key] = value;
      });
      TestUtils.stubStorage('remove').callsFake(async (key: string) => {
        delete stored[key];
      });
      // The cursor is kept per snode, and a snode not polled before has none, so a poll that
      // reached one would fetch from the start anyway. Every poll asks the same snodes here.
      (SnodePool.getSwarmFor as unknown as Sinon.SinonStub).resolves(generateFakeSnodes(2));
      retrieveStub.callsFake(swarmHolding({ [SnodeNamespaces.UserContacts]: [contact] }));
      mergeHandler = Sinon.stub(SwarmPollingUserConfig, 'handleUserSharedConfigMessages');
      mergeHandler.resolves(false);
      ConfigRecovery.recordDetection(ourNumber, {
        status: 'conclusive',
        missingHashes: [missingHash],
      });
    });

    async function poll() {
      await swarmPolling.pollOnceForKey([ourNumber, ConversationTypeEnum.PRIVATE]);
      // the poller deliberately does not await recovery, so wait for the round it started
      await ConfigRecovery.waitForRecoveryForTesting(ourNumber);
    }

    /** Whether the last poll asked for the contacts config from the start. */
    function lastPollFetchedConfigFromStart() {
      return lastHashesAskedFor(retrieveStub, SnodeNamespaces.UserContacts).at(-1) === '';
    }

    it('stays withdrawn through a poll that only fetches from the cursor, and through time alone', async () => {
      // The cursor advances when a message is FETCHED, before the merge is attempted, so the
      // message that failed to merge is never offered again from the cursor. A poll from the
      // cursor comes back empty, which is indistinguishable from a healthy empty swarm.
      await poll();
      expect(mergeHandler.callCount, 'poll N must actually have reached the merge').to.be.eq(1);
      expect(ConfigRecovery.localStateIsLevelWithSwarm(ourNumber), 'poll N refuses').to.be.false;

      // The next poll fetches from the start and the merge fails again.
      await poll();
      expect(lastPollFetchedConfigFromStart(), 'PREMISE: the re-fetch was made').to.be.true;
      expect(mergeHandler.callCount, 'and merged the message again').to.be.eq(2);

      // Before the next re-fetch is due, a poll from the cursor is empty and merges nothing.
      mergeHandler.resolves(true);
      await poll();
      expect(lastPollFetchedConfigFromStart(), 'PREMISE: this poll went from the cursor').to.be
        .false;
      expect(
        ConfigRecovery.localStateIsLevelWithSwarm(ourNumber),
        'a clean-looking poll from the cursor does not end the withdrawal'
      ).to.be.false;

      now += 24 * 60 * 60 * 1000;
      expect(
        ConfigRecovery.localStateIsLevelWithSwarm(ourNumber),
        'nor does time passing without a poll'
      ).to.be.false;
      expect(sendStub.called, 'and nothing is re-stored').to.be.false;
    });

    /** Recovery state is lost and rebuilt from storage; the cursors stay where they were. */
    function restart() {
      ConfigRecovery.resetForTesting();
      ConfigRecovery.setNowForTesting(() => now);
      ConfigRecovery.recordDetection(ourNumber, {
        status: 'conclusive',
        missingHashes: [missingHash],
      });
    }

    function storedFailedRefetches() {
      const record = stored[`configRecoveryPendingRefetch-${ourNumber}`];
      return typeof record === 'string' ? JSON.parse(record).failedRefetches : undefined;
    }

    it('a swarm withdrawn before a restart stays withdrawn, and re-fetches on its first poll', async () => {
      await poll();
      await poll();
      expect(lastPollFetchedConfigFromStart(), 'PREMISE: a re-fetch was made').to.be.true;
      expect(storedFailedRefetches(), 'PREMISE: the failed re-fetch is stored').to.be.eq(1);

      // The cursors are past the message that failed, so a poll from them comes back empty and
      // would look level without it.
      restart();
      now += 60 * 1000;
      await poll();
      expect(
        lastPollFetchedConfigFromStart(),
        'the first poll after a restart re-fetches, though the backoff has not passed'
      ).to.be.true;
      expect(ConfigRecovery.localStateIsLevelWithSwarm(ourNumber), 'still withdrawn').to.be.false;
      expect(storedFailedRefetches(), 'and the count of failed re-fetches carries on').to.be.eq(2);

      restart();
      mergeHandler.resolves(true);
      await poll();
      expect(lastPollFetchedConfigFromStart(), 'PREMISE: re-fetched after the second restart').to.be
        .true;
      expect(
        mergeHandler.lastCall.args[0].map((m: any) => m.hash),
        'the message that failed is merged again'
      ).to.be.deep.eq(['h1']);
      expect(ConfigRecovery.localStateIsLevelWithSwarm(ourNumber), 'which ends the withdrawal').to
        .be.true;
      expect(storedFailedRefetches(), 'and the stored record').to.be.undefined;
      expect(sendStub.called, 'so recovery runs').to.be.true;
    });

    it('a removed group keeps no stored re-fetch', async () => {
      const groupPk = TestUtils.generateFakeClosedGroupV2PkStr();
      ConfigRecovery.markMergeIncompleteForSwarm(groupPk);
      expect(stored[`configRecoveryPendingRefetch-${groupPk}`], 'PREMISE: the withdrawal is stored')
        .to.not.be.undefined;

      await ConfigRecovery.forgetGroup(groupPk);
      expect(stored[`configRecoveryPendingRefetch-${groupPk}`]).to.be.undefined;
      ConfigRecovery.resetForTesting();
      expect(ConfigRecovery.configRefetchIsDue(groupPk), 'nothing is reloaded').to.be.false;
    });

    it('the poll after a failed merge fetches the config namespaces from the start, merges them, and is level', async () => {
      // The message namespace has a cursor of its own, which the re-fetch must keep.
      (Data.getLastHashBySnode as unknown as Sinon.SinonStub).callsFake(
        async (_convo: string, _snode: string, namespace: number) =>
          namespace === SnodeNamespaces.Default ? 'messagecursor' : undefined
      );
      await poll();
      expect(ConfigRecovery.localStateIsLevelWithSwarm(ourNumber), 'PREMISE: withdrawn').to.be
        .false;
      expect(
        lastHashesAskedFor(retrieveStub, SnodeNamespaces.UserContacts).at(-1),
        'PREMISE: poll N fetched from the start, as a first poll does'
      ).to.be.eq('');

      expect(
        mergeHandler.firstCall.args[0].map((m: any) => m.hash),
        'PREMISE: poll N fetched the message whose merge failed'
      ).to.be.deep.eq(['h1']);

      mergeHandler.resolves(true);
      await poll();

      expect(lastPollFetchedConfigFromStart(), 'the config namespace is fetched from the start').to
        .be.true;
      expect(
        lastHashesAskedFor(retrieveStub, SnodeNamespaces.Default).at(-1),
        'the message namespace still goes from its cursor'
      ).to.be.eq('messagecursor');
      expect(
        mergeHandler.lastCall.args[0].map((m: any) => m.hash),
        'the message that failed is merged again'
      ).to.be.deep.eq(['h1']);
      expect(ConfigRecovery.localStateIsLevelWithSwarm(ourNumber), 'and the swarm is level').to.be
        .true;
      expect(sendStub.called, 'so recovery runs again').to.be.true;

      await poll();
      expect(lastPollFetchedConfigFromStart(), 'once level, polls go from the cursor again').to.be
        .false;
    });

    it('a re-fetch that is not level waits a doubled delay before the next, up to a ceiling', async () => {
      const minute = 60 * 1000;
      await poll();
      await poll();
      expect(lastPollFetchedConfigFromStart(), 'PREMISE: the first re-fetch is the next poll').to.be
        .true;

      // Each re-fetch fails, and the wait before the next doubles until it reaches the ceiling.
      const waits = [1, 2, 4, 8, 16, 30, 30].map(m => m * minute);
      for (const wait of waits) {
        now += wait - 1000;
        // eslint-disable-next-line no-await-in-loop
        await poll();
        expect(lastPollFetchedConfigFromStart(), `no re-fetch a second before ${wait}ms`).to.be
          .false;
        now += 1000;
        // eslint-disable-next-line no-await-in-loop
        await poll();
        expect(lastPollFetchedConfigFromStart(), `a re-fetch after ${wait}ms`).to.be.true;
      }
      expect(ConfigRecovery.localStateIsLevelWithSwarm(ourNumber)).to.be.false;
    });

    it('a re-fetch a snode cut short is not level, and the next one waits', async () => {
      await poll();
      mergeHandler.resolves(true);
      retrieveStub.callsFake(
        swarmHolding({ [SnodeNamespaces.UserContacts]: [contact] }, [SnodeNamespaces.UserContacts])
      );
      await poll();
      expect(lastPollFetchedConfigFromStart(), 'PREMISE: the re-fetch was made').to.be.true;
      expect(
        ConfigRecovery.localStateIsLevelWithSwarm(ourNumber),
        'a snode that held back config messages did not give us everything'
      ).to.be.false;

      retrieveStub.callsFake(swarmHolding({ [SnodeNamespaces.UserContacts]: [contact] }));
      await poll();
      expect(lastPollFetchedConfigFromStart(), 'the next re-fetch waits').to.be.false;
    });
  });

  it('a failed FETCH does NOT stick — a later clean poll restores level', async () => {
    // Read as a pair with the failed-merge test, which pulls the opposite way. An incomplete MERGE
    // is permanently disqualifying because the cursor moved past what we could not take in; a
    // failed FETCH loses nothing, so withdrawing the swarm for the session over a network blip
    // would be wrong.
    // Without this test, "simplifying" the narrow scoping into an unconditional sticky passes
    // everything else in the suite.
    retrieveStub.rejects(new Error('every snode timed out'));

    ConfigRecovery.recordDetection(ourNumber, {
      status: 'conclusive',
      missingHashes: [missingHash],
    });

    await swarmPolling.pollOnceForKey([ourNumber, ConversationTypeEnum.PRIVATE]);
    // the poller deliberately does not await recovery, so wait for the round it started
    await ConfigRecovery.waitForRecoveryForTesting(ourNumber);
    expect(ConfigRecovery.localStateIsLevelWithSwarm(ourNumber), 'poll N failed').to.be.false;

    // the swarm comes back; nothing was lost, so this must recover
    retrieveStub.callsFake(emptySwarm);

    await swarmPolling.pollOnceForKey([ourNumber, ConversationTypeEnum.PRIVATE]);
    // the poller deliberately does not await recovery, so wait for the round it started
    await ConfigRecovery.waitForRecoveryForTesting(ourNumber);

    expect(
      ConfigRecovery.localStateIsLevelWithSwarm(ourNumber),
      'a transient fetch failure must not withdraw the swarm for the session'
    ).to.be.true;
    expect(sendStub.called, 'and recovery proceeds once we can see the swarm again').to.be.true;
  });

  it('a recovery that THROWS must not fail the poll it rides on', async () => {
    // Recovery is a best-effort repair riding on the poll. If a throw escapes into pollOnceForKey it
    // fails the whole poll — no messages processed, no configs merged — and it recurs every poll,
    // because the condition that threw does not clear. That would make the repair destroy the
    // mechanism it depends on. libSession's push() throws for a config with no encryption keys; on
    // Desktop push() runs in the restore, so that is where this one throws.
    //
    // Observable here: the poll completes, its configs merge, its other messages reach decryption,
    // and no recovery backoff is consumed. The poller keeps no failure count to check.
    retrieveStub.callsFake(
      swarmAnswering({
        [SnodeNamespaces.UserContacts]: {
          messages: [{ hash: 'h1', expiration: 1, data: 'x', timestamp: 1 }],
        },
        [SnodeNamespaces.Default]: {
          messages: [{ hash: 'dm1', expiration: 1, data: 'AQID', timestamp: 1 }],
        },
      })
    );
    stubData('getSeenMessagesByHashList').resolves([]);
    const decryptStub = Sinon.stub(
      libsessionWorker.MultiEncryptWrapperActions,
      'decryptFor1o1'
    ).resolves([]);
    const mergeHandler = Sinon.stub(
      SwarmPollingUserConfig,
      'handleUserSharedConfigMessages'
    ).resolves(true);

    (UserGenericWrapperActions.push as Sinon.SinonStub).rejects(
      new Error('Cannot push data without an encryption key!')
    );

    ConfigRecovery.recordDetection(ourNumber, {
      status: 'conclusive',
      missingHashes: [missingHash],
    });

    // the load-bearing half: the poll itself must complete
    await swarmPolling.pollOnceForKey([ourNumber, ConversationTypeEnum.PRIVATE]);
    // the poller deliberately does not await recovery, so wait for the round it started
    await ConfigRecovery.waitForRecoveryForTesting(ourNumber);

    expect(
      mergeHandler.callCount,
      'the poll did its real work — configs were still merged'
    ).to.be.eq(1);
    expect(
      ConfigRecovery.localStateIsLevelWithSwarm(ourNumber),
      'and the poll completed far enough to reach the level-with-swarm marker'
    ).to.be.true;
    expect(
      decryptStub.getCalls().some(c => c.args[0].some(m => m.messageHash === 'dm1')),
      "and the poll's other message still reached decryption"
    ).to.be.true;

    // and the recovery half: nothing barred, nothing consumed, still retryable
    (UserGenericWrapperActions.push as Sinon.SinonStub).resolves({
      data: [new Uint8Array([1, 2, 3])],
      seqno: 7,
      hashes: [],
      namespace: SnodeNamespaces.UserContacts,
    });
    retrieveStub.callsFake(emptySwarm);

    await swarmPolling.pollOnceForKey([ourNumber, ConversationTypeEnum.PRIVATE]);
    // the poller deliberately does not await recovery, so wait for the round it started
    await ConfigRecovery.waitForRecoveryForTesting(ourNumber);

    expect(
      sendStub.called,
      'a thrown recovery consumed no backoff and barred nothing — the hash is still ours to fix'
    ).to.be.true;
  });

  it('a poll that DISCARDED its fetch because our hashes were reset mid-fetch is not level', async () => {
    // pollNodeForKey's own discard path: the cursor is reset while the fetch is in flight, so the
    // poll drops what it fetched and returns nothing. That arrives as an empty result set from a
    // snode that did answer, and we have not merged whatever the swarm holds.
    let reset = false;
    (Data.getLastHashBySnode as unknown as Sinon.SinonStub).callsFake(async () =>
      reset ? undefined : 'seenhash'
    );
    stubData('clearLastHashesForConvoId').resolves();
    retrieveStub.callsFake(async (...args: Parameters<typeof emptySwarm>) => {
      // both polled snodes read their cursors before either fetch returns, as on the network
      await sleepFor(5);
      if (!reset) {
        reset = true;
        await swarmPolling.resetLastHashesForConversation(ourNumber);
      }
      return emptySwarm(...args);
    });
    ConfigRecovery.recordDetection(ourNumber, {
      status: 'conclusive',
      missingHashes: [missingHash],
    });

    await swarmPolling.pollOnceForKey([ourNumber, ConversationTypeEnum.PRIVATE]);
    await ConfigRecovery.waitForRecoveryForTesting(ourNumber);

    expect(retrieveStub.callCount, 'PREMISE: both fetches ran').to.be.eq(2);
    expect(reset, 'PREMISE: and the reset landed during them').to.be.true;
    expect(ConfigRecovery.localStateIsLevelWithSwarm(ourNumber)).to.be.false;
    expect(sendStub.called, 'nothing re-stored over a fetch we threw away').to.be.false;
  });

  describe('detection through the real retrieve', () => {
    // Nothing is fed to the detection store by hand here. The retrieve, the expire sub-request it
    // appends for the hashes we hold, and the reading of its response are production code; only
    // the network call is stubbed. Its answer is one entry per sub-request, a retrieve body per
    // namespace and, for the expire, the recursive `swarm` dict: per member, the `updated` hashes
    // and an `unchanged` map, present whenever `extend` was set.
    function stubNetwork({ swarmHolds }: { swarmHolds: boolean }) {
      retrieveStub.restore();
      return Sinon.stub(BatchRequests, 'doUnsignedSnodeBatchRequestNoRetries').callsFake(
        async ({ unsignedSubRequests }: any) =>
          unsignedSubRequests.map((r: any) =>
            r.method === 'expire'
              ? {
                  code: 200,
                  body: {
                    swarm: {
                      snodeA: {
                        expiry: 1,
                        signature: 'sig',
                        updated: [],
                        unchanged: swarmHolds ? { [missingHash]: 2 } : {},
                      },
                    },
                  },
                }
              : { code: 200, body: { messages: [], more: false, t: 1 } }
          ) as any
      );
    }

    function expireAskedAbout(batch: Sinon.SinonStub) {
      return batch
        .getCalls()
        .flatMap(c => c.args[0].unsignedSubRequests)
        .filter((r: any) => r.method === 'expire')
        .flatMap((r: any) => r.messageHashes);
    }

    it('a poll that fetched the config superseding a missing hash does not put that hash back', async () => {
      // Another device pushed a new contacts config and deleted the old message. This poll asks the
      // swarm to extend the old hash, hears it is gone, and fetches the new message in the same
      // response. The merge runs before recovery inspects, so the old hash is no longer active.
      retrieveStub.restore();
      const newHash = 'newcontactshash';
      let merged = false;
      const mergeStub = Sinon.stub(ContactsWrapperActions, 'merge').callsFake(async () => {
        merged = true;
        return [newHash];
      });
      const activeHashes = UserGenericWrapperActions.activeHashes as unknown as Sinon.SinonStub;
      activeHashes.callsFake(async (variant: string) =>
        variant === 'ContactsConfig' ? [merged ? newHash : missingHash] : []
      );
      const batch = Sinon.stub(BatchRequests, 'doUnsignedSnodeBatchRequestNoRetries').callsFake(
        async ({ unsignedSubRequests }: any) =>
          unsignedSubRequests.map((r: any) => {
            if (r.method === 'expire') {
              return {
                code: 200,
                body: {
                  swarm: {
                    snodeA: { expiry: 1, signature: 'sig', updated: [], unchanged: {} },
                  },
                },
              };
            }
            const messages =
              r.namespace === SnodeNamespaces.UserContacts
                ? [{ hash: newHash, data: 'AQID', timestamp: 1, expiration: Date.now() + 60_000 }]
                : [];
            return { code: 200, body: { messages, more: false, t: 1 } };
          }) as any
      );
      const recordDetection = Sinon.spy(ConfigRecovery, 'recordDetection');

      await swarmPolling.pollOnceForKey([ourNumber, ConversationTypeEnum.PRIVATE]);
      await ConfigRecovery.waitForRecoveryForTesting(ourNumber);

      expect(expireAskedAbout(batch), 'PREMISE: the poll asked about the old hash').to.include(
        missingHash
      );
      expect(
        recordDetection.calledWithMatch(ourNumber, {
          status: 'conclusive',
          missingHashes: [missingHash],
        }),
        'PREMISE: and heard it was gone'
      ).to.be.true;
      expect(mergeStub.called, 'PREMISE: the new message was merged').to.be.true;
      expect(ConfigRecovery.localStateIsLevelWithSwarm(ourNumber), 'PREMISE: and was level').to.be
        .true;
      expect(sendStub.called, 'the superseded message is not put back').to.be.false;
    });

    it('a hash the swarm no longer holds is detected and re-stored', async () => {
      const batch = stubNetwork({ swarmHolds: false });

      await swarmPolling.pollOnceForKey([ourNumber, ConversationTypeEnum.PRIVATE]);
      await ConfigRecovery.waitForRecoveryForTesting(ourNumber);

      expect(expireAskedAbout(batch), 'PREMISE: the poll asked about the hash we hold').to.include(
        missingHash
      );
      expect(sendStub.called, 'the swarm lost it, so it goes back').to.be.true;
    });

    it('the same poll with the swarm still holding it re-stores nothing', async () => {
      const batch = stubNetwork({ swarmHolds: true });

      await swarmPolling.pollOnceForKey([ourNumber, ConversationTypeEnum.PRIVATE]);
      await ConfigRecovery.waitForRecoveryForTesting(ourNumber);

      expect(expireAskedAbout(batch), 'PREMISE: the poll asked about the hash we hold').to.include(
        missingHash
      );
      expect(ConfigRecovery.localStateIsLevelWithSwarm(ourNumber), 'PREMISE: and was level').to.be
        .true;
      expect(sendStub.called).to.be.false;
    });

    it('one polled node reporting a hash held does not clear another reporting it missing', async () => {
      // A poll asks two nodes and reads each expire answer as it arrives. The first to answer
      // reports the hash missing; the second, answering after it, reports it held.
      retrieveStub.restore();
      let calls = 0;
      const batch = Sinon.stub(BatchRequests, 'doUnsignedSnodeBatchRequestNoRetries').callsFake(
        async ({ unsignedSubRequests }: any) => {
          calls += 1;
          const holds = calls > 1;
          if (holds) {
            await sleepFor(20);
          }
          return unsignedSubRequests.map((r: any) =>
            r.method === 'expire'
              ? {
                  code: 200,
                  body: {
                    swarm: {
                      snodeA: {
                        expiry: 1,
                        signature: 'sig',
                        updated: [],
                        unchanged: holds ? { [missingHash]: 2 } : {},
                      },
                    },
                  },
                }
              : { code: 200, body: { messages: [], more: false, t: 1 } }
          ) as any;
        }
      );
      const recordHeld = Sinon.spy(ConfigRecovery, 'recordHeld');

      await swarmPolling.pollOnceForKey([ourNumber, ConversationTypeEnum.PRIVATE]);
      await ConfigRecovery.waitForRecoveryForTesting(ourNumber);

      expect(
        expireAskedAbout(batch).filter(hash => hash === missingHash).length,
        'PREMISE: both nodes were asked about the hash'
      ).to.be.eq(2);
      expect(
        recordHeld.calledWithMatch(ourNumber, [missingHash]),
        'PREMISE: the second answer reported it held'
      ).to.be.true;
      expect(ConfigRecovery.getMissingHashes(ourNumber), 'the missing entry stays').to.include(
        missingHash
      );
      expect(sendStub.called, 'and it goes back').to.be.true;
    });

    it('a poll inside the extension cooldown sends no expire and records nothing', async () => {
      // A throttled poll asks the swarm nothing about our hashes, so it has learned nothing: the
      // silence must not read as "none of them unchanged", which is every hash gone.
      ConfigTtlExtensionThrottle.recordSuccessfulExtension(ourNumber);
      const batch = stubNetwork({ swarmHolds: false });
      const recordDetection = Sinon.spy(ConfigRecovery, 'recordDetection');
      const recordHeld = Sinon.spy(ConfigRecovery, 'recordHeld');

      await swarmPolling.pollOnceForKey([ourNumber, ConversationTypeEnum.PRIVATE]);
      await ConfigRecovery.waitForRecoveryForTesting(ourNumber);

      expect(batch.called, 'PREMISE: the poll went out').to.be.true;
      expect(expireAskedAbout(batch), 'no expire inside the cooldown').to.be.deep.eq([]);
      expect(ConfigRecovery.localStateIsLevelWithSwarm(ourNumber), 'PREMISE: and was level').to.be
        .true;
      expect(recordDetection.called, 'nothing recorded as missing').to.be.false;
      expect(recordHeld.called, 'nor as held').to.be.false;
      expect(ConfigRecovery.getMissingHashes(ourNumber)).to.be.deep.eq([]);
      expect(sendStub.called, 'so nothing is re-stored').to.be.false;
    });
  });

  describe('the expired banner across polls, for a group whose keys are all gone', () => {
    // A member device that still has lastHashes for the group's config namespaces, while the
    // swarm has lost every keys message and this device holds no bytes for any of them.
    // Everything below the network call is production code: the poll, the expire sub-request and
    // its reading, the empty-fetch check, recovery.
    const keysHash = 'groupkeyshash1';
    let groupPk: GroupPubkeyType;
    /** whether the expire response reports the keys hash held by the one member that answers */
    let swarmHoldsKeys: boolean;

    beforeEach(() => {
      groupPk = TestUtils.generateFakeClosedGroupV2PkStr();
      swarmHoldsKeys = false;
      const group = { pubkeyHex: groupPk, secretKey: null, authData: new Uint8Array(100) };
      const answers: Record<string, unknown> = {
        activeHashes: [keysHash],
        activeHashesByConfig: { groupInfo: [], groupMember: [], groupKeys: [keysHash] },
        activeKeyMessages: {},
        needsPush: false,
        metaMerge: 0,
        infoGet: { isDestroyed: false },
        memberGetAllPendingRemovals: [],
        memberGet: null,
        keysAdmin: false,
        memberGetAll: [],
        keyGetAll: [],
        getGroup: group,
      };
      (libsessionWorker.callLibSessionWorker as unknown as Sinon.SinonStub).callsFake(
        async ([, fn]: any) => answers[fn]
      );
      (
        libsessionWorker.UserGroupsWrapperActions.getAllGroups as unknown as Sinon.SinonStub
      ).resolves([group]);
      Sinon.stub(SnodePool, 'getFreshSwarmFor').resolves(generateFakeSnodes(5));
      (Data.getLastHashBySnode as unknown as Sinon.SinonStub).resolves('seenhash');

      retrieveStub.restore();
      Sinon.stub(BatchRequests, 'doUnsignedSnodeBatchRequestNoRetries').callsFake(
        async ({ unsignedSubRequests }: any) =>
          unsignedSubRequests.map((r: any) =>
            r.method === 'expire'
              ? {
                  code: 200,
                  body: {
                    swarm: {
                      snodeA: {
                        expiry: 1,
                        signature: 'sig',
                        updated: [],
                        unchanged: swarmHoldsKeys ? { [keysHash]: 2 } : {},
                      },
                    },
                  },
                }
              : { code: 200, body: { messages: [], more: false, t: 1 } }
          ) as any
      );
    });

    it('stays raised from one poll to the next', async () => {
      const convo = ConvoHub.use().getOrCreate(groupPk, ConversationTypeEnum.GROUPV2);
      const setExpired = Sinon.spy(convo, 'setIsExpired03Group');

      await swarmPolling.pollOnceForKey([groupPk, ConversationTypeEnum.GROUPV2]);
      await ConfigRecovery.waitForRecoveryForTesting(groupPk);
      expect(
        setExpired.args.map(a => a[0]),
        'PREMISE: poll 1 raised it'
      ).to.be.deep.eq([true]);

      await swarmPolling.pollOnceForKey([groupPk, ConversationTypeEnum.GROUPV2]);
      await ConfigRecovery.waitForRecoveryForTesting(groupPk);

      expect(
        setExpired.args.map(a => a[0]),
        'nothing changed on the swarm'
      ).to.be.deep.eq([true]);
      expect(convo.getIsExpired03Group()).to.be.true;
    });

    it('is cleared by the poll that sees the keys back on the swarm', async () => {
      const convo = ConvoHub.use().getOrCreate(groupPk, ConversationTypeEnum.GROUPV2);
      const setExpired = Sinon.spy(convo, 'setIsExpired03Group');

      await swarmPolling.pollOnceForKey([groupPk, ConversationTypeEnum.GROUPV2]);
      await ConfigRecovery.waitForRecoveryForTesting(groupPk);
      expect(
        setExpired.args.map(a => a[0]),
        'PREMISE: poll 1 raised it'
      ).to.be.deep.eq([true]);

      // A peer has put the keys back. The next poll that learns it is the next one to extend, an
      // hour on: reset the throttle to stand for that hour passing.
      swarmHoldsKeys = true;
      ConfigTtlExtensionThrottle.resetForTesting();
      await swarmPolling.pollOnceForKey([groupPk, ConversationTypeEnum.GROUPV2]);
      await ConfigRecovery.waitForRecoveryForTesting(groupPk);

      expect(setExpired.args.map(a => a[0])).to.be.deep.eq([true, false]);
      expect(convo.getIsExpired03Group()).to.be.false;
    });
  });

  describe('a group poll whose keys messages include ones libSession rejects', () => {
    // The group is real and so is the wrapper's merge. Only the network and the worker boundary
    // are stubbed, so the merge order, the count and the rejections are libSession's own.
    const storedAt = 1_700_000_000_000;
    let groupPk: GroupPubkeyType;
    let merger: MetaGroupWrapperNode;
    let mergeFails: boolean;
    let incomplete: Sinon.SinonSpy;
    /** This holds the poll's response for each config namespace, as wire items. */
    let fetched: Partial<Record<SnodeNamespaces, { messages: Array<unknown> }>>;

    const item = (hash: string, data: Uint8Array) => ({
      hash,
      data: fromArrayBufferToBase64(data),
      timestamp: storedAt,
      expiration: 2e12,
    });

    beforeEach(async () => {
      const adminKeys = await TestUtils.generateUserKeyPairs();
      const created = new UserGroupsWrapperNode(
        adminKeys.ed25519KeyPair.privateKey,
        null
      ).createGroup();
      groupPk = created.pubkeyHex;
      const wrapper = (secretKey: Uint8Array, pubkeyHex: string) =>
        new MetaGroupWrapperNode({
          groupEd25519Pubkey: toFixedUint8ArrayOfLength(
            HexString.fromHexString(pubkeyHex.slice(2)),
            32
          ).buffer,
          groupEd25519Secretkey: secretKey,
          metaDumped: null,
          userEd25519Secretkey: toFixedUint8ArrayOfLength(adminKeys.ed25519KeyPair.privateKey, 64)
            .buffer,
        });

      // This admin writes the group's configs. It pushes a full rekey and the info and members it
      // encrypts under that key, then issues a supplemental against that key.
      const author = wrapper(created.secretKey!, groupPk);
      // only the name is set, which is all the info config needs to have something to push
      author.infoSet({ name: 'g' } as any);
      author.keyRekey();
      const pushed = author.push();
      const rekey = pushed.groupKeys!.data;
      author.loadKeyMessage('rekeyhash', rekey, storedAt);
      const supplemental = (
        author as unknown as { generateSupplementKeys: (members: Array<PubkeyType>) => Uint8Array }
      ).generateSupplementKeys([TestUtils.generateFakePubKeyStr()]);

      // libSession rejects each of the next four messages for a different reason. The first is
      // not a keys message at all, the second is a dict whose nonce has the wrong type, the third
      // is a rekey whose signature has been altered, and the fourth is another group's rekey.
      const notEncoded = new Uint8Array([1, 2, 3, 4]);
      // the nonce is an integer where libSession expects a string
      const wrongType = new TextEncoder().encode('d1:#i5ee');
      const badSignature = Uint8Array.from(rekey);
      // one byte of the signature changes, so it no longer verifies
      badSignature[badSignature.length - 2] = (badSignature[badSignature.length - 2] + 1) % 256;
      const otherGroup = new UserGroupsWrapperNode(
        adminKeys.ed25519KeyPair.privateKey,
        null
      ).createGroup();
      const otherAuthor = wrapper(otherGroup.secretKey!, otherGroup.pubkeyHex);
      otherAuthor.keyRekey();
      const otherGroupRekey = otherAuthor.push().groupKeys!.data;

      fetched = {
        [SnodeNamespaces.ClosedGroupKeys]: {
          messages: [
            item('rekeyhash', rekey),
            item('notencodedhash', notEncoded),
            item('wrongtypehash', wrongType),
            item('badsignaturehash', badSignature),
            item('othergrouphash', otherGroupRekey),
            item('supplementhash', supplemental),
          ],
        },
        [SnodeNamespaces.ClosedGroupInfo]: {
          messages: [item('infohash', pushed.groupInfo!.data[0])],
        },
        [SnodeNamespaces.ClosedGroupMembers]: {
          messages: [item('memberhash', pushed.groupMember!.data[0])],
        },
      };

      // This wrapper stands for another of the admin's devices, which holds none of these messages
      // yet. It holds the group's secret key, so it reads the rekey as an admin does.
      merger = wrapper(created.secretKey!, groupPk);
      mergeFails = false;
      const group = { pubkeyHex: groupPk, secretKey: null, authData: new Uint8Array(100) };
      const answers: Record<string, unknown> = {
        activeHashes: [],
        activeHashesByConfig: { groupInfo: [], groupMember: [], groupKeys: [] },
        activeKeyMessages: {},
        needsPush: false,
        infoGet: { isDestroyed: false },
        memberGetAllPendingRemovals: [],
        memberGet: null,
        keysAdmin: false,
        memberGetAll: [],
        keyGetAll: [],
        getGroup: group,
      };
      (libsessionWorker.callLibSessionWorker as unknown as Sinon.SinonStub).callsFake(
        async ([, fn, arg]: any) => {
          if (fn !== 'metaMerge') {
            return answers[fn];
          }
          if (mergeFails) {
            throw new Error('the worker is gone');
          }
          return merger.metaMerge(arg);
        }
      );
      (
        libsessionWorker.UserGroupsWrapperActions.getAllGroups as unknown as Sinon.SinonStub
      ).resolves([group]);
      Sinon.stub(SnodePool, 'getFreshSwarmFor').resolves(generateFakeSnodes(5));
      Sinon.stub(GroupSync, 'queueNewJobIfNeeded').resolves();
      retrieveStub.callsFake(swarmAnswering(fetched));
      incomplete = Sinon.spy(ConfigRecovery, 'markMergeIncompleteForSwarm');
    });

    it('loads every other message, saves the dump, and keeps recovery on', async () => {
      await swarmPolling.pollOnceForKey([groupPk, ConversationTypeEnum.GROUPV2]);
      await ConfigRecovery.waitForRecoveryForTesting(groupPk);

      const active = merger.activeHashesByConfig();
      expect(active.groupKeys, 'the keys before and after the rejected ones').to.have.members([
        'rekeyhash',
        'supplementhash',
      ]);
      expect(active.groupInfo, 'the info merged after the keys').to.be.deep.eq(['infohash']);
      expect(active.groupMember, 'and the members after that').to.be.deep.eq(['memberhash']);
      expect(
        (LibSessionUtil.saveDumpsToDb as unknown as Sinon.SinonStub).calledWith(groupPk),
        'the dump is saved'
      ).to.be.true;
      expect(incomplete.called, 'a rejected keys message is not an incomplete merge').to.be.false;
      expect(ConfigRecovery.localStateIsLevelWithSwarm(groupPk)).to.be.true;
    });

    it('a merge that fails for any other reason still withdraws recovery', async () => {
      mergeFails = true;

      await swarmPolling.pollOnceForKey([groupPk, ConversationTypeEnum.GROUPV2]);
      await ConfigRecovery.waitForRecoveryForTesting(groupPk);

      expect(incomplete.calledOnceWith(groupPk)).to.be.true;
      expect(ConfigRecovery.localStateIsLevelWithSwarm(groupPk)).to.be.false;
    });
  });

  describe('a group poll that makes libSession ask an admin to rekey', () => {
    // libSession asks an admin to rekey once the supplementals against the newest generation
    // outweigh that generation's full rekey. The group and the wrappers are real; only the network
    // and the worker boundary are stubbed.
    const storedAt = 1_700_000_000_000;
    let groupPk: GroupPubkeyType;
    let groupSecretKey: Uint8Array;
    let adminKeys: Awaited<ReturnType<typeof TestUtils.generateUserKeyPairs>>;
    let invitedKeys: Awaited<ReturnType<typeof TestUtils.generateUserKeyPairs>>;
    let device: MetaGroupWrapperNode;
    let queueStub: Sinon.SinonStub;
    /** This holds the poll's response for each config namespace, as wire items. */
    let fetched: Partial<Record<SnodeNamespaces, { code?: number; messages: Array<unknown> }>>;
    /** These are what the other admin device stored, in the order it stored them. */
    let swarm: {
      rekey: unknown;
      info: unknown;
      members: unknown;
      supplementals: Array<unknown>;
      membersWithInvited: unknown;
      invitedSupplemental: unknown;
    };

    const item = (hash: string, data: Uint8Array) => ({
      hash,
      data: fromArrayBufferToBase64(data),
      timestamp: storedAt,
      expiration: 2e12,
    });

    function wrapperFor(secretKey: Uint8Array | null, userSecretKey: Uint8Array) {
      return new MetaGroupWrapperNode({
        groupEd25519Pubkey: toFixedUint8ArrayOfLength(HexString.fromHexString(groupPk.slice(2)), 32)
          .buffer,
        groupEd25519Secretkey: secretKey,
        metaDumped: null,
        userEd25519Secretkey: toFixedUint8ArrayOfLength(userSecretKey, 64).buffer,
      });
    }

    /** This runs one poll, and the recovery round it sets off, to the end. */
    async function poll() {
      await swarmPolling.pollOnceForKey([groupPk, ConversationTypeEnum.GROUPV2]);
      await ConfigRecovery.waitForRecoveryForTesting(groupPk);
    }

    /** This is the generation the invited member reads from the rekey the device has pending. */
    function generationTheInvitedMemberGets() {
      const invited = wrapperFor(null, invitedKeys.ed25519KeyPair.privateKey);
      invited.loadKeyMessage('newrekeyhash', device.push().groupKeys!.data, storedAt);
      return invited.keyGetCurrentGen();
    }

    /** This makes the device under test an admin, or a member when `asMember` is set. */
    function routeWorkerCallsTo(asMember = false) {
      device = asMember
        ? wrapperFor(null, invitedKeys.ed25519KeyPair.privateKey)
        : wrapperFor(groupSecretKey, adminKeys.ed25519KeyPair.privateKey);
      const group = { pubkeyHex: groupPk, secretKey: null, authData: new Uint8Array(100) };
      const answers: Record<string, unknown> = {
        activeHashes: [],
        activeHashesByConfig: { groupInfo: [], groupMember: [], groupKeys: [] },
        activeKeyMessages: {},
        needsPush: false,
        infoGet: { isDestroyed: false },
        memberGetAllPendingRemovals: [],
        memberGet: null,
        keysAdmin: false,
        memberGetAll: [],
        keyGetAll: [],
        getGroup: group,
      };
      const routed = new Set(['metaMerge', 'keysNeedsRekey', 'keysRekeyPending', 'keyRekey']);
      (libsessionWorker.callLibSessionWorker as unknown as Sinon.SinonStub).callsFake(
        async ([, fn, ...args]: any) =>
          routed.has(fn) ? (device as any)[fn](...args) : answers[fn]
      );
      (
        libsessionWorker.UserGroupsWrapperActions.getAllGroups as unknown as Sinon.SinonStub
      ).resolves([group]);
    }

    beforeEach(async () => {
      adminKeys = await TestUtils.generateUserKeyPairs();
      invitedKeys = await TestUtils.generateUserKeyPairs();
      const created = new UserGroupsWrapperNode(
        adminKeys.ed25519KeyPair.privateKey,
        null
      ).createGroup();
      groupPk = created.pubkeyHex;
      groupSecretKey = created.secretKey!;

      // Another admin device made the group's first rekey and pushed the info and members encrypted
      // under it. It then invited a few members with history one at a time, each with a
      // supplemental against that rekey's generation, which is not yet enough for libSession to ask
      // for a rekey.
      const author = wrapperFor(groupSecretKey, adminKeys.ed25519KeyPair.privateKey);
      author.infoSet({ name: 'g' } as any);
      author.keyRekey();
      const first = author.push();
      author.loadKeyMessage('rekeyhash', first.groupKeys!.data, storedAt);
      author.metaConfirmPushed({
        groupInfo: { seqno: first.groupInfo!.seqno, hashes: ['infohash'] },
        groupMember: { seqno: first.groupMember!.seqno, hashes: ['memberhash'] },
      });
      const supplementFor = (member: PubkeyType) =>
        (
          author as unknown as {
            generateSupplementKeys: (members: Array<PubkeyType>) => Uint8Array;
          }
        ).generateSupplementKeys([member]);
      const supplementals = Array.from({ length: 4 }, (_v, i) =>
        item(`supplementhash${i}`, supplementFor(TestUtils.generateFakePubKeyStr()))
      );

      // It then invited one more member with history. That adds the member to the members config
      // and issues the supplemental that makes libSession ask for a rekey.
      const invited = invitedKeys.x25519KeyPair.pubkeyHex as PubkeyType;
      author.memberConstructAndSet(invited);
      const withInvited = author.push();
      swarm = {
        rekey: item('rekeyhash', first.groupKeys!.data),
        info: item('infohash', first.groupInfo!.data[0]),
        members: item('memberhash', first.groupMember!.data[0]),
        supplementals,
        membersWithInvited: item('memberwithinvitedhash', withInvited.groupMember!.data[0]),
        invitedSupplemental: item('invitedsupplementhash', supplementFor(invited)),
      };

      // The first poll brings everything stored before the last invite.
      fetched = {
        [SnodeNamespaces.ClosedGroupKeys]: { messages: [swarm.rekey, ...swarm.supplementals] },
        [SnodeNamespaces.ClosedGroupInfo]: { messages: [swarm.info] },
        [SnodeNamespaces.ClosedGroupMembers]: { messages: [swarm.members] },
      };
      retrieveStub.callsFake(swarmAnswering(fetched));
      Sinon.stub(SnodePool, 'getFreshSwarmFor').resolves(generateFakeSnodes(5));
      queueStub = Sinon.stub(GroupSync, 'queueNewJobIfNeeded').resolves();
      // The backfill can make the same rekey, and the backfill tests cover it. It is replaced here
      // so that a rekey in these tests can only be the poll's own.
      Sinon.stub(ConfigRecoveryForceRekey, 'backfillKeysThenRekeyIfNeeded').resolves(false);
    });

    /** This makes the next poll bring the last invite: its members config and its supplemental. */
    function swarmGetsTheLastInvite() {
      fetched[SnodeNamespaces.ClosedGroupKeys] = { messages: [swarm.invitedSupplemental] };
      fetched[SnodeNamespaces.ClosedGroupMembers] = { messages: [swarm.membersWithInvited] };
    }

    it("an admin rekeys after merging the same poll's members, so the rekey includes the member just invited", async () => {
      routeWorkerCallsTo();
      await poll();
      expect(device.activeHashesByConfig().groupKeys, 'PREMISE: the first poll merged').to.include(
        'supplementhash3'
      );
      expect(device.keysNeedsRekey(), 'PREMISE: libSession does not ask for a rekey yet').to.be
        .false;
      expect(device.push().groupKeys, 'and none is made').to.be.null;

      swarmGetsTheLastInvite();
      queueStub.resetHistory();
      await poll();

      expect(device.push().groupKeys, 'the admin rekeys').to.not.be.null;
      expect(queueStub.calledWith(groupPk), 'and the poll queues its push').to.be.true;
      expect(
        generationTheInvitedMemberGets(),
        'the member added in the same poll gets the new generation'
      ).to.be.eq(1);

      const pending = device.push().groupKeys!.data;
      await poll();
      expect(
        device.push().groupKeys!.data,
        'a poll before the rekey comes back does not rekey again'
      ).to.be.deep.eq(pending);
    });

    it('an admin makes no rekey from a poll that is not level, and the next level poll makes it', async () => {
      routeWorkerCallsTo();
      await poll();
      // The next poll brings the supplemental, but the members namespace errors.
      swarmGetsTheLastInvite();
      fetched[SnodeNamespaces.ClosedGroupMembers] = { code: 500, messages: [] };
      await poll();

      expect(device.keysNeedsRekey(), 'PREMISE: the supplemental was merged').to.be.true;
      expect(
        ConfigRecovery.localStateIsLevelAsOfCurrentPoll(groupPk),
        'PREMISE: the poll was not level'
      ).to.be.false;
      expect(device.push().groupKeys, 'no rekey is made').to.be.null;

      swarmGetsTheLastInvite();
      await poll();
      expect(device.push().groupKeys, 'the next level poll rekeys').to.not.be.null;
      expect(
        generationTheInvitedMemberGets(),
        'and includes the member whose add the earlier poll missed'
      ).to.be.eq(1);
    });

    it('a member merging the same keys messages does not rekey', async () => {
      routeWorkerCallsTo(true);
      await poll();
      swarmGetsTheLastInvite();
      await poll();

      expect(
        device.activeHashesByConfig().groupKeys,
        'PREMISE: the member merged the supplemental'
      ).to.include('invitedsupplementhash');
      expect(device.keysNeedsRekey(), 'libSession does not ask a member to rekey').to.be.false;
      expect(device.push().groupKeys, 'and there is no keys message to push').to.be.null;
    });

    it('a re-fetch after a failed merge makes the poll level, so the rekey libSession asks for is made', async () => {
      routeWorkerCallsTo();
      // Every poll asks the same snodes, so the cursor decides what each poll fetches.
      (SnodePool.getSwarmFor as unknown as Sinon.SinonStub).resolves(generateFakeSnodes(2));
      // The info and members are on the swarm before the keys message they are encrypted for, so
      // the first poll cannot merge them.
      retrieveStub.callsFake(
        swarmHolding({
          [SnodeNamespaces.ClosedGroupInfo]: [swarm.info] as any,
          [SnodeNamespaces.ClosedGroupMembers]: [swarm.members] as any,
        })
      );
      await poll();
      expect(device.infoGet().name, 'PREMISE: the info could not be merged').to.not.eq('g');
      expect(ConfigRecovery.localStateIsLevelWithSwarm(groupPk), 'PREMISE: withdrawn').to.be.false;

      // The keys arrive, along with the last invite, which makes libSession ask for a rekey.
      retrieveStub.callsFake(
        swarmHolding({
          [SnodeNamespaces.ClosedGroupKeys]: [
            swarm.rekey,
            ...swarm.supplementals,
            swarm.invitedSupplemental,
          ] as any,
          [SnodeNamespaces.ClosedGroupInfo]: [swarm.info] as any,
          [SnodeNamespaces.ClosedGroupMembers]: [swarm.members, swarm.membersWithInvited] as any,
        })
      );
      await poll();

      expect(
        lastHashesAskedFor(retrieveStub, SnodeNamespaces.ClosedGroupInfo).at(-1),
        'the info is fetched from the start'
      ).to.be.eq('');
      expect(device.infoGet().name, 'and the info that failed is merged').to.be.eq('g');
      expect(ConfigRecovery.localStateIsLevelWithSwarm(groupPk), 'the swarm is level').to.be.true;
      expect(device.push().groupKeys, 'so the admin makes the rekey libSession asks for').to.not.be
        .null;
      expect(generationTheInvitedMemberGets(), 'and it includes the member just invited').to.be.eq(
        1
      );
    });

    it('a rekey waits for the recovery round, so the round stores no info under a key not yet on the swarm', async () => {
      routeWorkerCallsTo();
      await poll();

      // From here every wrapper call reaches the admin's real wrapper, so the recovery round reads
      // and serialises real state. Once the round has read which hashes are active, its next call,
      // the first of the restore, is held until the rekey is made, or briefly when no rekey comes.
      // A rekey that does not wait for the round then lands between the round choosing what to
      // restore and serialising it.
      let rekeyMade: () => void = () => {};
      const rekeyIsMade = new Promise<void>(resolve => {
        rekeyMade = resolve;
      });
      let roundReadActiveHashes = false;
      let roundHeld = false;
      const group = {
        pubkeyHex: groupPk,
        secretKey: groupSecretKey,
        authData: null,
        kicked: false,
        destroyed: false,
      };
      (libsessionWorker.callLibSessionWorker as unknown as Sinon.SinonStub).callsFake(
        async ([, fn, ...args]: any) => {
          if (fn === 'getGroup' && roundReadActiveHashes && !roundHeld) {
            roundHeld = true;
            await Promise.race([rekeyIsMade, sleepFor(50)]);
          }
          if (fn === 'getGroup') {
            return group;
          }
          if (fn === 'activeHashesByConfig') {
            roundReadActiveHashes = true;
          }
          if (typeof (device as any)[fn] !== 'function') {
            return undefined;
          }
          const result = (device as any)[fn](...args);
          if (fn === 'keyRekey') {
            rekeyMade();
          }
          return result;
        }
      );
      ConfigRecovery.recordDetection(groupPk, {
        status: 'conclusive',
        missingHashes: ['infohash'],
      });
      swarmGetsTheLastInvite();
      // the swarm has lost the info, so the poll does not fetch it again
      fetched[SnodeNamespaces.ClosedGroupInfo] = { messages: [] };
      sendStub.resetHistory();
      await poll();

      const storedInfo = sendStub.args
        .flatMap(([{ sortedSubRequests }]: any) => sortedSubRequests)
        .filter((request: unknown) => request instanceof StoreGroupInfoSubRequest);
      expect(storedInfo.length, 'PREMISE: recovery stored the info').to.be.greaterThan(0);
      expect(device.push().groupKeys, 'PREMISE: the poll rekeyed').to.not.be.null;

      // A member holding only the keys messages on the swarm, the new rekey not among them.
      const member = wrapperFor(null, invitedKeys.ed25519KeyPair.privateKey);
      member.metaMerge({
        groupKeys: [swarm.rekey, ...swarm.supplementals, swarm.invitedSupplemental].map(
          (m: any) => ({ hash: m.hash, data: fromBase64ToArray(m.data), timestampMs: storedAt })
        ),
        groupInfo: [],
        groupMember: [],
      });
      const merged = member.metaMerge({
        groupKeys: [],
        groupInfo: storedInfo.map((request: StoreGroupInfoSubRequest, i: number) => ({
          hash: `restoredinfo${i}`,
          data: request.encryptedData,
        })),
        groupMember: [],
      });
      expect(merged, 'the member can read the info recovery stored').to.be.eq(storedInfo.length);
    });
  });

  describe('the keys backfill rides on polls that send a TTL extend', () => {
    // An admin device holding no bytes for a keys message the swarm has lost from every node. Real
    // poller, real retrieve and real backfill; only the network and the libsession worker are
    // stubbed. A backfill fetch is the one batch that asks for the keys namespace alone.
    const keysHash = 'groupkeyshash1';
    let groupPk: GroupPubkeyType;
    let workerCalls: Array<string>;
    let expireCode: number;
    let batch: Sinon.SinonStub;
    let keysPath: Sinon.SinonSpy;

    const isBackfillFetch = (c: Sinon.SinonSpyCall) =>
      c.args[0].unsignedSubRequests.length === 1 &&
      c.args[0].unsignedSubRequests[0].namespace === SnodeNamespaces.ClosedGroupKeys;
    const sentExpire = (c: Sinon.SinonSpyCall) =>
      c.args[0].unsignedSubRequests.some((r: any) => r.method === 'expire');

    /** one poll, run to the end of the backfill and rekey it set off */
    async function poll() {
      const before = batch.callCount;
      await swarmPolling.pollOnceForKey([groupPk, ConversationTypeEnum.GROUPV2]);
      await ConfigRecovery.waitForRecoveryForTesting(groupPk);
      await Promise.all(keysPath.getCalls().map(c => c.returnValue));
      const calls = batch.getCalls().slice(before);
      return {
        backfillFetches: calls.filter(isBackfillFetch).length,
        sentExpire: calls.some(sentExpire),
      };
    }

    beforeEach(() => {
      groupPk = TestUtils.generateFakeClosedGroupV2PkStr();
      workerCalls = [];
      expireCode = 200;
      const group = { pubkeyHex: groupPk, secretKey: new Uint8Array(64).fill(7), authData: null };
      const answers: Record<string, unknown> = {
        activeHashes: [keysHash],
        activeHashesByConfig: { groupInfo: [], groupMember: [], groupKeys: [keysHash] },
        activeKeyMessages: {},
        needsPush: false,
        metaMerge: 0,
        infoGet: { isDestroyed: false },
        memberGetAllPendingRemovals: [],
        memberGet: null,
        keysAdmin: false,
        memberGetAll: [],
        keyGetAll: [],
        getGroup: group,
      };
      (libsessionWorker.callLibSessionWorker as unknown as Sinon.SinonStub).callsFake(
        async ([, fn]: any) => {
          workerCalls.push(fn);
          return answers[fn];
        }
      );
      (
        libsessionWorker.UserGroupsWrapperActions.getAllGroups as unknown as Sinon.SinonStub
      ).resolves([group]);
      Sinon.stub(SnodePool, 'getFreshSwarmFor').resolves(generateFakeSnodes(5));
      Sinon.stub(GroupSync, 'queueNewJobIfNeeded').resolves();
      (Data.getLastHashBySnode as unknown as Sinon.SinonStub).resolves('seenhash');
      keysPath = Sinon.spy(ConfigRecoveryForceRekey, 'backfillKeysThenRekeyIfNeeded');

      retrieveStub.restore();
      batch = Sinon.stub(BatchRequests, 'doUnsignedSnodeBatchRequestNoRetries').callsFake(
        async ({ unsignedSubRequests }: any) =>
          unsignedSubRequests.map((r: any) =>
            r.method === 'expire'
              ? {
                  code: expireCode,
                  body: {
                    swarm: {
                      snodeA: { expiry: 1, signature: 'sig', updated: [], unchanged: {} },
                    },
                  },
                }
              : { code: 200, body: { messages: [], more: false, t: 1 } }
          ) as any
      );
    });

    afterEach(() => {
      ConfigRecovery.setNowForTesting(() => Date.now());
    });

    it('the first poll after a restart backfills', async () => {
      const first = await poll();

      expect(first.sentExpire, 'PREMISE: a fresh throttle extends').to.be.true;
      expect(first.backfillFetches, 'and the backfill ran on that same poll').to.be.greaterThan(0);
    });

    it('keys are fetched only on polls that send an extend, and the rekey still fires', async () => {
      // The backfill bar and the extend cooldown are both an hour but start at different moments,
      // so the bar is let lapse here while the cooldown still holds: only the extend gate can keep
      // the second poll from fetching.
      const first = await poll();
      expect(first.sentExpire && first.backfillFetches > 0, 'poll 1 extends and backfills').to.be
        .true;

      ConfigRecovery.setNowForTesting(() => Date.now() + 2 * 60 * 60 * 1000);
      const second = await poll();
      expect(second.sentExpire, 'PREMISE: poll 2 is inside the cooldown').to.be.false;
      expect(second.backfillFetches, 'so it fetches no keys, though the bar has lapsed').to.be.eq(
        0
      );

      ConfigTtlExtensionThrottle.resetForTesting(); // the cooldown's hour has passed too
      ConfigRecovery.setNowForTesting(() => Date.now() + 4 * 60 * 60 * 1000);
      const third = await poll();
      expect(third.sentExpire && third.backfillFetches > 0, 'poll 3 extends and backfills').to.be
        .true;

      expect(
        workerCalls.filter(fn => fn === 'keyRekey').length,
        'the rekey fired, on an extend poll'
      ).to.be.eq(1);
    });

    it('a failing extend: backfill at most once within its bar, detection only from the extend that answered', async () => {
      expireCode = 500;
      const n = await poll();
      expect(n.sentExpire, 'PREMISE: poll N sent an extend').to.be.true;
      expect(n.backfillFetches, 'and backfilled, since it sent one').to.be.greaterThan(0);
      expect(
        ConfigRecovery.getMissingHashes(groupPk),
        'a failed extend teaches nothing'
      ).to.be.deep.eq([]);

      expireCode = 200;
      const next = await poll();
      expect(next.sentExpire, 'PREMISE: a failed extend starts no cooldown, so N+1 sends it again')
        .to.be.true;
      expect(next.backfillFetches, 'but the backfill is still inside its bar').to.be.eq(0);
      expect(ConfigRecovery.getMissingHashes(groupPk), 'detection came from N+1').to.be.deep.eq([
        keysHash,
      ]);
    });
  });

  it('being level is a precondition, not a trigger: nothing detected -> no re-store', async () => {
    await swarmPolling.pollOnceForKey([ourNumber, ConversationTypeEnum.PRIVATE]);
    // the poller deliberately does not await recovery, so wait for the round it started
    await ConfigRecovery.waitForRecoveryForTesting(ourNumber);

    expect(ConfigRecovery.localStateIsLevelWithSwarm(ourNumber)).to.be.true;
    expect(sendStub.called, 'being level is a precondition, not a trigger').to.be.false;
  });
});
