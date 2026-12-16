import type { GroupPubkeyType } from 'libsession_util_nodejs';
import { getAppDispatch } from '../../state/dispatch';
import { updateConfirmModal } from '../../state/ducks/modalDialog';
import { groupInfoActions } from '../../state/ducks/metaGroups';
import { GroupAdminProProof } from '../../session/group/groupAdminProProof';
import { GroupMemberLimitCopy } from '../../session/utils/GroupMemberLimitCopy';
import LIBSESSION_CONSTANTS from '../../session/utils/libsession/libsession_constants';
import { ToastUtils } from '../../session/utils';
import { tStripped } from '../../localization/localeTools';
import { SessionButtonColor } from '../basic/SessionButton';

/**
 * Asks for confirmation, then removes our proof from a group we upgraded. `onRemoved` runs once the
 * removal is stored, so the screen can stop offering it.
 */
export function useShowRemoveProConfirmCb() {
  const dispatch = getAppDispatch();

  return (groupPk: GroupPubkeyType, onRemoved?: () => void) => {
    dispatch(
      updateConfirmModal({
        rawTitle: GroupMemberLimitCopy.proGroupRemove,
        rawMessage: GroupMemberLimitCopy.proGroupRemoveDescription(
          LIBSESSION_CONSTANTS.GROUP_MEMBER_LIMIT_STANDARD
        ),
        okText: { token: 'remove' },
        okDataTestId: 'remove-group-pro-confirm-button',
        okTheme: SessionButtonColor.Danger,
        onClickOk: async () => {
          try {
            await GroupAdminProProof.removeOurProof(groupPk);
            dispatch(groupInfoActions.refreshGroupMemberLimit({ groupPk }) as any);
            onRemoved?.();
          } catch (e) {
            window.log.warn(`removeOurProof failed with: ${e.message}`);
            ToastUtils.pushToastError('removeProFailed', tStripped('errorUnknown'));
          }
        },
      })
    );
  };
}
