/* eslint-disable no-await-in-loop */
import AbortController from 'abort-controller';
import { GroupPubkeyType, PubkeyType } from 'libsession_util_nodejs';
import { chunk, isEmpty, isFinite, isPlainObject, isString } from 'lodash';
import { UserUtils } from '../../utils';
import type { ConfigWrapperUser } from '../../../webworker/workers/browser/libsession_worker_functions';
import {
  MetaGroupWrapperActions,
  UserGenericWrapperActions,
  UserGroupsWrapperActions,
} from '../../../webworker/workers/browser/libsession_worker_interface';
import { LibSessionUtil } from '../../utils/libsession/libsession_utils';
import { DURATION, TTL_DEFAULT } from '../../constants';
import { NetworkTime } from '../../../util/NetworkTime';
import { MessageSender } from '../../sending/MessageSender';
import { timeoutWithAbort } from '../../utils/Promise';
import {
  DeleteHashesFromGroupNodeSubRequest,
  DeleteHashesFromUserNodeSubRequest,
  MAX_SUBREQUESTS_COUNT,
  StoreGroupInfoSubRequest,
  StoreGroupKeysSubRequest,
  StoreGroupMembersSubRequest,
  StoreUserConfigSubRequest,
} from './SnodeRequestTypes';
import { ConfigExpiryDetection } from './configExpiryDetection';
import { ed25519Str, fromBase64ToArray } from '../../utils/String';
import { PubKey } from '../../types';
import { ConvoHub } from '../../conversations';
import { SnodePool } from './snodePool';
import { retrieveItemWithNamespace, SnodeAPIRetrieve } from './retrieveRequest';
import { SnodeNamespaces } from './namespaces';
import { Snode } from '../../../data/types';
import { Storage } from '../../../util/storage';

type SnodeSubRequestForRecovery = StoreUserConfigSubRequest | DeleteHashesFromUserNodeSubRequest;

type StoreGroupConfigSubRequestForRecovery =
  | StoreGroupInfoSubRequest
  | StoreGroupMembersSubRequest
  | StoreGroupKeysSubRequest;
type GroupSubRequestForRecovery =
  | StoreGroupConfigSubRequestForRecovery
  | DeleteHashesFromGroupNodeSubRequest;

/**
 * An ACCOUNT pubkey — our own (`05…`) or a group's (`03…`). Never a snode's ed25519 key.
 *
 * Spelled out because everything here is "per swarm", and a swarm is identified by the account
 * whose swarm it is; a bare `string` left a reader working that out from the call sites.
 */
type AccountPubkey = PubkeyType | GroupPubkeyType;

/**
 * Putting a config message back on the swarm after it expired from it.
 *
 * The whole thing rests on config encryption being deterministic: re-storing an *unchanged* config
 * produces the identical message hash it had before, so this is the same message going back where
 * it was, not a new one competing with existing state. Which is why nothing here is allowed to
 * dirty a config to force an upload — that would bump the seqno and trigger a merge, and turn a
 * repair into the destructive thing this design exists to avoid.
 *
 * Both our own configs and a group's are recovered here. The two differ only in how a config is
 * inspected and put back, so the guards and the bookkeeping are shared and the split happens as
 * late as possible.
 *
 * Three things about the group path are easy to mistake for bugs:
 *   - `GroupKeys` is recoverable ONLY from retained bytes. A keys message is admin-signed and its
 *     padding derives from the group secret key, so nobody can regenerate one — but bytes already
 *     held push back verbatim and land on the same hash, which is what lets a MEMBER repair a
 *     group's keys. Where no bytes are held it is unrecoverable BY THIS DEVICE and settles; another
 *     peer holding them can still put them back.
 *   - a MEMBER gets an empty obsolete-hash list. `push()` hands the superseded hashes back only
 *     `if (!is_readonly())` while clearing them either way (`base.cpp:809-813`), so empty is the
 *     expected result rather than a sign anything failed.
 *   - a member could not act on a non-empty list anyway: its subaccount token carries Read+Write
 *     but not Delete. Member-driven recovery re-stores and never prunes; the superseded messages
 *     wait for an admin's next push.
 */

/**
 * None of this state is persisted, deliberately rather than merely unimplemented, except two
 * records that only hold something back and never authorise anything: the keys backfill's give-up
 * record (`KeysBackfillFailures` below), and a swarm's pending re-fetch after a failed merge. The
 * level-with-swarm rule asks what has happened since this process started, so a verdict reloaded
 * from disk would be answering that question about a previous run.
 *
 * The scoping is NOT uniform across these declarations, though it reads as if it should be and it
 * once was — the two Sets below are session-scoped, `hashSettledAt` is time-bounded.
 *
 * SESSION-SCOPED HERE MEANS PROCESS-LIFETIME, WHICH ON DESKTOP IS WEEKS. Nothing ages these Sets
 * out: `swarmsLevelWithLocalState` is added to on the first good poll of the process and removed
 * only by the sticky merge-incomplete withdrawal. So `localStateIsLevelWithSwarm` answers "was
 * level at SOME POINT since startup", never "is level now", and the staleness it permits is
 * unbounded.
 *
 * That is correct for what reads it today: recovery is a cheap, idempotent re-store, so acting on
 * a stale verdict costs a redundant request. It is NOT correct for anything irreversible or
 * externally visible — a force-rekey encrypts to THIS DEVICE'S view of the members, so a stale
 * "level" verdict authorises a write from a members list we already know may be behind, and
 * silently drops anyone added since. That fails OPEN.
 *
 * Before reading either Set, check its lifetime against what YOU are about to do with it rather
 * than against what its existing caller does. `hashSettledAt` was made time-bounded for exactly
 * this reason and the same reasoning was never applied one declaration up.
 */
/**
 * pubkey -> the poll token that was current when we last marked this swarm level.
 *
 * A Map rather than a Set because two different consumers ask two different questions of it, and
 * one field answers both:
 *
 *   has(pubkey)                  "were we EVER level this session"  — recovery's precondition
 *   stored === current token     "are we level AS OF THIS POLL"     — the force rekey's
 *
 * Recovery is a cheap idempotent re-store, so acting on a stale verdict costs a redundant request
 * and the sticky question is right for it. A rekey encrypts to this device's view of the members
 * and cannot be undone, so it needs the poll-scoped one. Same value, two readings — deliberately
 * NOT two fields, or they would drift.
 */
const swarmsLevelWithLocalState = new Map<AccountPubkey, number>();
/**
 * pubkey -> a token that changes every time a poll begins for that swarm.
 *
 * Per swarm, not global: a poll of some other pubkey must not invalidate this one's mark.
 */
const currentPollToken = new Map<AccountPubkey, number>();
/**
 * pubkey -> the re-fetches made for a swarm withdrawn after a failed merge: how many in a row did
 * not make it level, and when the last one was made. See markMergeIncompleteForSwarm. Read it
 * through pendingRefetch, which loads the stored record.
 */
const swarmsWithIncompleteMerge = new Map<
  AccountPubkey,
  { failedRefetches: number; lastRefetchAt: number }
>();
/** the swarms whose stored pending re-fetch has been read in this process */
const pendingRefetchLoaded = new Set<AccountPubkey>();
/**
 * hash -> when it was settled, for either of two reasons that must not be conflated with a FAILED
 * store, which stays retryable:
 *   - it was stored successfully; or
 *   - a guard ruled it out.
 *
 * A Map rather than a Set, and "at" rather than "this session", because the bar is TIME-BOUNDED
 * — see HASH_BAR_MS. This was first written as a permanent, session-scoped bar, justified by the
 * claim that no guard's verdict can change within a session. That sentence is false on any session
 * measured in hours, which on Desktop is all of them (there is no foreground gate): a kicked group can
 * be rejoined, a destroyed one replaced, a dirty config settle. Re-examining a guard costs no
 * network call, so a permanent bar buys nothing and silently withdraws the device.
 */
const hashSettledAt = new Map<string, number>();
const missingHashesByPubkey = new Map<AccountPubkey, Set<string>>();
/**
 * pubkey -> the hashes a detection reported missing during the poll that holds this token.
 *
 * A poll asks two nodes, and each response is a detection of its own. One node reporting a hash
 * absent is enough, so a second response in the same poll that reports it held must not clear it.
 */
const missingInPoll = new Map<AccountPubkey, { pollToken: number; hashes: Set<string> }>();
/**
 * Swarms with a recovery round currently running — see the guard at the top of recoverIfNeeded.
 *
 * Holds the round's promise rather than just a marker, so a caller that wants to know when the
 * round finishes can await it. Nothing in production does (the poller deliberately does not wait),
 * but it is what lets a test assert on the outcome of an unawaited round without sleeping.
 */
const recoveryInFlight = new Map<AccountPubkey, Promise<boolean>>();
/**
 * When a backfill last STARTED for a group, for any attempt that did not end holding every byte.
 *
 * The bar covers every outcome that is not success, so an inconclusive attempt is not retried on
 * every poll that extends config TTLs. Stamped at the start so a slow attempt still running when
 * the next such poll comes round bars that poll too.
 *
 * Deliberately NOT a record of failure. Nothing may act on a failure remembered from an earlier
 * poll — a peer may have re-stored the keys since — so the only failure the rekey sees is the one
 * the attempt in its own poll returns.
 */
const keysBackfillStartedAt = new Map<GroupPubkeyType, number>();
/**
 * Per group, the keys hashes a backfill has FAILED for: when the first failure was, and whether a
 * second, at least a backfill bar later, has given up on the hash.
 *
 * libSession keeps the previous key generation's hashes active until a later generation arrives
 * more than 60 days after the newest. After a forced rekey that leaves the old generation's hash
 * active with no bytes held anywhere, and without giving up every member would ask the whole swarm
 * for it on every extend poll for as long as libSession keeps it.
 *
 * PERSISTED, unlike everything else here, so a restart does not start the count over. That does
 * not break the rule above about remembered failures: a given-up hash only stops a fetch and never
 * authorises anything, and the rekey still acts only on the failure its own poll returns.
 *
 * An entry goes when its hash is no longer one we lack bytes for (it left the active keys hashes,
 * or its bytes are now held), when a detection sees it held on the swarm, or with the group.
 */
