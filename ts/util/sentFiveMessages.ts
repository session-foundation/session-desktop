import { Data } from '../data/data';
import { SettingsKey } from '../data/settings-key';
import { Storage } from './storage';

/** Messages a new account sends, outside communities, before the Secure your account banner shows. */
export const SENT_MESSAGES_BEFORE_SECURE_ACCOUNT_PROMPT = 5;

let pending: Promise<void> | null = null;

async function check() {
  const count = await Data.getOutgoingMessageCountOutsideCommunities(
    SENT_MESSAGES_BEFORE_SECURE_ACCOUNT_PROMPT
  );
  if (count >= SENT_MESSAGES_BEFORE_SECURE_ACCOUNT_PROMPT) {
    // A tracked setting, so the banner hears about it through redux.
    await window.setSettingValue(SettingsKey.sentFiveMessages, true);
  }
}

/**
 * Counts what we have sent until there are 5 messages, then records it for good and stops
 * counting. Called on start up, which also covers accounts that sent theirs before updating, and
 * after each message we send outside a community.
 */
export async function refreshSentFiveMessages() {
  if (Storage.getBoolOr(SettingsKey.sentFiveMessages, false)) {
    return;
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
