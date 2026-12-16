import { expect } from 'chai';

import { GroupMemberLimit } from '../../../../session/utils/GroupMemberLimit';

describe('GroupMemberLimit.isUpgradedByUs', () => {
  const upgraded = {
    weAreAdmin: true,
    ourStoredProof: { expiryMs: 2_000 },
    revoked: false,
    nowMs: 1_000,
  };

  it('counts a group holding our valid proof while we are an admin', () => {
    expect(GroupMemberLimit.isUpgradedByUs(upgraded)).to.equal(true);
  });

  it('counts the proof up to and including its expiry, as libsession does', () => {
    expect(GroupMemberLimit.isUpgradedByUs({ ...upgraded, nowMs: 2_000 })).to.equal(true);
    expect(GroupMemberLimit.isUpgradedByUs({ ...upgraded, nowMs: 2_001 })).to.equal(false);
  });

  it('does not count a group without our proof', () => {
    expect(GroupMemberLimit.isUpgradedByUs({ ...upgraded, ourStoredProof: null })).to.equal(false);
  });

  it('does not count a group where we are no longer an admin', () => {
    expect(GroupMemberLimit.isUpgradedByUs({ ...upgraded, weAreAdmin: false })).to.equal(false);
  });

  it('does not count a revoked proof', () => {
    expect(GroupMemberLimit.isUpgradedByUs({ ...upgraded, revoked: true })).to.equal(false);
  });
});