type KeysBackfillFailures = Record<string, { firstFailedAt: number; givenUp: boolean }>;
const keysBackfillFailuresByGroup = new Map<GroupPubkeyType, KeysBackfillFailures>();
const recoveryAttemptsBySwarm = new Map<
  AccountPubkey,
  { consecutiveFailures: number; lastAttemptAt: number }
>();

/**
 * Recovery attempts for one swarm are RATE-LIMITED, deliberately not capped.
 *
 * Releasing a failed attempt for retry and bounding the retries are a pair; either alone is wrong.
 * Without the release, a partial failure is banked as done and never repaired. Without the bound, a
 * persistently-failing store is retried on every poll — every few seconds — which is the re-push
 * storm this design exists to avoid.
 *
 * Why a backoff and NOT a "give up after N rounds" cap, which is what this was first written as:
 * a cap re-creates the very exclusion the rate limit was corrected to remove, one layer up. Three transient
 * network failures would withdraw the device for the rest of the session — and a Desktop session can
 * be days — while intermittent connectivity correlates with having been offline long enough for the
 * config to expire in the first place. So the cap would exclude exactly the population the feature
 * exists for. A backoff bounds the RATE without ever excluding anyone.
 *
 * That test — WHICH POPULATION DOES THIS EXCLUDE, AND DOES IT CORRELATE WITH NEEDING THE REPAIR? —
 * is worth applying to any bound added here. It has caught this same mistake twice.
 *
 * Note the real request count is NOT one per attempt: `sendEncryptedDataToSnode` wraps each send in
 * pRetry with `retries: 2`, so the worst case is 3 attempts x (parts + 1 delete) per entry below.
 * That wrapper lives in MessageSender, a long way from here, and is easy not to know about.
 */
/**
 * Read the clock through an indirection so the backoff is testable without faking global timers —
 * freezing Date breaks mocha's own timeout accounting. Mirrors the `getNow` argument the store
 * sub-requests already take. Local scheduling only, so Date.now is correct here rather than
 * NetworkTime: nothing is compared against a value that came from the network.
 */
let nowMs: () => number = () => Date.now();

/**
 * How long a successfully re-stored hash is barred from being re-stored again.
 *
 * NOT "for the session". A session is unbounded in time and the config TTL is 30 days, so on
 * Desktop — which has no foreground gate and runs for weeks by design — a session-scoped
 * bar can outlive the TTL. The hash would then expire from the swarm a second time and the bar
 * would block the very recovery that should put it back, on exactly the long-lived sessions where
 * configs expire: the bound would exclude exactly the population it exists to serve.
 *
 * One hour, standardised across the three clients. The figure is NOT load-bearing — the property
 * is "hours" — so don't tune it as though something depends on it. It errs short because the two
 * failure modes are asymmetric: too long re-creates the defect this bound exists to fix, while too
 * short costs a byte-identical, idempotent re-store that changes nothing. When one side costs
 * correctness and the other costs a redundant request, err toward the request.
 */
const HASH_BAR_MS = 1 * DURATION.HOURS;

const RECOVERY_BACKOFF_BASE_MS = 60 * DURATION.SECONDS;
const RECOVERY_BACKOFF_CEILING_MS = 30 * DURATION.MINUTES;

/**
 * How long to wait before the next recovery round for a swarm, given consecutive FAILED rounds.
 * 60s doubling, ceilinged at 30 minutes, reset to zero by any successful store.
 *
 * The ceiling bounds the INTERVAL, never the NUMBER OF ATTEMPTS. This must not become a
 * consecutive-failure cap: that is the exclusion shape this feature has already produced twice, and it
 * would exclude exactly the swarms most in need of repair. A permanently failing swarm keeps being
 * retried, just rarely — ~48 rounds a day rather than ~1,440.
 *
 * Growth matters more here than on mobile: Desktop has no foreground gate, so a "session"
 * is however long the app stays open, which is days rather than minutes.
 */
function backoffMsFor(consecutiveFailures: number) {
  if (consecutiveFailures <= 0) {
    return 0;
  }
  return Math.min(
    RECOVERY_BACKOFF_BASE_MS * 2 ** (consecutiveFailures - 1),
    RECOVERY_BACKOFF_CEILING_MS
  );
}

/**
 * Our local state must be level with the swarm before anything may be re-stored.
 * That stops a long-offline device putting back state that has since been deliberately changed:
 * the dangerous ordering is re-storing while the swarm still holds config we haven't merged.
 *
 * A successful poll makes us level in one of two ways, and BOTH count:
 *
 * - it returned config messages and we merged them; or
 * - it returned no config messages at all, so there is nothing on the swarm we haven't already
 *   incorporated.
 *
 * The second one is not a technicality — it is the case this whole feature exists for. A device
 * whose config has expired gets *nothing* back, so a guard that waits for a merge would never fire
 * for exactly the devices being repaired, and would do it silently: detection runs, the guard
 * declines, no error, no failing test. Requiring a merge is why this function is not called
 * `markSwarmMerged`.
 *
 * A failed or errored poll counts for neither.
 */
/**
 * Called when a poll STARTS for this swarm. Everything marked level before now becomes stale for
 * any consumer asking the poll-scoped question.
 */
function beginPollForSwarm(pubkey: AccountPubkey) {
  currentPollToken.set(pubkey, (currentPollToken.get(pubkey) ?? 0) + 1);
}

function markLocalStateLevelWithSwarm(pubkey: AccountPubkey) {
  if (pendingRefetch(pubkey)) {
    // withdrawn until a re-fetch makes it level — see markMergeIncompleteForSwarm
    return;
  }
  swarmsLevelWithLocalState.set(pubkey, currentPollToken.get(pubkey) ?? 0);
}

/**
 * Withdraw a swarm because we fetched config we could not take in.
 *
 * This has to be STICKY, and the reason is not obvious. The lastHash cursor advances when a message
 * is *fetched*, inside pollNodeForKey, before the merge is even attempted. So a message we failed to
 * merge sits behind the cursor and the swarm never sends it again — which means the very next poll
 * returns nothing, looks perfectly clean, and would re-authorise recovery over state we know we
 * never incorporated. A per-poll check alone is therefore cosmetic. Note the fix is NOT to advance
 * the cursor only on a successful merge — that would re-fetch a permanently unmergeable message on
 * every poll.
 *
 * Withdrawn, the swarm gets no recovery round and no rekey, so it has to be able to come back.
 * The poll after the failure fetches the swarm's config namespaces from the start and merges all
 * of them again, and only such a poll that is level ends the withdrawal. Merging config already
 * merged changes nothing and is reported as merged. A re-fetch that is not level waits for the
 * next one by the recovery backoff. Most failures are temporary, like an info message encrypted
 * with a key not loaded yet, and a message that can never merge stops being fetched once it
 * expires or is replaced, so the retries end. Message namespaces are never fetched from the
 * start, so no message is handled twice.
 *
 * The withdrawal is stored until a re-fetch ends it, because the cursors are stored too: after a
 * restart, a poll from them would look clean without the message that failed. A swarm loaded
 * withdrawn re-fetches on its first poll, and its count of failed re-fetches carries on.
 */
function markMergeIncompleteForSwarm(pubkey: AccountPubkey) {
  if (!pendingRefetch(pubkey)) {
    swarmsWithIncompleteMerge.set(pubkey, { failedRefetches: 0, lastRefetchAt: 0 });
    void savePendingRefetch(pubkey);
  }
  swarmsLevelWithLocalState.delete(pubkey);
}

function pendingRefetchStorageKey(pubkey: AccountPubkey) {
  return `configRecoveryPendingRefetch-${pubkey}`;
}

/** this swarm's pending re-fetch, read from storage the first time it is asked for */
function pendingRefetch(pubkey: AccountPubkey) {
  if (!pendingRefetchLoaded.has(pubkey)) {
    pendingRefetchLoaded.add(pubkey);
    try {
      const stored = Storage.get(pendingRefetchStorageKey(pubkey));
      const parsed = typeof stored === 'string' ? JSON.parse(stored) : undefined;
      const failedRefetches = parsed?.failedRefetches;
      if (Number.isInteger(failedRefetches) && failedRefetches >= 0) {
        // when the last re-fetch was made is not stored, so the first poll makes the next one
        swarmsWithIncompleteMerge.set(pubkey, { failedRefetches, lastRefetchAt: 0 });
      }
    } catch (e) {
      window.log.warn(
        `ConfigRecovery: could not read the pending re-fetch for ${ed25519Str(pubkey)}: ${e.message}`
      );
    }
  }
  return swarmsWithIncompleteMerge.get(pubkey);
}

async function savePendingRefetch(pubkey: AccountPubkey) {
  const refetches = swarmsWithIncompleteMerge.get(pubkey);
  const key = pendingRefetchStorageKey(pubkey);
  try {
    if (refetches) {
      await Storage.put(key, JSON.stringify({ failedRefetches: refetches.failedRefetches }));
    } else {
      await Storage.remove(key);
    }
  } catch (e) {
    window.log.warn(
      `ConfigRecovery: could not save the pending re-fetch for ${ed25519Str(pubkey)}: ${e.message}`
    );
  }
}

/**
 * Should the poll starting now fetch this swarm's config namespaces from the start? Only for a
 * withdrawn swarm: the first time on the poll after the failure, then by the recovery backoff.
 */
function configRefetchIsDue(pubkey: AccountPubkey) {
  const refetches = pendingRefetch(pubkey);
  if (!refetches) {
    return false;
  }
  return !stillWithin(refetches.lastRefetchAt, backoffMsFor(refetches.failedRefetches));
}

