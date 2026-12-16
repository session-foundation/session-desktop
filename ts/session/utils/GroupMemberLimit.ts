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
 * - `submitPro` (create only): the selection only fits because the creator has Pro, so the group is
 *   created as a Pro group and the button says so.
 * - `proLoading`: the selection only fits with our Pro, and our plan is active but its proof isn't
 *   usable yet. The button reads as it would with the proof, and explains in a toast instead.
 * - `upgrade`: the selection doesn't fit, and buying Pro would raise the limit, so the button opens
 *   the larger-groups Pro CTA.
 * - `upgradeGroup` (invite only): the selection doesn't fit, but would once we upgrade the group
 *   with our Pro, so the button does that, after a confirmation, and then invites.
 * - `overLimit`: the selection doesn't fit and Pro can't help. The button is disabled and says how
 *   many members too many are selected.
 */
export type PickerButtonState =
  | { kind: 'nothingSelected' }
  | { kind: 'submit' }
  | { kind: 'submitPro' }
  | { kind: 'proLoading' }
  | { kind: 'upgrade' }
  | { kind: 'upgradeGroup' }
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

/**
 * Whether our plan reads active but we have no usable proof yet, for example while it is fetched or
 * renewed. Screens show us what they would show with the proof, as selling Pro to someone already
 * paying for it would look broken, and say in a toast that our Pro is still loading.
 */
function ourProIsLoading({
  proEnabled,
  weHaveProAccess,
  weHaveActivePlan,
}: {
  proEnabled: boolean;
  weHaveProAccess: boolean;
  weHaveActivePlan: boolean;
}): boolean {
  return proEnabled && weHaveActivePlan && !weHaveProAccess;
}

/**
 * The limit of a group that does not exist yet. It matches what libsession's `memberLimit` reports
 * for the group once we have created it and stored our proof in it.
 */
function newGroupLimit({
  proEnabled,
  weHaveProAccess,
}: {
  proEnabled: boolean;
  weHaveProAccess: boolean;
}): number {
  if (!proEnabled) {
    return LIBSESSION_CONSTANTS.GROUP_MEMBER_LIMIT_PRE_PRO;
  }
  return weHaveProAccess
    ? LIBSESSION_CONSTANTS.GROUP_MEMBER_LIMIT_PRO
    : LIBSESSION_CONSTANTS.GROUP_MEMBER_LIMIT_STANDARD;
}

/**
 * Whether a group we create with `selectedCount` other members needs our Pro: it does when the
 * group would be over the standard limit. Choosing that many is the explicit action that upgrades
 * the new group, so this is when our proof is stored in it at creation.
 */
function newGroupNeedsPro({
  selectedCount,
  proEnabled,
  weHaveProAccess,
}: {
  selectedCount: number;
  proEnabled: boolean;
  weHaveProAccess: boolean;
}): boolean {
  // We are a member of the group we create.
  const total = selectedCount + 1;
  return proEnabled && weHaveProAccess && total > LIBSESSION_CONSTANTS.GROUP_MEMBER_LIMIT_STANDARD;
}

/**
 * The limit the create screen shows. A Pro creator sees the standard limit until the selection
 * needs Pro, and the Pro limit from then on, as only then is the new group created as a Pro group.
 */
function createScreenLimit({
  selectedCount,
  proEnabled,
  weHaveProAccess,
}: {
  selectedCount: number;
  proEnabled: boolean;
  weHaveProAccess: boolean;
}): number {
  if (newGroupNeedsPro({ selectedCount, proEnabled, weHaveProAccess })) {
    return LIBSESSION_CONSTANTS.GROUP_MEMBER_LIMIT_PRO;
  }
  return newGroupLimit({ proEnabled, weHaveProAccess: false });
}

/**
 * The create button's state. There is nothing to disable for an empty selection here: the create
 * screen already explains a missing name or member when the button is pressed.
 */
function createButtonState({
  selectedCount,
  proEnabled,
  weHaveProAccess,
  weHaveActivePlan,
}: {
  selectedCount: number;
  proEnabled: boolean;
  weHaveProAccess: boolean;
  weHaveActivePlan: boolean;
}): PickerButtonState {
  const proLoading = ourProIsLoading({ proEnabled, weHaveProAccess, weHaveActivePlan });
  const withPro = weHaveProAccess || proLoading;
  const limit = newGroupLimit({ proEnabled, weHaveProAccess: withPro });
  const state = inviteButtonState({
    // We are the one member the group has before the selection is added.
    count: 1,
    selectedCount,
    limit,
    canRaise: canRaiseLimit({
      weAreAdmin: true,
      proEnabled,
      groupIsPro: withPro,
      weHaveActivePlan,
    }),
  });
  if (state.kind === 'nothingSelected') {
    return { kind: 'submit' };
  }
  if (
    state.kind === 'submit' &&
    newGroupNeedsPro({ selectedCount, proEnabled, weHaveProAccess: withPro })
  ) {
    return { kind: proLoading ? 'proLoading' : 'submitPro' };
  }
  return state;
}

