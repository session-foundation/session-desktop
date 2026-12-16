import { ToastUtils } from '../../../session/utils';
import { CONVERSATION } from '../../../session/constants';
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

/**
 * Returns how to respond to a message that is longer than we may send.
 *
 * The answer is `tooLongDialog`, which asks the user to shorten the message, when Pro is off or when a
 * user with an active plan and a usable proof is over the Pro limit. Otherwise {@link proFeatureRefusal}
 * chooses, so a user whose plan does not read active is offered Pro.
 */
export function messageTooLongResponse({
  proAvailable,
  hasProAccess,
  planReadsActive,
}: {
  proAvailable: boolean;
  hasProAccess: boolean;
  planReadsActive: boolean;
}): 'tooLongDialog' | ProFeatureRefusal {
  if (!proAvailable || (hasProAccess && planReadsActive)) {
    return 'tooLongDialog';
  }
  return proFeatureRefusal(planReadsActive);
}

/**
 * Returns how to respond to a request to pin or unpin a conversation. Unpinning is always allowed, and
 * pinning past the standard limit needs a usable proof.
 */
export function pinToggleResponse({
  isPinned,
  proAvailable,
  hasProAccess,
  planReadsActive,
  pinnedConversationsCount,
}: {
  isPinned: boolean;
  proAvailable: boolean;
  hasProAccess: boolean;
  planReadsActive: boolean;
  pinnedConversationsCount: number;
}): 'toggle' | ProFeatureRefusal {
  if (
    isPinned ||
    !proAvailable ||
    hasProAccess ||
    pinnedConversationsCount < CONVERSATION.MAX_PINNED_CONVERSATIONS_STANDARD
  ) {
    return 'toggle';
  }
  return proFeatureRefusal(planReadsActive);
}

/**
 * Returns whether an avatar upload is refused, in which case the caller offers Pro.
 *
 * An animated picture needs a usable proof or a plan that reads active. Nothing in the upload or in the
 * synced animated-avatar flag needs the proof, so a user whose plan reads active is not made to wait for
 * one, and the refusal only ever reaches a user without an active plan.
 */
export function refusesAvatarUpload({
  proAvailable,
  isAnimated,
  isCommunity,
  hasProAccess,
  planReadsActive,
}: {
  proAvailable: boolean;
  isAnimated: boolean;
  isCommunity: boolean;
  hasProAccess: boolean;
  planReadsActive: boolean;
}): boolean {
  return proAvailable && isAnimated && !isCommunity && !hasProAccess && !planReadsActive;
}
