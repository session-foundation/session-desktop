// RTL Support

import { isRtlLocale, type CrowdinLocale } from '../../localization';
import { getCrowdinLocale } from './shared';

export type HTMLDirection = 'ltr' | 'rtl';

export function isRtlBody(): boolean {
  const body = document.getElementsByTagName('body').item(0);

  return body?.classList.contains('rtl') || false;
}

/**
 * Makes the body mirrored or not, depending on the locale (the one in use by default).
 * Both ways, as the locale can change while the app is running.
 */
export function syncBodyDirectionWithLocale(locale: CrowdinLocale = getCrowdinLocale()) {
  document.getElementById('body')?.classList.toggle('rtl', isRtlLocale(locale));
}

export const useHTMLDirection = (): HTMLDirection => (isRtlBody() ? 'rtl' : 'ltr');

export function useIsRtl() {
  return isRtlBody();
}