/**
 * The line of small text above the create button, if any. `description` says that members will see
 * we have Pro, when the button creates a Pro group. `hint` tells a Pro creator, while the plain
 * button still applies, that selecting past the standard limit creates a Pro group. Nobody else gets
 * a line, so it never promotes a Pro group to someone who can't create one.
 */
function createScreenProLine({
  selectedCount,
  proEnabled,
  weHaveProAccess,
  weHaveActivePlan,
}: {
  selectedCount: number;
  proEnabled: boolean;
  weHaveProAccess: boolean;
  weHaveActivePlan: boolean;
}): 'description' | 'hint' | null {
  const state = createButtonState({ selectedCount, proEnabled, weHaveProAccess, weHaveActivePlan });
  if (state.kind === 'submitPro' || state.kind === 'proLoading') {
    return 'description';
  }
  const proCreator =
    proEnabled &&
    (weHaveProAccess || ourProIsLoading({ proEnabled, weHaveProAccess, weHaveActivePlan }));
  return proCreator && state.kind === 'submit' ? 'hint' : null;
}

/**
 * Whether a group counts as upgraded by us, for the "groups upgraded" count in the Pro settings: our
 * proof is stored in it, we are still an admin (otherwise libsession ignores the entry), and that
 * proof is still valid. An expired or revoked entry no longer makes the group Pro, so it isn't
 * counted, even though it stays stored until our renewal rewrites it.
 */
