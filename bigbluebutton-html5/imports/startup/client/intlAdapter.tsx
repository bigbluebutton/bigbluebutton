import React, { useContext, useEffect } from 'react';
import { useIntl } from 'react-intl';
import * as PluginSdk from 'bigbluebutton-html-plugin-sdk';
import { getSettingsSingletonInstance } from '/imports/ui/services/settings';
import Session from '/imports/ui/services/storage/in-memory';
import { formatLocaleCode } from '/imports/utils/string-utils';
import useCurrentLocale from '/imports/ui/core/local-states/useCurrentLocale';
import { LoadingContext } from '/imports/ui/components/common/loading-screen/loading-screen-HOC/component';
import { UI_DATA_LISTENER_SUBSCRIBED } from 'bigbluebutton-html-plugin-sdk/dist/cjs/ui-data/hooks/consts';
import intlHolder from '/imports/ui/core/singletons/intlHolder';
import useUserChangedLocalSettings from '/imports/ui/services/settings/hooks/useUserChangedLocalSettings';
import { localUserSettings } from '/imports/ui/core/local-states/useUserSettings';
import { layoutDispatch } from '/imports/ui/components/layout/context';
import { ACTIONS } from '/imports/ui/components/layout/enums';
import { warnIgnored } from '/imports/ui/services/users-settings';
import { applyDocumentLanguage, isRtlLocale } from '/imports/utils/document-language';

const LARGE_FONT_LANGUAGES = ['te', 'km'];

export const applyLocaleToDocument = (locale: string) => {
  const isRTL = RTL_LANGUAGES.includes(locale.substring(0, 2));
  const { formattedLocale } = formatLocaleCode(locale);
  document.documentElement.setAttribute('dir', isRTL ? 'rtl' : 'ltr');
  document.documentElement.lang = formattedLocale;
  return isRTL;
};

/**
 * The locale to restore over the current one, if any: the one forced by the join
 * (userdata) or the one the user saved in a previous session.
 */
export const getRestoredLocale = (currentLocale: string): string | null => {
  const { bbb_override_default_locale } = localUserSettings();
  if (typeof bbb_override_default_locale === 'string') return bbb_override_default_locale;

  // @ts-ignore - JS code
  const { locale } = getSettingsSingletonInstance().application;
  if (typeof locale === 'string' && locale !== currentLocale) {
    const { overrideLocale } = window.meetingClientSettings.public.app.defaultSettings.application;
    return overrideLocale || locale;
  }

  return null;
};

interface IntlAdapterProps {
  children: React.ReactNode;
}

const IntlAdapter: React.FC<IntlAdapterProps> = ({
  children,
}) => {
  const Settings = getSettingsSingletonInstance();
  const [currentLocale, setCurrentLocale] = useCurrentLocale();
  const intl = useIntl();
  const loadingContextInfo = useContext(LoadingContext);
  const setLocalSettings = useUserChangedLocalSettings();
  const layoutContextDispatch = layoutDispatch();

  const DEFAULT_LANGUAGE = window.meetingClientSettings.public.app.defaultSettings.application.fallbackLocale;

  useEffect(() => {
    intlHolder.setIntl(intl);
  }, [intl]);

  const sendUiDataToPlugins = () => {
    window.dispatchEvent(new CustomEvent(PluginSdk.IntlLocaleUiDataNames.CURRENT_LOCALE, {
      detail: {
        locale: currentLocale,
        fallbackLocale: DEFAULT_LANGUAGE,
      },
    }));
  };
  const setUp = () => {
    if (currentLocale) {
      const { language } = formatLocaleCode(currentLocale);
      // @ts-ignore - JS code
      Settings.application.locale = currentLocale;
      const isRTL = applyLocaleToDocument(currentLocale);
      // @ts-ignore - JS code
      Settings.application.isRTL = isRTL;
      layoutContextDispatch({
        type: ACTIONS.SET_IS_RTL,
        value: isRTL,
      });
      Session.setItem('isLargeFont', LARGE_FONT_LANGUAGES.includes(currentLocale.substring(0, 2)));
      document.body.classList.add(`lang-${language}`);
      Settings.save(setLocalSettings);
    }
  };
  const runOnMountAndUnmount = () => {
    window.addEventListener(
      `${UI_DATA_LISTENER_SUBSCRIBED}-${PluginSdk.IntlLocaleUiDataNames.CURRENT_LOCALE}`,
      sendUiDataToPlugins,
    );
    const { bbb_override_default_locale } = localUserSettings();
    if (bbb_override_default_locale !== undefined && typeof bbb_override_default_locale !== 'string') {
      warnIgnored('bbb_override_default_locale', bbb_override_default_locale, 'text');
    }
    const restoredLocale = getRestoredLocale(currentLocale);
    if (restoredLocale) {
      setCurrentLocale(restoredLocale);
    } else {
      setUp();
    }
    return () => {
      window.removeEventListener(
        `${UI_DATA_LISTENER_SUBSCRIBED}-${PluginSdk.IntlLocaleUiDataNames.CURRENT_LOCALE}`,
        sendUiDataToPlugins,
      );
    };
  };

  const runOnCurrentLocaleUpdate = () => {
    setUp();
    sendUiDataToPlugins();
    window.removeEventListener(
      `${UI_DATA_LISTENER_SUBSCRIBED}-${PluginSdk.IntlLocaleUiDataNames.CURRENT_LOCALE}`,
      sendUiDataToPlugins,
    );
    window.addEventListener(
      `${UI_DATA_LISTENER_SUBSCRIBED}-${PluginSdk.IntlLocaleUiDataNames.CURRENT_LOCALE}`,
      sendUiDataToPlugins,
    );
  };

  useEffect(runOnMountAndUnmount, []);
  useEffect(runOnCurrentLocaleUpdate, [currentLocale]);
  return !loadingContextInfo.isLoading ? children : null;
};

export default IntlAdapter;
