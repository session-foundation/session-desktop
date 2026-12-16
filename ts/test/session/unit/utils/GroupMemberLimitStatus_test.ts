import { expect } from 'chai';
import type { GroupPubkeyType } from 'libsession_util_nodejs';
import Sinon from 'sinon';

import ProBackendAPI from '../../../../session/apis/pro_backend_api/ProBackendAPI';
import { GroupMemberLimitStatusFetcher } from '../../../../session/group/groupMemberLimitStatus';
import { ProRevocationCache } from '../../../../session/revocation_list/pro_revocation_list';
import LIBSESSION_CONSTANTS from '../../../../session/utils/libsession/libsession_constants';
import { MetaGroupWrapperActions } from '../../../../webworker/workers/browser/libsession_worker_interface';
import { TestUtils } from '../../../test-utils';

const groupPk = `03${'1'.repeat(64)}` as GroupPubkeyType;
// A key such as a dev Pro backend's: libsession's default would read its proofs as invalid.
const devBackendPubkeyHex = 'd'.repeat(64);

describe('GroupMemberLimitStatusFetcher', () => {
  let memberLimit: Sinon.SinonStub;
  let memberLimitCanAdd: Sinon.SinonStub;

  beforeEach(() => {
    TestUtils.stubWindowLog();
    TestUtils.stubWindow('sessionBooleanFeatureFlags', { proAvailable: true } as any);
    Sinon.stub(ProBackendAPI, 'getServer').returns({
      server: { edPkHex: devBackendPubkeyHex },
    } as any);
    Sinon.stub(ProRevocationCache, 'loadFromDbIfNeeded').resolves();
    Sinon.stub(ProRevocationCache, 'getListItems').resolves([]);
    memberLimit = Sinon.stub(MetaGroupWrapperActions, 'memberLimit').resolves({
      count: 10,
      limit: 300,
      room: 290,
      pro: true,
      proUntilMs: 5_000,
    });
    memberLimitCanAdd = Sinon.stub(MetaGroupWrapperActions, 'memberLimitCanAdd').resolves(true);
  });

  afterEach(() => {
    Sinon.restore();
  });

  it('passes libsession the Pro backend key the client verifies proofs with', async () => {
    expect(devBackendPubkeyHex).to.not.equal(
      LIBSESSION_CONSTANTS.LIBSESSION_PRO_BACKEND_PUBKEY_HEX
    );

    await GroupMemberLimitStatusFetcher.getStatus(groupPk);
    expect(memberLimit.calledOnce).to.equal(true);
    expect(memberLimit.firstCall.args[0]).to.equal(groupPk);
    expect(memberLimit.firstCall.args[1].proBackendPubkeyHex).to.equal(devBackendPubkeyHex);

    expect(await GroupMemberLimitStatusFetcher.canAdd(groupPk, 3)).to.equal(true);
    expect(memberLimitCanAdd.calledOnce).to.equal(true);
    expect(memberLimitCanAdd.firstCall.args[1].proBackendPubkeyHex).to.equal(devBackendPubkeyHex);
    expect(memberLimitCanAdd.firstCall.args[1].addCount).to.equal(3);
  });
});
