import { Data } from '../data/data';
import { SettingsKey } from '../data/settings-key';
import { Storage } from './storage';

/** Messages a new account sends, outside communities, before the Secure your account banner shows. */
export const SENT_MESSAGES_BEFORE_SECURE_ACCOUNT_PROMPT = 5;

let pending: Promise<void> | null = null;

function sentCount() {
  return Number(Storage.get(SettingsKey.sentMessagesCounted)) || 0;
}

async function check() {
  const count =
    sentCount() >= SENT_MESSAGES_BEFORE_SECURE_ACCOUNT_PROMPT
      ? sentCount()
      : await Data.getOutgoingMessageCountOutsideCommunities(
          SENT_MESSAGES_BEFORE_SECURE_ACCOUNT_PROMPT
        );
  if (count >= SENT_MESSAGES_BEFORE_SECURE_ACCOUNT_PROMPT) {
    // A tracked setting, so the banner hears about it through redux.
    await window.setSettingValue(SettingsKey.sentFiveMessages, true);
  }
}

/**
 * Waits for 5 sent messages, then records it for good and stops counting. Two counts, either of
 * which reaching 5 is enough, never added together:
 * - the messages in the database, at start up and after each send: this covers accounts that sent
 *   theirs before updating;
 * - a stored count of messages as they are sent, after this update: a message that disappears or
 *   is deleted still counts, so someone using disappearing messages gets there too.
 *
 * Called on start up, and after each message we send outside a community, with `justSent` when it
 * has a body or an attachment.
 */
export async function refreshSentFiveMessages({ justSent = false }: { justSent?: boolean } = {}) {
  if (Storage.getBoolOr(SettingsKey.sentFiveMessages, false)) {
    return;
  }
  if (justSent) {
    // `put` updates the cached value before it awaits, so two sends at once both count.
    await Storage.put(SettingsKey.sentMessagesCounted, sentCount() + 1);
  }
  // A check already running may have read the stored count before this send: wait for it, then
  // check again, so the send that reaches 5 is always seen.
  const waitedFor = pending;
  if (waitedFor) {
    await waitedFor;
    if (Storage.getBoolOr(SettingsKey.sentFiveMessages, false)) {
      return;
    }
  }
  if (!pending) {
    pending = check()
      .catch(e => window.log.warn('refreshSentFiveMessages failed:', e.message))
      .finally(() => {
        pending = null;
      });
  }
  await pending;
}