function isUpgradedByUs({
  weAreAdmin,
  ourStoredProof,
  revoked,
  nowMs,
}: {
  weAreAdmin: boolean;
  ourStoredProof: { expiryMs: number } | null;
  revoked: boolean;
  nowMs: number;
}): boolean {
  // Valid up to and including the expiry, as libsession counts it.
  return weAreAdmin && !!ourStoredProof && !revoked && nowMs <= ourStoredProof.expiryMs;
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

/**
 * Whether our plan is in its grace period at `nowMs`. The access expiry is the date the plan is paid
 * through, and the Pro backend keeps serving the plan for the grace period after it, so Pro features
 * stay on from the expiry until the expiry plus the grace period, that end excluded.
 */
function planInGracePeriod({
  accessExpiryMs,
  gracePeriodMs,
  nowMs,
}: {
  accessExpiryMs: number | null;
  gracePeriodMs: number;
  nowMs: number;
}): boolean {
  if (!accessExpiryMs || gracePeriodMs <= 0) {
    return false;
  }
  return nowMs >= accessExpiryMs && nowMs < accessExpiryMs + gracePeriodMs;
}

export type OurStoredProofUpdate = 'write' | 'erase' | null;

/**
 * What to do with our proof entry in a group, when our proof is renewed or as a periodic catch-up.
 * Only a group we have already upgraded is touched, and only while we are an admin: storing a proof
 * tells every member that we have Pro, so a group we never upgraded must not get it this way.
 *
 * - `write`: our usable proof replaces the stored one. Either ours expires later, after a renewal,
 *   or the stored one has expired or been revoked. Only a later expiry replaces a valid entry: the
 *   hourly catch-up sees the same proof every time, and a device that has not synced the renewal
 *   yet holds an older one.
 * - `erase`: the stored one has expired or been revoked, we have no usable proof to put in its
 *   place, our plan doesn't read active, and it isn't in its grace period either. The entry no
 *   longer makes the group Pro, but it still tells every member that we had Pro. While our plan
 *   reads active, the renewed proof is on its way, and the refresh that follows it writes it here,
 *   so the entry is kept for it. It is also kept during the grace period, as Pro features stay on
 *   until the grace period ends.
 * - null: leave the entry as it is.
 */
function ourStoredProofUpdate({
  weAreAdmin,
  stored,
  ourExpiryMs,
  ourPlanReadsActive,
  ourPlanInGracePeriod,
  nowMs,
}: {
  weAreAdmin: boolean;
  stored: { expiryMs: number; revoked: boolean } | null;
  ourExpiryMs: number | null;
  ourPlanReadsActive: boolean;
  ourPlanInGracePeriod: boolean;
  nowMs: number;
}): OurStoredProofUpdate {
  if (!weAreAdmin || !stored) {
    return null;
  }
  const storedIsValid = isUpgradedByUs({
    weAreAdmin,
    ourStoredProof: stored,
    revoked: stored.revoked,
    nowMs,
  });
  if (ourExpiryMs !== null && (!storedIsValid || ourExpiryMs > stored.expiryMs)) {
    return 'write';
  }
  return storedIsValid || ourPlanReadsActive || ourPlanInGracePeriod ? null : 'erase';
}

export type UpgradeGroupAction = 'upgrade' | 'proLoading' | 'adminCta' | 'askAnAdmin' | null;

/**
 * Whether we can upgrade the group with our own Pro: we are an admin with a usable proof, or with an
 * active plan whose proof is loading (see `ourProIsLoading`), and the group isn't Pro yet. A group
 * upgrades only when an admin chooses to, as storing the proof tells every member that admin has Pro.
 */
function canUpgradeWithOurPro({
  weAreAdmin,
  proEnabled,
  groupIsPro,
  weHaveProAccess,
  weHaveActivePlan,
}: {
  weAreAdmin: boolean;
  proEnabled: boolean;
  groupIsPro: boolean;
  weHaveProAccess: boolean;
  weHaveActivePlan: boolean;
}): boolean {
  return weAreAdmin && proEnabled && !groupIsPro && (weHaveProAccess || weHaveActivePlan);
}

/**
 * The "Upgrade Group" row in a group's settings, or null to hide it. Nothing shows while Pro is off
 * or once the group is Pro.
 *
 * - `upgrade`: we are an admin with a usable proof, so the row upgrades the group.
 * - `proLoading`: we are an admin whose active plan has no usable proof yet, so the row explains in a
 *   toast that our Pro status is still being checked.
 * - `adminCta`: we are an admin without an active plan, so the row sells Pro (or its renewal).
 * - `askAnAdmin`: we aren't an admin and the group is nearly full or full (the bar is orange or red),
 *   so the row says to ask an admin to upgrade it.
 */
function upgradeGroupAction({
  weAreAdmin,
  proEnabled,
  groupIsPro,
  weHaveProAccess,
  weHaveActivePlan,
  count,
  limit,
}: {
  weAreAdmin: boolean;
  proEnabled: boolean;
  groupIsPro: boolean;
  weHaveProAccess: boolean;
  weHaveActivePlan: boolean;
  count: number;
  limit: number;
}): UpgradeGroupAction {
  if (!proEnabled || groupIsPro) {
    return null;
  }
  if (weAreAdmin) {
    if (weHaveProAccess) {
      return 'upgrade';
    }
    return weHaveActivePlan ? 'proLoading' : 'adminCta';
  }
  return capacityLevel(count, limit) === 'normal' ? null : 'askAnAdmin';
}

/**
 * The invite button's state once upgrading the group with our Pro is possible. Past the group's
 * limit but within the Pro limit, the button offers to upgrade the group, then invites the
 * selection, or says our Pro status is still being checked if it is (see `ourProIsLoading`). Past
 * the Pro limit too, upgrading wouldn't be enough, so the button states the overflow.
 */
function inviteButtonStateWithUpgrade({
  selectedCount,
  count,
  limit,
  canRaise,
  canUpgrade,
  proLoading,
}: {
  selectedCount: number;
  count: number;
  limit: number;
  canRaise: boolean;
  canUpgrade: boolean;
  proLoading: boolean;
}): PickerButtonState {
  const state = inviteButtonState({ selectedCount, count, limit, canRaise });
  if (
    state.kind === 'overLimit' &&
    canUpgrade &&
    count + selectedCount <= LIBSESSION_CONSTANTS.GROUP_MEMBER_LIMIT_PRO
  ) {
    return { kind: proLoading ? 'proLoading' : 'upgradeGroup' };
  }
  return state;
}

export type InviteAfterProCta = 'upgradeThenInvite' | 'invite' | 'proLoading' | null;

/**
 * What the invite screen does with the selection it kept, once we are back from the larger-groups
 * Pro CTA, which may have sold us Pro. With a usable proof, the group is upgraded (after the usual
 * confirmation) and the selection invited. With an active plan whose proof isn't usable yet, a toast
 * says so and the selection stays. If the selection fits anyway, it is invited. Otherwise, without
 * Pro or past the Pro limit, nothing happens and the screen shows the button as before.
 */
function inviteAfterProCta({
  selectedCount,
  count,
  limit,
  weAreAdmin,
  proEnabled,
  groupIsPro,
  weHaveProAccess,
  weHaveActivePlan,
}: {
  selectedCount: number;
  count: number;
  limit: number;
  weAreAdmin: boolean;
  proEnabled: boolean;
  groupIsPro: boolean;
  weHaveProAccess: boolean;
  weHaveActivePlan: boolean;
}): InviteAfterProCta {
  const state = inviteButtonStateWithUpgrade({
    selectedCount,
    count,
    limit,
    canRaise: canRaiseLimit({ weAreAdmin, proEnabled, groupIsPro, weHaveActivePlan }),
    canUpgrade: canUpgradeWithOurPro({
      weAreAdmin,
      proEnabled,
      groupIsPro,
      weHaveProAccess,
      weHaveActivePlan,
    }),
    proLoading: ourProIsLoading({ proEnabled, weHaveProAccess, weHaveActivePlan }),
  });
  switch (state.kind) {
    case 'upgradeGroup':
      return 'upgradeThenInvite';
    case 'proLoading':
      return 'proLoading';
    case 'submit':
      return 'invite';
    default:
      return null;
  }
}

export const GroupMemberLimit = {
  withProAvailability,
  isUpgradedByUs,
  capacityLevel,
  canRaiseLimit,
  inviteButtonState,
  newGroupLimit,
  newGroupNeedsPro,
  createScreenLimit,
  createButtonState,
  createScreenProLine,
  ourProIsLoading,
  countNewlyCounting,
  isGroupProAt,
  planInGracePeriod,
  ourStoredProofUpdate,
  canUpgradeWithOurPro,
  upgradeGroupAction,
  inviteButtonStateWithUpgrade,
  inviteAfterProCta,
};
