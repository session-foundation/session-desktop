import { isEmpty } from 'lodash';
import type { GroupPubkeyType, ProConfig } from 'libsession_util_nodejs';
import { getCachedUserConfig } from '../../webworker/workers/browser/libsession/libsession_worker_userconfig_interface';
import { currentUserProofIsValid } from '../utils/ProAccess';
import { UserUtils } from '../utils';
import {
  MetaGroupWrapperActions,
  UserGroupsWrapperActions,
} from '../../webworker/workers/browser/libsession_worker_interface';
import { GroupMemberLimit } from '../utils/GroupMemberLimit';
import { LibSessionUtil } from '../utils/libsession/libsession_utils';
import { GroupSync } from '../utils/job_runners/jobs/GroupSyncJob';
import { ed25519Str } from '../utils/String';
import { ProRevocationCache } from '../revocation_list/pro_revocation_list';
import { NetworkTime } from '../../util/NetworkTime';
import { getFeatureFlag } from '../../state/ducks/types/releasedFeaturesReduxTypes';
import { selectWeAreProUser } from '../../hooks/useHasPro';

/**
 * Our proof as the user config holds it, or null if we have no proof that entitles us to Pro now.
 */
function ourUsableProConfig(): ProConfig | null {
  if (!currentUserProofIsValid()) {
    return null;
  }
  try {
    return getCachedUserConfig().proConfig;
  } catch {
    // The user config is not loaded yet.
    return null;
  }
}

/**
 * Stores our proof in the group's info config, which gives the group the Pro member limit while
 * the proof is valid. Every member can read it, so it tells them we have Pro: only call this when
 * we have chosen to upgrade the group, or to refresh an entry we already stored.
 *
 * Writes to the wrapper only; the caller saves the dump and pushes. Returns false if we have no
 * usable proof.
 */
async function writeOurProof(groupPk: GroupPubkeyType): Promise<boolean> {
  const proConfig = ourUsableProConfig();
  if (!proConfig) {
    return false;
  }
  await MetaGroupWrapperActions.infoSetAdminProProof(
    groupPk,
    UserUtils.getOurPubKeyStrFromCache(),
    proConfig
  );
  return true;
}

async function weAreAdminOf(groupPk: GroupPubkeyType): Promise<boolean> {
  // Signing the info config needs the group's secret key as well as the admin flag.
  if (isEmpty(UserGroupsWrapperActions.getCachedGroup(groupPk)?.secretKey)) {
    return false;
  }
  const us = await MetaGroupWrapperActions.memberGet(groupPk, UserUtils.getOurPubKeyStrFromCache());
  return !!us?.nominatedAdmin;
}

/**
 * Whether our plan reads active, as the Pro screens show it. True while the store isn't there yet,
 * so that nothing is erased on a guess.
 */
function ourPlanReadsActive(): boolean {
  const state = window.inboxStore?.getState();
  if (!state) {
    return true;
  }
  return getFeatureFlag('proAvailable') && selectWeAreProUser(state);
}

/**
 * Whether our plan is in its grace period, from the access expiry and the grace period held in our
 * user config (see `GroupMemberLimit.planInGracePeriod`), or because the debug mock says so, as the
 * Pro settings do. True while the user config isn't loaded yet, so that nothing is erased on a guess.
 */
function ourPlanInGracePeriod(nowMs: number): boolean {
  if (getFeatureFlag('mockCurrentUserHasProInGracePeriod')) {
    return true;
  }
  try {
    const { proAccessExpiry, proGracePeriod } = getCachedUserConfig();
    return GroupMemberLimit.planInGracePeriod({
      accessExpiryMs: proAccessExpiry ?? null,
      gracePeriodMs: proGracePeriod ?? 0,
      nowMs,
    });
  } catch {
    return true;
  }
}

