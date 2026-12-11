import { GroupPubkeyType } from 'libsession_util_nodejs';
import { isEmpty } from 'lodash';
import {
  MetaGroupWrapperActions,
  UserGroupsWrapperActions,
} from '../../../webworker/workers/browser/libsession_worker_interface';
import { LibSessionUtil } from '../../utils/libsession/libsession_utils';
import { GroupSync } from '../../utils/job_runners/jobs/GroupSyncJob';
import { ed25519Str } from '../../utils/String';
import { DURATION } from '../../constants';
import { ConfigRecovery, KeysBackfillThisPoll } from './configRecovery';

/**
 * Last resort for a group whose keys are gone from the swarm and which no device here can repair:
 * an admin mints a new generation so the group becomes usable again.
 *
 * This is the only irreversible, universally visible write in config recovery. Every other part
 * replays bytes the swarm already had — byte-identical, same hash, invisible to every other client.
 * A rekey creates NEW state that every member on every version must process, and it cannot be
 * undone. Everything below is about not doing it when it was not needed.
 *
 * The rekey encrypts the new key to THIS DEVICE'S view of the members. That is why the freshness
 * precondition is not optional: a member added while we were away and not yet merged is simply
 * absent from the list we encrypt to.
 */

/**
 * Groups we have already rekeyed this session.
 *
 * In memory, and it does not need to be otherwise: a rekey mints a new generation, so after a
 * successful one the preconditions below stop holding on their own. This exists to stop a second
 * attempt inside the window before that becomes observable, not to remember across restarts.
 */
const rekeyedThisSession = new Set<GroupPubkeyType>();

/** how long after an attempt we refuse another for the same group, successful or not */
const REKEY_COOLDOWN_MS = 24 * DURATION.HOURS;
const lastAttemptAt = new Map<GroupPubkeyType, number>();

let nowMs: () => number = () => Date.now();

/**
 * A recovery round decides which group configs to restore and then serialises them. A rekey made
 * between the two encrypts what the round stores with the new key, before the keys message that
 * carries the key is on the swarm, so members cannot read those copies until it is. So a rekey
 * waits for any round running for the group, and is then made only if the poll that asked for it
 * is still the current one. Nothing is awaited between this returning true and the rekey being
 * asked of the wrapper, and no round can start in that time: only a poll starts one, and a poll
 * that has begun since makes the check here fail.
 */
async function noRecoveryRoundUnderway(groupPk: GroupPubkeyType): Promise<boolean> {
  await ConfigRecovery.waitForNoRecoveryRound(groupPk);
  return ConfigRecovery.localStateIsLevelAsOfCurrentPoll(groupPk);
}

/**
 * @param backfillThisPoll what the backfill call in THIS poll did. Taken as a value rather than
 * read from any store: a failure remembered from an earlier poll does not authorise this, because
 * a peer may have re-stored the keys since.
 */
async function forceRekeyIfPossible(
  groupPk: GroupPubkeyType,
  backfillThisPoll: KeysBackfillThisPoll
): Promise<boolean> {
  try {
    // Asked of the store rather than taken as an argument. The store stamps each level mark with
    // the poll it came from, so this compares that stamp against the poll running now — a caller
    // cannot supply a value it likes, only be wrong about when it called.
    //
    // Our members list may otherwise be behind, and a rekey from a stale one silently drops whoever
    // was added since. Refusing costs a poll cycle; proceeding costs someone their access.
    if (!ConfigRecovery.localStateIsLevelAsOfCurrentPoll(groupPk)) {
      return false;
    }

    if (rekeyedThisSession.has(groupPk)) {
      return false;
    }

    // A negative elapsed time means the clock moved backwards and counts as lapsed, or a clock moved
    // back a day would hold a stuck group off for that whole day.
    const previous = lastAttemptAt.get(groupPk);
    const sincePrevious = previous === undefined ? undefined : nowMs() - previous;
    if (sincePrevious !== undefined && sincePrevious >= 0 && sincePrevious < REKEY_COOLDOWN_MS) {
      return false;
    }

    // This poll's back-fill must have asked the whole swarm and come up short. "We hold no bytes"
    // alone cannot distinguish that from a back-fill that has never run — on a fresh install, a
    // restored backup, or a device that has not completed a poll, those look identical and only
    // one of them justifies this. Barred and inconclusive are not failures.
    if (backfillThisPoll !== 'failed') {
      return false;
    }

    const group = await UserGroupsWrapperActions.getGroup(groupPk);
    if (!group || group.kicked || group.destroyed) {
      return false;
    }

    // Members cannot rekey — the key is signed with the group secret key.
    if (!group.secretKey?.length) {
      return false;
    }

    const byConfig = await MetaGroupWrapperActions.activeHashesByConfig(groupPk);
    const retained = await MetaGroupWrapperActions.activeKeyMessages(groupPk);

    // Only when EVERY keys hash is beyond us. One surviving keys message still lets a new device
    // in, so the group is not stuck and this is not warranted.
    if (isEmpty(byConfig.groupKeys)) {
      return false;
    }
    if (byConfig.groupKeys.some(hash => hash in retained)) {
      return false;
    }

    // The swarm has to have lost them, not only us. Every check above is about what this device
    // holds, and a device that never retained the bytes holds none for a group whose keys are all
    // still on the swarm, which describes nearly every group that predates retention.
    if (!ConfigRecovery.detectionSaysEveryKeysHashMissing(groupPk, byConfig.groupKeys)) {
      return false;
    }

    if (!(await noRecoveryRoundUnderway(groupPk))) {
      return false;
    }

    window.log.warn(
      `ConfigRecovery: no device here can restore the keys for ${ed25519Str(groupPk)} — rekeying`
    );

    lastAttemptAt.set(groupPk, nowMs());

    await MetaGroupWrapperActions.keyRekey(groupPk);
    await LibSessionUtil.saveDumpsToDb(groupPk);
    await GroupSync.queueNewJobIfNeeded(groupPk);

    rekeyedThisSession.add(groupPk);
    return true;
  } catch (e) {
    window.log.warn(`ConfigRecovery: force rekey for ${ed25519Str(groupPk)} failed: ${e.message}`);
    return false;
  }
}

