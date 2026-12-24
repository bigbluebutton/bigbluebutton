import React, { useEffect, useRef, useState } from 'react';
import cx from 'classnames';
import { defineMessages, useIntl } from 'react-intl';
import { UserCameraHelperButton } from 'bigbluebutton-html-plugin-sdk';
import { UpdatedDataForUserCameraDomElement } from 'bigbluebutton-html-plugin-sdk/dist/cjs/dom-element-manipulation/user-camera/types';
import Session from '/imports/ui/services/storage/in-memory';
import UserActions from '/imports/ui/components/video-provider/video-list/video-list-item/user-actions/component';
import UserStatus from '/imports/ui/components/video-provider/video-list/video-list-item/user-status/component';
import PinArea from '/imports/ui/components/video-provider/video-list/video-list-item/pin-area/component';
import UserAvatarVideo from '/imports/ui/components/video-provider/video-list/video-list-item/user-avatar/component';
import {
  isStreamStateUnhealthy,
  subscribeToStreamStateChange,
  unsubscribeFromStreamStateChange,
} from '/imports/ui/services/bbb-webrtc-sfu/stream-state-service';
import { getSettingsSingletonInstance } from '/imports/ui/services/settings';
import VideoService from '/imports/ui/components/video-provider/service';
import VideoPreviewService from '/imports/ui/components/video-preview/service';
import Styled from './styles';
import withDragAndDrop from './drag-and-drop/component';
import Auth from '/imports/ui/services/auth';
import { User, VideoItem } from '/imports/ui/components/video-provider/types';
import useCurrentUser from '/imports/ui/core/hooks/useCurrentUser';
import useWhoIsTalking from '/imports/ui/core/hooks/useWhoIsTalking';
import { VIDEO_TYPES } from '/imports/ui/components/video-provider/enums';
import PluginButtonContainer from '../../../plugins/plugin-button/container';
import { UserCameraHelperAreas } from '../../../plugins-engine/extensible-areas/components/user-camera-helper/types';
import PluginMenuActions from './plugin-menu-actions/component';

const intlMessages = defineMessages({
  disableDesc: {
    id: 'app.videoDock.webcamDisableDesc',
  },
});

const VIDEO_CONTAINER_WIDTH_BOUND = 125;
const VIDEO_CONTAINER_PLUGIN_HELPERS_WIDTH_BOUND = 175;

interface VideoListItemProps {
  pluginUserCameraHelperPerPosition: UserCameraHelperAreas;
  isFullscreenContext: boolean;
  setUserCamerasRequestedFromPlugin: React.Dispatch<React.SetStateAction<UpdatedDataForUserCameraDomElement[]>>;
  layoutContextDispatch: (...args: unknown[]) => void;
  isRTL: boolean;
  amIModerator: boolean;
  cameraId: string;
  disabledCams: string[];
  focused: boolean;
  isStream: boolean;
  name: string;
  canFocus: boolean;
  onHandleVideoFocus: ((id: string) => void) | null;
  onVideoItemMount: (ref: HTMLVideoElement) => void;
  onVideoItemUnmount: (stream: string) => void;
  settingsSelfViewDisable: boolean;
  stream: VideoItem;
  makeDragOperations: (userId?: string) => {
    onDragOver: (e: DragEvent) => void,
    onDrop: (e: DragEvent) => void,
    onDragLeave: (e: DragEvent) => void,
  };
  dragging: boolean;
  draggingOver: boolean;
  raisedHandPosition: number;
}