/**
 * Report how a poll that fetched the config namespaces from the start went. Only one that is
 * level, having fetched every config message the swarm holds and merged them all, ends the
 * withdrawal; any other waits longer before the next re-fetch.
 */
function recordConfigRefetch(pubkey: AccountPubkey, levelWithSwarm: boolean) {
  const refetches = pendingRefetch(pubkey);
  if (!refetches) {
    return;
  }
  if (levelWithSwarm) {
    swarmsWithIncompleteMerge.delete(pubkey);
  } else {
    swarmsWithIncompleteMerge.set(pubkey, {
      failedRefetches: refetches.failedRefetches + 1,
      lastRefetchAt: nowMs(),
    });
  }
  void savePendingRefetch(pubkey);
}

function localStateIsLevelWithSwarm(pubkey: AccountPubkey) {
  return swarmsLevelWithLocalState.has(pubkey);
}

/**
 * Were we level as of the poll currently running for this swarm — not merely at some point since
 * the process started?
 *
 * Fails CLOSED. A swarm we have never polled, never marked, or withdrawn answers false, because
 * the only consumer is an irreversible write and "we do not know" must not read as "yes".
 */
function localStateIsLevelAsOfCurrentPoll(pubkey: AccountPubkey) {
  const markedAt = swarmsLevelWithLocalState.get(pubkey);
  const current = currentPollToken.get(pubkey);

  return markedAt !== undefined && current !== undefined && markedAt === current;
}

/**
 * Detection runs only on a poll that extends config TTLs, about once an hour per swarm, and that
 * poll may be one we won't act on. Recording it separately from acting on it is what lets the
 * precondition hold without throwing the detection away: recovery reads what is recorded here on
 * every later level poll, until a detection sees the hash held again.
 */
function recordDetection(pubkey: AccountPubkey, detection: ConfigExpiryDetection) {
  if (detection.status !== 'conclusive') {
    // 'unavailable' and 'inconclusive' are not evidence of anything.
    return;
  }

  if (!detection.missingHashes.length) {
    // Not a reason to clear everything recorded earlier: this detection may have asked about only
    // some of those hashes. Clearing is per hash seen held, in recordHeld, which is told what was
    // asked.
    return;
  }

  const known = missingHashesByPubkey.get(pubkey) ?? new Set<string>();
  detection.missingHashes.forEach(hash => known.add(hash));
  missingHashesByPubkey.set(pubkey, known);

  const pollToken = currentPollToken.get(pubkey);
  if (pollToken !== undefined) {
    const thisPoll = missingInPoll.get(pubkey);
    const hashes = thisPoll?.pollToken === pollToken ? thisPoll.hashes : new Set<string>();
    detection.missingHashes.forEach(hash => hashes.add(hash));
    missingInPoll.set(pubkey, { pollToken, hashes });
  }
}

/** the hashes some response in the poll running now reported missing */
function reportedMissingThisPoll(pubkey: AccountPubkey) {
  const thisPoll = missingInPoll.get(pubkey);
  const pollToken = currentPollToken.get(pubkey);
  return thisPoll && thisPoll.pollToken === pollToken ? thisPoll.hashes : new Set<string>();
}

/**
 * Forget detections for hashes a conclusive detection has just seen held by every snode that
 * answered it, unless another response in the same poll reported them missing.
 *
 * Without this, a hash once reported missing stays missing for the life of the process: the banner
 * is re-raised from it every round after a peer has put the keys back, and the rekey reads it as
 * current. A failed store we still want retried is not lost by this, because a hash the swarm holds
 * has nothing left to retry.
 */
function recordHeld(pubkey: AccountPubkey, heldHashes: Array<string>) {
  const missingThisPoll = reportedMissingThisPoll(pubkey);
  const held = heldHashes.filter(hash => !missingThisPoll.has(hash));

  // a keys hash back on the swarm is worth fetching again, so the backfill stops skipping it
  if (PubKey.is03Pubkey(pubkey)) {
    void forgetKeysBackfillFailures(pubkey, held);
  }

  const known = missingHashesByPubkey.get(pubkey);
  if (!known) {
    return;
  }
  held.forEach(hash => known.delete(hash));
  if (!known.size) {
    missingHashesByPubkey.delete(pubkey);
  }
}

/**
 * Drop detections we have finished with, so the accumulator cannot grow for the life of the process.
 *
 * Same leak `pruneExpiredBars` was written for, one map over and against the same population: hashes
 * rotate on every re-push, and a Desktop session runs for days by design, so every superseded hash
 * would otherwise be retained forever.
 *
 * Only settled hashes are dropped. A hash still awaiting a retry must stay, or the retry never
 * happens — this prunes what is done with, never what is outstanding.
 */
function pruneSettledDetections(pubkey: AccountPubkey) {
  const known = missingHashesByPubkey.get(pubkey);
  if (!known) {
    return;
  }
  known.forEach(hash => {
    if (hashSettledAt.has(hash)) {
      known.delete(hash);
    }
  });
  if (!known.size) {
    missingHashesByPubkey.delete(pubkey);
  }
}

/**
 * Drop bars that have expired, rather than merely reading past them.
 *
 * The read below already ignores an expired entry, so omitting this looks correct and leaks for the
 * life of the process instead. And the population it leaks against is long-lived sessions — which
 * is exactly the population the time-bound was added for, so the leak would target the same people
 * as the defect it fixes.
 */
function pruneExpiredBars() {
  hashSettledAt.forEach((settledAt, hash) => {
    if (!stillWithin(settledAt, HASH_BAR_MS)) {
      hashSettledAt.delete(hash);
    }
  });
}

function getMissingHashes(pubkey: AccountPubkey) {
  return [...(missingHashesByPubkey.get(pubkey) ?? [])];
}

/**
 * Has less than `intervalMs` passed since `sinceMs`? Every recovery timer asks through here.
 *
 * A negative elapsed time means the clock moved backwards, and it counts as LAPSED. Read as "still
 * within", a clock moved back a day would hold the bar, the backoff or the backfill off for that
 * whole day, on exactly the devices whose state already looks wrong.
 */
function stillWithin(sinceMs: number, intervalMs: number) {
  const elapsedMs = nowMs() - sinceMs;
  return elapsedMs >= 0 && elapsedMs < intervalMs;
}

/** what detection says is missing, less anything settled within the bar */
function unsettledMissingHashes(pubkey: AccountPubkey) {
  return getMissingHashes(pubkey).filter(hash => {
    const settledAt = hashSettledAt.get(hash);
    return settledAt === undefined || !stillWithin(settledAt, HASH_BAR_MS);
  });
}

/**
 * EVERY active keys hash is reported missing. That, and only that, decides an expired group: one
 * surviving keys hash still lets a new device in, so a partial miss is not expired. No keys hashes
 * at all means no keys question was asked, which is not the same as all of them missing.
 */
function everyKeysHashMissing(activeKeysHashes: Array<string>, missingHashes: Array<string>) {
  return (
    activeKeysHashes.length > 0 && activeKeysHashes.every(hash => missingHashes.includes(hash))
  );
}

/**
 * Does this device's detection evidence say every active keys hash is gone from the swarm?
 *
 * The same evidence the expired banner is raised from, so nothing can act on a group the banner
 * would call healthy. Holding no bytes for a keys message says nothing about whether the swarm
 * still has it, and on a healthy group it almost always does.
 */
function detectionSaysEveryKeysHashMissing(
  groupPk: GroupPubkeyType,
  activeKeysHashes: Array<string>
) {
  return everyKeysHashMissing(activeKeysHashes, unsettledMissingHashes(groupPk));
}

/**
 * Which of our user configs need putting back, given the hashes reported missing.
 *
 * Applies two guards: clean configs only, and current hashes only (`activeHashes()` *is* the set of
 * hashes the device believes are current, so a hash that has since been superseded simply isn't in
 * it any more).
 */
async function userVariantsNeedingRestore(missingHashes: Array<string>) {
  const needingRestore: Array<ConfigWrapperUser> = [];
  // the missing hashes a restorable variant actually claims. Anything left over was ruled out by a
  // guard rather than merely un-attempted, which is a different outcome — see recoverIfNeeded.
  const coveredHashes = new Set<string>();
  // an inspection that THREW is not a guard rejection; that variant stays retryable
  let inspectedEverything = true;

  for (let index = 0; index < LibSessionUtil.requiredUserVariants.length; index++) {
    const variant = LibSessionUtil.requiredUserVariants[index];

    try {
      // Clean only: recovery re-uploads existing state, it never creates new state. A config with
      // pending changes will be pushed by the UserSyncJob anyway, which supersedes this.
      if (await UserGenericWrapperActions.needsPush(variant)) {
        continue;
      }

      const activeHashes = await UserGenericWrapperActions.activeHashes(variant);

      const claimed = activeHashes.filter(hash => missingHashes.includes(hash));
      if (claimed.length) {
        needingRestore.push(variant);
        claimed.forEach(hash => coveredHashes.add(hash));
      }
    } catch (e) {
      inspectedEverything = false;
      window.log.warn(
        `ConfigRecovery: could not inspect user variant ${variant}: ${e.message}. Skipping it.`
      );
    }
  }

  return { needingRestore, coveredHashes, inspectedEverything };
}

/**
 * @returns `stored` — every part of every config landed, which is what bars a hash from retry (
 * a multipart config counts as stored only when all its parts do).
 * @returns `inconclusive` — a store batch came back with no per-sub-request result. The sender
 * returns nothing at all once any row of a batch fails, so a batch whose keys stores landed and
 * whose later store failed looks the same as one where nothing landed: no store in it may be read
 * as failed.
 * @returns `progressed` — at least one config landed IN FULL, so its hashes are now barred and the
 * next round is strictly smaller. Deliberately separate from `stored`: a swarm where one of several
 * configs succeeded is converging, and backing off would penalise it for that.
 *
 * `progressed` must mean "a hash became BARRED", never "some sub-request returned 200". Every part
 * of a multipart config goes back on every attempt, so a config whose parts half-land sends the
 * IDENTICAL request next round; if that counted as progress, one part that always succeeds beside
 * one that always fails would reset the failure counter forever — nothing barred, `backoffMsFor(0)`
 * is 0, a full re-send on every poll. Measured at 10 rounds / 10 sends / 0 barred. Only a hash
 * becoming barred makes the next round smaller, so only that is progress.
 */
