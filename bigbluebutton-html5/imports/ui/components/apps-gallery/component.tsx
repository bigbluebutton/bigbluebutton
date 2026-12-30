import React, {
  memo,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { defineMessages, useIntl } from 'react-intl';
import { AppsGalleryProps, APPS_GALLERY_VIEW_MODE, AppsGalleryViewModeType } from './types';
import { PANELS } from '/imports/ui/components/layout/enums';
import { InjectedAppGalleryItem } from '/imports/ui/components/layout/layoutTypes';
import { appsPanelItemsSpacing } from '/imports/ui/stylesheets/styled-components/general';
import Styled from './styles';
import AppItem from './app-item/component';
import ExternalAppItem from './external-app-item/component';
import { isPluginNew } from './service';
import useMeetingSettings from '/imports/ui/core/local-states/useMeetingSettings';
import PanelHeader from '/imports/ui/components/common/panel-header/component';
import Icon from '/imports/ui/components/common/icon/component';
import TooltipContainer from '/imports/ui/components/common/tooltip/container';
import deviceInfo from '/imports/utils/deviceInfo';

const intlMessages = defineMessages({
  appsGalleryTitle: {
    id: 'app.appsGallery.title',
    description: 'Label for the apps gallery panel title',
  },
  minimize: {
    id: 'app.sidebarContent.minimizePanelLabel',
    description: 'Label for the minimize apps gallery button',
  },
  pinnedApps: {
    id: 'app.appsGallery.maxpinnedApps',
    description: 'Apps panel text that informs users about max current pinned apps and maximum allowed pinned apps',
  },
  pinnedAppsContinue: {
    id: 'app.appsGallery.maxpinnedAppsContinue',
    description: 'Last part of warning about pinned apps',
  },
  pinTooltip: {
    id: 'app.appsGallery.pinTooltip',
    description: 'Tooltip of the pin button',
  },
  unpinTooltip: {
    id: 'app.appsGallery.unpinTooltip',
    description: 'Tooltip of the unpin buuton',
  },
  searchPlaceholder: {
    id: 'app.appsGallery.searchPlaceholder',
    description: 'Placeholder text for the apps gallery search input',
  },
  gridViewLabel: {
    id: 'app.appsGallery.gridViewLabel',
    description: 'Tooltip label for the grid view toggle button',
  },
  gridViewDisabledLabel: {
    id: 'app.appsGallery.gridViewDisabledLabel',
    description: 'Tooltip label for the grid view toggle button when disabled on a narrow panel',
  },
  listViewLabel: {
    id: 'app.appsGallery.listViewLabel',
    description: 'Tooltip label for the list view toggle button',
  },
  pinnedAppsListLabel: {
    id: 'app.appsGallery.pinnedAppsListLabel',
    description: 'Accessible label for the list of pinned apps',
  },
  otherAppsListLabel: {
    id: 'app.appsGallery.otherAppsListLabel',
    description: 'Accessible label for the list of other apps',
  },
});

const VIEW_MODE_STORAGE_KEY = 'apps-gallery-view-mode';

// A two-column grid stays with a good look while each tile is at least this wide;
// below it the "NEW" pill overlaps the app icon (the case this guards). The
// switch is computed from the measured content width (see the ResizeObserver in
// the component) against this floor plus the real column gap
const MIN_GRID_TILE_WIDTH = 140; // px

const getInitialViewMode = (): AppsGalleryViewModeType => {
  if (deviceInfo.isMobile) return APPS_GALLERY_VIEW_MODE.LIST;
  try {
    const stored = localStorage.getItem(VIEW_MODE_STORAGE_KEY);
    if (stored === APPS_GALLERY_VIEW_MODE.LIST || stored === APPS_GALLERY_VIEW_MODE.GRID) return stored;
  } catch (error) {
    // eslint-disable-next-line no-console
    console.error('Erro ao acessar localStorage.getItem:', error);
  }
  return APPS_GALLERY_VIEW_MODE.GRID;
};

const AppsGallery: React.FC<AppsGalleryProps> = ({ registeredApps, pinnedApps }) => {
  const MAX_PINNED_APPS_GALLERY = window.meetingClientSettings.public.app.appsGallery.maxPinnedApps;
  const effectiveMaxPinnedApps = Math.min(MAX_PINNED_APPS_GALLERY, Object.keys(registeredApps).length);
  const intl = useIntl();
  const title = intl.formatMessage(intlMessages.appsGalleryTitle);
  const [searchQuery, setSearchQuery] = useState('');
  const [viewMode, setViewMode] = useState<AppsGalleryViewModeType>(getInitialViewMode);
  const [meetingSettings] = useMeetingSettings();
  const { isMobile } = deviceInfo;
  const scrollBoxRef = useRef<HTMLDivElement>(null);
  const [gridFits, setGridFits] = useState(true);
  const isNarrow = !gridFits;
  const effectiveViewMode = isNarrow ? APPS_GALLERY_VIEW_MODE.LIST : viewMode;
  const appsToLabelAsNew = meetingSettings?.public?.sidebarNavigation?.appsToLabelAsNew || [];

  // Fall back to the list view whenever the rendered content area can no longer
  // fit two legible grid tiles, measured from the real element so panel padding
  // and column changes are accounted for without a hand-tuned breakpoint.
  useLayoutEffect(() => {
    const el = scrollBoxRef.current;
    if (!el) return undefined;
    const check = () => {
      const styles = getComputedStyle(el);
      const contentWidth = el.clientWidth
        - parseFloat(styles.paddingLeft) - parseFloat(styles.paddingRight);
      const remInPx = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      const columnGap = parseFloat(appsPanelItemsSpacing) * remInPx;
      setGridFits(contentWidth >= 2 * MIN_GRID_TILE_WIDTH + columnGap);
    };
    check();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(check);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const shouldAddIsNewLabel = useCallback((id: string) => appsToLabelAsNew.includes(id), [appsToLabelAsNew]);

  const pinTooltip = intl.formatMessage(intlMessages.pinTooltip);
  const unpinTooltip = intl.formatMessage(intlMessages.unpinTooltip);
  const gridViewLabel = intl.formatMessage(intlMessages.gridViewLabel);
  const gridViewDisabledLabel = intl.formatMessage(intlMessages.gridViewDisabledLabel);
  const listViewLabel = intl.formatMessage(intlMessages.listViewLabel);
  const pinnedAppsListLabel = intl.formatMessage(intlMessages.pinnedAppsListLabel);
  const otherAppsListLabel = intl.formatMessage(intlMessages.otherAppsListLabel);

  const handleViewModeChange = (mode: AppsGalleryViewModeType) => {
    setViewMode(mode);
    try {
      localStorage.setItem(VIEW_MODE_STORAGE_KEY, mode);
    } catch (error) {
      // eslint-disable-next-line no-console
      console.error('Erro ao acessar localStorage.setItem:', error);
    }
  };
  const normalizedQuery = searchQuery.trim().toLowerCase();

  const renderAppItem = (appKey: string, isPinned: boolean) => {
    const {
      name,
      icon,
      dataTest,
      pluginName,
    } = registeredApps[appKey];

    const isNew = isPluginNew(pluginName) || shouldAddIsNewLabel(appKey);
    const { onClick } = registeredApps[appKey] as InjectedAppGalleryItem;
    const isPluginInjectedApp = appKey.startsWith(PANELS.GENERIC_CONTENT_SIDEKICK);
    const Component = isPluginInjectedApp ? ExternalAppItem : AppItem;

    return (
      <Component
        key={`${appKey}${isPinned}`}
        dataTest={dataTest}
        appKey={appKey}
        name={name}
        icon={icon}
        isPinned={isPinned}
        isNew={isNew}
        onClick={onClick}
        pinTooltip={pinTooltip}
        unpinTooltip={unpinTooltip}
        viewMode={effectiveViewMode}
      />
    );
  };

  const renderedPinnedApps = useMemo(() => (
    [...pinnedApps]
      .sort((a, b) => registeredApps[a].name.localeCompare(registeredApps[b].name))
      .filter((key) => !normalizedQuery || registeredApps[key].name.toLowerCase().includes(normalizedQuery))
      .map((key) => renderAppItem(key, true))
  ), [registeredApps, pinnedApps, normalizedQuery, pinTooltip, unpinTooltip, shouldAddIsNewLabel, effectiveViewMode]);

  const renderedUnpinnedApps = useMemo(() => {
    const unpinnedKeys = Object.keys(registeredApps)
      .filter((key) => !pinnedApps.includes(key))
      .filter((key) => !normalizedQuery || registeredApps[key].name.toLowerCase().includes(normalizedQuery));

    const isNewApp = (key: string) => isPluginNew(registeredApps[key].pluginName) || shouldAddIsNewLabel(key);

    const newApps = unpinnedKeys
      .filter((key) => isNewApp(key))
      .sort((a, b) => registeredApps[a].name.localeCompare(registeredApps[b].name));

    const regularApps = unpinnedKeys
      .filter((key) => !isNewApp(key))
      .sort((a, b) => registeredApps[a].name.localeCompare(registeredApps[b].name));

    return [...newApps, ...regularApps].map((key) => renderAppItem(key, false));
  }, [registeredApps, pinnedApps, normalizedQuery, pinTooltip, unpinTooltip, shouldAddIsNewLabel, effectiveViewMode]);

  return (
    <>
      <PanelHeader
        panelId={PANELS.APPS_GALLERY}
        title={title}
        dataTest="appsGalleryTitle"
        closeButtonDataTest="hideAppsGallery"
      />
      <Styled.Separator />

      <Styled.SearchWrapper>
        <Icon iconName="search" />
        <Styled.SearchInput
          type="text"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder={intl.formatMessage(intlMessages.searchPlaceholder)}
          aria-label={intl.formatMessage(intlMessages.searchPlaceholder)}
        />
      </Styled.SearchWrapper>

      <Styled.DescWrapper>
        <span>
          <Styled.BoldText>
            {intl.formatMessage(
              intlMessages.pinnedApps,
              { pinnedCount: pinnedApps.length, maxPinned: effectiveMaxPinnedApps },
            )}
          </Styled.BoldText>
          &nbsp;
          {intl.formatMessage(intlMessages.pinnedAppsContinue)}
        </span>
        {!isMobile && (
          <Styled.ViewToggleWrapper>
            <TooltipContainer title={isNarrow ? gridViewDisabledLabel : gridViewLabel}>
              <Styled.ViewToggleButton
                $active={effectiveViewMode === APPS_GALLERY_VIEW_MODE.GRID}
                onClick={() => !isNarrow && handleViewModeChange(APPS_GALLERY_VIEW_MODE.GRID)}
                aria-pressed={effectiveViewMode === APPS_GALLERY_VIEW_MODE.GRID}
                aria-disabled={isNarrow}
                aria-label={isNarrow ? gridViewDisabledLabel : gridViewLabel}
                data-test="appsGalleryGridView"
              >
                <Icon iconName="apps_tiles" />
              </Styled.ViewToggleButton>
            </TooltipContainer>
            <TooltipContainer title={listViewLabel}>
              <Styled.ViewToggleButton
                $active={effectiveViewMode === APPS_GALLERY_VIEW_MODE.LIST}
                onClick={() => handleViewModeChange(APPS_GALLERY_VIEW_MODE.LIST)}
                aria-pressed={effectiveViewMode === APPS_GALLERY_VIEW_MODE.LIST}
                aria-label={listViewLabel}
                data-test="appsGalleryListView"
              >
                <Icon iconName="apps_list" />
              </Styled.ViewToggleButton>
            </TooltipContainer>
          </Styled.ViewToggleWrapper>
        )}
      </Styled.DescWrapper>
      <Styled.Wrapper ref={scrollBoxRef} id="scroll-box">
        {renderedPinnedApps.length > 0 && (
          effectiveViewMode === APPS_GALLERY_VIEW_MODE.GRID
            ? (
              <Styled.TileAppsWrapper role="list" aria-label={pinnedAppsListLabel}>
                {renderedPinnedApps}
              </Styled.TileAppsWrapper>
            ) : (
              <Styled.PinnedAppsWrapper role="list" aria-label={pinnedAppsListLabel}>
                {renderedPinnedApps}
              </Styled.PinnedAppsWrapper>
            )
        )}
        {renderedPinnedApps.length > 0 && renderedUnpinnedApps.length > 0 && (
          <Styled.SectionSeparator />
        )}
        {renderedUnpinnedApps.length > 0 && (
          effectiveViewMode === APPS_GALLERY_VIEW_MODE.GRID
            ? (
              <Styled.TileAppsWrapper role="list" aria-label={otherAppsListLabel}>
                {renderedUnpinnedApps}
              </Styled.TileAppsWrapper>
            ) : (
              <Styled.UnpinnedAppsWrapper role="list" aria-label={otherAppsListLabel}>
                {renderedUnpinnedApps}
              </Styled.UnpinnedAppsWrapper>
            )
        )}
      </Styled.Wrapper>
    </>
  );
};

export default memo(AppsGallery);