const renderPluginItems = (
  streamId: string, userId: string,
  pluginItems: UserCameraHelperButton[],
  bottom: boolean, right: boolean,
  isVideoSqueezed: boolean, isRTL: boolean,
) => {
  if (pluginItems !== undefined && pluginItems.length > 0) {
    const cameraHelperItemsCountLimit = isVideoSqueezed ? 2 : 3;

    const indexOfSlice = (pluginItems.length <= cameraHelperItemsCountLimit)
      ? cameraHelperItemsCountLimit : cameraHelperItemsCountLimit - 1;
    return (
      <>
        {
          pluginItems.slice(0, indexOfSlice).filter(
            (pluginItem) => (pluginItem.displayFunction?.({ userId, streamId }) ?? true),
          ).map((pluginItem) => {
            const pluginButton = pluginItem;
            const returnComponent = (
              <PluginButtonContainer
                key={`${pluginButton.type}-${pluginButton.id}-${pluginButton.label}`}
                dark
                bottom={bottom}
                right={right}
                icon={pluginButton.icon}
                label={pluginButton.label}
                onClick={({ browserClickEvent }) => pluginButton.onClick({ browserClickEvent, streamId, userId })}
                dataTest={pluginButton.dataTest}
              />
            );
            return returnComponent;
          })
        }
        {pluginItems.length > cameraHelperItemsCountLimit && (
          <PluginMenuActions
            pluginCameraHelperItems={pluginItems.slice(indexOfSlice)}
            userId={userId}
            streamId={streamId}
            isRTL={isRTL}
          />
        )}
      </>
    );
  }
  return (<></>);
};

// The elements that show talking and mute state (these and UserStatus) read it
// themselves, so a flip re-renders them and not the whole tile.
const useTalkingHighlight = (userId: string, hasVoice: boolean) => {
  const { data: talking } = useWhoIsTalking(userId);
  const { animations, webcamBorderHighlightColor } = getSettingsSingletonInstance().application;

  return {
    talking: hasVoice && !!talking,
    animations,
    customHighlight: webcamBorderHighlightColor,
  };
};

interface TalkingContentProps {
  containerRef: React.MutableRefObject<HTMLDivElement | null>;
  userId: string;
  hasVoice: boolean;
  fullscreen: boolean;
  isStream: boolean;
  onMouseEnter: () => void;
  onMouseLeave: () => void;
  onTouchStart: () => void;
  onTouchMove: () => void;
  onDragLeave?: (e: DragEvent) => void;
  onDragOver?: (e: DragEvent) => void;
  onDrop?: (e: DragEvent) => void;
  dragging: boolean;
  draggingOver: boolean;
  children: React.ReactNode;
}

const TalkingContent: React.FC<TalkingContentProps> = ({
  containerRef, userId, hasVoice, ...props
}) => {
  const { talking, animations, customHighlight } = useTalkingHighlight(userId, hasVoice);

  return (
    // @ts-expect-error -> Until everything in Typescript.
    <Styled.Content
      // eslint-disable-next-line react/jsx-props-no-spreading
      {...props}
      className={cx('bbb-webcam', { 'bbb-webcam--talking': talking })}
      ref={containerRef}
      talking={talking}
      customHighlight={customHighlight}
      data-test={talking ? 'webcamItemTalkingUser' : 'webcamItem'}
      animations={animations}
    />
  );
};

interface WebcamConnectingProps {
  user: Partial<User>;
  stream: VideoItem;
  hasVoice: boolean;
  unhealthyStream: boolean;
  squeezed: boolean;
}

const WebcamConnecting: React.FC<WebcamConnectingProps> = ({
  user, stream, hasVoice, unhealthyStream, squeezed,
}) => {
  const { talking, animations, customHighlight } = useTalkingHighlight(stream.userId, hasVoice);

  return (
    <Styled.WebcamConnecting
      data-test={squeezed ? 'webcamConnectingSqueezed' : 'webcamConnecting'}
      animations={animations}
      talking={talking}
      customHighlight={customHighlight}
    >
      <UserAvatarVideo
        user={user}
        stream={stream}
        voiceUser={squeezed ? undefined : { talking }}
        unhealthyStream={unhealthyStream}
        squeezed={squeezed}
      />
    </Styled.WebcamConnecting>
  );
};

// The background on the user's own camera, 'none' without one. Follows the stream's
// swaps, as when a moderator turns virtual backgrounds off, and changes on the same stream.
const useLocalVirtualBackgroundType = (deviceId: string | undefined, isLocal: boolean) => {
  const [type, setType] = useState<string>();

  useEffect(() => {
    if (!isLocal || !deviceId) return undefined;
    const bbbVideoStream = VideoPreviewService.getStream(deviceId);
    if (!bbbVideoStream) return undefined;
    const update = () => setType(bbbVideoStream.virtualBgType);
    update();
    bbbVideoStream.on('streamSwapped', update);
    bbbVideoStream.on('virtualBackgroundChanged', update);
    return () => {
      bbbVideoStream.removeListener('streamSwapped', update);
      bbbVideoStream.removeListener('virtualBackgroundChanged', update);
    };
  }, [deviceId, isLocal]);

  return type;
};

