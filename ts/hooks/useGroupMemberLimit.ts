import type { GroupMemberLimitStatus } from 'libsession_util_nodejs';
import { useEffect, useState } from 'react';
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
import { useCurrentUserHasPro, useCurrentUserHasProAccess } from './useHasPro';
import { GroupAdminProProof } from '../session/group/groupAdminProProof';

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

/**
 * Whether we can upgrade this group with our own Pro, see `GroupMemberLimit.canUpgradeWithOurPro`.
 */
export function useCanUpgradeGroupWithOurPro(
  convoId: string | undefined,
  status: GroupMemberLimitStatus | undefined
): boolean {
  const weAreAdmin = useWeAreAdmin(convoId);
  const proEnabled = getIsProAvailableMemo();
  const weHaveProAccess = useCurrentUserHasProAccess();
  const weHaveActivePlan = useCurrentUserHasPro();

  return GroupMemberLimit.canUpgradeWithOurPro({
    weAreAdmin,
    proEnabled,
    groupIsPro: GroupMemberLimit.isGroupProAt(status, NetworkTime.now()),
    weHaveProAccess,
    weHaveActivePlan,
  });
}

/**
 * Whether our plan is active but its proof isn't usable yet, see `GroupMemberLimit.ourProIsLoading`.
 */
export function useOurProIsLoading(): boolean {
  const proEnabled = getIsProAvailableMemo();
  const weHaveProAccess = useCurrentUserHasProAccess();
  const weHaveActivePlan = useCurrentUserHasPro();

  return GroupMemberLimit.ourProIsLoading({ proEnabled, weHaveProAccess, weHaveActivePlan });
}

/**
 * Whether our own proof entry is stored in the group. Read again whenever the group's status is
 * fetched, which follows every config change, so it follows our upgrade or removal and those of our
 * other devices. False while unknown, and when `convoId` is undefined.
 */
export function useOurProofIsStored(
  convoId: string | undefined,
  status: GroupMemberLimitStatus | undefined
): boolean {
  const [stored, setStored] = useState(false);

  useEffect(() => {
    if (!convoId || !PubKey.is03Pubkey(convoId)) {
      setStored(false);
      return undefined;
    }
    let cancelled = false;
    const readIt = async () => {
      try {
        const isStored = await GroupAdminProProof.ourProofIsStored(convoId);
        if (!cancelled) {
          setStored(isStored);
        }
      } catch (e) {
        window.log.warn(`useOurProofIsStored failed with: ${e.message}`);
      }
    };
    void readIt();
    return () => {
      cancelled = true;
    };
  }, [convoId, status]);

  return stored;
}
