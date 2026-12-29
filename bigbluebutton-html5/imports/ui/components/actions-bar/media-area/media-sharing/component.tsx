import React, { useEffect, useRef, useState } from 'react';
import { useMutation } from '@apollo/client';
import IconButton from '@mui/material/IconButton';
import CloseIcon from '@mui/icons-material/Close';
import SvgIcon from '@mui/material/SvgIcon';
import { btnDefaultColor, colorPrimary } from '/imports/ui/stylesheets/styled-components/palette';
import CoPresentIcon from '@mui/icons-material/CoPresent';
import HourglassEmptyIcon from '@mui/icons-material/HourglassEmpty';
import KEYS from '/imports/utils/keys';
import { useIsScreenGloballyBroadcasting, screenshareHasEnded } from '/imports/ui/components/screenshare/service';
import { defineMessages, IntlShape } from 'react-intl';
import { MediaAreaItemType } from 'bigbluebutton-html-plugin-sdk/dist/cjs/extensible-areas/media-area-item/enums';
import Styled from './styles';
import Icon from '/imports/ui/components/common/icon/component';
import { BBButton } from '@bigbluebutton/bbb-ui-components-react';
import { MediaButton } from '/imports/ui/components/actions-bar/media-area/media-sharing/media-button/component';
import ScreenshareButtonContainer from '/imports/ui/components/actions-bar/media-area/media-sharing/screenshare/container';
import PresentationUploaderContainer from './presentation/container';
import ExternalVideoView from './external-video/component';
import CameraAsContentView from './camera-as-content/component';
import { MediaButtonPluginItem } from '../types';
import { EXTERNAL_VIDEO_STOP } from '/imports/ui/components/external-video-player/mutations';
import { layoutSelectOutput } from '/imports/ui/components/layout/context';
import { Output } from '/imports/ui/components/layout/layoutTypes';
import { getSettingsSingletonInstance } from '/imports/ui/services/settings';
import InMemoryStorage from '/imports/ui/services/storage/in-memory';

interface MediaSharingModalProps {
  open: boolean;
  onClose: () => void;
  intl: IntlShape;
  amIPresenter: boolean | undefined;
  amIModerator: boolean | undefined;
  isConnected: boolean;
  mediaAreaItems?: MediaButtonPluginItem[];
  isCameraAsContentEnabled: boolean;
  hasCameraAsContent: boolean;
  handleTakePresenter: () => void;
  handleRequestPresenter: () => void;
  hasPresentation: boolean;
  isPresentationManagementDisabled: boolean | undefined;
  isPresentationEnabled: boolean;
  isSharingVideo: boolean;
  allowExternalVideo: boolean;
  isMobile: boolean;
  isRTL: boolean;
  isRequestingPresenter?: boolean;
  presenterPolicy?: string;
  isLockedUser?: boolean;
}

