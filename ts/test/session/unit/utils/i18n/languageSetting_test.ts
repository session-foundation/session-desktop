// eslint-disable-next-line import/no-extraneous-dependencies
import { expect } from 'chai';
import Sinon from 'sinon';
import { pickAppLocale } from '../../../../../node/locale';
import { setupI18n } from '../../../../../util/i18n/i18n';
import {
  getBrowserLocale,
  getCrowdinLocale,
  onCrowdinLocaleChange,
} from '../../../../../util/i18n/shared';
import { isRtlBody, syncBodyDirectionWithLocale } from '../../../../../util/i18n/rtlSupport';
import { tr } from '../../../../../localization';
import { TestUtils } from '../../../../test-utils';

describe('language setting', () => {
  afterEach(() => {
    setupI18n({ crowdinLocale: 'en' });
    document.getElementById('body')?.remove();
    Sinon.restore();
  });

  describe('pickAppLocale', () => {
    it('uses the language picked in the settings over what the system says', () => {
      expect(
        pickAppLocale({ savedLanguage: 'fr', envLanguage: 'de_DE', systemLocale: 'es' })
      ).to.equal('fr');
    });

    it('follows LANGUAGE when nothing was picked', () => {
      expect(
        pickAppLocale({ savedLanguage: undefined, envLanguage: 'de_DE', systemLocale: 'es' })
      ).to.equal('de_DE');
    });

    it('keeps the part of LANGUAGE holding the full locale', () => {
      expect(
        pickAppLocale({ savedLanguage: undefined, envLanguage: 'de_DE:en', systemLocale: 'es' })
      ).to.equal('de_DE');
    });

    it('follows the locale reported by the system when LANGUAGE is unset', () => {
      expect(
        pickAppLocale({ savedLanguage: undefined, envLanguage: undefined, systemLocale: 'es' })
      ).to.equal('es');
      expect(
        pickAppLocale({ savedLanguage: undefined, envLanguage: '', systemLocale: 'es' })
      ).to.equal('es');
    });

    it('falls back to english when there is nothing to follow', () => {
      expect(
        pickAppLocale({ savedLanguage: undefined, envLanguage: undefined, systemLocale: undefined })
      ).to.equal('en');
    });

    it('ignores a saved language that is not one we ship', () => {
      for (const savedLanguage of ['klingon', '', 42, null, { locale: 'fr' }]) {
        expect(
          pickAppLocale({ savedLanguage, envLanguage: undefined, systemLocale: 'es' }),
          `saved: ${JSON.stringify(savedLanguage)}`
        ).to.equal('es');
      }
    });

    it('accepts a saved locale with a region', () => {
      expect(
        pickAppLocale({ savedLanguage: 'pt-BR', envLanguage: 'fr_FR', systemLocale: 'fr' })
      ).to.equal('pt-BR');
    });
  });

  describe('switching the locale in use', () => {
    it('localizes with the new locale right away', () => {
      setupI18n({ crowdinLocale: 'en' });
      const inEnglish = tr('search');
      expect(inEnglish).to.equal('Search');

      setupI18n({ crowdinLocale: 'fr' });
      expect(getCrowdinLocale()).to.equal('fr');
      // what the translators wrote can change, that it is not the english string cannot
      expect(tr('search')).to.be.a('string').and.to.not.equal(inEnglish);

      setupI18n({ crowdinLocale: 'en' });
      expect(tr('search')).to.equal(inEnglish);
    });

    it('calls the listeners once the new locale is readable', () => {
      setupI18n({ crowdinLocale: 'en' });
      const inEnglish = tr('search');
      const seen: Array<{ locale: string; localized: string }> = [];
      const stopListening = onCrowdinLocaleChange(() => {
        seen.push({ locale: getCrowdinLocale(), localized: tr('search') });
      });

      setupI18n({ crowdinLocale: 'fr' });
      expect(seen).to.have.length(1);
      expect(seen[0]?.locale).to.equal('fr');
      expect(seen[0]?.localized).to.not.equal(inEnglish);

      stopListening();
      setupI18n({ crowdinLocale: 'de' });
      expect(seen).to.have.length(1);
    });

    it('does not call the listeners when the locale is set to what it already is', () => {
      setupI18n({ crowdinLocale: 'fr' });
      const listener = Sinon.spy();
      const stopListening = onCrowdinLocaleChange(listener);

      setupI18n({ crowdinLocale: 'fr' });
      expect(listener.callCount).to.equal(0);
      stopListening();
    });

    it('derives the browser locale from the new locale', () => {
      TestUtils.stubWindowLog();
      Sinon.stub(process, 'env').value({ ...process.env, LANGUAGE: '' });

      setupI18n({ crowdinLocale: 'en' });
      expect(getBrowserLocale()).to.equal('en');

      setupI18n({ crowdinLocale: 'fr' });
      expect(getBrowserLocale()).to.equal('fr');
    });

    it('keeps the region given by LANGUAGE only while it is the language in use', () => {
      Sinon.stub(process, 'env').value({ ...process.env, LANGUAGE: 'en_AU' });

      setupI18n({ crowdinLocale: 'fr' });
      expect(getBrowserLocale()).to.equal('fr');

      setupI18n({ crowdinLocale: 'en' });
      expect(getBrowserLocale()).to.equal('en-AU');
    });
  });

  describe('syncBodyDirectionWithLocale', () => {
    beforeEach(() => {
      const body = document.createElement('div');
      body.id = 'body';
      document.body.appendChild(body);
    });

    it('mirrors the body for a right-to-left locale and puts it back for the others', () => {
      syncBodyDirectionWithLocale('ar');
      expect(document.getElementById('body')?.classList.contains('rtl')).to.equal(true);

      syncBodyDirectionWithLocale('fr');
      expect(document.getElementById('body')?.classList.contains('rtl')).to.equal(false);
    });

    it('uses the locale in use when none is given', () => {
      setupI18n({ crowdinLocale: 'he' });
      syncBodyDirectionWithLocale();
      expect(document.getElementById('body')?.classList.contains('rtl')).to.equal(true);

      setupI18n({ crowdinLocale: 'en' });
      syncBodyDirectionWithLocale();
      expect(document.getElementById('body')?.classList.contains('rtl')).to.equal(false);
      expect(isRtlBody()).to.equal(false);
    });
  });
});
