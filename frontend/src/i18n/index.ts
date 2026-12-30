export {
  DEFAULT_LOCALE,
  DEFAULT_LOCALE_PREFERENCE,
  LOCALE_PREFERENCES,
  LOCALE_STORAGE_KEY,
  LocaleStore,
  SUPPORTED_LOCALES,
  currentLocale,
  installLocale,
  isLocalePreference,
  isSupportedLocale,
  localeStore,
  matchSupportedLocale,
  parseLocalePreference,
  resolveSystemLocale,
  setLocaleStoreForTests,
  type LocalePreference,
  type LocaleState,
  type LocaleStoreOptions,
  type SupportedLocale,
} from './locale-store';

export {
  clearMissingKeyWarningsForTests,
  getLocaleCatalog,
  hasTranslationKey,
  interpolate,
  t,
  translate,
  translateWithCatalogs,
} from './messages';

export {
  compareStrings,
  createCollator,
  formatDateTime,
  formatList,
  formatNumber,
  formatPlural,
  formatTime,
  selectPlural,
  type PluralForms,
} from './format';

export { useI18n, type I18nHookValue } from './react';

export {
  MESSAGE_TEMPLATES,
  type ErrorMessageCode,
  type ExtractPlaceholderNames,
  type FlatMessageSchema,
  type MessageCatalogSchema,
  type MessageDomain,
  type TranslateArgs,
  type TranslationKey,
  type TranslationParams,
} from './schema';