const VideoListItem: React.FC<VideoListItemProps> = (props) => {
  const {
    name, isFullscreenContext, layoutContextDispatch, onHandleVideoFocus,
    cameraId, canFocus, focused, onVideoItemMount, onVideoItemUnmount,
    makeDragOperations, dragging, draggingOver, isRTL, isStream, settingsSelfViewDisable,
    disabledCams, amIModerator, stream, setUserCamerasRequestedFromPlugin,
    pluginUserCameraHelperPerPosition, raisedHandPosition,
  } = props;

  const intl = useIntl();

  const [videoDataLoaded, setVideoDataLoaded] = useState(false);
  const [isStreamHealthy, setIsStreamHealthy] = useState(false);
  const [isMirrored, setIsMirrored] = useState<boolean>(VideoService.mirrorOwnWebcam(stream.userId));
  const [isVideoSqueezed, setIsVideoSqueezed] = useState(false);
  const [isVideoPluginHelperSqueezed, setIsVideoPluginHelperSqueezed] = useState(false);
  const [isSelfViewDisabled, setIsSelfViewDisabled] = useState(false);
  const [isHovered, setIsHovered] = useState(false);

  const isLocalStream = VideoService.isLocalStream(cameraId);
  const virtualBackgroundType = useLocalVirtualBackgroundType(
    stream.type === VIDEO_TYPES.STREAM ? stream.deviceId : undefined,
    isLocalStream,
  );
  const videoTag = useRef<HTMLVideoElement | null>(null);
  const videoContainer = useRef<HTMLDivElement | null>(null);
  const hoverTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    setUserCamerasRequestedFromPlugin((userCamera) => {
      if (videoContainer.current && !userCamera.some((uc) => uc.streamId === cameraId)) {
        userCamera.push({
          streamId: cameraId,
          userCameraDomElement: videoContainer.current,
        });
      }
      return userCamera;
    });
  }, [videoContainer]);

  const videoIsReady = isStreamHealthy && videoDataLoaded && !isSelfViewDisabled;
  const voiceUser = stream.type !== VIDEO_TYPES.CONNECTING ? stream.voice : undefined;
  const raiseHand = (stream.type === VIDEO_TYPES.GRID && stream?.raiseHand)
    || (stream.type === VIDEO_TYPES.STREAM && stream.user?.raiseHand)
    || (stream.type === VIDEO_TYPES.AUDIO_ONLY && stream.user?.raiseHand);
  const { data: currentUser } = useCurrentUser((u) => ({
    userId: u.userId,
    pinned: u.pinned,
    nameSortable: u.nameSortable,
    name: u.name,
    away: u.away,
    disconnected: u.disconnected,
    role: u.role,
    avatar: u.avatar,
    color: u.color,
    presenter: u.presenter,
    clientType: u.clientType,
    raiseHand: u.raiseHand,
    isModerator: u.isModerator,
    reactionEmoji: u.reactionEmoji,
  }));

  let user;
  let streamId = '';
  switch (stream.type) {
    case VIDEO_TYPES.STREAM: {
      user = stream.user;
      streamId = stream.stream;
      break;
    }
    case VIDEO_TYPES.GRID: {
      user = stream;
      break;
    }
    case VIDEO_TYPES.AUDIO_ONLY: {
      user = stream.user;
      streamId = stream.stream;
      break;
    }
    case VIDEO_TYPES.CONNECTING:
    default: {
      user = currentUser ?? {};
      streamId = stream.stream;
      break;
    }
  }

  const onStreamStateChange = (e: CustomEvent) => {
    const { streamState } = e.detail;
    const newHealthState = !isStreamStateUnhealthy(streamState);
    e.stopPropagation();
    setIsStreamHealthy(newHealthState);
    // A healthy report may be a fresh attach with nothing decoded yet (a new
    // srcObject resets readyState); the element's events set the flag back
    // when a frame lands.
    if (newHealthState && videoTag.current) {
      setVideoDataLoaded(videoTag.current.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA);
    }
  };

  const onCanPlay = () => setVideoDataLoaded(true);

  const onLoadedData = () => {
    setVideoDataLoaded(true);
    window.dispatchEvent(new Event('resize'));

    /* used when re-sharing cameras after leaving a breakout room.
    it is needed in cases where the user has more than one active camera
    so we only share the second camera after the first
    has finished loading (can't share more than one at the same time) */
    Session.setItem('canConnect', true);
  };

  // component did mount
  useEffect(() => {
    const isAudioOnly = stream.type === VIDEO_TYPES.AUDIO_ONLY;
    const pluginSqueezedResizeObserver = new ResizeObserver((entry) => {
      if (entry && entry[0]?.contentRect?.width < VIDEO_CONTAINER_PLUGIN_HELPERS_WIDTH_BOUND) {
        return setIsVideoPluginHelperSqueezed(true);
      }
      return setIsVideoPluginHelperSqueezed(false);
    });
    const resizeObserver = new ResizeObserver((entry) => {
      if (entry && entry[0]?.contentRect?.width < VIDEO_CONTAINER_WIDTH_BOUND) {
        return setIsVideoSqueezed(true);
      }
      return setIsVideoSqueezed(false);
    });

    if (!isAudioOnly) {
      subscribeToStreamStateChange(cameraId, onStreamStateChange);
      onVideoItemMount(videoTag.current!);
      videoTag?.current?.addEventListener('loadeddata', onLoadedData);
      videoTag?.current?.addEventListener('canplay', onCanPlay);
    }

    if (videoContainer.current) {
      resizeObserver.observe(videoContainer.current);
      pluginSqueezedResizeObserver.observe(videoContainer.current);
    }

    return () => {
      if (!isAudioOnly) {
        videoTag?.current?.removeEventListener('loadeddata', onLoadedData);
        videoTag?.current?.removeEventListener('canplay', onCanPlay);
      }
      pluginSqueezedResizeObserver.disconnect();
      resizeObserver.disconnect();
    };
  }, []);

  // component will mount
  useEffect(() => {
    const playElement = (elem: HTMLVideoElement) => {
      if (elem.paused) {
        elem.play().catch((error) => {
          // NotAllowedError equals autoplay issues, fire autoplay handling event
          if (error.name === 'NotAllowedError') {
            const tagFailedEvent = new CustomEvent('videoPlayFailed', { detail: { mediaElement: elem } });
            window.dispatchEvent(tagFailedEvent);
          }
        });
      }
    };
    if (!isSelfViewDisabled && videoDataLoaded) {
      playElement(videoTag.current!);
    }
    if ((isSelfViewDisabled && stream.userId === Auth.userID) || disabledCams?.includes(cameraId)) {
      videoTag.current?.pause?.();
    }
  }, [isSelfViewDisabled, videoDataLoaded]);

  // component will unmount
  useEffect(() => () => {
    const isAudioOnly = stream.type === VIDEO_TYPES.AUDIO_ONLY;
    if (!isAudioOnly) {
      unsubscribeFromStreamStateChange(cameraId, onStreamStateChange);
      onVideoItemUnmount(cameraId);
    }
    if (hoverTimeoutRef.current) clearTimeout(hoverTimeoutRef.current);
  }, []);

  useEffect(() => {
    setIsSelfViewDisabled(settingsSelfViewDisable);
  }, [settingsSelfViewDisable]);

  const renderSqueezedButton = () => (
    <>
      <UserActions
        name={name}
        stream={stream}
        videoContainer={videoContainer}
        isVideoSqueezed={isVideoSqueezed}
        cameraId={cameraId}
        canFocus={canFocus}
        onHandleVideoFocus={onHandleVideoFocus}
        focused={focused}
        onHandleMirror={() => setIsMirrored((value) => !value)}
        isMirrored={isMirrored}
        isRTL={isRTL}
        isStream={isStream}
        onHandleDisableCam={() => setIsSelfViewDisabled((value) => !value)}
        isSelfViewDisabled={isSelfViewDisabled}
        amIModerator={amIModerator}
        isFullscreenContext={isFullscreenContext}
        layoutContextDispatch={layoutContextDispatch}
      />
      <Styled.SqueezedStatus>
        <UserStatus
          voiceUser={voiceUser}
          user={user}
          stream={stream}
        />
      </Styled.SqueezedStatus>
    </>
  );

  const renderSqueezedName = () => (
    <Styled.BottomBar>
      <Styled.SqueezedName>{name}</Styled.SqueezedName>
    </Styled.BottomBar>
  );

  const renderRaiseHandElement = () => {
    if (!raiseHand) return null;

    return (
      <Styled.RaiseHand data-test="webcamItemRaisedHand">
        {raisedHandPosition > 0 && <Styled.RaiseHandNumber>{raisedHandPosition}</Styled.RaiseHandNumber>}
        <Styled.RaiseHandEmoji>✋</Styled.RaiseHandEmoji>
      </Styled.RaiseHand>
    );
  };

  const renderWebcamConnecting = () => (
    <WebcamConnecting
      user={user}
      stream={stream}
      hasVoice={!!voiceUser}
      unhealthyStream={videoDataLoaded && !isStreamHealthy}
      squeezed={false}
    />
  );

  const renderWebcamConnectingSqueezed = () => (
    <WebcamConnecting
      user={user}
      stream={stream}
      hasVoice={!!voiceUser}
      unhealthyStream={videoDataLoaded && !isStreamHealthy}
      squeezed
    />
  );

  const renderDefaultButtons = () => (
    <>
      <Styled.TopBar>
        <PinArea
          stream={stream}
          amIModerator={amIModerator}
        />
        {renderRaiseHandElement()}
      </Styled.TopBar>
      <Styled.BottomBar>
        <UserActions
          name={name}
          stream={stream}
          cameraId={cameraId}
          canFocus={canFocus}
          onHandleVideoFocus={onHandleVideoFocus}
          focused={focused}
          onHandleMirror={() => setIsMirrored((value) => !value)}
          isMirrored={isMirrored}
          isRTL={isRTL}
          isStream={isStream}
          onHandleDisableCam={() => setIsSelfViewDisabled((value) => !value)}
          isSelfViewDisabled={isSelfViewDisabled}
          amIModerator={amIModerator}
          videoContainer={videoContainer}
          isFullscreenContext={isFullscreenContext}
          layoutContextDispatch={layoutContextDispatch}
        />
        <UserStatus
          voiceUser={voiceUser}
          user={user}
          stream={stream}
        />
      </Styled.BottomBar>
    </>
  );

  const renderCameraHelperButtons = () => {
    const {
      userCameraHelperTopLeft: topLeftPluginItems,
      userCameraHelperTopRight: topRightPluginItems,
      userCameraHelperBottomLeft: bottomLeftPluginItems,
      userCameraHelperBottomRight: bottomRightPluginItems,
    } = pluginUserCameraHelperPerPosition;
    const { userId } = stream;

    // when squeezed we move the bottom left items to top right and vice versa
    const topRightPluginItemsRender = isVideoSqueezed
      ? []
      : [...(topRightPluginItems ?? []), ...(bottomLeftPluginItems ?? [])];
    const topLeftPluginItemsRender = topLeftPluginItems;
    const bottomRightPluginItemsRender = bottomRightPluginItems;
    const bottomLeftPluginItemsRender = !isVideoSqueezed
      ? []
      : [...(bottomLeftPluginItems ?? []), ...(topRightPluginItems ?? [])];
    return (
      <>
        <Styled.UserCameraButtonsContainerWrapper
          positionYAxis="top"
          positionXAxis="left"
        >
          {renderPluginItems(
            cameraId, userId, topLeftPluginItemsRender, false, false, isVideoPluginHelperSqueezed, isRTL,
          )}
        </Styled.UserCameraButtonsContainerWrapper>
        <Styled.UserCameraButtonsContainerWrapper
          positionYAxis="top"
          positionXAxis="right"
        >
          {renderPluginItems(
            cameraId, userId, topRightPluginItemsRender, false, true, isVideoPluginHelperSqueezed, isRTL,
          )}
        </Styled.UserCameraButtonsContainerWrapper>
        <Styled.UserCameraButtonsContainerWrapper
          positionYAxis="bottom"
          positionXAxis="left"
        >
          {renderPluginItems(
            cameraId, userId, bottomLeftPluginItemsRender, true, false, isVideoPluginHelperSqueezed, isRTL,
          )}
        </Styled.UserCameraButtonsContainerWrapper>
        <Styled.UserCameraButtonsContainerWrapper
          positionYAxis="bottom"
          positionXAxis="right"
        >
          {renderPluginItems(
            cameraId, userId, bottomRightPluginItemsRender, true, true, isVideoPluginHelperSqueezed, isRTL,
          )}
        </Styled.UserCameraButtonsContainerWrapper>
      </>
    );
  };

  const {
    onDragLeave,
    onDragOver,
    onDrop,
  } = makeDragOperations(stream.userId);

  return (
    <TalkingContent
      containerRef={videoContainer}
      userId={stream.userId}
      hasVoice={!!voiceUser}
      fullscreen={isFullscreenContext}
      isStream={isStream && stream.type !== VIDEO_TYPES.AUDIO_ONLY}
      onMouseEnter={() => {
        if (!isVideoSqueezed) return;
        if (hoverTimeoutRef.current) clearTimeout(hoverTimeoutRef.current);
        setIsHovered(true);
      }}
      onMouseLeave={() => {
        if (!isVideoSqueezed) return;
        setIsHovered(false);
      }}
      onTouchStart={() => {
        if (!isVideoSqueezed) return;
        if (hoverTimeoutRef.current) clearTimeout(hoverTimeoutRef.current);
        hoverTimeoutRef.current = setTimeout(() => {
          setIsHovered(true);
          hoverTimeoutRef.current = setTimeout(() => setIsHovered(false), 3000);
        }, 300);
      }}
      onTouchMove={() => {
        if (!isVideoSqueezed) return;
        if (hoverTimeoutRef.current) clearTimeout(hoverTimeoutRef.current);
        setIsHovered(false);
      }}
      {...{
        onDragLeave,
        onDragOver,
        onDrop,
        dragging,
        draggingOver,
      }}
    >
      {stream.type !== VIDEO_TYPES.AUDIO_ONLY && (
        <Styled.VideoContainer
          className="videoContainer"
          data-stream={streamId}
          $selfViewDisabled={(isSelfViewDisabled && stream.userId === Auth.userID)
            || disabledCams.includes(cameraId)}
        >
          <Styled.Video
            mirrored={isMirrored}
            unhealthyStream={videoDataLoaded && !isStreamHealthy}
            data-test={isMirrored ? 'mirroredVideoContainer' : 'videoContainer'}
            data-current-user-stream={stream.userId === Auth.userID ? 'true' : 'false'}
            data-local-stream={isLocalStream ? 'true' : 'false'}
            data-virtual-background={virtualBackgroundType}
            ref={videoTag}
            muted
            autoPlay
            playsInline
          />
        </Styled.VideoContainer>
      )}

      {isStream && ((isSelfViewDisabled && stream.userId === Auth.userID)
      || disabledCams.includes(cameraId)) && (
        <Styled.VideoDisabled>
          {intl.formatMessage(intlMessages.disableDesc)}
        </Styled.VideoDisabled>
      )}

      {isVideoSqueezed ? renderSqueezedButton() : renderDefaultButtons()}
      {isVideoSqueezed && isHovered && renderSqueezedName()}
      {stream.type === VIDEO_TYPES.AUDIO_ONLY && (
        isVideoSqueezed ? renderWebcamConnectingSqueezed() : renderWebcamConnecting()
      )}
      {!videoIsReady && (!isSelfViewDisabled || !isStream) && stream.type !== VIDEO_TYPES.AUDIO_ONLY && (
        isVideoSqueezed ? renderWebcamConnectingSqueezed() : renderWebcamConnecting()
      )}
      {((isSelfViewDisabled && stream.userId === Auth.userID) || disabledCams.includes(cameraId))
      && renderWebcamConnecting()}
      {stream.type !== VIDEO_TYPES.AUDIO_ONLY && renderCameraHelperButtons()}
    </TalkingContent>
  );
};

// DragAndDrop re-renders for its own confirmation modal, registered on mount,
// and passes the item the same props again.
// @ts-expect-error -> Until everything in Typescript.
export default withDragAndDrop(React.memo(VideoListItem));
