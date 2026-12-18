import Sinon from 'sinon';
import { expect } from 'chai';

import { ToastUtils } from '../../../../session/utils';
import * as ProBackendData from '../../../../state/ducks/proBackendData';
import {
  explainProFeatureRefusal,
  messageTooLongResponse,
  pinToggleResponse,
  proFeatureRefusal,
  refusesAvatarUpload,
} from '../../../../components/dialog/cta/proFeatureGates';

describe('Pro feature gates', () => {
  describe('explaining a refusal', () => {
    let pushCheckingProStatus: Sinon.SinonStub;
    let requestProProofNow: Sinon.SinonStub;
    let showUpsell: Sinon.SinonStub;

    beforeEach(() => {
      pushCheckingProStatus = Sinon.stub(ToastUtils, 'pushCheckingProStatus');
      requestProProofNow = Sinon.stub(ProBackendData, 'requestProProofNow').returns(true);
      showUpsell = Sinon.stub();
    });

    afterEach(() => {
      Sinon.restore();
    });

    it('tells a user whose plan reads active that the check is running, and asks for a proof', () => {
      expect(proFeatureRefusal(true)).to.eq('checkingProStatus');

      explainProFeatureRefusal({ planReadsActive: true, showUpsell });

      expect(pushCheckingProStatus.callCount).to.eq(1);
      expect(requestProProofNow.callCount).to.eq(1);
      expect(showUpsell.callCount).to.eq(0);
    });

    it('offers Pro to a user whose plan does not read active', () => {
      expect(proFeatureRefusal(false)).to.eq('upsell');

      explainProFeatureRefusal({ planReadsActive: false, showUpsell });

      expect(showUpsell.callCount).to.eq(1);
      expect(pushCheckingProStatus.callCount).to.eq(0);
      expect(requestProProofNow.callCount).to.eq(0);
    });
  });

  describe('a message over the limit', () => {
    it('tells a user whose plan reads active but who holds no usable proof that the check is running', () => {
      expect(
        messageTooLongResponse({ proAvailable: true, hasProAccess: false, planReadsActive: true })
      ).to.eq('checkingProStatus');
    });

    it('offers Pro to a user whose plan does not read active, with or without a proof', () => {
      expect(
        messageTooLongResponse({ proAvailable: true, hasProAccess: false, planReadsActive: false })
      ).to.eq('upsell');
      expect(
        messageTooLongResponse({ proAvailable: true, hasProAccess: true, planReadsActive: false })
      ).to.eq('upsell');
    });

    it('asks to shorten a message over the Pro limit, or any long message while Pro is off', () => {
      expect(
        messageTooLongResponse({ proAvailable: true, hasProAccess: true, planReadsActive: true })
      ).to.eq('tooLongDialog');
      expect(
        messageTooLongResponse({ proAvailable: false, hasProAccess: false, planReadsActive: true })
      ).to.eq('tooLongDialog');
      expect(
        messageTooLongResponse({ proAvailable: false, hasProAccess: false, planReadsActive: false })
      ).to.eq('tooLongDialog');
    });
  });

  describe('pinning a conversation', () => {
    const atTheLimit = {
      isPinned: false,
      proAvailable: true,
      hasProAccess: false,
      planReadsActive: true,
      pinnedConversationsCount: 5,
    };

    it('tells a user whose plan reads active but who holds no usable proof that the check is running', () => {
      expect(pinToggleResponse(atTheLimit)).to.eq('checkingProStatus');
      expect(pinToggleResponse({ ...atTheLimit, pinnedConversationsCount: 7 })).to.eq(
        'checkingProStatus'
      );
    });

    it('offers Pro to a user whose plan does not read active', () => {
      expect(pinToggleResponse({ ...atTheLimit, planReadsActive: false })).to.eq('upsell');
    });

    it('pins with a usable proof, below the limit, or while Pro is off, and always unpins', () => {
      expect(pinToggleResponse({ ...atTheLimit, hasProAccess: true })).to.eq('toggle');
      expect(pinToggleResponse({ ...atTheLimit, pinnedConversationsCount: 4 })).to.eq('toggle');
      expect(pinToggleResponse({ ...atTheLimit, proAvailable: false })).to.eq('toggle');
      expect(pinToggleResponse({ ...atTheLimit, isPinned: true, planReadsActive: false })).to.eq(
        'toggle'
      );
    });
  });

  describe('uploading an animated avatar', () => {
    const noProofPlanActive = {
      proAvailable: true,
      isAnimated: true,
      isCommunity: false,
      hasProAccess: false,
      planReadsActive: true,
    };

    it('allows it when the plan reads active but no usable proof is held', () => {
      expect(refusesAvatarUpload(noProofPlanActive)).to.eq(false);
    });

    it('allows it with a usable proof whatever the plan reads', () => {
      expect(
        refusesAvatarUpload({ ...noProofPlanActive, hasProAccess: true, planReadsActive: false })
      ).to.eq(false);
    });

    it('refuses it with neither a usable proof nor an active plan', () => {
      expect(refusesAvatarUpload({ ...noProofPlanActive, planReadsActive: false })).to.eq(true);
    });

    it('allows a still picture, a community picture, or anything while Pro is off', () => {
      const neither = { ...noProofPlanActive, planReadsActive: false };
      expect(refusesAvatarUpload({ ...neither, isAnimated: false })).to.eq(false);
      expect(refusesAvatarUpload({ ...neither, isCommunity: true })).to.eq(false);
      expect(refusesAvatarUpload({ ...neither, proAvailable: false })).to.eq(false);
    });
  });
});
