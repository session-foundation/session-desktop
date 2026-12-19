import { getCrowdinLocale, isSessionLocaleSet } from '../../util/i18n/shared';

/**
 * The locale in use, to give as an input to a memoized selector that localizes strings.
 *
 * The language can be changed while the app is running, and nothing in the state says so: without
 * this input, such a selector keeps returning what it localized in the previous language until one of
 * its other inputs changes.
 */
export const getLocale = () => (isSessionLocaleSet() ? getCrowdinLocale() : undefined);