const intlMessages = defineMessages({
  mediaSharingTitle: {
    id: 'app.mediaSharing.modal.title',
    description: 'Media sharing modal title',
  },
  backLabel: {
    id: 'app.mediaSharing.modal.backLabel',
    description: 'Accessible label for the media sharing back button',
  },
  closeLabel: {
    id: 'app.mediaSharing.modal.closeLabel',
    description: 'Accessible label for the media sharing close button',
  },
  mediaSharingSlides: {
    id: 'app.mediaSharing.modal.slides',
    description: 'Media sharing slides button text',
  },
  mediaSharingVideoLink: {
    id: 'app.mediaSharing.modal.videoLink',
    description: 'Media sharing video link button text',
  },
  mustBePresenter: {
    id: 'app.mediaSharing.modal.mustBePresenter',
    description: 'Message indicating that the user must be a presenter to share content',
  },
  cameraAsContentSettingsTitle: {
    id: 'app.videoPreview.cameraAsContentSettingsTitle',
    description: 'Title for the video preview modal when sharing camera as content',
  },
  stopSharingLabel: {
    id: 'app.mediaSharing.modal.stopSharing',
    description: 'Label for the stop sharing button in the sharing media modal',
  },
  screenShareLabel: {
    id: 'app.screenshare.screenShareLabel',
    description: 'Label for screen share button',
  },
  mediaLabel: {
    id: 'app.actionsBar.actionsDropdown.actionsLabel',
    description: 'Actions button label',
  },
  presentationLabel: {
    id: 'app.actionsBar.actionsDropdown.presentationLabel',
    description: 'Upload a presentation option label',
  },
  presentationDesc: {
    id: 'app.actionsBar.actionsDropdown.presentationDesc',
    description: 'adds context to upload presentation option',
  },
  desktopShareDesc: {
    id: 'app.actionsBar.actionsDropdown.desktopShareDesc',
    description: 'adds context to desktop share option',
  },
  stopDesktopShareDesc: {
    id: 'app.actionsBar.actionsDropdown.stopDesktopShareDesc',
    description: 'adds context to stop desktop share option',
  },
  takePresenter: {
    id: 'app.actionsBar.actionsDropdown.takePresenter',
    description: 'Label for take presenter role option',
  },
  takePresenterDesc: {
    id: 'app.actionsBar.actionsDropdown.takePresenterDesc',
    description: 'Description of take presenter role option',
  },
  requestPresenter: {
    id: 'app.actionsBar.actionsDropdown.requestPresenter',
    description: 'Label for request presenter role option',
  },
  requestPresenterDesc: {
    id: 'app.actionsBar.actionsDropdown.requestPresenterDesc',
    description: 'Description of request presenter role option',
  },
  waitingForModerator: {
    id: 'app.actionsBar.actionsDropdown.waitingForModerator',
    description: 'Label when waiting for moderator approval',
  },
  waitingForModeratorDesc: {
    id: 'app.actionsBar.actionsDropdown.waitingForModeratorDesc',
    description: 'Description when waiting for moderator approval',
  },
  startExternalVideoLabel: {
    id: 'app.actionsBar.actionsDropdown.shareExternalVideo',
    description: 'Start sharing external video button',
  },
  stopExternalVideoLabel: {
    id: 'app.actionsBar.actionsDropdown.stopShareExternalVideo',
    description: 'Stop sharing external video button',
  },
  shareCameraAsContent: {
    id: 'app.actionsBar.actionsDropdown.shareCameraAsContent',
    description: 'Label for share camera as content',
  },
  unshareCameraAsContent: {
    id: 'app.actionsBar.actionsDropdown.unshareCameraAsContent',
    description: 'Label for unshare camera as content',
  },
  confirmLabel: {
    id: 'app.actionsBar.actionsDropdown.confirmLabel',
    description: 'Confirm button label',
  },
});