async function restoreUserConfigs(
  variants: Array<ConfigWrapperUser>
): Promise<{ stored: boolean; progressed: boolean; inconclusive: boolean }> {
  const us = UserUtils.getOurPubKeyStrFromCache() as PubkeyType;

  /** one entry per config we are putting back, so success can be attributed per config */
  const restores: Array<{
    variant: ConfigWrapperUser;
    stores: Array<StoreUserConfigSubRequest>;
    obsoleteHashes: Array<string>;
    activeHashes: Array<string>;
  }> = [];

  for (let index = 0; index < variants.length; index++) {
    const variant = variants[index];
    const { data, hashes, namespace } = await UserGenericWrapperActions.push(variant);

    restores.push({
      variant,
      // Every part of a multipart config goes back, not just the parts reported missing. The
      // present ones re-encrypt to the same bytes, so they cost a no-op TTL refresh — and
      // `activeHashes()` is unordered, so a part hash can't be mapped to its index here anyway.
      stores: data.map(
        ciphertext =>
          new StoreUserConfigSubRequest({
            encryptedData: ciphertext,
            namespace,
            ttlMs: TTL_DEFAULT.CONFIG_MESSAGE,
            getNow: NetworkTime.now,
          })
      ),
      // push() drains the config's obsolete-hash list and clears it unconditionally, so this
      // is the only time we will ever see these. Held per-config rather than pooled, because the
      // delete must only cover configs whose stores actually landed.
      obsoleteHashes: hashes,
      activeHashes: await UserGenericWrapperActions.activeHashes(variant),
    });
  }

  const allStores = restores.flatMap(r => r.stores);
  if (!allStores.length) {
    return { stored: false, progressed: false, inconclusive: false };
  }

  // The batch endpoint takes at most MAX_SUBREQUESTS_COUNT sub-requests INCLUSIVE, and an oversized
  // one is rejected outright — a parse_error against the whole batch. (Our own helper throws before
  // sending, which is worse for being silent: the throw lands in recoverIfNeeded's catch and an
  // affected account simply never recovers.)
  //
  // So split across batches rather than dropping anything. The all-parts rule governs when a config
  // COUNTS AS STORED, not which transport its parts travel in. Skipping instead would make a config
  // over ~1.5MB permanently unrecoverable.
  const landed = new Map<StoreUserConfigSubRequest, boolean>();

  const sendBatch = async (batch: Array<SnodeSubRequestForRecovery>) => {
    const controller = new AbortController();
    const result = await timeoutWithAbort(
      MessageSender.sendEncryptedDataToSnode({
        sortedSubRequests: batch,
        destination: us,
        method: 'sequence',
        abortSignal: controller.signal,
        allow401s: false,
      }),
      30 * DURATION.SECONDS,
      controller
    );

    if (!result || result.length !== batch.length) {
      window.log.warn(
        `ConfigRecovery: unexpected result length for ${ed25519Str(us)}: expected ${batch.length} but got ${result?.length}`
      );
      return 'noResult';
    }

    // A batch reports PER SUB-REQUEST, so the right number of results says nothing about whether
    // they succeeded — reading the length alone would take a partial store for a complete one.
    batch.forEach((request, i) => {
      if (request instanceof StoreUserConfigSubRequest) {
        landed.set(request, result[i].code === 200);
      }
    });

    return result.every(m => m.code === 200) ? 'ok' : 'failed';
  };

  const storeBatches = chunk(allStores, MAX_SUBREQUESTS_COUNT);
  window.log.info(
    `ConfigRecovery: re-storing ${allStores.length} config message(s) for ${ed25519Str(us)} in ${storeBatches.length} batch(es) (variants: ${variants.join(', ')})`
  );

  let inconclusive = false;
  for (let i = 0; i < storeBatches.length; i++) {
    // eslint-disable-next-line no-await-in-loop
    const sent = await sendBatch(storeBatches[i]);
    if (sent !== 'ok') {
      inconclusive = sent === 'noResult';
      break; // later batches are pointless, and the delete below is now narrower
    }
  }

  const fullyLanded = restores.filter(r => r.stores.every(store => landed.get(store) === true));
  const progressed = fullyLanded.length > 0;

  // The delete covers only the configs that FULLY landed. An obsolete hash whose
  // replacement did not store is the swarm's only older copy of that config — deleting it would
  // leave a seed restore in that window with nothing rather than something stale. And in the case
  // the sweep was actually written for, the delete is a no-op anyway: an obsolete hash is never
  // TTL-extended (active_hashes() covers _curr_hashes only), so if the CURRENT hash lived long
  // enough to expire, its predecessor necessarily expired before it.
  const deletableHashes = fullyLanded.flatMap(r => r.obsoleteHashes);

  if (deletableHashes.length) {
    // eslint-disable-next-line no-await-in-loop
    await sendBatch([
      new DeleteHashesFromUserNodeSubRequest({ messagesHashes: [...new Set(deletableHashes)] }),
    ]);
  }

  fullyLanded.forEach(r => r.activeHashes.forEach(hash => hashSettledAt.set(hash, nowMs())));

  if (fullyLanded.length) {
    // push() mutated the wrappers (it drained their obsolete hashes), so that has to reach disk.
    await LibSessionUtil.saveDumpsToDb(us);
  }

  return { stored: fullyLanded.length === restores.length, progressed, inconclusive };
}

/** the group sub-configs recovery can put back */
type RestorableGroupConfig = 'groupInfo' | 'groupMember' | 'groupKeys';

/**
 * Which of a group's sub-configs claim one of the missing hashes.
 *
 * GroupKeys is restorable only if we RETAINED ITS BYTES. A keys message is admin-signed and padded
 * from the group secret key, so nobody can regenerate one — but bytes already held can be pushed
 * back verbatim and land on the same hash, which is what lets a MEMBER repair a group's keys rather
 * than only an admin. Where we hold no bytes (a message loaded before the wrapper retained them),
 * it is unrecoverable by this device and settles, exactly as before.
 */
async function groupConfigsNeedingRestore(groupPk: GroupPubkeyType, missingHashes: Array<string>) {
  const needingRestore: Array<RestorableGroupConfig> = [];
  const coveredHashes = new Set<string>();
  /** every keys hash gone AND we hold no bytes — the group is expired as far as this device goes */
  let keysUnrecoverableHere = false;

  try {
    const group = await UserGroupsWrapperActions.getGroup(groupPk);

    // We are no longer entitled to write to this swarm, and for a destroyed group there is
    // nothing to put back. Note both flags: `kicked` is false when the group was `destroyed`, so
    // checking one alone silently misses the other population.
    if (!group || group.kicked || group.destroyed) {
      return {
        needingRestore,
        coveredHashes,
        inspectedEverything: true,
        keysUnrecoverableHere,
        allKeysMissing: false,
      };
    }

    // Clean configs only — but this gate does NOT apply to GroupKeys.
    //
    // The gate exists so local state cannot overwrite newer remote state. Keys recovery replays the
    // exact bytes the swarm already had — byte-identical, same hash — so it cannot overwrite
    // anything, and a pending rekey produces a NEW message at a NEW generation, which says nothing
    // about whether the retained ones are stale. Gating keys on a dirty groupInfo would be a
    // correlated exclusion: a group with pending changes is exactly a group in active use.
    const dirty = await MetaGroupWrapperActions.needsPush(groupPk);

    // Only hashes the wrapper still considers active. Per-config, because the answer differs
    // per config: `activeHashes()` merges all three and cannot tell a restorable groupInfo hash
    // from an unrestorable groupKeys one.
    const byConfig = await MetaGroupWrapperActions.activeHashesByConfig(groupPk);

    const missingKeysHashes = byConfig.groupKeys.filter(hash => missingHashes.includes(hash));

    const allKeysMissing = everyKeysHashMissing(byConfig.groupKeys, missingHashes);

    if (missingKeysHashes.length) {
      const retained = await MetaGroupWrapperActions.activeKeyMessages(groupPk);

      // Restorable only if we hold bytes for a hash that is actually MISSING. Bytes for other keys
      // messages alone would re-send them every round without putting back the one that is gone,
      // and count as progress each time, so the backoff would never grow.
      if (!missingKeysHashes.some(hash => hash in retained)) {
        // Unrecoverable BY THIS DEVICE rather than unrecoverable: another peer holding the bytes can
        // still put them back. Covered, so NOT settled: the hash stays in the detection store as the
        // evidence the banner and the rekey read, until a detection sees it back on the swarm.
        // Re-examining it each round costs no network call.
        missingKeysHashes.forEach(hash => coveredHashes.add(hash));
        keysUnrecoverableHere = allKeysMissing;
        // A hash the backfill has given up on, or one whose bytes libSession drops by its retention
        // rules, is settled as far as the log goes: this device can do nothing more about it, and
        // logging it would repeat on every level poll for good. The backfill never asks for an
        // unretained hash, so it never gives up on one and both have to be left out here. Either is
        // still covered, because settling it would take it out of the evidence above and clear the
        // banner on the next poll.
        const givenUp = givenUpKeysHashes(groupPk);
        const unretained = new Set(await MetaGroupWrapperActions.keysUnretainedHashes(groupPk));
        const stillLogged = missingKeysHashes.filter(
          hash => !givenUp.has(hash) && !unretained.has(hash)
        );
        if (stillLogged.length) {
          window.log.warn(
            `ConfigRecovery: ${stillLogged.length} GroupKeys hash(es) missing for ${ed25519Str(groupPk)} and no retained bytes for them — cannot repair from here`
          );
        }
      } else {
        needingRestore.push('groupKeys');
        missingKeysHashes.forEach(hash => coveredHashes.add(hash));
      }
    }

    if (!dirty) {
      (['groupInfo', 'groupMember'] as const).forEach(config => {
        const claimed = byConfig[config].filter(hash => missingHashes.includes(hash));
        if (claimed.length) {
          needingRestore.push(config);
          claimed.forEach(hash => coveredHashes.add(hash));
        }
      });
    }

    return {
      needingRestore,
      coveredHashes,
      inspectedEverything: true,
      keysUnrecoverableHere,
      allKeysMissing,
    };
  } catch (e) {
    // as on the user path: a throw is not a guard verdict, so nothing settles on this pass
    window.log.warn(
      `ConfigRecovery: could not inspect group ${ed25519Str(groupPk)}: ${e.message}. Skipping it.`
    );
    return {
      needingRestore: [],
      coveredHashes,
      inspectedEverything: false,
      keysUnrecoverableHere: false,
      allKeysMissing: false,
    };
  }
}

