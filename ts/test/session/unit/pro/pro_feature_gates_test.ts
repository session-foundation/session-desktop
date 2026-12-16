import Sinon from 'sinon';
import { expect } from 'chai';

import { ToastUtils } from '../../../../session/utils';
import * as ProBackendData from '../../../../state/ducks/proBackendData';
import {
  explainProFeatureRefusal,
  proFeatureRefusal,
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
});
