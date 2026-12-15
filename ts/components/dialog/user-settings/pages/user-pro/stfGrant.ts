import { ProPaymentProvider } from '../../../../../session/apis/pro_backend_api/types';
import type { ProNonOriginatingPageVariant } from '../../../../../types/ReduxTypes';

/**
 * Returns true when the plan comes from a Session Technology Foundation grant rather than a store.
 *
 * A grant is a credit that never renews, so there is no subscription to update or cancel. libsession has
 * no website URLs for it and no string names it as a store, device or account, so the Pro pages leave out
 * every option that would point the user at the grant's "store".
 */
export function isStfGrant(provider: ProPaymentProvider) {
  return provider === ProPaymentProvider.Stf;
}

/**
 * Returns the Pro page to show when `requested` is asked for with a plan from `provider`.
 *
 * A grant has no subscription to update, so asking to update it shows the purchase page instead. Buying
 * while a grant is live loses nothing, because the backend keeps the grant's remaining time until the
 * purchased plan ends.
 */
export function nonOriginatingVariantForProvider(
  requested: ProNonOriginatingPageVariant,
  provider: ProPaymentProvider
): ProNonOriginatingPageVariant {
  return requested === 'update' && isStfGrant(provider) ? 'upgrade' : requested;
}
