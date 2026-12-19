import { useSyncExternalStore } from 'react';
import type { CrowdinLocale } from '../../localization';
import { refreshEmojiPanelI18n } from '../emoji';
import { setupI18n } from './i18n';
import { syncBodyDirectionWithLocale } from './rtlSupport';
import { getCrowdinLocale, onCrowdinLocaleChange } from './shared';

/**
 * The language picked in the settings, or null when the app follows the system.
 */
export function getLanguageSetting(): CrowdinLocale | null {
  return window.getLanguageSetting();
}

/**
 * Saves the language picked in the settings (null to follow the system again) and switches to it
 * right away: the main process first, as it knows which locale that ends up being, then this window.
 */
export async function setLanguageSetting(language: CrowdinLocale | null) {
  const { crowdinLocale } = window.setLanguageSetting(language);
  if (crowdinLocale === getCrowdinLocale()) {
    return;
  }
  // the direction is read while rendering, so it is set before the new locale makes everything redraw
  syncBodyDirectionWithLocale(crowdinLocale);
  setupI18n({ crowdinLocale });
  await refreshEmojiPanelI18n();
}

/**
 * The locale in use, as something to render from: a component that keys a subtree with it gets that
 * subtree drawn from scratch, i.e. with every string localized again, when the locale changes.
 */
export function useCrowdinLocale(): CrowdinLocale {
  return useSyncExternalStore(onCrowdinLocaleChange, getCrowdinLocale);
}
