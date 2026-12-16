import { formatNumber } from '../../util/i18n/formatting/generics';

/**
 * Copy for group member limits and group Pro, keyed by the token each string will have.
 *
 * English only for now: these go through Crowdin before this is released, and then become tokens.
 * Until then they are plain text, so nothing here is translated. Like the other Pro CTA strings, a
 * CTA body is one string with a `<br/>` between its heading and its second line.
 */
export const GroupMemberLimitCopy = {
  /** "Group Members" settings row: current members out of the group's limit. */
  groupMemberCount: (count: number, limit: number) =>
    `${formatNumber(count)} of ${formatNumber(limit)} members`,

  /**
   * Invite and create button, disabled, when the selection would take the group `count` members
   * past its limit.
   */
  groupMemberLimitOver: (count: number) => `${formatNumber(count)} Over Limit`,

  /** Toast when the group is full or over its limit, and Pro can't raise it. */
  groupMemberLimitReached: (limit: number) =>
    `This group can have up to ${formatNumber(limit)} members`,

  /** Body of the larger-groups CTA shown to an admin who could raise the limit by buying Pro. */
  proCallToActionLargerGroups: (limit: number) =>
    `Want more than ${formatNumber(limit)} members in your groups?<br/>Grow your groups and unlock premium features with Session Pro Beta`,

  /** The same, for an admin whose Pro has expired. */
  proRenewLargerGroups: (limit: number) =>
    `Want more than ${formatNumber(limit)} members in your groups again?<br/>Renew your Pro access to unlock the features you’ve been missing out on.`,

  /**
   * Group settings row that upgrades a group (admins) or explains how to (everyone else), and the
   * title of the confirmation before upgrading.
   */
  proGroupUpgrade: 'Upgrade Group',

  /** Confirmation before upgrading a group, which shows every member that the admin has Pro. */
  proGroupUpgradeDescription: (proLimit: number) =>
    `Upgrade this group to support up to ${formatNumber(proLimit)} members? Members will be able to see that you have Session Pro.`,

  /** Body of the CTA shown to a member who is not an admin. */
  proGroupUpgradeNonAdmin: (proLimit: number) =>
    `Want this group to support up to ${formatNumber(proLimit)} members? Ask one of the group admins to upgrade it.`,

  /**
   * Admin settings row that takes our Pro proof out of a group we upgraded, and the title of the
   * confirmation before doing so.
   */
  proGroupRemove: 'Remove Pro',

  /**
   * Confirmation before removing our Pro from a group. The group stays Pro if another admin has
   * upgraded it too, and nobody is removed from a group left over its limit.
   */
  proGroupRemoveDescription: (standardLimit: number) =>
    `Unless another admin has upgraded this group, it will go back to supporting up to ${formatNumber(standardLimit)} members. No one will be removed, but no one can be added while it’s over the limit. Members will no longer see that you have Session Pro.`,

  /**
   * Create button when a Pro creator selects more than the standard limit, so the group is created
   * as a Pro group. `{icon}` marks where the PRO badge goes.
   */
  proGroupCreate: 'Create {icon} Group',

  /** Small text above the "Create PRO Group" button. */
  proGroupCreateDescription: 'Members will be able to see that you have Session Pro.',

  /**
   * Small text above the plain "Create" button, for a Pro creator whose selection still fits the
   * standard limit: how to get a Pro group instead. Only one of this and `proGroupCreateDescription`
   * shows at a time.
   */
  proGroupCreateHint: (standardLimit: number) =>
    `Select more than ${formatNumber(standardLimit)} members to create a Pro group.`,

  /**
   * Replaces the text of `proLargerGroupsDescription`, which says groups are upgraded automatically:
   * an admin now upgrades a group explicitly. Desktop doesn't show it yet; it is here to go to
   * Crowdin with the rest.
   */
  proLargerGroupsDescription: 'Upgrade groups you are an admin in to support up to 300 members.',

  /**
   * Replaces the text of `proLargerGroupsTooltip`, which says larger groups are coming soon: the help
   * tooltip next to the "groups upgraded" count in the Pro settings.
   */
  proLargerGroupsTooltip: 'Groups you upgrade can have up to 300 members while your Pro is active.',
};