/**
 * Rekeys when libSession asks this admin to, which it does once the supplementals against the
 * newest generation outweigh that generation's full rekey, or when two rekeys share the newest
 * generation. libSession never asks a member.
 *
 * The rekey is encrypted to this device's members config, so it is made only when the poll running
 * now has merged its info and members messages and left local state level with the swarm. A member
 * added in the same poll as the supplemental that made libSession ask is then in that config. A poll
 * that is not level makes no rekey, and libSession keeps asking until one is made, so a later level
 * poll makes it.
 *
 * No rekey is made while this device's own rekey has not been loaded back. libSession keeps
 * reporting a collision until it is, and a second rekey made in that time collides with the first
 * if the first was already pushed. Whether a rekey is needed is worked out again from the keys held
 * each time, so once the pending rekey loads, libSession asks again only if one is still needed.
 *
 * The rekey waits for a recovery round running for the group, as `noRecoveryRoundUnderway`
 * describes.
 */
async function rekeyIfLibSessionAsks(groupPk: GroupPubkeyType): Promise<boolean> {
  try {
    if (!ConfigRecovery.localStateIsLevelAsOfCurrentPoll(groupPk)) {
      return false;
    }
    if (await MetaGroupWrapperActions.keysRekeyPending(groupPk)) {
      return false;
    }
    if (!(await MetaGroupWrapperActions.keysNeedsRekey(groupPk))) {
      return false;
    }
    if (!(await noRecoveryRoundUnderway(groupPk))) {
      return false;
    }

    await MetaGroupWrapperActions.keyRekey(groupPk);
    await LibSessionUtil.saveDumpsToDb(groupPk);
    await GroupSync.queueNewJobIfNeeded(groupPk);
    return true;
  } catch (e) {
    window.log.warn(
      `ConfigRecovery: the rekey libSession asked for in ${ed25519Str(groupPk)} failed: ${e.message}`
    );
    return false;
  }
}

/**
 * The keys path of a level group poll: back-fill, and only once that has settled, consider a rekey.
 *
 * The rekey acts on the outcome of the backfill call made here and nothing else. A poll inside the
 * backfill's bar makes no attempt, so it gets `barred` and cannot rekey on a failure an earlier
 * poll saw. Neither call throws, and a backfill that outlasts its poll makes the rekey's own
 * level-as-of-this-poll check refuse, which is the safe side.
 */
async function backfillKeysThenRekeyIfNeeded(groupPk: GroupPubkeyType) {
  const backfillThisPoll = await ConfigRecovery.backfillGroupKeysIfNeeded(groupPk);
  // through the exported object, so the backfill can be exercised with the rekey replaced
  const forced = await ConfigRecoveryForceRekey.forceRekeyIfPossible(groupPk, backfillThisPoll);
  // The bytes the backfill merged can make libSession ask for a rekey. It does not ask while a
  // rekey is pending, so this makes none after a forced one.
  await ConfigRecoveryForceRekey.rekeyIfLibSessionAsks(groupPk);
  return forced;
}

function setNowForTesting(fn: () => number) {
  nowMs = fn;
}

function resetForTesting() {
  nowMs = () => Date.now();
  rekeyedThisSession.clear();
  lastAttemptAt.clear();
}

export const ConfigRecoveryForceRekey = {
  forceRekeyIfPossible,
  rekeyIfLibSessionAsks,
  backfillKeysThenRekeyIfNeeded,
  setNowForTesting,
  resetForTesting,
};
