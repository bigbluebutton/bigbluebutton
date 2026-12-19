import React, {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { defineMessages, useIntl } from 'react-intl';
import { isEmpty } from 'radash';
import { ApolloLink, useQuery } from '@apollo/client';
import isURL from 'validator/lib/isURL';
import {
  JoinErrorCodeTable,
  MeetingEndedTable,
  openLearningDashboardUrl,
  setLearningDashboardCookie,
  allowRedirectToLogoutURL,
} from './service';
import { MeetingEndDataResponse, getMeetingEndData } from './queries';
import useAuthData from '/imports/ui/core/local-states/useAuthData';
import Icon from '/imports/ui/components/common/icon/icon-ts/component';
import GenericModal from '/imports/ui/components/common/modal/generic/component';
import Styled from './styles';
import { LoadingContext } from '../common/loading-screen/loading-screen-HOC/component';
import logger from '/imports/startup/client/logger';
import apolloContextHolder from '/imports/ui/core/graphql/apolloContextHolder/apolloContextHolder';
import useMeeting from '../../core/hooks/useMeeting';
import useCurrentUser from '../../core/hooks/useCurrentUser';
import meetingStaticData from '/imports/ui/core/singletons/meetingStaticData';
import { getClientTitle } from '/imports/ui/components/app/document-title-manager/service';
import useRedirectCountdown from '../../core/hooks/useRedirectCountdown';
import VisuallyHiddenStyles from '../common/visually-hidden/styles';

const intlMessage = defineMessages({
  410: {
    id: 'app.meeting.ended',
    description: 'message when meeting is ended',
  },
  403: {
    id: 'app.error.removed',
    description: 'Message to display when user is removed from the conference',
  },
  430: {
    id: 'app.error.meeting.ended',
    description: 'user logged conference',
  },
  'acl-not-allowed': {
    id: 'app.error.removed',
    description: 'Message to display when user is removed from the conference',
  },
  messageEnded: {
    id: 'app.meeting.endedMessage',
    description: 'message saying to go back to home screen',
  },
  messageEndedBreakout: {
    id: 'app.meeting.endedBreakoutMessage',
    description: 'message saying that the button closes the ended breakout room tab',
  },
  messageEndedByUser: {
    id: 'app.meeting.endedByUserMessage',
    description: 'message informing who ended the meeting',
  },
  messageEndedByNoModeratorSingular: {
    id: 'app.meeting.endedByNoModeratorMessageSingular',
    description: 'message informing that the meeting was ended due to no moderator present (singular)',
  },
  messageEndedByNoModeratorPlural: {
    id: 'app.meeting.endedByNoModeratorMessagePlural',
    description: 'message informing that the meeting was ended due to no moderator present (plural)',
  },
  buttonOkay: {
    id: 'app.meeting.endNotification.ok.label',
    description: 'label okay for button',
  },
  confirmDesc: {
    id: 'app.leaveConfirmation.confirmDesc',
    description: 'adds context to confim option',
  },
  redirectCountdownSingular: {
    id: 'app.meeting.redirectCountdownSingular',
    description: 'countdown before the automatic redirect to the home screen, one second left',
  },
  redirectCountdownPlural: {
    id: 'app.meeting.redirectCountdownPlural',
    description: 'countdown before the automatic redirect to the home screen',
  },
  closeTabCountdownSingular: {
    id: 'app.meeting.closeTabCountdownSingular',
    description: 'countdown before an ended breakout room tab closes, one second left',
  },
  closeTabCountdownPlural: {
    id: 'app.meeting.closeTabCountdownPlural',
    description: 'countdown before an ended breakout room tab closes',
  },
  stayOnPage: {
    id: 'app.meeting.stayOnPage',
    description: 'label of the button that stops the automatic redirect',
  },
  countdownStopped: {
    id: 'app.meeting.countdownStopped',
    description: 'announced to screen readers after the automatic redirect is stopped',
  },
  [JoinErrorCodeTable.DUPLICATE_USER]: {
    id: 'app.meeting.logout.duplicateUserEjectReason',
    description: 'message for duplicate users',
  },
  [JoinErrorCodeTable.PERMISSION_FAILED]: {
    id: 'app.meeting.logout.permissionEjectReason',
    description: 'message for whom was kicked by doing something without permission',
  },
  [JoinErrorCodeTable.EJECT_USER]: {
    id: 'app.meeting.logout.ejectedFromMeeting',
    description: 'message when the user is removed by someone',
  },
  [JoinErrorCodeTable.SYSTEM_EJECT_USER]: {
    id: 'app.meeting.logout.ejectedFromMeeting',
    description: 'message when the user is removed by the system',
  },
  [JoinErrorCodeTable.MAX_PARTICIPANTS]: {
    id: 'app.meeting.logout.maxParticipantsReached',
    description: 'message when the user is rejected due to max participants limit',
  },
  [JoinErrorCodeTable.VALIDATE_TOKEN]: {
    id: 'app.meeting.logout.validateTokenFailedEjectReason',
    description: 'invalid auth token',
  },
  [JoinErrorCodeTable.USER_INACTIVITY]: {
    id: 'app.meeting.logout.userInactivityEjectReason',
    description: 'message to whom was kicked by inactivity',
  },
  [JoinErrorCodeTable.BREAKOUT_USER_UNASSIGNED]: {
    id: 'app.meeting.logout.breakoutUserUnassigned',
    description: 'message to whom a moderator took out of a breakout room',
  },
  [JoinErrorCodeTable.BREAKOUT_USER_MOVED]: {
    id: 'app.meeting.logout.breakoutUserMoved',
    description: 'message to whom a moderator moved to another breakout room',
  },
  [JoinErrorCodeTable.USER_LOGGED_OUT]: {
    id: 'app.feedback.title',
    description: 'message to whom was kicked by logging out',
  },
  [JoinErrorCodeTable.BANNED_USER_REJOINING]: {
    id: 'app.error.userBanned',
    description: 'message to whom was banned',
  },
  open_activity_report_btn: {
    id: 'app.learning-dashboard.clickHereToOpen',
    description: 'description of link to open activity report',
  },
  [MeetingEndedTable.ENDED_FROM_API]: {
    id: 'app.meeting.endedFromAPI',
    description: '',
  },
  [MeetingEndedTable.ENDED_WHEN_NOT_JOINED]: {
    id: 'app.meeting.endedWhenNoUserJoined',
    description: '',
  },
  [MeetingEndedTable.ENDED_WHEN_LAST_USER_LEFT]: {
    id: 'app.meeting.endedWhenLastUserLeft',
    description: '',
  },
  [MeetingEndedTable.ENDED_AFTER_USER_LOGGED_OUT]: {
    id: 'app.meeting.endedWhenLastUserLeft',
    description: '',
  },
  [MeetingEndedTable.ENDED_AFTER_EXCEEDING_DURATION]: {
    id: 'app.meeting.endedAfterExceedingDuration',
    description: '',
  },
  [MeetingEndedTable.BREAKOUT_ENDED_EXCEEDING_DURATION]: {
    id: 'app.meeting.breakoutEndedAfterExceedingDuration',
    description: '',
  },
  [MeetingEndedTable.BREAKOUT_ENDED_BY_MOD]: {
    id: 'app.meeting.breakoutEndedByModerator',
    description: '',
  },
  [MeetingEndedTable.ENDED_DUE_TO_NO_AUTHED_USER]: {
    id: 'app.meeting.endedDueNoAuthed',
    description: '',
  },
  [MeetingEndedTable.ENDED_DUE_TO_NO_MODERATOR]: {
    id: 'app.meeting.endedDueNoModerators',
    description: '',
  },
  [MeetingEndedTable.ENDED_DUE_TO_SERVICE_INTERRUPTION]: {
    id: 'app.meeting.endedDueServiceInterruption',
    description: '',
  },
});

interface MeetingEndedContainerProps {
  endedBy: string;
  meetingEndedCode: string;
  joinErrorCode: string;
  isBot: boolean;
}

interface MeetingEndedProps {
  endedBy: string;
  meetingEndedCode: string;
  joinErrorCode: string;
  skipMeetingEnded: boolean;
  learningDashboardAccessToken: string;
  isModerator: boolean;
  logoutUrl: string;
  learningDashboardBase: string;
  isBreakout: boolean;
  allowRedirect: boolean;
}

const MODAL_ID = 'meetingEndedModal';
const CONFIRM_DESCRIPTION_ID = 'meetingEndedConfirmDescription';
const COUNTDOWN_ID = 'meetingEndedCountdown';
const STAY_BUTTON_ID = 'meetingEndedStayButton';
const REDIRECT_BUTTON_ID = 'meetingEndedRedirectButton';
// the countdown is announced again to screen readers once it gets to this many seconds left or fewer
const COUNTDOWN_REMINDER_SECONDS = 10;

// Rendered inside the modal, which mounts its content after the effects of this screen run and then
// focuses the dialog itself
const FocusStayButtonOnMount: React.FC = () => {
  useEffect(() => {
    // the stay button is described by the countdown, so focusing it reads both
    document.getElementById(STAY_BUTTON_ID)?.focus();
  }, []);

  return null;
};

const MeetingEnded: React.FC<MeetingEndedProps> = ({
  endedBy,
  joinErrorCode,
  meetingEndedCode,
  skipMeetingEnded,
  learningDashboardAccessToken,
  isModerator,
  logoutUrl,
  learningDashboardBase,
  isBreakout,
  allowRedirect,
}) => {
  const loadingContextInfo = useContext(LoadingContext);
  const intl = useIntl();
  const [{
    authToken,
    meetingId,
  }] = useAuthData();
  const endMessageCode = meetingEndedCode || joinErrorCode || '410';

  const generateEndMessage = useCallback((endMessageCode: string, endedBy: string) => {
    if (!isEmpty(endedBy)) {
      return intl.formatMessage(intlMessage.messageEndedByUser, { userName: endedBy });
    }

    if (intlMessage[endMessageCode]) {
      return intl.formatMessage(intlMessage[endMessageCode]);
    }
    logger.error(`No meeting end message found for code: ${endMessageCode}`);
    return intl.formatMessage(intlMessage.messageEnded);
  }, []);

  const confirmRedirect = (isBreakout: boolean, allowRedirect: boolean) => {
    if (isBreakout) window.close();
    if (allowRedirect) {
      const reason = generateEndMessage(endMessageCode, endedBy);
      const finalUrl = reason
        ? `${logoutUrl}${logoutUrl.includes('?') ? '&' : '?'}reason=${encodeURIComponent(reason)}&reasonCode=${encodeURIComponent(endMessageCode)}`
        : logoutUrl;
      window.location.href = finalUrl;
    }
  };

  // The automatic redirect only runs when it leads somewhere: to the logout URL, or closing a breakout tab
  const { timeoutBeforeRedirectOnMeetingEnd } = window.meetingClientSettings.public.app;
  const countdown = useRedirectCountdown(
    !skipMeetingEnded && (allowRedirect || isBreakout) ? timeoutBeforeRedirectOnMeetingEnd : null,
    () => confirmRedirect(isBreakout, allowRedirect),
  );

  // isURL forwards allow_numeric_tld to isFQDN, but its types do not declare it.
  // @ts-ignore
  const hasLogoutUrl = isURL(logoutUrl, { allow_numeric_tld: true });
  // in a breakout the button closes the tab, so it is offered even without a logout URL
  const showRedirectButton = isBreakout || (allowRedirect && hasLogoutUrl);

  const footerContent = useMemo(() => {
    if (!allowRedirect && !isBreakout) return null;

    const { locale } = intl;
    const showLearningDashboardButton = !!learningDashboardAccessToken && isModerator
      // Always set cookie in case Dashboard is already opened
      && setLearningDashboardCookie(learningDashboardAccessToken, meetingId, learningDashboardBase) === true;

    if (!showLearningDashboardButton && !countdown.active && !showRedirectButton) return null;

    return (
      <Styled.Footer>
        {showLearningDashboardButton ? (
          <Styled.FooterButton
            variant="secondary"
            iconStart={<Icon iconName="multi_whiteboard" />}
            label={intl.formatMessage(intlMessage.open_activity_report_btn)}
            dataTest="learningDashboardButton"
            onClick={() => openLearningDashboardUrl(learningDashboardAccessToken,
              meetingId,
              authToken,
              learningDashboardBase,
              locale)}
          />
        ) : null}
        {countdown.active ? (
          <Styled.FooterButton
            id={STAY_BUTTON_ID}
            variant="secondary"
            label={intl.formatMessage(intlMessage.stayOnPage)}
            onClick={countdown.stop}
            ariaDescribedBy={COUNTDOWN_ID}
            dataTest="stayOnMeetingEndedPage"
          />
        ) : null}
        {showRedirectButton ? (
          <>
            <Styled.FooterButton
              id={REDIRECT_BUTTON_ID}
              variant="primary"
              label={intl.formatMessage(intlMessage.buttonOkay)}
              onClick={() => confirmRedirect(isBreakout, allowRedirect)}
              ariaDescribedBy={CONFIRM_DESCRIPTION_ID}
              dataTest="redirectButton"
            />
            <VisuallyHiddenStyles.VisuallyHidden id={CONFIRM_DESCRIPTION_ID}>
              {intl.formatMessage(intlMessage.confirmDesc)}
            </VisuallyHiddenStyles.VisuallyHidden>
          </>
        ) : null}
      </Styled.Footer>
    );
  }, [
    learningDashboardAccessToken,
    isModerator,
    meetingId,
    authToken,
    learningDashboardBase,
    showRedirectButton,
    logoutUrl,
    isBreakout,
    allowRedirect,
    countdown.active,
    countdown.stop,
  ]);

  useEffect(() => {
    // Sets Loading to falsed and removes loading splash screen
    loadingContextInfo.setLoading(false);
    // Stops all media tracks
    window.dispatchEvent(new Event('StopAudioTracks'));
    // get the media tag from the session storage
    // @ts-ignore
    const data = window.meetingClientSettings.public.media;
    // get media element and stops it and removes the audio source
    const mediaElement = document.querySelector<HTMLMediaElement>(data.mediaTag);
    if (mediaElement) {
      mediaElement.pause();
      mediaElement.srcObject = null;
    }
    // stops apollo client and removes it connection
    const apolloClient = apolloContextHolder.getClient();
    // stops client queries
    if (apolloClient) {
      apolloClient.stop();
    }

    apolloContextHolder.setShouldRetry(false);

    const ws = apolloContextHolder.getLink();
    // stops client connection after 5 seconds, if made immediately some data is lost
    if (ws) {
      setTimeout(() => {
        // overwrites the link with an empty link
        // if not new connection is made
        apolloClient.setLink(ApolloLink.empty());
        // closes the connection
        ws.dispose();
      }, 5000);
    }
  }, []);

  const [announcement, setAnnouncement] = useState('');

  const countdownMessage = (secondsLeft: number) => {
    if (isBreakout) {
      return secondsLeft === 1
        ? intl.formatMessage(intlMessage.closeTabCountdownSingular)
        : intl.formatMessage(intlMessage.closeTabCountdownPlural, { secondsLeft });
    }
    return secondsLeft === 1
      ? intl.formatMessage(intlMessage.redirectCountdownSingular)
      : intl.formatMessage(intlMessage.redirectCountdownPlural, { secondsLeft });
  };

  useEffect(() => {
    // This screen replaces the app, and with it the title manager: without this the tab keeps
    // naming the view the user was on ("... - Public Chat") or the guest lobby.
    const meetingName = meetingStaticData.hasData() ? meetingStaticData.getMeetingData().name?.trim() : '';
    document.title = [
      getClientTitle(),
      meetingName,
      generateEndMessage(endMessageCode, endedBy),
    ].filter(Boolean).join(' - ');
  }, [endMessageCode, endedBy]);
  // the reminder goes out once per countdown, on its first tick at or below COUNTDOWN_REMINDER_SECONDS, with
  // the time actually left: also when the countdown starts there or a late timer skips the exact second
  const reminderAnnouncedRef = useRef(false);
  useEffect(() => {
    if (!countdown.active) {
      reminderAnnouncedRef.current = false;
      return;
    }
    if (countdown.secondsLeft <= COUNTDOWN_REMINDER_SECONDS && !reminderAnnouncedRef.current) {
      reminderAnnouncedRef.current = true;
      setAnnouncement(countdownMessage(countdown.secondsLeft));
    }
  }, [countdown.active, countdown.secondsLeft]);

  useEffect(() => {
    if (!countdown.stopped) return;
    setAnnouncement(intl.formatMessage(intlMessage.countdownStopped));
    // the stay button is gone: move focus to what is left to do, never to the page body
    const target = document.getElementById(REDIRECT_BUTTON_ID) || document.getElementById(MODAL_ID);
    target?.focus();
  }, [countdown.stopped]);

  if (skipMeetingEnded) {
    confirmRedirect(isBreakout, allowRedirect);
    return <></>; // even though well redirect, return empty component and prevent lint error
  }

  return (
    <Styled.Parent>
      <GenericModal
        id={MODAL_ID}
        isOpen
        onRequestClose={() => {}}
        title={generateEndMessage(endMessageCode, endedBy)}
        hideCloseButton
        shouldCloseOnEsc={false}
        shouldCloseOnOverlayClick={false}
        dataTest="meetingEndedModal"
        footerContent={footerContent}
      >
        <FocusStayButtonOnMount />
        {countdown.active || showRedirectButton ? (
          <Styled.Description>
            {countdown.active ? (
              <div id={COUNTDOWN_ID} data-test="meetingEndedCountdown">
                {countdownMessage(countdown.secondsLeft)}
              </div>
            ) : null}
            {showRedirectButton ? (
              <div>
                {intl.formatMessage(isBreakout ? intlMessage.messageEndedBreakout : intlMessage.messageEnded)}
              </div>
            ) : null}
          </Styled.Description>
        ) : null}
        <VisuallyHiddenStyles.VisuallyHidden role="status" data-test="meetingEndedAnnouncement">
          {announcement}
        </VisuallyHiddenStyles.VisuallyHidden>
      </GenericModal>
    </Styled.Parent>
  );
};

const MeetingEndedContainer: React.FC<MeetingEndedContainerProps> = ({
  endedBy,
  meetingEndedCode,
  joinErrorCode,
  isBot,
}) => {
  const {
    loading: meetingEndLoading,
    error: meetingEndError,
    data: meetingEndData,
  } = useQuery<MeetingEndDataResponse>(getMeetingEndData);

  const {
    data: meetingData,
  } = useMeeting((m) => ({
    isBreakout: m.isBreakout,
  }));

  const {
    data: currentUserData,
    loading: currentUserLoading,
    errors: currentUserErrors,
  } = useCurrentUser((u) => ({
    isModerator: u.isModerator,
    logoutUrl: u.logoutUrl,
  }));

  if (meetingEndLoading || !meetingEndData || currentUserLoading || !currentUserData) {
    return null;
  }

  if (meetingEndError || currentUserErrors) {
    logger.error('Error on fetching meeting end data: ', meetingEndError);
    return (
      <MeetingEnded
        endedBy=""
        joinErrorCode=""
        meetingEndedCode=""
        allowRedirect={false}
        skipMeetingEnded={false}
        learningDashboardAccessToken=""
        isModerator={false}
        logoutUrl=""
        learningDashboardBase=""
        isBreakout={false}
      />
    );
  }

  const {
    user_current,
  } = meetingEndData;
  const {
    isModerator,
    logoutUrl,
  } = currentUserData;

  const {
    learningDashboard,
  } = user_current[0].meeting;

  const {
    skipMeetingEnded,
    learningDashboardBase,
  } = window.meetingClientSettings.public.app;

  const allowRedirect = allowRedirectToLogoutURL(logoutUrl ?? '') && !isBot;

  return (
    <MeetingEnded
      endedBy={endedBy}
      joinErrorCode={joinErrorCode}
      meetingEndedCode={meetingEndedCode}
      allowRedirect={allowRedirect}
      skipMeetingEnded={skipMeetingEnded}
      learningDashboardAccessToken={learningDashboard?.learningDashboardAccessToken}
      isModerator={isModerator ?? false}
      logoutUrl={logoutUrl ?? ''}
      learningDashboardBase={learningDashboardBase}
      isBreakout={meetingData?.isBreakout ?? false}
    />
  );
};

export default MeetingEndedContainer;
