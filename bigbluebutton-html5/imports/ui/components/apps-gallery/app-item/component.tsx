import React, {
  memo, ReactNode, useCallback, useId,
} from 'react';
import Icon from '/imports/ui/components/common/icon/component';
import { layoutDispatch } from '/imports/ui/components/layout/context';
import { defineMessages, useIntl } from 'react-intl';
import { ACTIONS } from '/imports/ui/components/layout/enums';
import { PluginIconType } from 'bigbluebutton-html-plugin-sdk';
import resolveIcon from '/imports/ui/components/plugins/plugin-icon/utils';
import Styled from '../styles';
import TooltipContainer from '/imports/ui/components/common/tooltip/container';
import KEYS from '/imports/utils/keys';
import { APPS_GALLERY_VIEW_MODE, AppsGalleryViewModeType } from '../types';

interface AppItemProps {
  appKey: string;
  dataTest?: string;
  name: string;
  icon: PluginIconType;
  isPinned: boolean;
  isNew?: boolean;
  onClick?: (() => void) | undefined;
  pinTooltip: string;
  unpinTooltip: string;
  children?: ReactNode;
  viewMode?: AppsGalleryViewModeType;
  badgeId?: string;
}

const intlMessages = defineMessages({
  newAppLabel: {
    id: 'app.appsGallery.newAppLabel',
    description: 'Label for inidicate new apps in gallery panel title',
  },
  pinAppLabel: {
    id: 'app.appsGallery.pinAppLabel',
    description: 'Accessible label for the app pin toggle',
  },
});

const AppItem: React.FC<AppItemProps> = ({
  appKey,
  dataTest,
  name,
  icon,
  isPinned,
  isNew = false,
  onClick,
  pinTooltip,
  unpinTooltip,
  children = null,
  viewMode = APPS_GALLERY_VIEW_MODE.LIST,
  badgeId,
}) => {
  const layoutContextDispatch = layoutDispatch();
  const intl = useIntl();
  const pinAppLabel = intl.formatMessage(intlMessages.pinAppLabel, { appName: name });
  const titleId = useId();
  const newLabelId = useId();
  const labelledBy = [titleId, isNew && newLabelId, badgeId].filter(Boolean).join(' ');

  const togglePinApp = (event: React.MouseEvent<HTMLDivElement> | React.KeyboardEvent<HTMLDivElement>) => {
    event.stopPropagation();
    layoutContextDispatch({
      type: ACTIONS.SET_SIDEBAR_NAVIGATION_PIN_APP,
      value: {
        id: appKey,
        pin: !isPinned,
      },
    });
  };

  const openAppPanel = () => {
    layoutContextDispatch({
      type: ACTIONS.SET_SIDEBAR_CONTENT_IS_OPEN,
      value: true,
    });
    layoutContextDispatch({
      type: ACTIONS.SET_SIDEBAR_CONTENT_PANEL,
      value: appKey,
    });
  };

  const functionToBeCalled = typeof onClick === 'function' ? onClick : openAppPanel;

  const handleClickableAreaKeyDown = useCallback((e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === KEYS.ENTER || e.key === KEYS.SPACE) {
      e.preventDefault();
      functionToBeCalled();
    }
  }, [functionToBeCalled]);

  const handlePinKeyDown = useCallback((e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === KEYS.ENTER || e.key === KEYS.SPACE) {
      e.preventDefault();
      togglePinApp(e);
    }
  }, [togglePinApp]);

  if (viewMode === APPS_GALLERY_VIEW_MODE.GRID) {
    return (
      <Styled.TileItem key={`${appKey}${isPinned}`} data-test={dataTest} role="listitem">
        {isNew && (
          <Styled.TileNewLabel id={newLabelId}>
            {intl.formatMessage(intlMessages.newAppLabel)}
          </Styled.TileNewLabel>
        )}
        <Styled.TileClickableArea
          role="button"
          tabIndex={0}
          aria-labelledby={labelledBy}
          onClick={functionToBeCalled}
          onKeyDown={handleClickableAreaKeyDown}
        >
          <Styled.TileOpenButton $pinned={isPinned} aria-hidden="true">
            {resolveIcon(icon)}
          </Styled.TileOpenButton>
          <Styled.TileTitle id={titleId}>{name}</Styled.TileTitle>
          {children}
        </Styled.TileClickableArea>
        <TooltipContainer title={isPinned ? unpinTooltip : pinTooltip}>
          <Styled.TilePinApp
            role="button"
            aria-label={pinAppLabel}
            aria-pressed={isPinned}
            onClick={togglePinApp}
            onKeyDown={handlePinKeyDown}
            tabIndex={0}
            pinned={isPinned}
          >
            <Icon iconName={isPinned ? 'pin-video_on' : 'pin-video_off'} />
          </Styled.TilePinApp>
        </TooltipContainer>
      </Styled.TileItem>
    );
  }

  return (
    <Styled.RegisteredAppContent key={`${appKey}${isPinned}`} data-test={dataTest} role="listitem">
      <Styled.ClickableArea
        role="button"
        tabIndex={0}
        aria-labelledby={labelledBy}
        onClick={functionToBeCalled}
        onKeyDown={handleClickableAreaKeyDown}
      >
        <Styled.OpenButton $pinned={isPinned} aria-hidden="true">
          {resolveIcon(icon)}
        </Styled.OpenButton>
        <Styled.AppTitleWrapper>
          <Styled.AppTitle id={titleId}>{name}</Styled.AppTitle>
          {children}
        </Styled.AppTitleWrapper>
        {isNew && (
          <Styled.NewLabel id={newLabelId}>
            {intl.formatMessage(intlMessages.newAppLabel)}
          </Styled.NewLabel>
        )}
      </Styled.ClickableArea>
      <TooltipContainer title={isPinned ? unpinTooltip : pinTooltip}>
        <Styled.PinApp
          role="button"
          aria-label={pinAppLabel}
          aria-pressed={isPinned}
          onClick={togglePinApp}
          onKeyDown={handlePinKeyDown}
          tabIndex={0}
          pinned={isPinned}
        >
          <Icon iconName={isPinned ? 'pin-video_on' : 'pin-video_off'} />
        </Styled.PinApp>
      </TooltipContainer>
    </Styled.RegisteredAppContent>
  );
};

export default memo(AppItem);