/**
 * Put a group's clean `groupInfo`/`groupMember` configs back on its swarm.
 *
 * Returns the same pair as the user path — see `restoreUserConfigs` for what `stored` and
 * `progressed` mean and why they are separate.
 */
async function restoreGroupConfigs(
  groupPk: GroupPubkeyType,
  configs: Array<RestorableGroupConfig>
): Promise<{ stored: boolean; progressed: boolean; keysLanded: boolean; inconclusive: boolean }> {
  const group = await UserGroupsWrapperActions.getGroup(groupPk);
  if (!group) {
    return { stored: false, progressed: false, keysLanded: false, inconclusive: false };
  }

  const needsPushed = configs.some(c => c !== 'groupKeys');

  // `pushForRecovery` ignores needs_push() and hands back groupInfo and groupMember only. Keys are
  // NOT in it and cannot be: it re-serialises current state, and a keys message is admin-signed
  // with padding derived from the group secret key, so a member could not produce a valid one.
  //
  // It DRAINS the obsolete-hash list despite reading like a query, because it calls push()
  // underneath. So this is the only time we will see those hashes — and it is why it is only called
  // when a config that needs it is actually being restored.
  const pushed = needsPushed ? await MetaGroupWrapperActions.pushForRecovery(groupPk) : null;

  const byConfig = await MetaGroupWrapperActions.activeHashesByConfig(groupPk);

  // Keys come from retained BYTES rather than from a re-serialise — that is the whole mechanism.
  //
  // ALL retained messages go back, not only the ones reported missing. A generation is the full
  // rekey plus every supplemental issued against it, and a member who receives only part of a
  // generation does not get the key — so a partial re-store can leave the group unreadable for
  // someone. Re-storing everything is a superset of "every message of the affected generation",
  // which is what the rule requires; the extras are byte-identical no-op TTL refreshes.
  // (The accessor is keyed by hash and carries no generation, so grouping by generation is not
  // expressible here. Re-storing all of them is correct regardless of how they group.)
  const keyMessages = configs.includes('groupKeys')
    ? await MetaGroupWrapperActions.activeKeyMessages(groupPk)
    : {};

  const storeArgs = {
    groupPk,
    secretKey: group.secretKey,
    authData: group.authData,
    ttlMs: TTL_DEFAULT.CONFIG_MESSAGE,
    getNow: NetworkTime.now,
  };

  type GroupRestore = {
    config: RestorableGroupConfig;
    stores: Array<StoreGroupConfigSubRequestForRecovery>;
    obsoleteHashes: Array<string>;
    activeHashes: Array<string>;
  };

  // This maps each keys store to the hash of the message it stores again, so that the hash the
  // storage server returns can replace it.
  const keysHashStored = new Map<StoreGroupKeysSubRequest, string>();

  const restores: Array<GroupRestore> = configs.map((config): GroupRestore => {
    if (config === 'groupKeys') {
      return {
        config,
        stores: Object.entries(keyMessages).map(([hash, encryptedData]) => {
          const store = new StoreGroupKeysSubRequest({ ...storeArgs, encryptedData });
          keysHashStored.set(store, hash);
          return store;
        }),
        // a keys message supersedes nothing, so there is never anything to prune here
        obsoleteHashes: [] as Array<string>,
        activeHashes: Object.keys(keyMessages),
      };
    }

    return {
      config,
      // Every part goes back again here, not just the parts reported missing.
      stores: (pushed?.[config].data ?? []).map(encryptedData =>
        config === 'groupInfo'
          ? new StoreGroupInfoSubRequest({ ...storeArgs, encryptedData })
          : new StoreGroupMembersSubRequest({ ...storeArgs, encryptedData })
      ),
      obsoleteHashes: pushed?.[config].hashes ?? [],
      activeHashes: byConfig[config],
    };
  });

  const allStores = restores.flatMap(r => r.stores);
  if (!allStores.length) {
    return { stored: false, progressed: false, keysLanded: false, inconclusive: false };
  }

  const landed = new Map<StoreGroupConfigSubRequestForRecovery, boolean>();
  let keysHashReplaced = false;

  const sendBatch = async (batch: Array<GroupSubRequestForRecovery>) => {
    const controller = new AbortController();
    const result = await timeoutWithAbort(
      MessageSender.sendEncryptedDataToSnode({
        sortedSubRequests: batch,
        destination: groupPk,
        method: 'sequence',
        abortSignal: controller.signal,
        allow401s: false,
      }),
      30 * DURATION.SECONDS,
      controller
    );

    if (!result || result.length !== batch.length) {
      window.log.warn(
        `ConfigRecovery: unexpected result length for ${ed25519Str(groupPk)}: expected ${batch.length} but got ${result?.length}`
      );
      return 'noResult';
    }

    batch.forEach((request, i) => {
      if (
        request instanceof StoreGroupInfoSubRequest ||
        request instanceof StoreGroupMembersSubRequest ||
        request instanceof StoreGroupKeysSubRequest
      ) {
        landed.set(request, result[i].code === 200);
      }
    });

    // libSession has to be told the hash the storage server returned for each keys message stored
    // again. The two are normally the same. If they differ and libSession is not told, it keeps
    // the old hash as active, every expiry check reports it missing, and the same bytes are stored
    // again each time. A store that returned no hash leaves libSession as it was.
    //
    // The hash read is the one the answering node put at the top of its response, which is the
    // one every other store on Desktop records. The response also lists the hash each node of the
    // swarm derived, and those differ only when the nodes derive hashes differently, as they would
    // while the storage servers change how they do it. No one hash is then right for every node.
    // Whichever is chosen, the nodes that derive the other one report it missing, and the next
    // expiry check stores the bytes again and replaces the hash again, so reading the other nodes'
    // hashes would not make this settle any sooner.
    for (let i = 0; i < batch.length; i++) {
      const request = batch[i];
      const storedHash =
        request instanceof StoreGroupKeysSubRequest ? keysHashStored.get(request) : undefined;
      const returnedHash = result[i].body?.hash;
      if (
        storedHash !== undefined &&
        result[i].code === 200 &&
        isString(returnedHash) &&
        !isEmpty(returnedHash)
      ) {
        try {
          // eslint-disable-next-line no-await-in-loop
          const replaced = await MetaGroupWrapperActions.keysReplaceMessageHash(
            groupPk,
            storedHash,
            returnedHash
          );
          keysHashReplaced = keysHashReplaced || replaced;
        } catch (e) {
          // The store itself landed, and a failure here must not make it look as though it did not.
          window.log.warn(
            `ConfigRecovery: could not record the returned keys hash for ${ed25519Str(groupPk)}: ${e.message}`
          );
        }
      }
    }

    return result.every(m => m.code === 200) ? 'ok' : 'failed';
  };

  const storeBatches = chunk(allStores, MAX_SUBREQUESTS_COUNT);
  window.log.info(
    `ConfigRecovery: re-storing ${allStores.length} config message(s) for group ${ed25519Str(groupPk)} in ${storeBatches.length} batch(es) (configs: ${configs.join(', ')})`
  );

  let inconclusive = false;
  for (let i = 0; i < storeBatches.length; i++) {
    const sent = await sendBatch(storeBatches[i]);
    if (sent !== 'ok') {
      inconclusive = sent === 'noResult';
      break;
    }
  }

  const fullyLanded = restores.filter(r => r.stores.every(store => landed.get(store) === true));
  const progressed = fullyLanded.length > 0;

  // Same sweep rule as the user path, but note what it means for a MEMBER, because it looks like a
  // bug from either side:
  //   - push() hands the superseded hashes back only `if (!is_readonly())` while clearing them
  //     either way, so a member gets an EMPTY list. That is the expected result, not a failure.
  //   - a member could not act on a non-empty one anyway: its subaccount token carries Read+Write
  //     but NOT Delete, so the delete would 401.
  // Member-driven recovery therefore re-stores but never prunes; the superseded messages wait for
  // an admin's next push. Only attempt the delete when we hold the admin key.
  const adminSecretKey = group.secretKey?.length ? group.secretKey : null;
  const deletableHashes = adminSecretKey ? fullyLanded.flatMap(r => r.obsoleteHashes) : [];

  if (adminSecretKey && deletableHashes.length) {
    await sendBatch([
      new DeleteHashesFromGroupNodeSubRequest({
        messagesHashes: [...new Set(deletableHashes)],
        groupPk,
        secretKey: adminSecretKey,
      }),
    ]);
  }

  fullyLanded.forEach(r => r.activeHashes.forEach(hash => hashSettledAt.set(hash, nowMs())));

  // A landed keys re-store clears an existing expired flag EAGERLY rather than leaving it to the
  // poller's reactive clear. That path fires when config messages are received — but we just
  // re-stored messages we already hold, so we may never receive or re-handle them, and the flag
  // would stay set forever over keys that are back on the swarm.
  const keysLanded = fullyLanded.some(r => r.config === 'groupKeys');
  if (keysLanded) {
    try {
      const convo = ConvoHub.use().get(groupPk);
      if (convo?.getIsExpired03Group()) {
        window.log.info(
          `ConfigRecovery: keys restored for ${ed25519Str(groupPk)} — clearing its expired flag`
        );
        convo.setIsExpired03Group(false);
        await convo.commit();
      }
    } catch (e) {
      // best-effort: the repair itself succeeded, and the reactive path may still clear it
      window.log.warn(
        `ConfigRecovery: could not clear expired flag for ${ed25519Str(groupPk)}: ${e.message}`
      );
    }
  }

  if (fullyLanded.length || keysHashReplaced) {
    // pushForRecovery mutated the wrapper (it drained the obsolete hashes), so that has to persist.
    // A replaced keys hash has to persist as well, including when other stores failed.
    await LibSessionUtil.saveDumpsToDb(groupPk);
  }

  return { stored: fullyLanded.length === restores.length, progressed, keysLanded, inconclusive };
}

