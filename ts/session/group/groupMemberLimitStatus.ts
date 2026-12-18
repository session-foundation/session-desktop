import type {
  GroupMemberLimitArgs,
  GroupMemberLimitStatus,
  GroupPubkeyType,
} from 'libsession_util_nodejs';
import { getFeatureFlag } from '../../state/ducks/types/releasedFeaturesReduxTypes';
import { NetworkTime } from '../../util/NetworkTime';
import { MetaGroupWrapperActions } from '../../webworker/workers/browser/libsession_worker_interface';
import ProBackendAPI from '../apis/pro_backend_api/ProBackendAPI';
import { ProRevocationCache } from '../revocation_list/pro_revocation_list';
import { GroupMemberLimit } from '../utils/GroupMemberLimit';

/**
 * The inputs libsession needs besides the group's configs. The revocation list is loaded first so
 * that a revoked proof is never counted just because the list had not been read from disk yet.
 */
async function memberLimitArgs(): Promise<GroupMemberLimitArgs> {
  await ProRevocationCache.loadFromDbIfNeeded();
  return {
    nowMs: NetworkTime.now(),
    revocations: await ProRevocationCache.getListItems(),
    proBackendPubkeyHex: ProBackendAPI.getServer().server.edPkHex,
  };
}

async function getStatus(groupPk: GroupPubkeyType): Promise<GroupMemberLimitStatus> {
  return GroupMemberLimit.withProAvailability(
    await MetaGroupWrapperActions.memberLimit(groupPk, await memberLimitArgs()),
    getFeatureFlag('proAvailable')
  );
}

/**
 * Whether `addCount` more members fit in the group, asked of libsession at the moment of adding.
 * `addCount` must count every id that will newly count, see `GroupMemberLimit.countNewlyCounting`.
 */
async function canAdd(groupPk: GroupPubkeyType, addCount: number): Promise<boolean> {
  // libsession's limit is the one with Pro enabled, so without Pro the room comes from our status.
  if (!getFeatureFlag('proAvailable')) {
    return addCount <= (await getStatus(groupPk)).room;
  }
  return MetaGroupWrapperActions.memberLimitCanAdd(groupPk, {
    ...(await memberLimitArgs()),
    addCount,
  });
}

export const GroupMemberLimitStatusFetcher = { getStatus, canAdd };
