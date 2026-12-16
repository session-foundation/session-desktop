import type { GroupPubkeyType, ProConfig } from 'libsession_util_nodejs';
import { getCachedUserConfig } from '../../webworker/workers/browser/libsession/libsession_worker_userconfig_interface';
import { MetaGroupWrapperActions } from '../../webworker/workers/browser/libsession_worker_interface';
import { currentUserProofIsValid } from '../utils/ProAccess';
import { UserUtils } from '../utils';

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

export const GroupAdminProProof = { ourUsableProConfig, writeOurProof };
