import React, {
  useState, useEffect, useRef, useCallback,
} from 'react';
import {
  defineMessages, useIntl, FormattedMessage,
} from 'react-intl';
import VirtualBgSelector from '/imports/ui/components/video-preview/virtual-background/component';
import browserInfo from '/imports/utils/browserInfo';
import { MutationFunction } from '@apollo/client';
import { BBButton, BBBCheckbox } from '@bigbluebutton/bbb-ui-components-react';
import PreviewService from './service';
import VideoService from '/imports/ui/components/video-provider/service';
import ModalSimple from '/imports/ui/components/common/modal/simple/component';
import { ModalPriority } from '/imports/ui/components/common/modal/generic/component';
import Styled from './styles';
import deviceInfo from '/imports/utils/deviceInfo';
import {
  EFFECT_TYPES,
  isVirtualBackgroundSupported,
  getSessionVirtualBackgroundInfoWithDefault,
} from '/imports/ui/services/virtual-background/service';
import { getSettingsSingletonInstance } from '/imports/ui/services/settings';
import AppService from '/imports/ui/components/app/service';
import Session from '/imports/ui/services/storage/in-memory';
import { useVideoPreview } from './hooks/useVideoPreview';
import { CameraProfileProps } from './hooks/types';

interface VideoPreviewProps {
  closeModal: () => void;
  startSharing: (deviceId: string) => void;
  stopSharing: (deviceId?: string) => void;
  startSharingCameraAsContent: (deviceId: string) => void;
  stopSharingCameraAsContent: () => void;
  resolve?: () => void;
  camCapReached?: boolean;
  hasVideoStream: boolean;
  webcamDeviceId: string | null;
  sharedDevices: string[];
  cameraAsContent?: boolean;
  cameraAsContentDeviceId?: string;
  isCamLocked?: boolean;
  forceOpen?: boolean;
  isOpen: boolean;
  priority?: ModalPriority;
  isVirtualBackgroundsEnabled: boolean;
  isCustomVirtualBackgroundsEnabled: boolean;
  hideNotificationToasts?: boolean;
  setAway: MutationFunction;
  isAway: boolean;
}

const intlMessages: { [key: string]: { id: string; description?: string } } = defineMessages({
  webcamVirtualBackgroundTitle: {
    id: 'app.videoPreview.webcamVirtualBackgroundLabel',
    description: 'Title for the virtual background modal',
  },
  webcamSettingsTitle: {
    id: 'app.videoPreview.webcamSettingsTitle',
    description: 'Title for the video preview modal',
  },
  cancelLabel: {
    id: 'app.mobileAppModal.dismissLabel',
    description: 'Close button label',
  },
  cameraLabel: {
    id: 'app.videoPreview.cameraLabel',
    description: 'Camera dropdown label',
  },
  qualityLabel: {
    id: 'app.videoPreview.profileLabel',
    description: 'Quality dropdown label',
  },
  low: {
    id: 'app.videoPreview.quality.low',
    description: 'Low quality option label',
  },
  medium: {
    id: 'app.videoPreview.quality.medium',
    description: 'Medium quality option label',
  },
  high: {
    id: 'app.videoPreview.quality.high',
    description: 'High quality option label',
  },
  hd: {
    id: 'app.videoPreview.quality.hd',
    description: 'High definition option label',
  },
  startSharingLabel: {
    id: 'app.videoPreview.startSharingLabel',
    description: 'Start sharing button label',
  },
  stopSharingLabel: {
    id: 'app.videoPreview.stopSharingLabel',
    description: 'Stop sharing button label',
  },
  stopSharingAllLabel: {
    id: 'app.videoPreview.stopSharingAllLabel',
    description: 'Stop sharing all button label',
  },
  sharedCameraLabel: {
    id: 'app.videoPreview.sharedCameraLabel',
    description: 'Already Shared camera label',
  },
  findingWebcamsLabel: {
    id: 'app.videoPreview.findingWebcamsLabel',
    description: 'Finding webcams label',
  },
  webcamNotFoundLabel: {
    id: 'app.videoPreview.webcamNotFoundLabel',
    description: 'Webcam not found label',
  },
  profileNotFoundLabel: {
    id: 'app.videoPreview.profileNotFoundLabel',
    description: 'Profile not found label',
  },
  iOSError: {
    id: 'app.audioModal.iOSBrowser',
    description: 'Audio/Video Not supported warning',
  },
  iOSErrorDescription: {
    id: 'app.audioModal.iOSErrorDescription',
    description: 'Audio/Video not supported description',
  },
  iOSErrorRecommendation: {
    id: 'app.audioModal.iOSErrorRecommendation',
    description: 'Audio/Video recommended action',
  },
  camCapReached: {
    id: 'app.video.camCapReached',
    description: 'message for when the camera cap has been reached',
  },
  brightness: {
    id: 'app.videoPreview.brightness',
    description: 'Brightness label',
  },
  wholeImageBrightnessLabel: {
    id: 'app.videoPreview.wholeImageBrightnessLabel',
    description: 'Whole image brightness label',
  },
  wholeImageBrightnessDesc: {
    id: 'app.videoPreview.wholeImageBrightnessDesc',
    description: 'Whole image brightness aria description',
  },
  cameraAsContentSettingsTitle: {
    id: 'app.videoPreview.cameraAsContentSettingsTitle',
    description: 'Title for the video preview modal when sharing camera as content',
  },
  sliderDesc: {
    id: 'app.videoPreview.sliderDesc',
    description: 'Brightness slider aria description',
  },
});

