import React, {
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import { useIntl } from 'react-intl';
import VisuallyHiddenStyles from '/imports/ui/components/common/visually-hidden/styles';
import MeetingEndedStyled from '/imports/ui/components/meeting-ended/styles';
import useRedirectCountdown from '/imports/ui/core/hooks/useRedirectCountdown';
import Styled from './styles';
import useGuestWaitState, {
  GUEST_STATUSES,
  GuestWaitStateProps,
  REDIRECT_TIMEOUT,
  intlMessages,
  useGuestDeniedRedirect,
} from './hooks/useGuestWaitState';

export { GUEST_STATUSES };

const COUNTDOWN_ID = 'guestDeniedCountdown';
const STAY_BUTTON_ID = 'guestDeniedStayButton';
const LEAVE_BUTTON_ID = 'guestDeniedLeaveButton';
// the countdown is announced again to screen readers once it gets to this many seconds left or fewer
const COUNTDOWN_REMINDER_SECONDS = 10;

const GuestWait: React.FC<GuestWaitStateProps> = (props) => {
  const intl = useIntl();
  const { guestStatus, logoutUrl } = props;
  // The countdown below owns the redirect of a denied guest, so the hook must not schedule its own.
  const {
    message,
    positionMessage,
    animate,
    hasCustomMessage,
    showPositionInWaitingQueue,
  } = useGuestWaitState({ ...props, redirectOnDeny: false });
  const isDenied = guestStatus === GUEST_STATUSES.DENY;
  const [announcement, setAnnouncement] = useState('');

  const { redirect: leave } = useGuestDeniedRedirect(logoutUrl, false);
  const countdown = useRedirectCountdown(isDenied ? REDIRECT_TIMEOUT : null, leave);

  const countdownMessage = useCallback((secondsLeft: number) => (secondsLeft === 1
    ? intl.formatMessage(intlMessages.redirectCountdownSingular)
    : intl.formatMessage(intlMessages.redirectCountdownPlural, { secondsLeft })), [intl]);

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

  return (
    <Styled.Container>
      <Styled.Content id="content">
        <Styled.Heading id="heading">{intl.formatMessage(intlMessages.windowTitle)}</Styled.Heading>
        {showPositionInWaitingQueue && (
          <Styled.Position id="positionInWaitingQueue">
            <p aria-live="polite">{positionMessage}</p>
          </Styled.Position>
        )}
        <Styled.MessageContainer $hasCustomMessage={Boolean(hasCustomMessage)}>
          {hasCustomMessage && (
            <Styled.MessageLabel>
              {intl.formatMessage(intlMessages.messageFromHost)}
            </Styled.MessageLabel>
          )}
          <Styled.MessageText
            $hasCustomMessage={Boolean(hasCustomMessage)}
            aria-live="polite"
            data-test="guestMessage"
            // eslint-disable-next-line react/no-danger
            dangerouslySetInnerHTML={{ __html: message }}
          />
        </Styled.MessageContainer>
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
