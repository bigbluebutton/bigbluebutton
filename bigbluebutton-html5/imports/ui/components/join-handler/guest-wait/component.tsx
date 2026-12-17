import React from 'react';
import { useIntl } from 'react-intl';
import Styled from './styles';
import useGuestWaitState, {
  GUEST_STATUSES,
  GuestWaitStateProps,
  intlMessages,
} from './hooks/useGuestWaitState';

export { GUEST_STATUSES };

const GuestWait: React.FC<GuestWaitStateProps> = (props) => {
  const intl = useIntl();
  const {
    message,
    positionMessage,
    animate,
    hasCustomMessage,
    showPositionInWaitingQueue,
  } = useGuestWaitState(props);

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
