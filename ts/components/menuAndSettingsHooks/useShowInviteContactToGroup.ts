import { getAppDispatch } from '../../state/dispatch';
import {
  useIsBlocked,
  useIsGroupDestroyed,
  useIsGroupV2,
  useIsKickedFromGroup,
  useWeAreAdmin,
} from '../../hooks/useParamSelector';
import { updateInviteContactModal } from '../../state/ducks/modalDialog';
import {
  useCanRaiseGroupMemberLimit,
  useCanUpgradeGroupWithOurPro,
  useGroupMemberLimit,
} from '../../hooks/useGroupMemberLimit';
import { ToastUtils } from '../../session/utils';
import { useShowSessionCTACbWithVariant } from '../dialog/SessionCTA';
import { CTAVariant } from '../dialog/cta/types';

export function useShowInviteContactToGroupCb(conversationId: string) {
  const dispatch = getAppDispatch();
  const isGroupV2 = useIsGroupV2(conversationId);
  const isBlocked = useIsBlocked(conversationId);
  const isKickedFromGroup = useIsKickedFromGroup(conversationId);
  const isGroupDestroyed = useIsGroupDestroyed(conversationId);
  const weAreAdmin = useWeAreAdmin(conversationId);
  const memberLimit = useGroupMemberLimit(isGroupV2 ? conversationId : undefined);
  const canRaiseLimit = useCanRaiseGroupMemberLimit(conversationId, memberLimit);
  const canUpgradeGroup = useCanUpgradeGroupWithOurPro(conversationId, memberLimit);
  const showSessionCTA = useShowSessionCTACbWithVariant();
  const showInviteGroupV2 =
    isGroupV2 && !isKickedFromGroup && !isBlocked && weAreAdmin && !isGroupDestroyed;
  const cb = () => {
    // A full group, or one left over its limit when its Pro lapsed, keeps working but can't take
    // anyone. Until the status has been fetched, the check when inviting is the backstop.
    // An admin who can upgrade the group with their Pro gets the dialog, whose button offers it.
    if (memberLimit && memberLimit.room === 0 && !canUpgradeGroup) {
      if (canRaiseLimit) {
        showSessionCTA(CTAVariant.PRO_GROUP_ADMIN);
      } else {
        ToastUtils.pushGroupMemberLimit(memberLimit.limit);
      }
      return;
    }
    dispatch(updateInviteContactModal({ conversationId }));
  };

  if (!showInviteGroupV2) {
    return null;
  }

  return cb;
}
