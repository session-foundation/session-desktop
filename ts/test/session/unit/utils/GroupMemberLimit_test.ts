import { expect } from 'chai';
import type { MemberStateGroupV2, PubkeyType } from 'libsession_util_nodejs';

import { GroupMemberLimit } from '../../../../session/utils/GroupMemberLimit';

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
});
