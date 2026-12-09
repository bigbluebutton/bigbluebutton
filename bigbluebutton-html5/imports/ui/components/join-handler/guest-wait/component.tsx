import React, {
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';
import { defineMessages, useIntl } from 'react-intl';
import { LoadingContext } from '../../common/loading-screen/loading-screen-HOC/component';
import { JoinErrorCodeTable } from '/imports/ui/components/meeting-ended/service';
import VisuallyHiddenStyles from '/imports/ui/components/common/visually-hidden/styles';
import useRedirectCountdown from '/imports/ui/core/hooks/useRedirectCountdown';
import Styled from './styles';
import MeetingEndedStyled from '/imports/ui/components/meeting-ended/styles';
import Auth from '/imports/ui/services/auth';

const REDIRECT_TIMEOUT = 15000;
const COUNTDOWN_ID = 'guestDeniedCountdown';
const STAY_BUTTON_ID = 'guestDeniedStayButton';
const LEAVE_BUTTON_ID = 'guestDeniedLeaveButton';
// the countdown is announced again to screen readers once it gets to this many seconds left or fewer
const COUNTDOWN_REMINDER_SECONDS = 10;

export const GUEST_STATUSES = {
  ALLOW: 'ALLOW',
  DENY: 'DENY',
  WAIT: 'WAIT',
};

const intlMessages = defineMessages({
  windowTitle: {
    id: 'app.guest.windowTitle',
    description: 'tab title',
  },
  guestWait: {
    id: 'app.guest.guestWait',
    description: '',
  },
  noSessionToken: {
    id: 'app.guest.noSessionToken',
    description: '',
  },
  guestInvalid: {
    id: 'app.guest.guestInvalid',
    description: '',
  },
  allow: {
    id: 'app.guest.allow',
    description: '',
  },
  [JoinErrorCodeTable.GUEST_DENY]: {
    id: 'app.guest.guestDeny',
    description: '',
  },
  firstPosition: {
    id: 'app.guest.firstPositionInWaitingQueue',
    description: '',
  },
  position: {
    id: 'app.guest.positionInWaitingQueue',
    description: '',
  },
  calculating: {
    id: 'app.guest.calculating',
    description: '',
  },
  messageFromHost: {
    id: 'app.guest.messageFromHost',
    description: 'Label for host message',
    defaultMessage: 'Message from host',
  },
  waitingForApproval: {
    id: 'app.guest.waitingForApproval',
    description: 'Waiting status text',
    defaultMessage: 'Waiting for approval',
  },
  redirectCountdownSingular: {
    id: 'app.guest.redirectCountdownSingular',
    description: 'countdown before a denied guest is taken to the home screen, one second left',
  },
  redirectCountdownPlural: {
    id: 'app.guest.redirectCountdownPlural',
    description: 'countdown before a denied guest is taken to the home screen',
  },
  stayOnPage: {
    id: 'app.guest.stayOnPage',
    description: 'label of the button that stops the automatic redirect of a denied guest',
  },
  leave: {
    id: 'app.guest.leave',
    description: 'label of the button that takes a denied guest to the home screen',
  },
  countdownStopped: {
    id: 'app.guest.countdownStopped',
    description: 'announced to screen readers after a denied guest stops the automatic redirect',
  },
});

interface GuestWaitProps {
  guestStatus: string | null;
  guestLobbyMessage: string | null;
  positionInWaitingQueue: number | null;
  logoutUrl: string;
  meetingName: string;
  clientTitle: string;
}

const GuestWait: React.FC<GuestWaitProps> = (props) => {
  const {
    guestLobbyMessage,
    guestStatus,
    logoutUrl,
    positionInWaitingQueue,
    meetingName,
    clientTitle,
  } = props;

  const intl = useIntl();
  const [animate, setAnimate] = useState(true);
  const [message, setMessage] = useState(intl.formatMessage(intlMessages.guestWait));
  const [positionMessage, setPositionMessage] = useState(intl.formatMessage(intlMessages.calculating));
  const lobbyMessageRef = useRef('');
  const positionInWaitingQueueRef = useRef('');
  const loadingContextInfo = useContext(LoadingContext);
  const showPositionInWaitingQueue = window.meetingClientSettings
    .public.app.showGuestLobbyWaitingQueuePosition !== false;
  const isDenied = guestStatus === GUEST_STATUSES.DENY;
  const [announcement, setAnnouncement] = useState('');

  const leave = useCallback(() => {
    const reasonCode = JoinErrorCodeTable.GUEST_DENY;
    const reason = intl.formatMessage(intlMessages[reasonCode]);
    const url = `${logoutUrl}${logoutUrl.includes('?') ? '&' : '?'}reason=${encodeURIComponent(reason)}&reasonCode=${encodeURIComponent(reasonCode)}`;
    window.location.assign(url);
  }, [intl, logoutUrl]);

  const countdown = useRedirectCountdown(isDenied ? REDIRECT_TIMEOUT : null, leave);

  const countdownMessage = (secondsLeft: number) => (secondsLeft === 1
    ? intl.formatMessage(intlMessages.redirectCountdownSingular)
    : intl.formatMessage(intlMessages.redirectCountdownPlural, { secondsLeft }));

  useEffect(() => {
    // the stay button is described by the countdown, so focusing it reads both
    if (isDenied) document.getElementById(STAY_BUTTON_ID)?.focus();
  }, [isDenied]);

  // armed while more than COUNTDOWN_REMINDER_SECONDS are left: a late timer can skip the exact second,
  // so the reminder goes out once, on the first tick at or below it, with the time actually left
  const reminderArmedRef = useRef(false);
  useEffect(() => {
    if (!countdown.active) {
      reminderArmedRef.current = false;
      return;
    }
    if (countdown.secondsLeft > COUNTDOWN_REMINDER_SECONDS) {
      reminderArmedRef.current = true;
      return;
    }
    if (reminderArmedRef.current) {
      reminderArmedRef.current = false;
      setAnnouncement(countdownMessage(countdown.secondsLeft));
    }
  }, [countdown.active, countdown.secondsLeft]);

  useEffect(() => {
    if (!countdown.stopped) return;
    setAnnouncement(intl.formatMessage(intlMessages.countdownStopped));
    // the stay button is gone: move focus to the button that is left, never to the page body
    document.getElementById(LEAVE_BUTTON_ID)?.focus();
  }, [countdown.stopped]);

  const updateLobbyMessage = useCallback((message: string | null) => {
    if (!message) {
      setMessage(intl.formatMessage(intlMessages.guestWait));
      return;
    }
    if (message !== lobbyMessageRef.current) {
      lobbyMessageRef.current = message;
      if (lobbyMessageRef.current.length !== 0) {
        setMessage(lobbyMessageRef.current);
      } else {
        setMessage(intl.formatMessage(intlMessages.guestWait));
      }
    }
  }, [intl]);

  const updatePositionInWaitingQueue = useCallback((newPositionInWaitingQueue: number) => {
    if (positionInWaitingQueueRef.current !== newPositionInWaitingQueue.toString()) {
      positionInWaitingQueueRef.current = newPositionInWaitingQueue.toString();
      if (positionInWaitingQueueRef.current === '1') {
        setPositionMessage(intl.formatMessage(intlMessages.firstPosition));
      } else {
        setPositionMessage(`${intl.formatMessage(intlMessages.position).trim()} ${positionInWaitingQueueRef.current}`);
      }
    }
  }, [intl]);

  useEffect(() => {
    const lobbyTitle = intl.formatMessage(intlMessages.windowTitle);
    if (meetingName) {
      document.title = `${lobbyTitle} - ${meetingName}`;
      return;
    }
    document.title = lobbyTitle;
  }, [intl, meetingName, clientTitle]);

  useEffect(() => {
    const { sessionToken } = Auth;

    if (loadingContextInfo.isLoading) {
      loadingContextInfo.setLoading(false);
    }

    if (!sessionToken) {
      setAnimate(false);
      setMessage(intl.formatMessage(intlMessages.noSessionToken));
      return;
    }

    if (!guestStatus) {
      setAnimate(false);
      setPositionMessage('');
      setMessage(intl.formatMessage(intlMessages.guestInvalid));
      return;
    }

    if (guestStatus === GUEST_STATUSES.ALLOW) {
      setPositionMessage('');
      updateLobbyMessage(intl.formatMessage(intlMessages.allow));
      setAnimate(false);
      return;
    }

    if (guestStatus === GUEST_STATUSES.DENY) {
      setAnimate(false);
      setPositionMessage('');
      setMessage(intl.formatMessage(intlMessages[JoinErrorCodeTable.GUEST_DENY]));
      return;
    }

    // WAIT
    updateLobbyMessage(guestLobbyMessage || '');
    if (showPositionInWaitingQueue && positionInWaitingQueue) {
      updatePositionInWaitingQueue(positionInWaitingQueue);
    }
  }, [
    guestLobbyMessage,
    guestStatus,
    positionInWaitingQueue,
    intl,
    showPositionInWaitingQueue,
    updateLobbyMessage,
    updatePositionInWaitingQueue,
  ]);

  const hasCustomMessage = guestLobbyMessage && guestLobbyMessage.length > 0;

  return (
    <Styled.Container>
      <Styled.Content id="content">
        <Styled.Heading id="heading">{intl.formatMessage(intlMessages.windowTitle)}</Styled.Heading>
        {showPositionInWaitingQueue && (
          <Styled.Position id="positionInWaitingQueue">
            <p aria-live="polite">{positionMessage}</p>
          </Styled.Position>
        )}
        {hasCustomMessage && (
          <Styled.MessageContainer>
            <Styled.MessageLabel>
              {intl.formatMessage(intlMessages.messageFromHost)}
            </Styled.MessageLabel>
            <Styled.MessageText
              aria-live="polite"
              data-test="guestMessage"
              // eslint-disable-next-line react/no-danger
              dangerouslySetInnerHTML={{ __html: message }}
            />
          </Styled.MessageContainer>
        )}
        {!hasCustomMessage && (
          <p
            aria-live="polite"
            data-test="guestMessage"
            // eslint-disable-next-line react/no-danger
            dangerouslySetInnerHTML={{ __html: message }}
          />
        )}
        {isDenied && (
          <Styled.DeniedActions>
            {countdown.active && (
              <Styled.Countdown id={COUNTDOWN_ID} data-test="guestDeniedCountdown">
                {countdownMessage(countdown.secondsLeft)}
              </Styled.Countdown>
            )}
            <MeetingEndedStyled.Actions>
              {countdown.active && (
                <MeetingEndedStyled.MeetingEndedButton
                  id={STAY_BUTTON_ID}
                  data-test="guestDeniedStay"
                  aria-describedby={COUNTDOWN_ID}
                  onClick={countdown.stop}
                >
                  {intl.formatMessage(intlMessages.stayOnPage)}
                </MeetingEndedStyled.MeetingEndedButton>
              )}
              <MeetingEndedStyled.MeetingEndedButton
                id={LEAVE_BUTTON_ID}
                data-test="guestDeniedLeave"
                onClick={leave}
              >
                {intl.formatMessage(intlMessages.leave)}
              </MeetingEndedStyled.MeetingEndedButton>
            </MeetingEndedStyled.Actions>
          </Styled.DeniedActions>
        )}
        <VisuallyHiddenStyles.VisuallyHidden role="status" data-test="guestDeniedAnnouncement">
          {announcement}
        </VisuallyHiddenStyles.VisuallyHidden>
        {animate && (
          <Styled.WaitingIndicator>
            <Styled.WaitingDot />
            <span>{intl.formatMessage(intlMessages.waitingForApproval)}</span>
          </Styled.WaitingIndicator>
        )}
      </Styled.Content>
    </Styled.Container>
  );
};

export default GuestWait;
