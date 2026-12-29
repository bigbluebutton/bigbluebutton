import React, {
  useEffect,
  useRef,
} from 'react';
import {
  GetBreakoutDataResponse,
  getBreakoutData,
} from './queries';
import logger from '/imports/startup/client/logger';
import useCurrentUser from '/imports/ui/core/hooks/useCurrentUser';
import usePanelClose from '/imports/ui/components/common/panel-header/usePanelClose';
import { PANELS } from '/imports/ui/components/layout/enums';
import useMeeting from '/imports/ui/core/hooks/useMeeting';
import useDeduplicatedSubscription from '/imports/ui/core/hooks/useDeduplicatedSubscription';
import SidebarCreateBreakoutContainer from '../create-breakout-room/sidebar-create-breakout/container';
import RunningBreakoutRoom from './running-room/component';
import ParticipantBreakoutRoom from './participant-room/component';
import connectionStatus from '/imports/ui/core/graphql/singletons/connectionStatus';
import usePreviousValue from '/imports/ui/hooks/usePreviousValue';

const BreakoutRoomContainer: React.FC = () => {
  const {
    data: meetingData,
  } = useMeeting((m) => ({
    audioBridge: m.audioBridge,
    durationInSeconds: m.durationInSeconds,
    createdTime: m.createdTime,
    meetingId: m.meetingId,
    isBreakout: m.isBreakout,
    componentsFlags: m.componentsFlags,
  }));

  const {
    data: currentUserData,
    loading: currentUserLoading,
  } = useCurrentUser((u) => ({
    isModerator: u.isModerator,
    presenter: u.presenter,
    voice: u.voice,
    userId: u.userId,
  }));
  const { closePanel } = usePanelClose(PANELS.BREAKOUT);

  const hasBreakoutRoom = meetingData?.componentsFlags?.hasBreakoutRoom ?? false;
  const prevHasBreakoutRoom = usePreviousValue(hasBreakoutRoom);
  const pendingFocus = useRef<{ origin: Element | null } | null>(null);

  useEffect(() => {
    if (hasBreakoutRoom && !prevHasBreakoutRoom) {
      pendingFocus.current = { origin: document.activeElement };
    }
    if (prevHasBreakoutRoom && !hasBreakoutRoom) {
      pendingFocus.current = null;
      closePanel();
    }
  }, [hasBreakoutRoom, prevHasBreakoutRoom, closePanel]);

  const {
    data: breakoutData,
    loading: breakoutLoading,
    error: breakoutError,
  } = useDeduplicatedSubscription<GetBreakoutDataResponse>(getBreakoutData);

  useEffect(() => {
    const focusRequest = pendingFocus.current;
    if (!focusRequest || breakoutLoading || currentUserLoading
      || breakoutError || !currentUserData || !breakoutData || !meetingData) return;

    pendingFocus.current = null;
    const { activeElement } = document;
    if (activeElement && activeElement !== document.body && activeElement !== focusRequest.origin) return;

    const heading = document.querySelector<HTMLElement>('[data-test="breakoutRoomManagerHeader"]');
    heading?.setAttribute('tabindex', '-1');
    heading?.focus();
  });

  if (
    breakoutLoading
    || currentUserLoading
  ) return null;

  if (breakoutError) {
    connectionStatus.setSubscriptionFailed(true);
    logger.error(
      {
        logCode: 'subscription_Failed',
        extraInfo: {
          error: breakoutError,
        },
      },
      'Subscription failed to load',
    );
    return null;
  }
  if (!currentUserData || !breakoutData || !meetingData) return null; // or loading spinner or error

  const isBreakoutMeeting = meetingData?.isBreakout ?? false;

  if (!hasBreakoutRoom && (currentUserData.isModerator ?? false) && !isBreakoutMeeting) {
    return <SidebarCreateBreakoutContainer />;
  }

  if (hasBreakoutRoom && (currentUserData.isModerator ?? false) && !isBreakoutMeeting) {
    return (
      <RunningBreakoutRoom
        breakouts={breakoutData.breakoutRoom || []}
        userId={currentUserData.userId ?? ''}
        meetingId={meetingData.meetingId ?? ''}
        closePanel={closePanel}
      />
    );
  }

  if (isBreakoutMeeting) {
    return (
      <ParticipantBreakoutRoom
        breakouts={[]}
        meetingId={meetingData.meetingId ?? ''}
        presenter={currentUserData.presenter ?? false}
        userJoinedAudio={(currentUserData?.voice?.joined && !currentUserData?.voice?.deafened) ?? false}
        closePanel={closePanel}
        isInBreakout
        breakoutMeetingId={meetingData.meetingId ?? ''}
      />
    );
  }

  return (
    <ParticipantBreakoutRoom
      breakouts={breakoutData.breakoutRoom || []}
      meetingId={meetingData.meetingId ?? ''}
      presenter={currentUserData.presenter ?? false}
      userJoinedAudio={(currentUserData?.voice?.joined && !currentUserData?.voice?.deafened) ?? false}
      closePanel={closePanel}
    />
  );
};

export default BreakoutRoomContainer;
