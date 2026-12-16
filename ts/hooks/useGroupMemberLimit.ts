import type { GroupMemberLimitStatus } from 'libsession_util_nodejs';
import { useEffect } from 'react';
import { useSelector } from 'react-redux';
import { PubKey } from '../session/types';
import { getAppDispatch } from '../state/dispatch';
import { groupInfoActions } from '../state/ducks/metaGroups';
import { selectGroupMemberLimit } from '../state/selectors/groups';
import type { StateType } from '../state/reducer';
import { GroupMemberLimit } from '../session/utils/GroupMemberLimit';
import { NetworkTime } from '../util/NetworkTime';
import { useWeAreAdmin } from './useParamSelector';
import { getIsProAvailableMemo } from './useIsProAvailable';
import { useCurrentUserHasPro } from './useHasPro';

/**
 * The group's member count, limit and Pro status, fetched again from libsession when the calling
 * screen opens: the status depends on the time and the revocation list, which change without any
 * config change.
 */
export function useGroupMemberLimit(convoId?: string): GroupMemberLimitStatus | undefined {
  const dispatch = getAppDispatch();
  const status = useSelector((state: StateType) => selectGroupMemberLimit(state, convoId));

  useEffect(() => {
    if (convoId && PubKey.is03Pubkey(convoId)) {
      dispatch(groupInfoActions.refreshGroupMemberLimit({ groupPk: convoId }) as any);
    }
  }, [convoId, dispatch]);

  return status;
}

/**
 * Whether buying Pro would let us raise this group's limit, see `GroupMemberLimit.canRaiseLimit`.
 */
export function useCanRaiseGroupMemberLimit(
  convoId: string | undefined,
  status: GroupMemberLimitStatus | undefined
): boolean {
  const weAreAdmin = useWeAreAdmin(convoId);
  const proEnabled = getIsProAvailableMemo();
  // DISPLAY rather than ACCESS: the upsell is about whether the plan reads active.
  const weHaveActivePlan = useCurrentUserHasPro();

  return GroupMemberLimit.canRaiseLimit({
    weAreAdmin,
    proEnabled,
    groupIsPro: GroupMemberLimit.isGroupProAt(status, NetworkTime.now()),
    weHaveActivePlan,
  });
}
