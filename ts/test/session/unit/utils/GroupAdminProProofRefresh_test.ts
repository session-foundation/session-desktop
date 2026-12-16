import { expect } from 'chai';
import type { GroupPubkeyType, PubkeyType } from 'libsession_util_nodejs';
import Sinon from 'sinon';

import { GroupAdminProProof } from '../../../../session/group/groupAdminProProof';
import { ProRevocationCache } from '../../../../session/revocation_list/pro_revocation_list';
import { UserUtils } from '../../../../session/utils';
import * as ProAccess from '../../../../session/utils/ProAccess';
import * as UseHasPro from '../../../../hooks/useHasPro';
import { GroupSync } from '../../../../session/utils/job_runners/jobs/GroupSyncJob';
import { LibSessionUtil } from '../../../../session/utils/libsession/libsession_utils';
import { NetworkTime } from '../../../../util/NetworkTime';
import * as UserConfigInterface from '../../../../webworker/workers/browser/libsession/libsession_worker_userconfig_interface';
import {
  MetaGroupWrapperActions,
  UserGroupsWrapperActions,
} from '../../../../webworker/workers/browser/libsession_worker_interface';
import { TestUtils } from '../../../test-utils';

const groupPk = `03${'1'.repeat(64)}` as GroupPubkeyType;
const us = `05${'a'.repeat(64)}` as PubkeyType;
const nowMs = 10_000;

function proConfig(expiryMs: number, revocationTagB64: string) {
  return {
    rotatingPrivKeyHex: 'b'.repeat(128),
    proProof: {
      rotatingPubkeyHex: 'c'.repeat(64),
      expiryMs,
      signatureHex: 'd'.repeat(128),
      revocationTagB64,
    },
  } as any;
}