/**
 * Act on whatever detection has recorded for this swarm. Safe to call on every poll — the guards
 * below are what make it a no-op almost every time.
 *
 * Note on the "foreground only" rule the mobile clients follow: it exists because on mobile the largest recovery
 * coincides with a constrained background execution window. Desktop has no such window — the
 * process is either running and polling or not running at all — so there is nothing here to
 * defer to. Gating on window focus would only stop a minimised client from repairing itself.
 */
async function recoverIfNeeded(pubkey: AccountPubkey) {
  // The caller does not await us — see the note at the call site in swarmPolling — so a round can
  // still be in flight when the next poll comes round. A round that has not finished has not
  // settled its hashes yet, so without this the second poll re-reads the same missing hashes and
  // issues the same stores. Deterministic encryption makes those idempotent, so nothing corrupts;
  // what it costs is duplicate traffic and doubled batch pressure aimed at the one swarm we already
  // know is struggling.
  // Check-then-set with no await between them, so the two cannot interleave.
  if (recoveryInFlight.has(pubkey)) {
    return false;
  }
  const round = runRecoveryRound(pubkey);
  recoveryInFlight.set(pubkey, round);

  try {
    return await round;
  } finally {
    // `finally`, not the end of the try: runRecoveryRound catches its own errors, but an in-flight
    // entry that leaked on any path would withdraw the swarm permanently — the exclusion shape this
    // design has already produced twice.
    recoveryInFlight.delete(pubkey);
  }
}

async function runRecoveryRound(pubkey: AccountPubkey): Promise<boolean> {
  try {
    const isUs = UserUtils.isUsFromCache(pubkey);
    if (!isUs && !PubKey.is03Pubkey(pubkey)) {
      // neither our swarm nor a group's: nothing here knows how to recover it
      return false;
    }

    // Nothing may be re-stored until we know our local state is level with the swarm — otherwise
    // we would be re-uploading a view we already know is behind.
    if (!localStateIsLevelWithSwarm(pubkey)) {
      return false;
    }

    // barred for a bounded interval rather than for the session
    const missingHashes = unsettledMissingHashes(pubkey);

    // ORDER MATTERS, and it is the only reason this works. `pruneSettledDetections` reads
    // `hashSettledAt` to decide what is finished with; `pruneExpiredBars` removes entries from it.
    // Run the other way round, a bar that has just expired takes its hash out of `hashSettledAt`
    // first, the detection then looks unfinished, and it is retained forever — the leak survives
    // with both pruners present and looking correct.
    pruneSettledDetections(pubkey);
    pruneExpiredBars();

    if (isEmpty(missingHashes)) {
      return false;
    }

    // The guards above and the bookkeeping below are identical for both; only the inspection and
    // the restore know the difference between a user config and a group sub-config.
    const inspection = isUs
      ? await userVariantsNeedingRestore(missingHashes)
      : await groupConfigsNeedingRestore(pubkey as GroupPubkeyType, missingHashes);
    const { needingRestore, coveredHashes, inspectedEverything } = inspection;

    // Every keys hash gone and no bytes held: nothing here can repair it, so raise the banner. This
    // is the only place it is raised from detection — the poller's empty-fetch branch cannot see
    // this case at all, because it requires holding NO config hashes and we hold plenty.
    if (!isUs && 'keysUnrecoverableHere' in inspection && inspection.keysUnrecoverableHere) {
      await setGroupExpired(pubkey as GroupPubkeyType, true);
    }

    // "not stored" is three outcomes, not two. A hash no restorable config claims was ruled out by a
    // guard — not active any more, or belonging to a dirty config that will be pushed under a new
    // hash anyway — so it is SETTLED rather than retryable. Folding these into "failed" costs no
    // requests, because the rejection happens before any network call, which is exactly why it does
    // not look like a problem: what it actually does is re-examine and re-log the same detection on
    // every poll, forever.
    // Settled here means barred for HASH_BAR_MS, NOT for the session — a guard's verdict CAN change
    // over hours, so the bar buys quiet without withdrawing the hash permanently.
    // An inspection that THREW is not a guard verdict, so nothing is settled on that pass.
    if (inspectedEverything) {
      missingHashes
        .filter(hash => !coveredHashes.has(hash))
        .forEach(hash => hashSettledAt.set(hash, nowMs()));
    }

    if (!needingRestore.length) {
      // nothing attemptable, so no network call and no backoff slot consumed
      return false;
    }

    // The other half of releasing a failed attempt. A store that keeps failing leaves its
    // hashes unmarked so the next poll retries, which is correct; unbounded, that retry is every few
    // seconds forever. Rate-limited rather than capped, so a device with flaky connectivity keeps
    // getting chances instead of being written off for the session.
    const previous = recoveryAttemptsBySwarm.get(pubkey);
    const consecutiveFailures = previous?.consecutiveFailures ?? 0;
    if (previous && stillWithin(previous.lastAttemptAt, backoffMsFor(consecutiveFailures))) {
      return false;
    }

    const keysWereRestorable = !isUs && needingRestore.includes('groupKeys' as never);

    const restore = isUs
      ? await restoreUserConfigs(needingRestore as Array<ConfigWrapperUser>)
      : await restoreGroupConfigs(
          pubkey as GroupPubkeyType,
          needingRestore as Array<RestorableGroupConfig>
        );
    const { stored, progressed } = restore;

    // We held the bytes and the KEYS re-store did not land, so the keys are still gone from the
    // swarm. Deferring the banner was right while we had a repair in hand; once that repair fails
    // the user needs to know. Two conditions, both about the keys alone: whether the round as a
    // whole stored says nothing about them (a failed groupInfo would raise the banner over keys
    // that just landed), and a group with a keys hash still on the swarm is not expired however
    // the re-store went. A later successful round clears it eagerly. A batch the sender answered
    // with nothing says nothing about the keys either, so that round raises nothing.
    const keysStillGone =
      keysWereRestorable &&
      'keysLanded' in restore &&
      !restore.inconclusive &&
      !restore.keysLanded &&
      'allKeysMissing' in inspection &&
      inspection.allKeysMissing;
    if (keysStillGone) {
      await setGroupExpired(pubkey as GroupPubkeyType, true);
    }

    // Reset on PROGRESS, not on completion — but progress means "something got BARRED", not
    // "something returned 200". Those differ exactly when a multipart config half-lands, and that
    // is the case that matters: all parts go back on every attempt, so a half-landing config sends
    // the identical request next round. Treating that as progress reset the counter forever and
    // re-sent in full on every poll.
    // Still gated on its own value rather than reusing `stored`: with several configs, one landing
    // in full genuinely shrinks the next round even though the swarm is not finished.
    recoveryAttemptsBySwarm.set(pubkey, {
      consecutiveFailures: progressed ? 0 : consecutiveFailures + 1,
      lastAttemptAt: nowMs(),
    });

    return stored;
  } catch (e) {
    window.log.warn(`ConfigRecovery: recoverIfNeeded for ${ed25519Str(pubkey)} failed:`, e.message);
    return false;
  }
}

/**
 * Exported for tests only — the sets above are process-lifetime state by design.
 */
function setNowForTesting(fn: () => number) {
  nowMs = fn;
}

function resetForTesting() {
  nowMs = () => Date.now();
  swarmsLevelWithLocalState.clear();
  currentPollToken.clear();
  swarmsWithIncompleteMerge.clear();
  pendingRefetchLoaded.clear();
  recoveryAttemptsBySwarm.clear();
  hashSettledAt.clear();
  missingHashesByPubkey.clear();
  missingInPoll.clear();
  recoveryInFlight.clear();
  keysBackfillStartedAt.clear();
  keysBackfillFailuresByGroup.clear();
}

function keysBackfillFailuresStorageKey(groupPk: GroupPubkeyType) {
  return `configRecoveryKeysBackfillFailures-${groupPk}`;
}

/** this group's failure record, read from storage the first time it is asked for */
function keysBackfillFailures(groupPk: GroupPubkeyType): KeysBackfillFailures {
  const cached = keysBackfillFailuresByGroup.get(groupPk);
  if (cached) {
    return cached;
  }
  const failures: KeysBackfillFailures = {};
  try {
    const stored = Storage.get(keysBackfillFailuresStorageKey(groupPk));
    const parsed = typeof stored === 'string' ? JSON.parse(stored) : undefined;
    if (isPlainObject(parsed)) {
      // anything that is not an entry this code wrote is dropped rather than trusted
      Object.entries(parsed).forEach(([hash, entry]: [string, any]) => {
        if (isFinite(entry?.firstFailedAt) && typeof entry?.givenUp === 'boolean') {
          failures[hash] = { firstFailedAt: entry.firstFailedAt, givenUp: entry.givenUp };
        }
      });
    }
  } catch (e) {
    window.log.warn(
      `ConfigRecovery: could not read the keys backfill record for ${ed25519Str(groupPk)}: ${e.message}`
    );
  }
  keysBackfillFailuresByGroup.set(groupPk, failures);
  return failures;
}

