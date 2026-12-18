import { expect } from 'chai';

import { ProPaymentProvider } from '../../../../session/apis/pro_backend_api/types';
import {
  manageRowTapResult,
  showsCancelRow,
} from '../../../../components/dialog/user-settings/pages/user-pro/manageProRows';

describe('Manage Pro rows', () => {
  describe('Cancel visibility', () => {
    it('shows while Pro is active, the synced flag says it renews and no refund is pending', () => {
      expect(showsCancelRow({ hasPro: true, autoRenewing: true, isProcessingRefund: false })).to.eq(
        true
      );
    });

    it('is hidden when the plan does not renew, a refund is pending or Pro is not active', () => {
      expect(
        showsCancelRow({ hasPro: true, autoRenewing: false, isProcessingRefund: false })
      ).to.eq(false);
      expect(showsCancelRow({ hasPro: true, autoRenewing: true, isProcessingRefund: true })).to.eq(
        false
      );
      expect(
        showsCancelRow({ hasPro: false, autoRenewing: true, isProcessingRefund: false })
      ).to.eq(false);
    });
  });

  describe('tap result', () => {
    it('opens the page for a store payment', () => {
      [ProPaymentProvider.AppStore, ProPaymentProvider.GooglePlay].forEach(provider => {
        expect(manageRowTapResult({ row: 'cancel', provider, isError: false })).to.eq('page');
        expect(manageRowTapResult({ row: 'refund', provider, isError: true })).to.eq('page');
      });
    });

    it('shows the error dialog, never the loading one, for Cancel beside a grant', () => {
      expect(
        manageRowTapResult({ row: 'cancel', provider: ProPaymentProvider.Stf, isError: false })
      ).to.eq('errorDialog');
      expect(
        manageRowTapResult({ row: 'cancel', provider: ProPaymentProvider.Stf, isError: true })
      ).to.eq('errorDialog');
    });

    it('opens the Session Support refund page for a grant', () => {
      expect(
        manageRowTapResult({ row: 'refund', provider: ProPaymentProvider.Stf, isError: false })
      ).to.eq('page');
    });

    it('waits on the status fetch while no payment is known', () => {
      (['cancel', 'refund'] as const).forEach(row => {
        expect(manageRowTapResult({ row, provider: '', isError: false })).to.eq('loadingDialog');
        expect(manageRowTapResult({ row, provider: '', isError: true })).to.eq('errorDialog');
      });
    });
  });
});