describe('GroupAdminProProof.refreshOurProof', () => {
  let infoSetAdminProProof: Sinon.SinonStub;
  let infoEraseAdminProProof: Sinon.SinonStub;
  let queueNewJobIfNeeded: Sinon.SinonStub;

  function setUp({
    stored,
    weAreAdmin,
    ours,
    revokedTags = [],
    planReadsActive = false,
    accessExpiryMs = null,
    gracePeriodMs = 0,
  }: {
    stored: ReturnType<typeof proConfig> | null;
    weAreAdmin: boolean;
    ours: ReturnType<typeof proConfig> | null;
    revokedTags?: Array<string>;
    planReadsActive?: boolean;
    accessExpiryMs?: number | null;
    gracePeriodMs?: number;
  }) {
    Sinon.stub(UseHasPro, 'selectWeAreProUser').returns(planReadsActive);
    Sinon.stub(MetaGroupWrapperActions, 'infoGetAdminProProof').resolves(stored);
    Sinon.stub(MetaGroupWrapperActions, 'memberGet').resolves({
      nominatedAdmin: weAreAdmin,
    } as any);
    Sinon.stub(UserGroupsWrapperActions, 'getCachedGroup').returns({
      secretKey: new Uint8Array(64),
    } as any);
    Sinon.stub(ProRevocationCache, 'isB64HashEffectivelyRevoked').callsFake(tag =>
      revokedTags.includes(tag)
    );
    Sinon.stub(ProAccess, 'currentUserProofIsValid').returns(!!ours);
    Sinon.stub(UserConfigInterface, 'getCachedUserConfig').returns({
      proConfig: ours,
      proAccessExpiry: accessExpiryMs,
      proGracePeriod: gracePeriodMs,
    } as any);
  }

  let previousInboxStore: Window['inboxStore'];

  beforeEach(() => {
    TestUtils.stubWindowLog();
    TestUtils.stubWindow('sessionBooleanFeatureFlags', { proAvailable: true } as any);
    previousInboxStore = window.inboxStore;
    TestUtils.stubWindow('inboxStore', { getState: () => ({}) } as any);
    Sinon.stub(UserUtils, 'getOurPubKeyStrFromCache').returns(us);
    Sinon.stub(NetworkTime, 'now').returns(nowMs);
    Sinon.stub(ProRevocationCache, 'loadFromDbIfNeeded').resolves();
    infoSetAdminProProof = Sinon.stub(MetaGroupWrapperActions, 'infoSetAdminProProof').resolves();
    infoEraseAdminProProof = Sinon.stub(MetaGroupWrapperActions, 'infoEraseAdminProProof').resolves(
      true
    );
    Sinon.stub(MetaGroupWrapperActions, 'needsPush').resolves(true);
    Sinon.stub(LibSessionUtil, 'saveDumpsToDb').resolves();
    queueNewJobIfNeeded = Sinon.stub(GroupSync, 'queueNewJobIfNeeded').resolves();
  });

  afterEach(() => {
    Sinon.restore();
    TestUtils.stubWindow('inboxStore', previousInboxStore);
  });

  it('erases our expired entry and pushes when we have no usable proof', async () => {
    setUp({ stored: proConfig(5_000, 'old'), weAreAdmin: true, ours: null });

    await GroupAdminProProof.refreshOurProof(groupPk);

    expect(infoEraseAdminProProof.calledOnceWith(groupPk, us)).to.equal(true);
    expect(infoSetAdminProProof.called).to.equal(false);
    expect(queueNewJobIfNeeded.calledOnceWith(groupPk)).to.equal(true);
  });

  it('erases our revoked entry and pushes when we have no usable proof', async () => {
    setUp({
      stored: proConfig(20_000, 'refunded'),
      weAreAdmin: true,
      ours: null,
      revokedTags: ['refunded'],
    });

    await GroupAdminProProof.refreshOurProof(groupPk);

    expect(infoEraseAdminProProof.calledOnceWith(groupPk, us)).to.equal(true);
    expect(infoSetAdminProProof.called).to.equal(false);
    expect(queueNewJobIfNeeded.calledOnceWith(groupPk)).to.equal(true);
  });

  it('keeps our lapsed entry while our plan reads active, for the renewed proof to replace', async () => {
    setUp({
      stored: proConfig(5_000, 'old'),
      weAreAdmin: true,
      ours: null,
      planReadsActive: true,
    });

    await GroupAdminProProof.refreshOurProof(groupPk);

    expect(infoEraseAdminProProof.called).to.equal(false);
    expect(infoSetAdminProProof.called).to.equal(false);
    expect(queueNewJobIfNeeded.called).to.equal(false);
  });

  it('keeps our expired entry while our plan is in its grace period', async () => {
    // The plan was paid through 8_000 and is served until 8_000 + 5_000, past now (10_000).
    setUp({
      stored: proConfig(5_000, 'old'),
      weAreAdmin: true,
      ours: null,
      accessExpiryMs: 8_000,
      gracePeriodMs: 5_000,
    });

    await GroupAdminProProof.refreshOurProof(groupPk);

    expect(infoEraseAdminProProof.called).to.equal(false);
    expect(infoSetAdminProProof.called).to.equal(false);
    expect(queueNewJobIfNeeded.called).to.equal(false);
  });

  it('erases our expired entry and pushes once the grace period is over', async () => {
    // The plan was paid through 4_000 and was served until 4_000 + 5_000, before now (10_000).
    setUp({
      stored: proConfig(5_000, 'old'),
      weAreAdmin: true,
      ours: null,
      accessExpiryMs: 4_000,
      gracePeriodMs: 5_000,
    });

    await GroupAdminProProof.refreshOurProof(groupPk);

    expect(infoEraseAdminProProof.calledOnceWith(groupPk, us)).to.equal(true);
    expect(infoSetAdminProProof.called).to.equal(false);
    expect(queueNewJobIfNeeded.calledOnceWith(groupPk)).to.equal(true);
  });

  it('replaces our expired entry with our renewed proof instead of erasing it', async () => {
    const renewed = proConfig(30_000, 'renewed');
    setUp({ stored: proConfig(5_000, 'old'), weAreAdmin: true, ours: renewed });

    await GroupAdminProProof.refreshOurProof(groupPk);

    expect(infoSetAdminProProof.calledOnceWith(groupPk, us, renewed)).to.equal(true);
    expect(infoEraseAdminProProof.called).to.equal(false);
    expect(queueNewJobIfNeeded.calledOnceWith(groupPk)).to.equal(true);
  });

  it('writes nothing once we are no longer an admin, with no usable proof', async () => {
    setUp({ stored: proConfig(5_000, 'old'), weAreAdmin: false, ours: null });

    await GroupAdminProProof.refreshOurProof(groupPk);

    expect(infoSetAdminProProof.called).to.equal(false);
    expect(infoEraseAdminProProof.called).to.equal(false);
    expect(queueNewJobIfNeeded.called).to.equal(false);
  });

  it('writes nothing once we are no longer an admin, with a renewed proof', async () => {
    setUp({ stored: proConfig(5_000, 'old'), weAreAdmin: false, ours: proConfig(30_000, 'new') });

    await GroupAdminProProof.refreshOurProof(groupPk);

    expect(infoSetAdminProProof.called).to.equal(false);
    expect(infoEraseAdminProProof.called).to.equal(false);
    expect(queueNewJobIfNeeded.called).to.equal(false);
  });
});
