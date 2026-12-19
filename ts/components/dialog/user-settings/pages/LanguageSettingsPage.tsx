import { useEffect, useRef, useState } from 'react';

import { type UserSettingsModalState } from '../../../../state/ducks/modalDialog';
import {
  PanelButton,
  PanelButtonGroup,
  PanelButtonText,
  PanelButtonTextWithSubText,
} from '../../../buttons/panel/PanelButton';
import { StyledPanelButtonSeparator } from '../../../buttons/panel/StyledPanelButtonGroupSeparator';
import { ModalBasicHeader } from '../../../SessionWrapperModal';
import { ModalBackButton } from '../../shared/ModalBackButton';
import {
  useUserSettingsBackAction,
  useUserSettingsCloseAction,
  useUserSettingsTitle,
} from './userSettingsHooks';
import { UserSettingsModalContainer } from '../components/UserSettingsModalContainer';
import { SessionRadio } from '../../../basic/SessionRadio';
import { SpacerSM } from '../../../basic/Text';
import { SimpleSessionInput } from '../../../inputs/SessionInput';
import { NoResultsForSearch } from '../../../search/NoResults';
import { languageOptions, tr, type CrowdinLocale } from '../../../../localization';
import { getLanguageSetting, setLanguageSetting } from '../../../../util/i18n/languageSetting';

/**
 * Lowercased and without accents, so that "francais" finds "Français".
 */
function normalizeForSearch(str: string) {
  return str
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .trim();
}

const searchableLanguages = languageOptions.map(option => ({
  ...option,
  // the name in English is not drawn, but lets a language be found from an interface one cannot read
  searchable: [option.name, option.english ?? '', option.locale].map(normalizeForSearch),
}));

const radioStyle = { padding: '0 0 0 var(--margins-lg)' };

export function LanguageSettingsPage(modalState: UserSettingsModalState) {
  const backAction = useUserSettingsBackAction(modalState);
  const closeAction = useUserSettingsCloseAction(modalState);
  const title = useUserSettingsTitle(modalState);

  const [searchTerm, setSearchTerm] = useState('');
  // null is "follow the system", and is its own choice even when it lands on a language of the list
  const [selected, setSelected] = useState<CrowdinLocale | null>(getLanguageSetting);
  const selectedRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    // the list is long, so it opens on the language in use rather than on its first letter
    selectedRef.current?.scrollIntoView({ block: 'center' });
  }, []);

  function selectLanguage(language: CrowdinLocale | null) {
    setSelected(language);
    // when the locale in use changes, the whole UI is drawn again, this page included
    void setLanguageSetting(language);
  }

  const normalizedSearchTerm = normalizeForSearch(searchTerm);
  const isSearch = normalizedSearchTerm.length > 0;
  const matchingLanguages = isSearch
    ? searchableLanguages.filter(option =>
        option.searchable.some(candidate => candidate.includes(normalizedSearchTerm))
      )
    : searchableLanguages;

  return (
    <UserSettingsModalContainer
      headerChildren={
        <ModalBasicHeader
          title={title}
          bigHeader={true}
          showExitIcon={true}
          extraLeftButton={backAction ? <ModalBackButton onClick={backAction} /> : undefined}
        />
      }
      onClose={closeAction || undefined}
    >
      <SimpleSessionInput
        placeholder={tr('search')}
        value={searchTerm}
        onValueChanged={setSearchTerm}
        onEnterPressed={() => {}}
        providedError={undefined}
        autoFocus={true}
        allowEscapeKeyPassthrough={true}
        inputDataTestId="language-search-input"
        errorDataTestId="error-message"
      />
      <SpacerSM />
      {isSearch && !matchingLanguages.length ? (
        <NoResultsForSearch searchTerm={searchTerm} />
      ) : (
        <PanelButtonGroup>
          {isSearch ? null : (
            <>
              <PanelButton
                dataTestId="system-language-settings-menu-item"
                onClick={() => selectLanguage(null)}
              >
                <PanelButtonTextWithSubText
                  text={{ token: 'theDefault' }}
                  subText={{ token: 'followSystemSettings' }}
                  textDataTestId="invalid-data-testid"
                  subTextDataTestId="invalid-data-testid"
                />
                <SessionRadio
                  active={selected === null}
                  value="system"
                  inputName="language-switcher"
                  style={radioStyle}
                />
              </PanelButton>
              <StyledPanelButtonSeparator />
            </>
          )}
          {matchingLanguages.map(({ locale, name }) => (
            <div key={locale} ref={locale === selected ? selectedRef : undefined}>
              <PanelButton
                dataTestId={`${locale}-language-settings-menu-item`}
                onClick={() => selectLanguage(locale)}
              >
                <PanelButtonText label={name} textDataTestId="invalid-data-testid" />
                <SessionRadio
                  active={selected === locale}
                  value={locale}
                  inputName="language-switcher"
                  style={radioStyle}
                />
              </PanelButton>
              <StyledPanelButtonSeparator />
            </div>
          ))}
        </PanelButtonGroup>
      )}
    </UserSettingsModalContainer>
  );
}
