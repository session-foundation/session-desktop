import { expect } from 'chai';

import { ProPaymentProvider } from '../../../../session/apis/pro_backend_api/types';
import {
  isStfGrant,
  nonOriginatingVariantForProvider,
} from '../../../../components/dialog/user-settings/pages/user-pro/stfGrant';
import type { ProNonOriginatingPageVariant } from '../../../../types/ReduxTypes';

const allVariants: Array<ProNonOriginatingPageVariant> = [
  'upgrade',
  'update',
  'cancel',
  'refund',
  'refundRequested',
  'renew',
];

describe('STF grant Pro pages', () => {
  it('treats only the stf provider as a grant', () => {
    expect(isStfGrant(ProPaymentProvider.Stf)).to.eq(true);
    expect(isStfGrant(ProPaymentProvider.AppStore)).to.eq(false);
    expect(isStfGrant(ProPaymentProvider.GooglePlay)).to.eq(false);
    expect(isStfGrant('')).to.eq(false);
  });

  it('shows the purchase page when a grant asks to update', () => {
    expect(nonOriginatingVariantForProvider('update', ProPaymentProvider.Stf)).to.eq('upgrade');
  });

  it('keeps every other page for a grant', () => {
    allVariants
      .filter(variant => variant !== 'update')
      .forEach(variant => {
        expect(nonOriginatingVariantForProvider(variant, ProPaymentProvider.Stf)).to.eq(variant);
      });
  });

  it('keeps every page for a store plan', () => {
    [ProPaymentProvider.AppStore, ProPaymentProvider.GooglePlay, ''].forEach(provider => {
      allVariants.forEach(variant => {
        expect(nonOriginatingVariantForProvider(variant, provider)).to.eq(variant);
      });
    });
  });
});
