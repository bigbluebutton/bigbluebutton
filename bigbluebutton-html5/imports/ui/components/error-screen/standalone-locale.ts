/**
 * Locale lookup for the error screen when it renders outside an IntlProvider. IntlLoader needs the
 * client settings SettingsLoader fetches, so the failure users hit most - an expired link, where
 * that fetch is what fails - has no intl at all. The locale files are static and public, so fetch
 * them straight from there.
 *
 * Deliberately simpler than intlLoader: no retries, no locale index, no user override. It does
 * mirror one thing - English underneath the requested language - because translations lag the
 * catalog and a missing key must not leave the screen with nothing to say.
 */

export type LocaleMessages = Record<string, string>;

const BASE_LOCALE = 'en';

/** Locale files are `xx.json` or `xx_YY.json`; most specific first. */
export const localeCandidates = (language: string): string[] => {
  const [lang, region] = language.replace(/-/g, '_').split('_');

  if (!lang || lang.toLowerCase() === BASE_LOCALE) return [];

  return region ? [`${lang}_${region.toUpperCase()}`, lang] : [lang];
};

const fetchLocale = async (locale: string, signal?: AbortSignal): Promise<LocaleMessages | null> => {
  try {
    // The build version: html5ClientBuild comes with the settings this screen has none of
    const response = await fetch(`locales/${locale}.json?v=${import.meta.env.VITE_CLIENT_BUILD}`, { signal });

    return response.ok ? await response.json() : null;
  } catch {
    // Missing, malformed, aborted, offline - all mean "no messages", which the caller handles.
    return null;
  }
};

interface LoadedLocale {
  locale: string;
  messages: LocaleMessages;
}

const fetchFirstAvailable = async (
  locales: string[],
  signal?: AbortSignal,
): Promise<LoadedLocale | null> => {
  // eslint-disable-next-line no-restricted-syntax
  for (const locale of locales) {
    if (signal?.aborted) break;

    // Sequential on purpose: the fallback is only worth requesting if the specific file is missing.
    // eslint-disable-next-line no-await-in-loop
    const messages = await fetchLocale(locale, signal);

    if (messages) return { locale, messages };
  }

  return null;
};

/**
 * `locale` is the language the messages are in, for the page's `lang`: the localized file that
 * loaded, or English when only the base (or nothing, leaving the hardcoded English line) loaded.
 */
const fetchStandaloneLocale = async (signal?: AbortSignal): Promise<LoadedLocale> => {
  const language = (navigator.languages && navigator.languages[0]) || navigator.language || 'en';
  const [base, localized] = await Promise.all([
    fetchLocale(BASE_LOCALE, signal),
    fetchFirstAvailable(localeCandidates(language), signal),
  ]);

  return {
    locale: localized?.locale ?? BASE_LOCALE,
    messages: { ...base, ...localized?.messages },
  };
};

export default fetchStandaloneLocale;
