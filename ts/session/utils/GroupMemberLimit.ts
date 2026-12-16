import type {
  GroupMemberLimitStatus,
  MemberStateGroupV2,
  PubkeyType,
} from 'libsession_util_nodejs';
import { uniq } from 'lodash';
import LIBSESSION_CONSTANTS from './libsession/libsession_constants';

/**
 * The status the client works with. libsession always reports the limit for a client with Session
 * Pro enabled; while Pro is off, every group has the pre-Pro limit and no group is Pro. This is the
 * only place that applies the Pro flag to a group's status.
 */
function withProAvailability(
  status: GroupMemberLimitStatus,
  proEnabled: boolean
): GroupMemberLimitStatus {
  if (proEnabled) {
    return status;
  }
  const limit = LIBSESSION_CONSTANTS.GROUP_MEMBER_LIMIT_PRE_PRO;
  return {
    count: status.count,
    limit,
    room: Math.max(limit - status.count, 0),
    pro: false,
    proUntilMs: null,
  };
}

/**
 * How full a group is, for the colour of its member count and progress bar. The rule is the same
 * for every limit: normal up to 80% full, nearly full above that, full at or over the limit.
 */
export type CapacityLevel = 'normal' | 'nearlyFull' | 'full';

function capacityLevel(total: number, limit: number): CapacityLevel {
  if (total >= limit) {
    return 'full';
  }
  // More than 80% full, in integers so that 40/50, 80/100 and 240/300 are still normal.
  if (total * 5 > limit * 4) {
    return 'nearlyFull';
  }
  return 'normal';
}

/**
 * What the invite or create button does for the contacts selected so far.
 * - `nothingSelected`: the button is disabled, as before.
 * - `submit`: the selection fits.
 * - `upgrade`: the selection doesn't fit, and buying Pro would raise the limit, so the button opens
 *   the larger-groups Pro CTA.
 * - `overLimit`: the selection doesn't fit and Pro can't help. The button is disabled and says how
 *   many members too many are selected.
 */
export type PickerButtonState =
  | { kind: 'nothingSelected' }
  | { kind: 'submit' }
  | { kind: 'upgrade' }
  | { kind: 'overLimit'; over: number };

/**
 * Whether buying Pro would let this admin raise the group's limit, so the over-limit state offers
 * Pro rather than only stating the limit. Never offered to someone whose plan already reads active,
 * even if they have no usable proof yet: that would be selling them something they have.
 */
function canRaiseLimit({
  weAreAdmin,
  proEnabled,
  groupIsPro,
  weHaveActivePlan,
}: {
  weAreAdmin: boolean;
  proEnabled: boolean;
  groupIsPro: boolean;
  weHaveActivePlan: boolean;
}): boolean {
  return weAreAdmin && proEnabled && !groupIsPro && !weHaveActivePlan;
}

/**
 * The invite button's state. `count` is the group's member count as libsession reports it, and the
 * selection only holds contacts who are not members yet.
 */
function inviteButtonState({
  selectedCount,
  count,
  limit,
  canRaise,
}: {
  selectedCount: number;
  count: number;
  limit: number;
  canRaise: boolean;
}): PickerButtonState {
  if (selectedCount <= 0) {
    return { kind: 'nothingSelected' };
  }
  const total = count + selectedCount;
  if (total <= limit) {
    return { kind: 'submit' };
  }
  if (canRaise) {
    return { kind: 'upgrade' };
  }
  return { kind: 'overLimit', over: total - limit };
}

function isRemovedStatus(status: MemberStateGroupV2): boolean {
  return (
    status === 'REMOVED_MEMBER' ||
    status === 'REMOVED_MEMBER_AND_MESSAGES' ||
    status === 'REMOVED_UNKNOWN'
  );
}

/**
 * How many of `toAdd` will newly count toward the group's limit once added, which is what
 * libsession's `memberLimitCanAdd` needs. Libsession counts every member except those marked for
 * removal, so a member marked for removal who is added back counts again, and an existing member
 * does not count twice.
 */
function countNewlyCounting(
  toAdd: Array<PubkeyType>,
  currentMembers: Array<{ pubkeyHex: PubkeyType; memberStatus: MemberStateGroupV2 }>
): number {
  return uniq(toAdd).filter(id => {
    const existing = currentMembers.find(m => m.pubkeyHex === id);
    return !existing || isRemovedStatus(existing.memberStatus);
  }).length;
}

/**
 * Whether the group is Pro at `nowMs`. The status libsession returned says whether the group was
 * Pro when it was computed and until when, so a cached status stays right as time passes.
 */
function isGroupProAt(
  status: Pick<GroupMemberLimitStatus, 'pro' | 'proUntilMs'> | undefined,
  nowMs: number
): boolean {
  return !!status?.pro && status.proUntilMs !== null && nowMs <= status.proUntilMs;
}

export const GroupMemberLimit = {
  withProAvailability,
  capacityLevel,
  canRaiseLimit,
  inviteButtonState,
  countNewlyCounting,
  isGroupProAt,
};
