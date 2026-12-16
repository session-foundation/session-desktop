import { expect } from 'chai';
import type { MemberStateGroupV2, PubkeyType } from 'libsession_util_nodejs';

import { GroupMemberLimit } from '../../../../session/utils/GroupMemberLimit';
import LIBSESSION_CONSTANTS from '../../../../session/utils/libsession/libsession_constants';

const { GROUP_MEMBER_LIMIT_PRE_PRO, GROUP_MEMBER_LIMIT_STANDARD, GROUP_MEMBER_LIMIT_PRO } =
  LIBSESSION_CONSTANTS;

const alice = `05${'a'.repeat(64)}` as PubkeyType;
const bob = `05${'b'.repeat(64)}` as PubkeyType;
const carol = `05${'c'.repeat(64)}` as PubkeyType;

function member(pubkeyHex: PubkeyType, memberStatus: MemberStateGroupV2) {
  return { pubkeyHex, memberStatus };
}

describe('GroupMemberLimit', () => {
  describe('withProAvailability', () => {
    const proGroup = { count: 120, limit: 300, room: 180, pro: true, proUntilMs: 5_000 };

    it("keeps libsession's status while Pro is on", () => {
      expect(GroupMemberLimit.withProAvailability(proGroup, true)).to.deep.equal(proGroup);
    });

    it('uses the pre-Pro limit and no Pro status while Pro is off', () => {
      expect(GroupMemberLimit.withProAvailability(proGroup, false)).to.deep.equal({
        count: 120,
        limit: 100,
        room: 0,
        pro: false,
        proUntilMs: null,
      });
      expect(
        GroupMemberLimit.withProAvailability(
          { count: 30, limit: 50, room: 20, pro: false, proUntilMs: null },
          false
        )
      ).to.deep.equal({ count: 30, limit: 100, room: 70, pro: false, proUntilMs: null });
    });
  });

  describe('capacityLevel', () => {
    it('stays normal up to 80% full, for every limit', () => {
      expect(GroupMemberLimit.capacityLevel(0, 50)).to.equal('normal');
      expect(GroupMemberLimit.capacityLevel(40, 50)).to.equal('normal');
      expect(GroupMemberLimit.capacityLevel(80, 100)).to.equal('normal');
      expect(GroupMemberLimit.capacityLevel(240, 300)).to.equal('normal');
    });

    it('is nearly full in the last 20% before the limit', () => {
      expect(GroupMemberLimit.capacityLevel(41, 50)).to.equal('nearlyFull');
      expect(GroupMemberLimit.capacityLevel(49, 50)).to.equal('nearlyFull');
      expect(GroupMemberLimit.capacityLevel(81, 100)).to.equal('nearlyFull');
      expect(GroupMemberLimit.capacityLevel(241, 300)).to.equal('nearlyFull');
      expect(GroupMemberLimit.capacityLevel(299, 300)).to.equal('nearlyFull');
    });

    it('is full at or over the limit', () => {
      expect(GroupMemberLimit.capacityLevel(50, 50)).to.equal('full');
      expect(GroupMemberLimit.capacityLevel(127, 50)).to.equal('full');
      expect(GroupMemberLimit.capacityLevel(300, 300)).to.equal('full');
    });
  });

  describe('canRaiseLimit', () => {
    const base = {
      weAreAdmin: true,
      proEnabled: true,
      groupIsPro: false,
      weHaveActivePlan: false,
    };

    it('offers Pro to an admin without an active plan in a group that is not Pro', () => {
      expect(GroupMemberLimit.canRaiseLimit(base)).to.equal(true);
    });

    it('never offers Pro to a non-admin, while Pro is off, in a Pro group or to a subscriber', () => {
      expect(GroupMemberLimit.canRaiseLimit({ ...base, weAreAdmin: false })).to.equal(false);
      expect(GroupMemberLimit.canRaiseLimit({ ...base, proEnabled: false })).to.equal(false);
      expect(GroupMemberLimit.canRaiseLimit({ ...base, groupIsPro: true })).to.equal(false);
      expect(GroupMemberLimit.canRaiseLimit({ ...base, weHaveActivePlan: true })).to.equal(false);
    });
  });

  describe('inviteButtonState', () => {
    it('stays disabled with nothing selected, even in a full group', () => {
      expect(
        GroupMemberLimit.inviteButtonState({
          selectedCount: 0,
          count: 50,
          limit: 50,
          canRaise: true,
        })
      ).to.deep.equal({ kind: 'nothingSelected' });
    });

    it('invites when the selection fits, up to exactly the limit', () => {
      expect(
        GroupMemberLimit.inviteButtonState({
          selectedCount: 3,
          count: 47,
          limit: 50,
          canRaise: true,
        })
      ).to.deep.equal({ kind: 'submit' });
    });

    it('offers Pro past the limit when buying it would raise the limit', () => {
      expect(
        GroupMemberLimit.inviteButtonState({
          selectedCount: 4,
          count: 47,
          limit: 50,
          canRaise: true,
        })
      ).to.deep.equal({ kind: 'upgrade' });
    });

    it('states the overflow when Pro would not help', () => {
      expect(
        GroupMemberLimit.inviteButtonState({
          selectedCount: 8,
          count: 297,
          limit: 300,
          canRaise: false,
        })
      ).to.deep.equal({ kind: 'overLimit', over: 5 });
    });

    it('counts the overflow from the limit for a group already over it', () => {
      expect(
        GroupMemberLimit.inviteButtonState({
          selectedCount: 1,
          count: 127,
          limit: 50,
          canRaise: false,
        })
      ).to.deep.equal({ kind: 'overLimit', over: 78 });
    });
  });

  describe('countNewlyCounting', () => {
    it('counts contacts who are not members yet', () => {
      expect(GroupMemberLimit.countNewlyCounting([alice, bob], [])).to.equal(2);
    });

    it('does not count an existing member again, however their invite went', () => {
      expect(
        GroupMemberLimit.countNewlyCounting(
          [alice, bob],
          [member(alice, 'INVITE_FAILED'), member(bob, 'INVITE_ACCEPTED')]
        )
      ).to.equal(0);
    });

    it('counts a member marked for removal who is added back', () => {
      expect(
        GroupMemberLimit.countNewlyCounting(
          [alice, bob, carol],
          [
            member(alice, 'REMOVED_MEMBER'),
            member(bob, 'REMOVED_MEMBER_AND_MESSAGES'),
            member(carol, 'REMOVED_UNKNOWN'),
          ]
        )
      ).to.equal(3);
    });

    it('counts a contact listed twice once', () => {
      expect(GroupMemberLimit.countNewlyCounting([alice, alice], [])).to.equal(1);
    });
  });

  describe('isGroupProAt', () => {
    it('is Pro up to and including proUntilMs', () => {
      const status = { pro: true, proUntilMs: 1_000 };
      expect(GroupMemberLimit.isGroupProAt(status, 999)).to.equal(true);
      expect(GroupMemberLimit.isGroupProAt(status, 1_000)).to.equal(true);
      expect(GroupMemberLimit.isGroupProAt(status, 1_001)).to.equal(false);
    });

    it('is not Pro without a status, or when libsession said it is not', () => {
      expect(GroupMemberLimit.isGroupProAt(undefined, 0)).to.equal(false);
      expect(GroupMemberLimit.isGroupProAt({ pro: false, proUntilMs: null }, 0)).to.equal(false);
    });
  });

  describe('newGroupLimit', () => {
    it('keeps the pre-Pro limit while Pro is off, whatever our proof says', () => {
      expect(GroupMemberLimit.newGroupLimit({ proEnabled: false, weHaveProAccess: true })).to.equal(
        GROUP_MEMBER_LIMIT_PRE_PRO
      );
    });

    it('is the standard limit without Pro and the Pro limit with it', () => {
      expect(GroupMemberLimit.newGroupLimit({ proEnabled: true, weHaveProAccess: false })).to.equal(
        GROUP_MEMBER_LIMIT_STANDARD
      );
      expect(GroupMemberLimit.newGroupLimit({ proEnabled: true, weHaveProAccess: true })).to.equal(
        GROUP_MEMBER_LIMIT_PRO
      );
    });
  });

  describe('createScreenLimit', () => {
    const pro = { proEnabled: true, weHaveProAccess: true };

    it('shows a Pro creator the standard limit until the selection needs Pro', () => {
      expect(GroupMemberLimit.createScreenLimit({ ...pro, selectedCount: 0 })).to.equal(
        GROUP_MEMBER_LIMIT_STANDARD
      );
      // With us, this fills the group to the standard limit.
      expect(
        GroupMemberLimit.createScreenLimit({
          ...pro,
          selectedCount: GROUP_MEMBER_LIMIT_STANDARD - 1,
        })
      ).to.equal(GROUP_MEMBER_LIMIT_STANDARD);
      expect(
        GroupMemberLimit.createScreenLimit({ ...pro, selectedCount: GROUP_MEMBER_LIMIT_STANDARD })
      ).to.equal(GROUP_MEMBER_LIMIT_PRO);
      expect(
        GroupMemberLimit.createScreenLimit({ ...pro, selectedCount: GROUP_MEMBER_LIMIT_PRO + 5 })
      ).to.equal(GROUP_MEMBER_LIMIT_PRO);
    });

    it('keeps the standard limit without Pro, and the pre-Pro limit while Pro is off', () => {
      expect(
        GroupMemberLimit.createScreenLimit({
          proEnabled: true,
          weHaveProAccess: false,
          selectedCount: GROUP_MEMBER_LIMIT_PRO,
        })
      ).to.equal(GROUP_MEMBER_LIMIT_STANDARD);
      expect(
        GroupMemberLimit.createScreenLimit({
          proEnabled: false,
          weHaveProAccess: true,
          selectedCount: GROUP_MEMBER_LIMIT_STANDARD,
        })
      ).to.equal(GROUP_MEMBER_LIMIT_PRE_PRO);
    });
  });

  describe('ourProIsLoading', () => {
    it('is true only for an active plan without a usable proof, while Pro is on', () => {
      const loading = { proEnabled: true, weHaveProAccess: false, weHaveActivePlan: true };
      expect(GroupMemberLimit.ourProIsLoading(loading)).to.equal(true);
      expect(GroupMemberLimit.ourProIsLoading({ ...loading, weHaveProAccess: true })).to.equal(
        false
      );
      expect(GroupMemberLimit.ourProIsLoading({ ...loading, weHaveActivePlan: false })).to.equal(
        false
      );
      expect(GroupMemberLimit.ourProIsLoading({ ...loading, proEnabled: false })).to.equal(false);
    });
  });

  describe('createButtonState', () => {
    const pro = { proEnabled: true, weHaveProAccess: true, weHaveActivePlan: true };
    const free = { proEnabled: true, weHaveProAccess: false, weHaveActivePlan: false };

    it('creates as before with nothing selected, so the screen can explain what is missing', () => {
      expect(GroupMemberLimit.createButtonState({ ...free, selectedCount: 0 })).to.deep.equal({
        kind: 'submit',
      });
    });

    it('counts us, so the standard limit leaves room for one fewer contact', () => {
      expect(
        GroupMemberLimit.createButtonState({
          ...free,
          selectedCount: GROUP_MEMBER_LIMIT_STANDARD - 1,
        })
      ).to.deep.equal({ kind: 'submit' });
      expect(
        GroupMemberLimit.createButtonState({ ...free, selectedCount: GROUP_MEMBER_LIMIT_STANDARD })
      ).to.deep.equal({ kind: 'upgrade' });
    });

    it('creates a Pro group once a Pro creator goes past the standard limit', () => {
      expect(
        GroupMemberLimit.createButtonState({
          ...pro,
          selectedCount: GROUP_MEMBER_LIMIT_STANDARD - 1,
        })
      ).to.deep.equal({ kind: 'submit' });
      expect(
        GroupMemberLimit.createButtonState({ ...pro, selectedCount: GROUP_MEMBER_LIMIT_STANDARD })
      ).to.deep.equal({ kind: 'submitPro' });
      expect(
        GroupMemberLimit.createButtonState({ ...pro, selectedCount: GROUP_MEMBER_LIMIT_PRO - 1 })
      ).to.deep.equal({ kind: 'submitPro' });
    });

    it('states the overflow past the Pro limit', () => {
      expect(
        GroupMemberLimit.createButtonState({ ...pro, selectedCount: GROUP_MEMBER_LIMIT_PRO + 1 })
      ).to.deep.equal({ kind: 'overLimit', over: 2 });
    });

    it('shows a creator whose plan is active but whose proof is loading what a Pro creator sees', () => {
      const loading = { ...free, weHaveActivePlan: true };
      expect(
        GroupMemberLimit.createButtonState({
          ...loading,
          selectedCount: GROUP_MEMBER_LIMIT_STANDARD - 1,
        })
      ).to.deep.equal({ kind: 'submit' });
      expect(
        GroupMemberLimit.createButtonState({
          ...loading,
          selectedCount: GROUP_MEMBER_LIMIT_STANDARD,
        })
      ).to.deep.equal({ kind: 'proLoading' });
      expect(
        GroupMemberLimit.createButtonState({
          ...loading,
          selectedCount: GROUP_MEMBER_LIMIT_PRO + 1,
        })
      ).to.deep.equal({ kind: 'overLimit', over: 2 });
    });

    it('never offers Pro or a Pro group while Pro is off', () => {
      const off = { proEnabled: false, weHaveProAccess: true, weHaveActivePlan: false };
      expect(
        GroupMemberLimit.createButtonState({ ...off, selectedCount: GROUP_MEMBER_LIMIT_STANDARD })
      ).to.deep.equal({ kind: 'submit' });
      expect(
        GroupMemberLimit.createButtonState({ ...off, selectedCount: GROUP_MEMBER_LIMIT_PRE_PRO })
      ).to.deep.equal({ kind: 'overLimit', over: 1 });
    });
  });

  describe('createScreenProLine', () => {
    const pro = { proEnabled: true, weHaveProAccess: true, weHaveActivePlan: true };
    const free = { proEnabled: true, weHaveProAccess: false, weHaveActivePlan: false };
    const loading = { ...free, weHaveActivePlan: true };

    it('hints a Pro creator at or below the standard limit, counting us', () => {
      expect(GroupMemberLimit.createScreenProLine({ ...pro, selectedCount: 0 })).to.equal('hint');
      expect(GroupMemberLimit.createScreenProLine({ ...pro, selectedCount: 29 })).to.equal('hint');
      expect(
        GroupMemberLimit.createScreenProLine({
          ...pro,
          selectedCount: GROUP_MEMBER_LIMIT_STANDARD - 1,
        })
      ).to.equal('hint');
    });

    it('replaces the hint with the description once a Pro creator goes past the standard limit', () => {
      expect(
        GroupMemberLimit.createScreenProLine({ ...pro, selectedCount: GROUP_MEMBER_LIMIT_STANDARD })
      ).to.equal('description');
      expect(
        GroupMemberLimit.createScreenProLine({ ...pro, selectedCount: GROUP_MEMBER_LIMIT_PRO - 1 })
      ).to.equal('description');
    });

    it('shows no line past the Pro limit', () => {
      expect(
        GroupMemberLimit.createScreenProLine({ ...pro, selectedCount: GROUP_MEMBER_LIMIT_PRO })
      ).to.equal(null);
    });

    it('treats a creator whose plan is active but whose proof is loading as a Pro creator', () => {
      expect(
        GroupMemberLimit.createScreenProLine({
          ...loading,
          selectedCount: GROUP_MEMBER_LIMIT_STANDARD - 1,
        })
      ).to.equal('hint');
      expect(
        GroupMemberLimit.createScreenProLine({
          ...loading,
          selectedCount: GROUP_MEMBER_LIMIT_STANDARD,
        })
      ).to.equal('description');
    });

    it('shows neither line to a creator without Pro, below or past the limit', () => {
      expect(GroupMemberLimit.createScreenProLine({ ...free, selectedCount: 0 })).to.equal(null);
      expect(
        GroupMemberLimit.createScreenProLine({
          ...free,
          selectedCount: GROUP_MEMBER_LIMIT_STANDARD - 1,
        })
      ).to.equal(null);
      expect(
        GroupMemberLimit.createScreenProLine({
          ...free,
          selectedCount: GROUP_MEMBER_LIMIT_STANDARD,
        })
      ).to.equal(null);
    });

    it('shows neither line while Pro is off, even with a proof', () => {
      const off = { proEnabled: false, weHaveProAccess: true, weHaveActivePlan: true };
      expect(GroupMemberLimit.createScreenProLine({ ...off, selectedCount: 0 })).to.equal(null);
      expect(
        GroupMemberLimit.createScreenProLine({ ...off, selectedCount: GROUP_MEMBER_LIMIT_STANDARD })
      ).to.equal(null);
    });
  });

  describe('ourStoredProofUpdate', () => {
    const nowMs = 10_000;
    const validStored = { expiryMs: 20_000, revoked: false };
    const expiredStored = { expiryMs: 5_000, revoked: false };
    const revokedStored = { expiryMs: 20_000, revoked: true };

    it('replaces our stored proof with a renewed one in a group we administer', () => {
      expect(
        GroupMemberLimit.ourStoredProofUpdate({
          weAreAdmin: true,
          stored: validStored,
          ourExpiryMs: 30_000,
          ourPlanReadsActive: false,
          ourPlanInGracePeriod: false,
          nowMs,
        })
      ).to.equal('write');
    });

    it('never adds our proof to a group we did not upgrade', () => {
      expect(
        GroupMemberLimit.ourStoredProofUpdate({
          weAreAdmin: true,
          stored: null,
          ourExpiryMs: 30_000,
          ourPlanReadsActive: false,
          ourPlanInGracePeriod: false,
          nowMs,
        })
      ).to.equal(null);
    });

    it('leaves a valid entry alone unless ours expires later', () => {
      expect(
        GroupMemberLimit.ourStoredProofUpdate({
          weAreAdmin: true,
          stored: validStored,
          ourExpiryMs: validStored.expiryMs,
          ourPlanReadsActive: false,
          ourPlanInGracePeriod: false,
          nowMs,
        })
      ).to.equal(null);
      expect(
        GroupMemberLimit.ourStoredProofUpdate({
          weAreAdmin: true,
          stored: validStored,
          ourExpiryMs: 15_000,
          ourPlanReadsActive: false,
          ourPlanInGracePeriod: false,
          nowMs,
        })
      ).to.equal(null);
      expect(
        GroupMemberLimit.ourStoredProofUpdate({
          weAreAdmin: true,
          stored: validStored,
          ourExpiryMs: null,
          ourPlanReadsActive: false,
          ourPlanInGracePeriod: false,
          nowMs,
        })
      ).to.equal(null);
    });

    it('erases an expired entry when we have no usable proof', () => {
      expect(
        GroupMemberLimit.ourStoredProofUpdate({
          weAreAdmin: true,
          stored: expiredStored,
          ourExpiryMs: null,
          ourPlanReadsActive: false,
          ourPlanInGracePeriod: false,
          nowMs,
        })
      ).to.equal('erase');
    });

    it('keeps an entry up to and including its expiry, as libsession counts it', () => {
      expect(
        GroupMemberLimit.ourStoredProofUpdate({
          weAreAdmin: true,
          stored: expiredStored,
          ourExpiryMs: null,
          ourPlanReadsActive: false,
          ourPlanInGracePeriod: false,
          nowMs: expiredStored.expiryMs,
        })
      ).to.equal(null);
    });

    it('erases a revoked entry when we have no usable proof', () => {
      expect(
        GroupMemberLimit.ourStoredProofUpdate({
          weAreAdmin: true,
          stored: revokedStored,
          ourExpiryMs: null,
          ourPlanReadsActive: false,
          ourPlanInGracePeriod: false,
          nowMs,
        })
      ).to.equal('erase');
    });

    it('replaces an expired or revoked entry with our usable proof rather than erasing it', () => {
      expect(
        GroupMemberLimit.ourStoredProofUpdate({
          weAreAdmin: true,
          stored: expiredStored,
          ourExpiryMs: 30_000,
          ourPlanReadsActive: false,
          ourPlanInGracePeriod: false,
          nowMs,
        })
      ).to.equal('write');
      // A new proof after a refund and a new purchase can expire before the revoked one would have.
      expect(
        GroupMemberLimit.ourStoredProofUpdate({
          weAreAdmin: true,
          stored: revokedStored,
          ourExpiryMs: 15_000,
          ourPlanReadsActive: false,
          ourPlanInGracePeriod: false,
          nowMs,
        })
      ).to.equal('write');
    });

    it('keeps an expired or revoked entry while our plan reads active, for the renewal to replace', () => {
      for (const stored of [expiredStored, revokedStored]) {
        expect(
          GroupMemberLimit.ourStoredProofUpdate({
            weAreAdmin: true,
            stored,
            ourExpiryMs: null,
            ourPlanReadsActive: true,
            ourPlanInGracePeriod: false,
            nowMs,
          })
        ).to.equal(null);
        expect(
          GroupMemberLimit.ourStoredProofUpdate({
            weAreAdmin: true,
            stored,
            ourExpiryMs: 30_000,
            ourPlanReadsActive: true,
            ourPlanInGracePeriod: false,
            nowMs,
          })
        ).to.equal('write');
      }
    });

    it('writes nothing once we are no longer an admin', () => {
      for (const stored of [validStored, expiredStored, revokedStored]) {
        for (const ourExpiryMs of [null, 30_000]) {
          for (const ourPlanReadsActive of [false, true]) {
            expect(
              GroupMemberLimit.ourStoredProofUpdate({
                weAreAdmin: false,
                stored,
                ourExpiryMs,
                ourPlanReadsActive,
                ourPlanInGracePeriod: false,
                nowMs,
              })
            ).to.equal(null);
          }
        }
      }
    });

    it('keeps an expired or revoked entry while our plan is in its grace period', () => {
      for (const stored of [expiredStored, revokedStored]) {
        expect(
          GroupMemberLimit.ourStoredProofUpdate({
            weAreAdmin: true,
            stored,
            ourExpiryMs: null,
            ourPlanReadsActive: false,
            ourPlanInGracePeriod: true,
            nowMs,
          })
        ).to.equal(null);
      }
    });
  });

  describe('planInGracePeriod', () => {
    const accessExpiryMs = 10_000;
    const gracePeriodMs = 5_000;

    it('is true from the access expiry until the grace period ends, that end excluded', () => {
      expect(
        GroupMemberLimit.planInGracePeriod({ accessExpiryMs, gracePeriodMs, nowMs: 10_000 })
      ).to.equal(true);
      expect(
        GroupMemberLimit.planInGracePeriod({ accessExpiryMs, gracePeriodMs, nowMs: 14_999 })
      ).to.equal(true);
      expect(
        GroupMemberLimit.planInGracePeriod({ accessExpiryMs, gracePeriodMs, nowMs: 15_000 })
      ).to.equal(false);
    });

    it('is false before the access expiry, while the plan is paid for', () => {
      expect(
        GroupMemberLimit.planInGracePeriod({ accessExpiryMs, gracePeriodMs, nowMs: 9_999 })
      ).to.equal(false);
    });

    it('is false without a grace period or an access expiry', () => {
      expect(
        GroupMemberLimit.planInGracePeriod({ accessExpiryMs, gracePeriodMs: 0, nowMs: 10_000 })
      ).to.equal(false);
      expect(
        GroupMemberLimit.planInGracePeriod({ accessExpiryMs: null, gracePeriodMs, nowMs: 10_000 })
      ).to.equal(false);
    });
  });

  describe('canUpgradeWithOurPro', () => {
    const admin = {
      weAreAdmin: true,
      proEnabled: true,
      groupIsPro: false,
      weHaveProAccess: true,
      weHaveActivePlan: true,
    };

    it('is true for an admin with a usable proof, or an active plan whose proof is loading', () => {
      expect(GroupMemberLimit.canUpgradeWithOurPro(admin)).to.equal(true);
      expect(GroupMemberLimit.canUpgradeWithOurPro({ ...admin, weHaveProAccess: false })).to.equal(
        true
      );
    });

    it('is false without an active plan, for a non-admin, while Pro is off or once Pro', () => {
      expect(
        GroupMemberLimit.canUpgradeWithOurPro({
          ...admin,
          weHaveProAccess: false,
          weHaveActivePlan: false,
        })
      ).to.equal(false);
      expect(GroupMemberLimit.canUpgradeWithOurPro({ ...admin, weAreAdmin: false })).to.equal(
        false
      );
      expect(GroupMemberLimit.canUpgradeWithOurPro({ ...admin, proEnabled: false })).to.equal(
        false
      );
      expect(GroupMemberLimit.canUpgradeWithOurPro({ ...admin, groupIsPro: true })).to.equal(false);
    });
  });

  describe('upgradeGroupAction', () => {
    const adminWithPro = {
      weAreAdmin: true,
      proEnabled: true,
      groupIsPro: false,
      weHaveProAccess: true,
      weHaveActivePlan: true,
      count: 10,
      limit: GROUP_MEMBER_LIMIT_STANDARD,
    };
    const adminWithoutPro = { ...adminWithPro, weHaveProAccess: false, weHaveActivePlan: false };
    const nonAdmin = { ...adminWithoutPro, weAreAdmin: false };

    it('lets an admin with Pro upgrade the group, however full it is', () => {
      expect(GroupMemberLimit.upgradeGroupAction(adminWithPro)).to.equal('upgrade');
      expect(GroupMemberLimit.upgradeGroupAction({ ...adminWithPro, count: 50 })).to.equal(
        'upgrade'
      );
    });

    it('sells Pro to an admin without an active plan, however full the group is', () => {
      expect(GroupMemberLimit.upgradeGroupAction(adminWithoutPro)).to.equal('adminCta');
      expect(GroupMemberLimit.upgradeGroupAction({ ...adminWithoutPro, count: 50 })).to.equal(
        'adminCta'
      );
    });

    it('says our Pro is loading to an admin whose active plan has no usable proof yet', () => {
      expect(
        GroupMemberLimit.upgradeGroupAction({ ...adminWithPro, weHaveProAccess: false })
      ).to.equal('proLoading');
    });

    it('tells a non-admin to ask an admin once the group is more than 80% full', () => {
      expect(GroupMemberLimit.upgradeGroupAction({ ...nonAdmin, count: 40 })).to.equal(null);
      expect(GroupMemberLimit.upgradeGroupAction({ ...nonAdmin, count: 41 })).to.equal(
        'askAnAdmin'
      );
      expect(GroupMemberLimit.upgradeGroupAction({ ...nonAdmin, count: 50 })).to.equal(
        'askAnAdmin'
      );
      expect(
        GroupMemberLimit.upgradeGroupAction({
          ...nonAdmin,
          weHaveProAccess: true,
          weHaveActivePlan: true,
          count: 127,
        })
      ).to.equal('askAnAdmin');
    });

    it('is hidden while Pro is off and once the group is Pro', () => {
      for (const who of [adminWithPro, adminWithoutPro, { ...nonAdmin, count: 50 }]) {
        expect(GroupMemberLimit.upgradeGroupAction({ ...who, proEnabled: false })).to.equal(null);
        expect(GroupMemberLimit.upgradeGroupAction({ ...who, groupIsPro: true })).to.equal(null);
      }
    });
  });

  describe('inviteButtonStateWithUpgrade', () => {
    const base = {
      count: 45,
      limit: GROUP_MEMBER_LIMIT_STANDARD,
      canRaise: false,
      proLoading: false,
    };

    it('offers to upgrade the group past its limit when our Pro would make the selection fit', () => {
      expect(
        GroupMemberLimit.inviteButtonStateWithUpgrade({
          ...base,
          selectedCount: 10,
          canUpgrade: true,
        })
      ).to.deep.equal({ kind: 'upgradeGroup' });
      expect(
        GroupMemberLimit.inviteButtonStateWithUpgrade({
          ...base,
          selectedCount: GROUP_MEMBER_LIMIT_PRO - 45,
          canUpgrade: true,
        })
      ).to.deep.equal({ kind: 'upgradeGroup' });
    });

    it('says our Pro is loading instead of upgrading while our proof is not usable yet', () => {
      expect(
        GroupMemberLimit.inviteButtonStateWithUpgrade({
          ...base,
          selectedCount: 10,
          canUpgrade: true,
          proLoading: true,
        })
      ).to.deep.equal({ kind: 'proLoading' });
      expect(
        GroupMemberLimit.inviteButtonStateWithUpgrade({
          ...base,
          selectedCount: 5,
          canUpgrade: true,
          proLoading: true,
        })
      ).to.deep.equal({ kind: 'submit' });
    });

    it('still invites directly within the limit', () => {
      expect(
        GroupMemberLimit.inviteButtonStateWithUpgrade({
          ...base,
          selectedCount: 5,
          canUpgrade: true,
        })
      ).to.deep.equal({ kind: 'submit' });
    });

    it('states the overflow when even the Pro limit is not enough', () => {
      expect(
        GroupMemberLimit.inviteButtonStateWithUpgrade({
          ...base,
          selectedCount: GROUP_MEMBER_LIMIT_PRO - 44,
          canUpgrade: true,
        })
      ).to.deep.equal({
        kind: 'overLimit',
        over: GROUP_MEMBER_LIMIT_PRO + 1 - GROUP_MEMBER_LIMIT_STANDARD,
      });
    });

    it('behaves as before for an admin who cannot upgrade', () => {
      expect(
        GroupMemberLimit.inviteButtonStateWithUpgrade({
          ...base,
          selectedCount: 10,
          canUpgrade: false,
        })
      ).to.deep.equal({ kind: 'overLimit', over: 5 });
      expect(
        GroupMemberLimit.inviteButtonStateWithUpgrade({
          ...base,
          canRaise: true,
          selectedCount: 10,
          canUpgrade: false,
        })
      ).to.deep.equal({ kind: 'upgrade' });
    });
  });

  describe('inviteAfterProCta', () => {
    // A full standard group, an admin who has just been through the larger-groups CTA, and a
    // selection that only fits in a Pro group.
    const back = {
      selectedCount: 5,
      count: GROUP_MEMBER_LIMIT_STANDARD,
      limit: GROUP_MEMBER_LIMIT_STANDARD,
      weAreAdmin: true,
      proEnabled: true,
      groupIsPro: false,
    };

    it('upgrades the group, then invites, once we bought Pro and our proof is usable', () => {
      expect(
        GroupMemberLimit.inviteAfterProCta({
          ...back,
          weHaveProAccess: true,
          weHaveActivePlan: true,
        })
      ).to.equal('upgradeThenInvite');
    });

    it('keeps the selection and says our Pro is being checked while the proof is not usable', () => {
      expect(
        GroupMemberLimit.inviteAfterProCta({
          ...back,
          weHaveProAccess: false,
          weHaveActivePlan: true,
        })
      ).to.equal('proLoading');
    });

    it('does nothing when we came back without Pro', () => {
      expect(
        GroupMemberLimit.inviteAfterProCta({
          ...back,
          weHaveProAccess: false,
          weHaveActivePlan: false,
        })
      ).to.equal(null);
    });

    it('does nothing when even the Pro limit is too small for the selection', () => {
      expect(
        GroupMemberLimit.inviteAfterProCta({
          ...back,
          selectedCount: GROUP_MEMBER_LIMIT_PRO,
          weHaveProAccess: true,
          weHaveActivePlan: true,
        })
      ).to.equal(null);
    });

    it('invites straight away if the selection fits by now', () => {
      expect(
        GroupMemberLimit.inviteAfterProCta({
          ...back,
          limit: GROUP_MEMBER_LIMIT_PRO,
          groupIsPro: true,
          weHaveProAccess: false,
          weHaveActivePlan: false,
        })
      ).to.equal('invite');
    });
  });
});