const VideoPreview: React.FC<VideoPreviewProps> = ({
  closeModal,
  startSharing,
  stopSharing,
  startSharingCameraAsContent,
  stopSharingCameraAsContent,
  resolve,
  camCapReached = true,
  hasVideoStream,
  webcamDeviceId: initialWebcamDeviceId,
  sharedDevices = [],
  cameraAsContent = false,
  cameraAsContentDeviceId,
  isCamLocked = false,
  forceOpen = false,
  isOpen,
  priority,
  isVirtualBackgroundsEnabled,
  isCustomVirtualBackgroundsEnabled,
  hideNotificationToasts = false,
  setAway,
  isAway,
}) => {
  const intl = useIntl();
  const [selectedTab, setSelectedTab] = useState(0);
  const brightnessMarker = useRef<HTMLDivElement>(null);
  const isMounted = useRef(false);

  const isAlreadyShared = useCallback((webcamId: string | null) => webcamId
    && (sharedDevices.includes(webcamId) || webcamId === cameraAsContentDeviceId),
  [sharedDevices, cameraAsContentDeviceId]);

  const {
    webcamDeviceId,
    availableWebcams,
    selectedProfile,
    viewState,
    deviceError,
    previewError,
    isCameraLoading,
    brightness,
    wholeImageBrightness,
    videoRef,
    currentVideoStream,
    VIEW_STATES,
    shouldSkipVideoPreview,
    handleSelectWebcam,
    handleSelectProfile,
    handleVirtualBgSelected,
    setCameraBrightness,
    handleBrightnessAreaChange,
    stopVirtualBackground,
    terminateCameraStream,
    cleanupStreamAndVideo,
    handleStartSharing,
    getInitialCameraStream,
    displayPreview,
  } = useVideoPreview({
    initialDeviceId: initialWebcamDeviceId,
    initialProfileId: !cameraAsContent
      ? PreviewService.getDefaultProfile()?.id || ''
      : PreviewService.getCameraAsContentProfile()?.id || '',
    isCameraAsContent: cameraAsContent,
    isCameraShared: !!isAlreadyShared(initialWebcamDeviceId),
    forceOpen,
    startSharing,
    startSharingCameraAsContent,
  });

  useEffect(() => {
    isMounted.current = true;
    return () => {
      isMounted.current = false;
      Session.setItem('videoPreviewFirstOpen', false);
    };
  }, []);

  useEffect(() => {
    if (brightnessMarker.current) {
      const markerStyle = window.getComputedStyle(brightnessMarker.current);
      const left = parseFloat(markerStyle.left);
      const right = parseFloat(markerStyle.right);

      if (left < 0) {
        brightnessMarker.current.style.left = '0px';
        brightnessMarker.current.style.right = 'auto';
      } else if (right < 0) {
        brightnessMarker.current.style.right = '0px';
        brightnessMarker.current.style.left = 'auto';
      }
    }
  }, [brightness]);

  const isCameraAsContentDevice = useCallback(
    (deviceId: string | null) => deviceId === cameraAsContentDeviceId,
    [cameraAsContentDeviceId],
  );

  const handleStopSharing = useCallback(() => {
    if (isCameraAsContentDevice(webcamDeviceId)) {
      stopSharingCameraAsContent();
      if (resolve) resolve();
      return;
    }

    const keepModalOpen = VideoService.isMultipleCamerasEnabled();
    // Before deleteStream(): stops the preview only when it is not the shared stream
    terminateCameraStream(currentVideoStream.current);
    PreviewService.deleteStream(webcamDeviceId as string);
    stopSharing(webcamDeviceId as string);
    cleanupStreamAndVideo();

    if (keepModalOpen) {
      getInitialCameraStream(webcamDeviceId).then(() => {
        if (isMounted.current) displayPreview();
      });
    } else if (resolve) {
      resolve();
    }
  }, [
    webcamDeviceId,
    isCameraAsContentDevice,
    stopSharing,
    stopSharingCameraAsContent,
    terminateCameraStream,
    currentVideoStream,
    cleanupStreamAndVideo,
    getInitialCameraStream,
    displayPreview,
    resolve,
  ]);

  const handleStopSharingAll = useCallback(() => {
    stopSharing();
    if (resolve) resolve();
  }, [stopSharing, resolve]);

  const handleProceed = useCallback(() => {
    const shared = isAlreadyShared(webcamDeviceId);

    if (
      shared
      && currentVideoStream.current?.virtualBgService
      && brightness === 100
      && currentVideoStream.current?.virtualBgType === EFFECT_TYPES.NONE_TYPE
    ) {
      stopVirtualBackground(currentVideoStream.current);
    }

    terminateCameraStream(currentVideoStream.current);
    closeModal();
    if (resolve) resolve();
  }, [
    webcamDeviceId,
    isAlreadyShared,
    currentVideoStream,
    brightness,
    stopVirtualBackground,
    terminateCameraStream,
    closeModal,
    resolve,
  ]);

  useEffect(() => {
    if (isCamLocked === true) handleProceed();
  }, [isCamLocked, handleProceed]);

  const getFallbackLabel = useCallback((index: number) => {
    return `${intl.formatMessage(intlMessages.cameraLabel)} ${index}`;
  }, [intl]);

  const renderQualitySelector = () => {
    const shared = isAlreadyShared(webcamDeviceId);

    if (shared) {
      return (
        <Styled.Label>
          {intl.formatMessage(intlMessages.sharedCameraLabel)}
        </Styled.Label>
      );
    }

    if (cameraAsContent) return null;

    // @ts-ignore
    const CAMERA_PROFILES = (window.meetingClientSettings.public.kurento.cameraProfiles || []) as CameraProfileProps[];
    const PREVIEW_CAMERA_PROFILES = CAMERA_PROFILES.filter((p) => !p.hidden);

    return (
      <>
        <Styled.Label htmlFor="setQuality">
          {intl.formatMessage(intlMessages.qualityLabel)}
        </Styled.Label>
        {PREVIEW_CAMERA_PROFILES.length > 0
          ? (
            <Styled.Select
              id="setQuality"
              value={selectedProfile || ''}
              onChange={handleSelectProfile}
            >
              {PREVIEW_CAMERA_PROFILES.map((profile: CameraProfileProps) => {
                const label = intlMessages[`${profile.id}`]
                  ? intl.formatMessage(intlMessages[`${profile.id}`])
                  : profile.name;

                return (
                  <option key={profile.id} value={profile.id}>
                    {`${label}`}
                  </option>
                );
              })}
            </Styled.Select>
          )
          : (
            <span>
              {intl.formatMessage(intlMessages.profileNotFoundLabel)}
            </span>
          )}
      </>
    );
  };

  const renderDeviceSelectors = () => (
    <Styled.InternCol>
      <Styled.Label htmlFor="setCam">
        {intl.formatMessage(intlMessages.cameraLabel)}
      </Styled.Label>
      {availableWebcams && availableWebcams.length > 0
        ? (
          <Styled.Select
            id="setCam"
            value={webcamDeviceId || ''}
            onChange={handleSelectWebcam}
          >
            {availableWebcams.map((webcam, index) => (
              <option key={webcam.deviceId} value={webcam.deviceId}>
                {webcam.label || getFallbackLabel(index)}
              </option>
            ))}
          </Styled.Select>
        )
        : (
          <span>
            {intl.formatMessage(intlMessages.webcamNotFoundLabel)}
          </span>
        )}
      {renderQualitySelector()}
    </Styled.InternCol>
  );

  const renderBrightnessInput = () => {
    // @ts-ignore
    const ENABLE_CAMERA_BRIGHTNESS = window.meetingClientSettings.public.app.enableCameraBrightness;
    if (!ENABLE_CAMERA_BRIGHTNESS || cameraAsContent || isCameraAsContentDevice(webcamDeviceId)) return null;

    const origin = brightness <= 100 ? 'left' : 'right';
    const offset = origin === 'left'
      ? (brightness * 100) / 200
      : ((200 - brightness) * 100) / 200;

    return (
      <Styled.InternCol>
        <Styled.Label htmlFor="brightness">
          {intl.formatMessage(intlMessages.brightness)}
        </Styled.Label>
        <div aria-hidden>
          <Styled.MarkerDynamicWrapper>
            <Styled.MarkerDynamic
              ref={brightnessMarker}
              style={{ [origin]: `calc(${offset}% - 1rem)` }}
            >
              {brightness - 100}
            </Styled.MarkerDynamic>
          </Styled.MarkerDynamicWrapper>
        </div>
        <input
          id="brightness"
          style={{ width: '100%' }}
          type="range"
          min={0}
          max={200}
          value={brightness}
          aria-describedby="brightness-slider-desc"
          onChange={(e) => setCameraBrightness(e.target.valueAsNumber)}
          disabled={!isVirtualBackgroundSupported() || isCameraLoading}
        />
        <div style={{ display: 'none' }} id="brightness-slider-desc">
          {intl.formatMessage(intlMessages.sliderDesc)}
        </div>
        <Styled.MarkerWrapper aria-hidden>
          <Styled.Marker>-100</Styled.Marker>
          <Styled.Marker>0</Styled.Marker>
          <Styled.Marker>100</Styled.Marker>
        </Styled.MarkerWrapper>
        <div style={{ display: 'flex', marginTop: '.5rem' }}>
          <BBBCheckbox
            onChange={handleBrightnessAreaChange}
            checked={wholeImageBrightness}
            disabled={!isVirtualBackgroundSupported() || isCameraLoading}
            label={intl.formatMessage(intlMessages.wholeImageBrightnessLabel)}
            slotProps={{ input: { 'aria-describedby': 'whole-image-desc' } }}
          />
          <div id="whole-image-desc" hidden>
            {intl.formatMessage(intlMessages.wholeImageBrightnessDesc)}
          </div>
        </div>
      </Styled.InternCol>
    );
  };

  const renderVirtualBgSelector = () => {
    const initialVirtualBgState = currentVideoStream.current ? {
      type: currentVideoStream.current.virtualBgType,
      name: currentVideoStream.current.virtualBgName,
      uniqueId: currentVideoStream.current.virtualBgUniqueId,
    } : getSessionVirtualBackgroundInfoWithDefault(webcamDeviceId);

    // @ts-ignore
    const { showThumbnails: SHOW_THUMBNAILS = true } = window.meetingClientSettings.public.virtualBackgrounds;

    return (
      <Styled.Fragment>
        <VirtualBgSelector
          handleVirtualBgSelected={handleVirtualBgSelected}
          locked={isCameraLoading}
          showThumbnails={SHOW_THUMBNAILS}
          initialVirtualBgState={initialVirtualBgState}
          isCustomVirtualBackgroundsEnabled={isCustomVirtualBackgroundsEnabled}
          renderSettingsLabel={false}
          hideNotificationToasts={hideNotificationToasts}
          columns={3}
        />
      </Styled.Fragment>
    );
  };

  const shouldShowVirtualBackgroundsTab = isVirtualBackgroundsEnabled
    && !cameraAsContent
    && !isCameraAsContentDevice(webcamDeviceId)
    && isVirtualBackgroundSupported();

  // Each panel must render inside Styled.WebcamTabs (see the modal body) so
  // react-tabs links it to its tab through id/aria-controls/aria-labelledby.
  const renderTabsContent = () => (
    <Styled.ContentCol>
      <Styled.WebcamTabPanel selectedClassName="is-selected">
        <Styled.Col>
          {renderDeviceSelectors()}
          {isVirtualBackgroundSupported() && renderBrightnessInput()}
        </Styled.Col>
      </Styled.WebcamTabPanel>
      {shouldShowVirtualBackgroundsTab && (
        <Styled.WebcamTabPanel selectedClassName="is-selected">
          <Styled.BgnCol>
            {renderVirtualBgSelector()}
          </Styled.BgnCol>
        </Styled.WebcamTabPanel>
      )}
    </Styled.ContentCol>
  );

  const renderContent = () => {
    const Settings = getSettingsSingletonInstance();
    const { animations } = Settings.application;

    const containerStyle = {
      width: '60%',
      height: '25vh',
      display: 'flex',
      justifyContent: 'center',
      alignItems: 'center',
    };

    switch (viewState) {
      case VIEW_STATES.finding:
        return (
          <Styled.Content>
            <Styled.VideoCol>
              <div style={containerStyle}>
                <span>{intl.formatMessage(intlMessages.findingWebcamsLabel)}</span>
                <Styled.FetchingAnimation animations={animations} />
              </div>
            </Styled.VideoCol>
          </Styled.Content>
        );
      case VIEW_STATES.error:
        return (
          <Styled.Content>
            <Styled.VideoCol><div>{deviceError}</div></Styled.VideoCol>
          </Styled.Content>
        );
      case VIEW_STATES.found:
      default:
        return (
          <Styled.Content>
            <Styled.VideoCol>
              {previewError ? (
                <div>{previewError}</div>
              ) : (
                <Styled.VideoPreview
                  mirroredVideo={VideoService.mirrorOwnWebcam()}
                  id="preview"
                  data-test={VideoService.mirrorOwnWebcam() ? 'mirroredVideoPreview' : 'videoPreview'}
                  ref={videoRef}
                  autoPlay
                  playsInline
                  muted
                />
              )}
            </Styled.VideoCol>
            {renderTabsContent()}
          </Styled.Content>
        );
    }
  };

  const getModalTitle = () => (cameraAsContent
    ? intl.formatMessage(intlMessages.cameraAsContentSettingsTitle)
    : intl.formatMessage(intlMessages.webcamSettingsTitle));

  const renderModalContent = () => {
    const shouldDisableButtons = shouldSkipVideoPreview() || !!(deviceError || previewError);
    const shared = isAlreadyShared(webcamDeviceId);
    const showStopAllButton = hasVideoStream && VideoService.isMultipleCamerasEnabled();
    const { isIe } = browserInfo;

    return (
      <>
        {isIe && (
          <Styled.BrowserWarning>
            <FormattedMessage
              id="app.audioModal.unsupportedBrowserLabel"
              description="Warning when someone joins with a browser that isn't supported"
              values={{
                supportedBrowser1: <a href="https://www.google.com/chrome/">Chrome</a>,
                supportedBrowser2: <a href="https://getfirefox.com">Firefox</a>,
              }}
            />
          </Styled.BrowserWarning>
        )}
        {renderContent()}
        <Styled.Footer>
          <Styled.BottomSeparator />
          <Styled.FooterContainer showStopAllButton={showStopAllButton}>
            {showStopAllButton && (
              <Styled.ExtraActions>
                <Styled.ButtonWrapper>
                  <BBButton
                    variant="primary"
                    color="danger"
                    dataTest="stopSharingAllWebcams"
                    label={intl.formatMessage(intlMessages.stopSharingAllLabel)}
                    onClick={handleStopSharingAll}
                    disabled={shouldDisableButtons}
                  />
                </Styled.ButtonWrapper>
              </Styled.ExtraActions>
            )}
            {!shared && camCapReached ? (
              <span>{intl.formatMessage(intlMessages.camCapReached)}</span>
            ) : (
              <div style={{ display: 'flex' }}>
                <Styled.ButtonWrapper>
                  <BBButton
                    variant="secondary"
                    dataTest="cancelSharingWebcam"
                    label={intl.formatMessage(intlMessages.cancelLabel)}
                    onClick={closeModal}
                  />
                </Styled.ButtonWrapper>
                <Styled.ButtonWrapper>
                  <BBButton
                    variant="primary"
                    color={shared ? 'danger' : 'default'}
                    dataTest="startSharingWebcam"
                    label={intl.formatMessage(shared ? intlMessages.stopSharingLabel : intlMessages.startSharingLabel)}
                    onClick={() => {
                      if (shared) {
                        handleStopSharing();
                      } else {
                        handleStartSharing(webcamDeviceId as string);
                        if (isAway) {
                          setAway({
                            variables: {
                              away: false,
                            },
                          });
                        }
                      }
                    }}
                    disabled={isCameraLoading || shouldDisableButtons}
                  />
                </Styled.ButtonWrapper>
              </div>
            )}
          </Styled.FooterContainer>
        </Styled.Footer>
      </>
    );
  };

  const supportWarning = () => (
    <div>
      <Styled.Warning>!</Styled.Warning>
      <Styled.Main>{intl.formatMessage(intlMessages.iOSError)}</Styled.Main>
      <Styled.Text>{intl.formatMessage(intlMessages.iOSErrorDescription)}</Styled.Text>
      <Styled.Text>{intl.formatMessage(intlMessages.iOSErrorRecommendation)}</Styled.Text>
    </div>
  );

  if (isCamLocked === true) return null;

  if (shouldSkipVideoPreview()) {
    return null;
  }

  const allowCloseModal = !!(deviceError || previewError) || !shouldSkipVideoPreview() || forceOpen;

  // @ts-ignore
  const BASE_NAME = window.meetingClientSettings.public.app.basename;
  const WebcamSettingsImg = `${BASE_NAME}/resources/images/webcam_settings.svg`;
  const WebcamBackgroundImg = `${BASE_NAME}/resources/images/webcam_background.svg`;
  const darkThemeState = AppService.isDarkThemeEnabled();

  return (
    <ModalSimple
      onRequestClose={handleProceed}
      contentLabel={intl.formatMessage(intlMessages.webcamSettingsTitle)}
      title={getModalTitle()}
      contentStyle={deviceInfo.isPhone
        ? { minWidth: '100%', minHeight: '100%', borderRadius: 0 }
        : undefined}
      shouldCloseOnOverlayClick={allowCloseModal}
      dataTest="webcamSettingsModal"
      isOpen={isOpen}
      priority={priority}
    >
      <Styled.Container>
        <Styled.WebcamTabs onSelect={setSelectedTab} selectedIndex={selectedTab}>
          <Styled.Header>
            <Styled.WebcamTabList>
              <Styled.WebcamTabSelector selectedClassName="is-selected">
                <Styled.IconSvg src={WebcamSettingsImg} alt="" darkThemeState={darkThemeState} />
                <span id="webcam-settings-title">{getModalTitle()}</span>
              </Styled.WebcamTabSelector>
              {shouldShowVirtualBackgroundsTab && (
                <>
                  <Styled.HeaderSeparator />
                  <Styled.WebcamTabSelector selectedClassName="is-selected">
                    <Styled.IconSvg src={WebcamBackgroundImg} alt="" darkThemeState={darkThemeState} />
                    <span id="backgrounds-title">{intl.formatMessage(intlMessages.webcamVirtualBackgroundTitle)}</span>
                  </Styled.WebcamTabSelector>
                </>
              )}
            </Styled.WebcamTabList>
          </Styled.Header>
          {deviceInfo.hasMediaDevices ? renderModalContent() : supportWarning()}
        </Styled.WebcamTabs>
      </Styled.Container>
    </ModalSimple>
  );
};

export default VideoPreview;
