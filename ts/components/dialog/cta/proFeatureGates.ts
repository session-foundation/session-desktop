import { ToastUtils } from '../../../session/utils';
import { requestProProofNow } from '../../../state/ducks/proBackendData';

/**
 * The ways a Pro feature refused for lack of a usable proof is explained. `checkingProStatus` is a toast
 * saying our Pro status is still being checked, and `upsell` is the feature's offer to buy Pro.
 */
export type ProFeatureRefusal = 'checkingProStatus' | 'upsell';

/**
 * Returns how to explain a Pro feature that was refused because we hold no usable proof.
 *
 * A user whose plan reads active is already paying for the feature, so offering them Pro would sell them
 * what they have, and refusing without a word looks like a bug. The plan reads active without a usable
 * proof while a proof is still being generated or renewed, most often in the moments after a purchase,
 * so that user is told the check is still running.
 */
export function proFeatureRefusal(planReadsActive: boolean): ProFeatureRefusal {
  return planReadsActive ? 'checkingProStatus' : 'upsell';
}

/**
 * Explains a Pro feature that was refused because we hold no usable proof, in the way
 * {@link proFeatureRefusal} chooses.
 *
 * The toast says the user can continue once the check is complete, so it also requests a proof at once
 * instead of waiting for the renewal loop, which does not ask for one in every such state. The caller
 * must leave what the user was doing in place, such as a draft, so they can try again when the proof
 * arrives.
 */
export function explainProFeatureRefusal({
  planReadsActive,
  showUpsell,
}: {
  planReadsActive: boolean;
  showUpsell: () => void;
}) {
  if (proFeatureRefusal(planReadsActive) === 'upsell') {
    showUpsell();
    return;
  }
  ToastUtils.pushCheckingProStatus();
  requestProProofNow();
}