async function saveKeysBackfillFailures(groupPk: GroupPubkeyType) {
  const failures = keysBackfillFailures(groupPk);
  const key = keysBackfillFailuresStorageKey(groupPk);
  try {
    if (isEmpty(failures)) {
      await Storage.remove(key);
    } else {
      await Storage.put(key, JSON.stringify(failures));
    }
  } catch (e) {
    window.log.warn(
      `ConfigRecovery: could not save the keys backfill record for ${ed25519Str(groupPk)}: ${e.message}`
    );
  }
}

function givenUpKeysHashes(groupPk: GroupPubkeyType) {
  const failures = keysBackfillFailures(groupPk);
  return new Set(Object.keys(failures).filter(hash => failures[hash].givenUp));
}

/** drops the entries for these hashes, and persists that if there were any */
async function forgetKeysBackfillFailures(groupPk: GroupPubkeyType, hashes: Array<string>) {
  const failures = keysBackfillFailures(groupPk);
  const known = hashes.filter(hash => hash in failures);
  if (!known.length) {
    return;
  }
  known.forEach(hash => {
    delete failures[hash];
  });
  await saveKeysBackfillFailures(groupPk);
}

/**
 * Count a FAILED attempt against each hash it was for. The second failure, at least a backfill bar
 * after the first, gives up on the hash; one sooner leaves the first where it is. A first failure
 * dated in the future means the clock moved backwards, and the count starts again from now.
 */
async function recordFailedKeysBackfill(groupPk: GroupPubkeyType, hashes: Array<string>) {
  const failures = keysBackfillFailures(groupPk);
  const now = nowMs();
  hashes.forEach(hash => {
    const previous = failures[hash];
    if (previous?.givenUp) {
      return;
    }
    if (!previous || now < previous.firstFailedAt) {
      failures[hash] = { firstFailedAt: now, givenUp: false };
      return;
    }
    if (!stillWithin(previous.firstFailedAt, HASH_BAR_MS)) {
      previous.givenUp = true;
    }
  });
  await saveKeysBackfillFailures(groupPk);
}

/**
 * An admin whose every keys hash is missing keeps backfilling given-up hashes. The rekey acts only
 * on a FAILED from its own poll, so skipping them would starve it of the one thing that lets it
 * run. That state ends when the rekey lands: the new keys message is a hash that is not missing.
 */
async function adminWithEveryKeysHashMissing(groupPk: GroupPubkeyType) {
  const group = await UserGroupsWrapperActions.getGroup(groupPk);
  if (!group?.secretKey?.length) {
    return false;
  }
  const byConfig = await MetaGroupWrapperActions.activeHashesByConfig(groupPk);
  return detectionSaysEveryKeysHashMissing(groupPk, byConfig.groupKeys);
}

/** the group is gone from this device, so nothing would ever clear its stored records */
async function forgetGroup(groupPk: GroupPubkeyType) {
  keysBackfillFailuresByGroup.delete(groupPk);
  keysBackfillStartedAt.delete(groupPk);
  swarmsWithIncompleteMerge.delete(groupPk);
  pendingRefetchLoaded.add(groupPk);
  await savePendingRefetch(groupPk);
  try {
    await Storage.remove(keysBackfillFailuresStorageKey(groupPk));
  } catch (e) {
    window.log.warn(
      `ConfigRecovery: could not remove the keys backfill record for ${ed25519Str(groupPk)}: ${e.message}`
    );
  }
}

/**
 * Which of a group's active keys hashes we hold NO BYTES for.
 *
 * `activeHashesByConfig().groupKeys` names every keys message still active; `activeKeyMessages()`
 * returns only the ones whose bytes libSession retained. A hash in the first and not the second is
 * a message that is still on the swarm and that we could not put back if it ever expired.
 *
 * A hash whose bytes libSession dropped under its retention rules is left out. Fetching that
 * message again would gain nothing, because libSession would drop the bytes again, so such a hash
 * never starts a fetch and never counts as a failed one.
 *
 * That list is read on every call and never kept from an earlier one. A hash whose generation is
 * above the newest key this device holds leaves the list once the device holds a key for that
 * generation or a later one. The ordinary poll's cursor is past the message by then, so only the
 * backfill can fetch it.
 */
async function keysHashesWeLackBytesFor(groupPk: GroupPubkeyType) {
  const byConfig = await MetaGroupWrapperActions.activeHashesByConfig(groupPk);
  const retained = await MetaGroupWrapperActions.activeKeyMessages(groupPk);
  const unretained = new Set(await MetaGroupWrapperActions.keysUnretainedHashes(groupPk));

  return byConfig.groupKeys.filter(hash => !(hash in retained) && !unretained.has(hash));
}

/**
 * The keys messages one node holds for a group, or null when that node did not answer.
 *
 * The retrieve layer DIRECTLY, never the poll wrapper. `pollNodeForKey` writes the namespace cursor
 * from whatever it fetched, and this asks with NO last_hash, so routing through it would advance
 * the cursor past messages the poll never consumed. Nothing below the retrieve writes the cursor —
 * the only writers are that call site and the Data helper it calls — so staying outside it is
 * sufficient here, which is not true on every platform.
 */
async function keysMessagesFromNode(groupPk: GroupPubkeyType, node: Snode) {
  try {
    const results = await SnodeAPIRetrieve.retrieveNextMessagesNoRetries(
      node,
      groupPk,
      [{ lastHash: '', namespace: SnodeNamespaces.ClosedGroupKeys }],
      UserUtils.getOurPubKeyStrFromCache(),
      null,
      true
    );

    // Parsed through `retrieveItemWithNamespace`, never read raw: the body is the snode's JSON,
    // which carries `timestamp`, and `storedAt` exists only on what the parser returns.
    return retrieveItemWithNamespace(
      (results ?? []).filter(r => r.namespace === SnodeNamespaces.ClosedGroupKeys)
    ).map(m => ({
      data: fromBase64ToArray(m.data),
      hash: m.hash,
      // when the snode stored it, which is what the merge wants, not the envelope timestamp; the
      // poll path passes the same value for keys messages
      timestampMs: m.storedAt,
    }));
  } catch (e) {
    // an error, a timeout or a malformed body: that node's silence is not evidence of absence
    window.log.info(
      `ConfigRecovery: keys backfill for ${ed25519Str(groupPk)}: ${ed25519Str(node.pubkey_ed25519)} did not answer: ${e.message}`
    );
    return null;
  }
}

/**
 * - `captured`: we hold bytes for every active keys hash the backfill has not given up on.
 * - `failed`: every node of the swarm answered and none gave us bytes for a keys hash we lack.
 *   The only outcome the rekey may act on.
 * - `inconclusive`: anything else. A node that errored or timed out may be the one still holding the
 *   message, and bytes obtained for some hashes but not all mean this device can repair part of
 *   the group, which is not the state a rekey is for either.
 */
export type KeysBackfillOutcome = 'captured' | 'failed' | 'inconclusive';

/** what one poll's backfill call did: an attempt's outcome, or `barred` when none was made */
export type KeysBackfillThisPoll = KeysBackfillOutcome | 'barred';

/**
 * Re-fetch and re-merge a group's keys messages so libSession retains their bytes, asking each node
 * of the swarm in turn until the bytes are held or every node has been asked.
 *
 * PROACTIVE, NOT ON DETECTION, and that distinction is the whole value. Detection fires when the
 * swarm has already LOST a hash — by then there is nothing left to fetch and this can do nothing.
 * This fires while the message is still there, which is the only window in which it works.
 *
 * Every node rather than the first, because the alternative to finding the message is a rekey: one
 * node without it says nothing about the others, and a message still held anywhere can be re-stored
 * by the ordinary recovery path once its bytes are here.
 *
 * Re-loading a keys message we already hold the key for changes no key state. libSession still
 * retains the message's bytes if it lacks them, and flags a dump only when what it retains has
 * changed. So this is cheap and safe against a group whose keys are perfectly healthy.
 *
 * The bytes it captures for supplementals count toward libSession's own reason to ask an admin to
 * rekey. The merge here does not rekey; the caller does that once it has checked that the poll left
 * local state level with the swarm.
 *
 * @param lackingAtStart the hashes this attempt is for: those we lack bytes for, less `skipped`
 * @param skipped hashes given up on, which do not count against `captured`
 */
