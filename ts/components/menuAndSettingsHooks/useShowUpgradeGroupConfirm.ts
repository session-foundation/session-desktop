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
 * Asks for confirmation, then upgrades the group with our Pro. Upgrading tells every member that we
 * have Pro, so it never happens without this confirmation. `onUpgraded` runs once the upgrade is
 * stored, which is what lets the invite screen invite a selection that needed it.
 */
export function useShowUpgradeGroupConfirmCb() {
  const dispatch = getAppDispatch();

  return (groupPk: GroupPubkeyType, onUpgraded?: () => void) => {
    dispatch(
      updateConfirmModal({
        rawTitle: GroupMemberLimitCopy.proGroupUpgrade,
        rawMessage: GroupMemberLimitCopy.proGroupUpgradeDescription(
          LIBSESSION_CONSTANTS.GROUP_MEMBER_LIMIT_PRO
        ),
        okText: { token: 'upgrade' },
        okTheme: SessionButtonColor.Primary,
        okDataTestId: 'upgrade-group-confirm-button',
        onClickOk: async () => {
          try {
            // False when our proof stopped being usable since the screen showed the option.
            if (!(await GroupAdminProProof.upgradeGroup(groupPk))) {
              ToastUtils.pushToastError('upgradeGroupFailed', tStripped('errorUnknown'));
              return;
            }
            dispatch(groupInfoActions.refreshGroupMemberLimit({ groupPk }) as any);
            onUpgraded?.();
          } catch (e) {
            window.log.warn(`upgradeGroup failed with: ${e.message}`);
            ToastUtils.pushToastError('upgradeGroupFailed', tStripped('errorUnknown'));
          }
        },
      })
    );
  };
}