/**
 * Keeps our proof entry in a group we upgraded current: rewrites it once ours has been renewed, and
 * erases it once it has expired or been revoked, with no usable proof of ours to replace it, no
 * active plan that would bring one and no grace period left on our plan (see
 * `GroupMemberLimit.ourStoredProofUpdate`). Pushes the info config if that changed it. Never rekeys:
 * the info config is pushed with the current key.
 */
async function refreshOurProof(groupPk: GroupPubkeyType): Promise<void> {
  try {
    const us = UserUtils.getOurPubKeyStrFromCache();
    const stored = await MetaGroupWrapperActions.infoGetAdminProProof(groupPk, us);
    if (!stored) {
      return;
    }
    await ProRevocationCache.loadFromDbIfNeeded();
    const ours = ourUsableProConfig();
    const nowMs = NetworkTime.now();
    const update = GroupMemberLimit.ourStoredProofUpdate({
      weAreAdmin: await weAreAdminOf(groupPk),
      stored: {
        expiryMs: stored.proProof.expiryMs,
        revoked: ProRevocationCache.isB64HashEffectivelyRevoked(stored.proProof.revocationTagB64),
      },
      ourExpiryMs: ours?.proProof.expiryMs ?? null,
      ourPlanReadsActive: ourPlanReadsActive(),
      ourPlanInGracePeriod: ourPlanInGracePeriod(nowMs),
      nowMs,
    });
    if (update === 'write' && ours) {
      await MetaGroupWrapperActions.infoSetAdminProProof(groupPk, us, ours);
    } else if (update === 'erase') {
      await MetaGroupWrapperActions.infoEraseAdminProProof(groupPk, us);
    } else {
      return;
    }
    if (await MetaGroupWrapperActions.needsPush(groupPk)) {
      await LibSessionUtil.saveDumpsToDb(groupPk);
      await GroupSync.queueNewJobIfNeeded(groupPk);
    }
  } catch (e) {
    window.log.warn(`refreshOurProof of ${ed25519Str(groupPk)} failed with: ${e.message}`);
  }
}

/**
 * Called when our proof changes, from a renewal here or on another device.
 */
async function refreshOurProofInAllGroups(): Promise<void> {
  const groups = await UserGroupsWrapperActions.getAllGroups();
  for (let index = 0; index < groups.length; index++) {
    // One at a time: each is a few worker calls and at most one push.
    // eslint-disable-next-line no-await-in-loop
    await refreshOurProof(groups[index].pubkeyHex);
  }
}

/**
 * The number of groups we are upgrading now, for the Pro settings: see
 * `GroupMemberLimit.isUpgradedByUs`. A group whose configs can't be read is skipped.
 */
async function countGroupsUpgradedByUs(): Promise<number> {
  await ProRevocationCache.loadFromDbIfNeeded();
  const us = UserUtils.getOurPubKeyStrFromCache();
  const groups = await UserGroupsWrapperActions.getAllGroups();
  let count = 0;
  for (let index = 0; index < groups.length; index++) {
    const groupPk = groups[index].pubkeyHex;
    try {
      // eslint-disable-next-line no-await-in-loop
      const stored = await MetaGroupWrapperActions.infoGetAdminProProof(groupPk, us);
      if (
        stored &&
        GroupMemberLimit.isUpgradedByUs({
          // eslint-disable-next-line no-await-in-loop
          weAreAdmin: await weAreAdminOf(groupPk),
          ourStoredProof: stored.proProof,
          revoked: ProRevocationCache.isB64HashEffectivelyRevoked(stored.proProof.revocationTagB64),
          nowMs: NetworkTime.now(),
        })
      ) {
        count++;
      }
    } catch (e) {
      window.log.warn(
        `countGroupsUpgradedByUs: skipping ${ed25519Str(groupPk)} after: ${e.message}`
      );
    }
  }
  return count;
}

export const GroupAdminProProof = {
  ourUsableProConfig,
  writeOurProof,
  refreshOurProof,
  refreshOurProofInAllGroups,
  countGroupsUpgradedByUs,
};
