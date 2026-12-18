import { ProPaymentProvider } from '../../../../../session/apis/pro_backend_api/types';

/**
 * Returns true when Manage Pro shows the Cancel row.
 *
 * Only a store subscription renews, so the synced auto-renewing flag is enough to tell whether there is
 * anything to cancel. A grant on its own never sets it. A grant made while a store subscription renews
 * does, and the row stays so that subscription can still be cancelled. While a refund is pending there
 * is nothing left to cancel.
 */
export function showsCancelRow({
  hasPro,
  autoRenewing,
  isProcessingRefund,
}: {
  hasPro: boolean;
  autoRenewing: boolean;
  isProcessingRefund: boolean;
}) {
  return hasPro && autoRenewing && !isProcessingRefund;
}

/**
 * Returns what a tap on the Cancel or Request Refund row shows: the row's page, or one of the two
 * status dialogs the Update row also uses.
 *
 * Each page names the store the plan was bought from, which only a status response tells us, whether
 * from this run or stored from an earlier one. Until one has landed, the tap shows the error dialog if
 * the last fetch failed and the loading dialog otherwise, rather than a page with blank store names.
 *
 * Cancel also needs the store that renews. When the latest payment is a grant made while a store
 * subscription renews, that store is not known: the status response names only the grant, and the
 * libsession wrapper this client uses does not expose the payment history request
 * (`get_payment_details`) that would name it. No fetch will change that, so the tap shows the error
 * dialog, whose Support button is a way forward, and never the loading one, which would not resolve.
 */
export function manageRowTapResult({
  row,
  provider,
  isError,
}: {
  row: 'cancel' | 'refund';
  provider: ProPaymentProvider;
  isError: boolean;
}): 'page' | 'loadingDialog' | 'errorDialog' {
  if (!provider) {
    return isError ? 'errorDialog' : 'loadingDialog';
  }
  if (
    row === 'cancel' &&
    provider !== ProPaymentProvider.AppStore &&
    provider !== ProPaymentProvider.GooglePlay
  ) {
    return 'errorDialog';
  }
  return 'page';
}