async function backfillGroupKeys(
  groupPk: GroupPubkeyType,
  lackingAtStart: Array<string>,
  skipped: Set<string>
): Promise<KeysBackfillOutcome> {
  const lackingToFetch = async () =>
    (await keysHashesWeLackBytesFor(groupPk)).filter(hash => !skipped.has(hash));

  const swarm = await SnodePool.getSwarmFor(groupPk);
  if (isEmpty(swarm)) {
    // we asked nobody, so we learned nothing
    return 'inconclusive';
  }

  const answered = new Set<string>();
  let someNodeDidNotAnswer = false;

  /** asks every node not yet answered in this attempt; true once we hold every byte */
  const ask = async (nodes: Array<Snode>) => {
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i];
      if (answered.has(node.pubkey_ed25519)) {
        continue;
      }
      // Sequential on purpose: the common case is that the first node has the message, and asking
      // the rest in parallel would fetch the whole namespace from every node for every group.
      // eslint-disable-next-line no-await-in-loop
      const keysMessages = await keysMessagesFromNode(groupPk, node);
      if (keysMessages === null) {
        someNodeDidNotAnswer = true;
        continue;
      }
      answered.add(node.pubkey_ed25519);
      if (isEmpty(keysMessages)) {
        continue;
      }

      // The wrapper's merge skips a keys message that libSession rejects and still loads the rest,
      // so the node that returned it still counts as having answered. Any other failure throws and
      // ends this attempt as inconclusive, because it says nothing about what the swarm holds.
      // eslint-disable-next-line no-await-in-loop
      await MetaGroupWrapperActions.metaMerge(groupPk, {
        groupInfo: [],
        groupKeys: keysMessages,
        groupMember: [],
      });

      // The merge alone is not enough, and the difference is invisible in-process. Retention lives
      // in the config DUMP, so bytes captured by a merge that never persists die with the process:
      // the backfill appears to work and silently does not, and any test asserting within one run
      // passes either way.
      // eslint-disable-next-line no-await-in-loop
      await LibSessionUtil.saveDumpsToDb(groupPk);

      // eslint-disable-next-line no-await-in-loop
      if (isEmpty(await lackingToFetch())) {
        return true;
      }
    }
    return false;
  };

  // Judged on what we now retain rather than on what came back: a node can return a message under
  // a hash we lack that the merge still does not retain, and that is no bytes obtained.
  const obtainedAny = async () => {
    const lackingNow = await keysHashesWeLackBytesFor(groupPk);
    return lackingAtStart.some(hash => !lackingNow.includes(hash));
  };

  if (await ask(swarm)) {
    return 'captured';
  }
  if (someNodeDidNotAnswer || (await obtainedAny())) {
    return 'inconclusive';
  }

  // FAILED is judged against the swarm as the network lists it now, never the cached list above.
  // That list sheds a node when it hits an onion error, so a node that did not answer an earlier
  // attempt can simply be absent from this one, and "every node answered" would then hold over a
  // partial swarm. Any node on the fresh list not yet asked is asked now.
  let freshSwarm: Array<Snode>;
  try {
    freshSwarm = await SnodePool.getFreshSwarmFor(groupPk);
  } catch (e) {
    window.log.info(
      `ConfigRecovery: keys backfill for ${ed25519Str(groupPk)}: could not re-fetch the swarm: ${e.message}`
    );
    return 'inconclusive';
  }
  if (isEmpty(freshSwarm)) {
    return 'inconclusive';
  }
  if (await ask(freshSwarm)) {
    return 'captured';
  }
  // every node on the fresh list has now answered in this attempt, or one did not and this says so
  if (someNodeDidNotAnswer || (await obtainedAny())) {
    return 'inconclusive';
  }
  return 'failed';
}

/**
 * The entry point the poller calls. Returns what THIS call did, which is the only failure the
 * rekey may act on. `barred` when no attempt was made: inside the bar, or every hash we lack bytes
 * for has been given up on.
 */
async function backfillGroupKeysIfNeeded(groupPk: GroupPubkeyType): Promise<KeysBackfillThisPoll> {
  try {
    const lastStart = keysBackfillStartedAt.get(groupPk);
    if (lastStart !== undefined && stillWithin(lastStart, HASH_BAR_MS)) {
      return 'barred';
    }

    const lacking = await keysHashesWeLackBytesFor(groupPk);
    const failures = keysBackfillFailures(groupPk);
    await forgetKeysBackfillFailures(
      groupPk,
      Object.keys(failures).filter(hash => !lacking.includes(hash))
    );

    if (isEmpty(lacking)) {
      keysBackfillStartedAt.delete(groupPk);
      return 'captured';
    }

    const givenUp = givenUpKeysHashes(groupPk);
    const skipped =
      givenUp.size && !(await adminWithEveryKeysHashMissing(groupPk)) ? givenUp : new Set<string>();
    const toFetch = lacking.filter(hash => !skipped.has(hash));
    if (!toFetch.length) {
      return 'barred';
    }

    keysBackfillStartedAt.set(groupPk, nowMs());

    const outcome = await backfillGroupKeys(groupPk, toFetch, skipped);
    if (outcome === 'captured') {
      keysBackfillStartedAt.delete(groupPk);
    }
    if (outcome === 'failed') {
      await recordFailedKeysBackfill(groupPk, toFetch);
    }
    return outcome;
  } catch (e) {
    // We never learned whether the bytes are obtainable, so this must not read as a failure.
    window.log.warn(
      `ConfigRecovery: keys backfill for ${ed25519Str(groupPk)} failed: ${e.message}`
    );
    return 'inconclusive';
  }
}

/**
 * Raise or clear a group's expired banner.
 *
 * "Expired" means its keys are gone from the swarm and **this device cannot put them back** — so it
 * is a not-available-to-you-right-now signal, not a statement about the group. A peer that still
 * holds the bytes clears it by re-storing them.
 */
async function setGroupExpired(groupPk: GroupPubkeyType, expired: boolean) {
  try {
    const convo = ConvoHub.use().get(groupPk);
    if (!convo || convo.getIsExpired03Group() === expired) {
      return;
    }
    window.log.info(
      `ConfigRecovery: marking ${ed25519Str(groupPk)} ${expired ? 'EXPIRED' : 'not expired'}`
    );
    convo.setIsExpired03Group(expired);
    await convo.commit();
  } catch (e) {
    window.log.warn(
      `ConfigRecovery: could not set expired flag for ${ed25519Str(groupPk)}: ${e.message}`
    );
  }
}

/**
 * Does recovery's evidence hold this group expired: detection says every active keys hash is gone
 * from the swarm, and this device holds bytes for none of them? The same condition recovery raises
 * the banner on, asked by the poller before it clears the banner on weaker evidence.
 *
 * Any failure to answer returns false, which keeps the poller's own verdict.
 */
async function recoveryHoldsGroupExpired(groupPk: GroupPubkeyType) {
  try {
    const byConfig = await MetaGroupWrapperActions.activeHashesByConfig(groupPk);
    if (!detectionSaysEveryKeysHashMissing(groupPk, byConfig.groupKeys)) {
      return false;
    }
    const retained = await MetaGroupWrapperActions.activeKeyMessages(groupPk);
    return !byConfig.groupKeys.some(hash => hash in retained);
  } catch (e) {
    window.log.warn(
      `ConfigRecovery: recoveryHoldsGroupExpired failed for ${ed25519Str(groupPk)}: ${e.message}`
    );
    return false;
  }
}

/**
 * What a group poll does to the expired flag. The whole combination is decided here and only here,
 * because two writers deciding halves of it is what made the flag alternate: the poller cleared it
 * on every poll where this device still held config hashes, and recovery raised it again from the
 * expire response, which is the only one of the two that can see the keys.
 *
 * - `swarmEmptyBothSides`: we held no config hashes and this fetch returned none. Expired, unless
 *   another snode has given us a keys hash (the snode just polled is out of sync) or we hold the
 *   bytes to repair it ourselves.
 * - otherwise: not expired, unless recovery's evidence still holds it expired.
 */
function expiredFlagAfterGroupPoll({
  swarmEmptyBothSides,
  anotherSnodeHadKeys,
  canRepairKeys,
  recoveryHoldsExpired,
}: {
  swarmEmptyBothSides: boolean;
  anotherSnodeHadKeys: boolean;
  canRepairKeys: boolean;
  recoveryHoldsExpired: boolean;
}): 'raise' | 'clear' | 'leave' {
  if (swarmEmptyBothSides) {
    return anotherSnodeHadKeys || canRepairKeys ? 'leave' : 'raise';
  }
  return recoveryHoldsExpired ? 'leave' : 'clear';
}

/**
 * Do we hold the bytes to put this group's keys messages back ourselves?
 *
 * The poller asks before flagging a group expired. "Expired" means not recoverable BY THIS DEVICE,
 * so a device retaining the keys messages must not raise it — it is about to repair the group.
 *
 * Deliberately tolerant: any failure to answer returns false, which keeps the existing behaviour
 * rather than suppressing a flag we cannot justify suppressing.
 */
async function canRepairGroupKeys(groupPk: GroupPubkeyType) {
  try {
    return !isEmpty(await MetaGroupWrapperActions.activeKeyMessages(groupPk));
  } catch (e) {
    window.log.warn(
      `ConfigRecovery: canRepairGroupKeys failed for ${ed25519Str(groupPk)}: ${e.message}`
    );
    return false;
  }
}

/**
 * Resolves once no recovery round is running for this swarm. A round that starts while an earlier
 * one is being waited for is waited for too.
 */
async function waitForNoRecoveryRound(pubkey: AccountPubkey) {
  while (recoveryInFlight.has(pubkey)) {
    // eslint-disable-next-line no-await-in-loop
    await recoveryInFlight.get(pubkey);
  }
}

/**
 * Exported for tests only. The poller does not await recovery, so a test that drives a poll has to
 * be able to wait for the round it started; without this it would have to sleep and hope.
 * Resolves immediately when no round is running.
 */
async function waitForRecoveryForTesting(pubkey: AccountPubkey) {
  await recoveryInFlight.get(pubkey);
}

/** exported for tests only — as with the bars, this leak is invisible from outside */
function trackedDetectionCountForTesting(pubkey: AccountPubkey) {
  return missingHashesByPubkey.get(pubkey)?.size ?? 0;
}

/** exported for tests only — the leak this guards is otherwise unobservable from outside */
function barredHashCountForTesting() {
  return hashSettledAt.size;
}

/** exported for tests only */
function givenUpKeysHashesForTesting(groupPk: GroupPubkeyType) {
  return [...givenUpKeysHashes(groupPk)];
}

export const ConfigRecovery = {
  barredHashCountForTesting,
  givenUpKeysHashesForTesting,
  forgetGroup,
  trackedDetectionCountForTesting,
  markLocalStateLevelWithSwarm,
  beginPollForSwarm,
  localStateIsLevelAsOfCurrentPoll,
  setNowForTesting,
  markMergeIncompleteForSwarm,
  configRefetchIsDue,
  recordConfigRefetch,
  waitForNoRecoveryRound,
  localStateIsLevelWithSwarm,
  recordDetection,
  recordHeld,
  getMissingHashes,
  recoverIfNeeded,
  canRepairGroupKeys,
  recoveryHoldsGroupExpired,
  expiredFlagAfterGroupPoll,
  backfillGroupKeysIfNeeded,
  detectionSaysEveryKeysHashMissing,
  resetForTesting,
  waitForRecoveryForTesting,
};