const MediaSharingModal: React.FC<MediaSharingModalProps> = ({
  open, onClose, intl, amIPresenter = false, isConnected,
  mediaAreaItems = [],
  isCameraAsContentEnabled,
  hasCameraAsContent,
  hasPresentation,
  amIModerator = false,
  handleTakePresenter,
  handleRequestPresenter,
  isPresentationManagementDisabled = false,
  isPresentationEnabled,
  isSharingVideo,
  allowExternalVideo,
  isMobile,
  isRTL,
  isRequestingPresenter = false,
  presenterPolicy = 'requireApproval',
  isLockedUser = false,
}) => {
  const animations = getSettingsSingletonInstance().application?.animations ?? true;
  const actionsBarStyle = layoutSelectOutput((i: Output) => i.actionBar);
  const { screenIsShared: isScreenGloballyBroadcasting } = useIsScreenGloballyBroadcasting();
  const [stopExternalVideoShare] = useMutation(EXTERNAL_VIDEO_STOP);
  const [currentView, setCurrentView] = useState<'main' | 'presentation' | 'externalVideo' | 'cameraAsContent'>('main');
  const previousView = useRef(currentView);
  const wasWaitingPresenter = useRef(false);
  const wasPresenter = useRef(amIPresenter);
  const [localRequestingPresenter, setLocalRequestingPresenter] = useState(false);

  // Mirror the presentation-upload view into in-memory storage so the document-title manager can
  // surface the "Upload Presentation" view name. The 3.0 setter (actions-dropdown) did not survive
  // the merge into the 4.0 media-area, so the key was read but never written.
  useEffect(() => {
    const uploadViewOpen = open && currentView === 'presentation';
    InMemoryStorage.setItem('showUploadPresentationView', uploadViewOpen ? 'true' : '');
    return () => InMemoryStorage.setItem('showUploadPresentationView', '');
  }, [open, currentView]);

  useEffect(() => {
    setLocalRequestingPresenter(isRequestingPresenter);
  }, [isRequestingPresenter]);

  useEffect(() => {
    if (amIPresenter) {
      setLocalRequestingPresenter(false);
    }
  }, [amIPresenter]);

  const isWaitingPresenter = localRequestingPresenter || isRequestingPresenter;

  useEffect(() => {
    const viewChanged = previousView.current !== currentView;
    const presenterRequestResolved = wasWaitingPresenter.current && !isWaitingPresenter;
    const becamePresenter = !wasPresenter.current && amIPresenter;
    wasWaitingPresenter.current = isWaitingPresenter;
    wasPresenter.current = amIPresenter;
    if (!open) {
      previousView.current = currentView;
      return undefined;
    }
    if (!viewChanged && !isWaitingPresenter && !presenterRequestResolved && !becamePresenter) return undefined;
    const frame = requestAnimationFrame(() => {
      let focusTarget: HTMLElement | null = null;
      const presenterContentTarget = currentView === 'main'
        ? '.bbb-media-sharing__options button'
        : '[data-test="mediaSharingSubviewTitle"]';
      if (becamePresenter) {
        focusTarget = document.querySelector(presenterContentTarget);
      } else if (isWaitingPresenter) {
        focusTarget = document.querySelector('[data-test="waitingPresenterStatus"]');
      } else if (presenterRequestResolved) {
        focusTarget = document.querySelector(
          amIPresenter ? presenterContentTarget : '.bbb-media-sharing__become-presenter button',
        );
      } else if (currentView === 'main') {
        const triggerByView = {
          presentation: '[data-test="managePresentations"] button',
          externalVideo: '[data-test="shareExternalVideo"] button',
          cameraAsContent: '[data-test="cameraAsContent"] button',
          main: 'button[data-test="mediaAreaButton"]',
        };
        focusTarget = document.querySelector(triggerByView[previousView.current]);
      } else {
        focusTarget = document.querySelector('[data-test="mediaSharingSubviewTitle"]');
      }
      focusTarget?.focus();
      previousView.current = currentView;
    });
    return () => cancelAnimationFrame(frame);
  }, [amIPresenter, currentView, isWaitingPresenter, open]);

  const handleRequestPresenterWithFeedback = () => {
    setLocalRequestingPresenter(true);
    handleRequestPresenter();
  };

  const handleClose = () => {
    setCurrentView('main');
    onClose();
  };

  useEffect(() => {
    if (!open) return undefined;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === KEYS.ESCAPE) {
        handleClose();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [open]);

  if (!open) return null;

  const handleBackClick = () => {
    setCurrentView('main');
  };

  const handlePresentationClick = () => {
    setCurrentView('presentation');
  };

  const handleExternalVideoClick = () => {
    setCurrentView('externalVideo');
  };

  const handleCameraAsContentClick = () => {
    screenshareHasEnded();
    setCurrentView('cameraAsContent');
  };

  const renderContent = () => {
    if (currentView === 'main') {
      return (
        <Styled.MediaGrid className="bbb-media-sharing__options" isMobile={isMobile}>
          <ScreenshareButtonContainer {...{
            amIPresenter,
            isConnected,
          }}
          />
          {amIPresenter && isPresentationEnabled && !isPresentationManagementDisabled && (
            <MediaButton
              dataTest="managePresentations"
              color={hasPresentation ? 'active' : 'default'}
              text={intl.formatMessage(intlMessages.mediaSharingSlides)}
              // @ts-ignore - jsx code
              icon={(<Icon iconName="file" color={hasPresentation ? colorPrimary : undefined} />)}
              onClick={handlePresentationClick}
            />
          )}
          {amIPresenter && allowExternalVideo && (
            <MediaButton
              dataTest="shareExternalVideo"
              color={isSharingVideo ? 'primary' : 'default'}
              text={intl.formatMessage(intlMessages.mediaSharingVideoLink)}
              icon={<Icon iconName="external-video" />}
              onClick={handleExternalVideoClick}
            />
          )}
          {isCameraAsContentEnabled && amIPresenter && (
            <MediaButton
              dataTest="cameraAsContent"
              color={hasCameraAsContent ? 'primary' : 'default'}
              text={intl.formatMessage(intlMessages.shareCameraAsContent)}
              icon={<Icon iconName="video" />}
              tooltip={intl.formatMessage(intlMessages.shareCameraAsContent)}
              onClick={handleCameraAsContentClick}
            />
          )}
          {mediaAreaItems
            .filter((item) => item.allowed && item.type === MediaAreaItemType.OPTION)
            .map((item: MediaButtonPluginItem) => {
              const icon = item?.icon;
              const builtInIcon = icon && typeof icon === 'object' && !Array.isArray(icon) && 'iconName' in icon;

              return (
                <MediaButton
                  key={item.id}
                  dataTest={item.dataTest}
                  color="default"
                  text={item.label || ''}
                  icon={builtInIcon ? (
                    <Icon iconName={icon?.iconName || ''} />
                  ) : (
                    <SvgIcon fontSize="large" sx={{ color: btnDefaultColor }}>
                      {/* @ts-ignore */}
                      {icon?.svgContent}
                    </SvgIcon>
                  )}
                  tooltip={item.tooltip}
                  onClick={() => {
                    if (item.onClick) item.onClick();
                    handleClose();
                  }}
                />
              );
            })}
        </Styled.MediaGrid>
      );
    }

    let subViewTitle = '';
    let subViewIcon: React.ReactNode = null;
    let subViewSpecificContent: React.ReactNode = null;

    if (currentView === 'presentation') {
      subViewTitle = intl.formatMessage(intlMessages.presentationLabel);
      subViewIcon = <Icon iconName="file" />;
      subViewSpecificContent = (
        <PresentationUploaderContainer
          amIPresenter={amIPresenter}
          onActionCompleted={handleBackClick}
        />
      );
    } else if (currentView === 'externalVideo') {
      subViewTitle = intl.formatMessage(intlMessages.startExternalVideoLabel);
      subViewIcon = <Icon iconName="external-video" />;
      subViewSpecificContent = (
        <ExternalVideoView
          intl={intl}
          onActionCompleted={handleBackClick}
          isSharingVideo={isSharingVideo}
        />
      );
    } else if (currentView === 'cameraAsContent') {
      subViewTitle = intl.formatMessage(intlMessages.cameraAsContentSettingsTitle);
      subViewIcon = <Icon iconName="video" />;
      subViewSpecificContent = (
        <CameraAsContentView
          intl={intl}
          hasCameraAsContent={hasCameraAsContent}
          onActionCompleted={handleBackClick}
        />
      );
    }

    if (subViewSpecificContent) {
      return (
        <Styled.SubViewWrapper className="bbb-media-sharing__subview">
          <Styled.SubHeader className="bbb-media-sharing__subview-header">
            <IconButton
              aria-label={intl.formatMessage(intlMessages.backLabel)}
              onClick={handleBackClick}
              size="small"
            >
              <Styled.BackButtonIcon />
            </IconButton>
            <Styled.SubHeaderTitle
              className="bbb-media-sharing__subview-title"
              data-test="mediaSharingSubviewTitle"
              tabIndex={-1}
            >
              {subViewTitle}
            </Styled.SubHeaderTitle>
            {subViewIcon && <Styled.SubHeaderIconContainer>{subViewIcon}</Styled.SubHeaderIconContainer>}
          </Styled.SubHeader>
          <Styled.SubViewContent className="bbb-media-sharing__subview-content">
            {subViewSpecificContent}
          </Styled.SubViewContent>
        </Styled.SubViewWrapper>
      );
    }

    return null;
  };

  const renderTakePresenterView = () => {
    if (isWaitingPresenter) {
      return (
        <Styled.BecomePresenterViewContainer
          className="bbb-media-sharing__become-presenter"
          data-test="waitingPresenterStatus"
          tabIndex={-1}
        >
          <Styled.BecomePresenterText>
            {intl.formatMessage(intlMessages.mustBePresenter)}
          </Styled.BecomePresenterText>
          <Styled.WaitingButton
            data-test="waitingPresenterButton"
            disabled
            $animations={animations}
          >
            <HourglassEmptyIcon />
            {intl.formatMessage(intlMessages.waitingForModerator)}
          </Styled.WaitingButton>
        </Styled.BecomePresenterViewContainer>
      );
    }

    if (amIModerator) {
      return (
        <Styled.BecomePresenterViewContainer className="bbb-media-sharing__become-presenter">
          <Styled.BecomePresenterText>
            {intl.formatMessage(intlMessages.mustBePresenter)}
          </Styled.BecomePresenterText>
          <Styled.BecomePresenterButton
            dataTest="takePresenterButton"
            label={intl.formatMessage(intlMessages.takePresenter)}
            variant="primary"
            size="sm"
            fullWidth
            onClick={handleTakePresenter}
            iconStart={<CoPresentIcon />}
          />
        </Styled.BecomePresenterViewContainer>
      );
    }

    if (presenterPolicy === 'moderatorOnly' && isLockedUser) {
      return (
        <Styled.BecomePresenterViewContainer className="bbb-media-sharing__become-presenter">
          <Styled.BecomePresenterText>
            {intl.formatMessage(intlMessages.mustBePresenter)}
          </Styled.BecomePresenterText>
        </Styled.BecomePresenterViewContainer>
      );
    }

    if (presenterPolicy === 'freeForAll') {
      return (
        <Styled.BecomePresenterViewContainer className="bbb-media-sharing__become-presenter">
          <Styled.BecomePresenterText>
            {intl.formatMessage(intlMessages.mustBePresenter)}
          </Styled.BecomePresenterText>
          <Styled.BecomePresenterButton
            dataTest="takePresenterButton"
            label={intl.formatMessage(intlMessages.takePresenter)}
            variant="primary"
            size="sm"
            fullWidth
            onClick={handleRequestPresenterWithFeedback}
            iconStart={<CoPresentIcon />}
          />
        </Styled.BecomePresenterViewContainer>
      );
    }

    return (
      <Styled.BecomePresenterViewContainer className="bbb-media-sharing__become-presenter">
        <Styled.BecomePresenterText>
          {intl.formatMessage(intlMessages.mustBePresenter)}
        </Styled.BecomePresenterText>
        <Styled.BecomePresenterButton
          dataTest="requestPresenterButton"
          label={intl.formatMessage(intlMessages.requestPresenter)}
          variant="primary"
          size="sm"
          fullWidth
          onClick={handleRequestPresenterWithFeedback}
          iconStart={<CoPresentIcon />}
        />
      </Styled.BecomePresenterViewContainer>
    );
  };

  let stopSharingAction = null;
  if (isScreenGloballyBroadcasting || hasCameraAsContent) {
    stopSharingAction = screenshareHasEnded;
  } else if (isSharingVideo) {
    stopSharingAction = stopExternalVideoShare;
  }

  let stopSharingIcon = null;
  if (isScreenGloballyBroadcasting) {
    stopSharingIcon = 'desktop_off';
  } else if (isSharingVideo) {
    stopSharingIcon = 'external-video_off';
  } else if (hasCameraAsContent) {
    stopSharingIcon = 'video_off';
  }

  const isSharing = isSharingVideo || hasCameraAsContent || isScreenGloballyBroadcasting;

  const handleStopSharing = () => {
    let focusTarget = '[data-test="stopScreenShare"] button';
    if (!isScreenGloballyBroadcasting && hasCameraAsContent) {
      focusTarget = '[data-test="cameraAsContent"] button';
    } else if (!isScreenGloballyBroadcasting && isSharingVideo) {
      focusTarget = '[data-test="shareExternalVideo"] button';
    }
    document.querySelector<HTMLElement>(focusTarget)?.focus();
    stopSharingAction?.();
  };

  return (
    <Styled.Overlay onClick={handleClose}>
      {/* Stop propagation so that clicking inside the modal doesn't close it */}
      <Styled.ModalContainer
        role="dialog"
        aria-labelledby={amIPresenter ? 'media-sharing-title' : undefined}
        aria-label={!amIPresenter ? intl.formatMessage(intlMessages.mediaSharingTitle) : undefined}
        onClick={(e) => e.stopPropagation()}
        isMobile={isMobile}
        isRTL={isRTL}
        actionsBarHeight={actionsBarStyle.height}
        id="mediaAreaDropUp"
        className="bbb-media-sharing"
      >
        {!amIPresenter
          ? renderTakePresenterView()
          : (
            <>
              <Styled.HeaderContainer className="bbb-media-sharing__header">
                <h2 id="media-sharing-title">{intl.formatMessage(intlMessages.mediaSharingTitle)}</h2>
                <IconButton
                  aria-label={intl.formatMessage(intlMessages.closeLabel)}
                  onClick={handleClose}
                  size="small"
                >
                  <CloseIcon />
                </IconButton>
              </Styled.HeaderContainer>

              <Styled.ContentContainer className="bbb-media-sharing__content">
                {renderContent()}
              </Styled.ContentContainer>

              {currentView === 'main' && isSharing && (
                <Styled.FooterContainer>
                  <BBButton
                    dataTest="StopSharing"
                    label={`${intl.formatMessage(intlMessages.stopSharingLabel)}`}
                    variant="primary"
                    color="danger"
                    disabled={!isSharingVideo && !hasCameraAsContent && !isScreenGloballyBroadcasting}
                    onClick={handleStopSharing}
                    iconStart={<Icon iconName={stopSharingIcon} />}
                    fullWidth
                  />
                </Styled.FooterContainer>
              )}
            </>
          )}
      </Styled.ModalContainer>
    </Styled.Overlay>
  );
};

export default MediaSharingModal;
