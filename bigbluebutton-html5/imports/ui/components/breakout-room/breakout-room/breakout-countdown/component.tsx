import React, { useState, useRef, useEffect } from 'react';
import { defineMessages, useIntl } from 'react-intl';
import useTimeSync from '/imports/ui/core/local-states/useTimeSync';
import Styled from '../participant-room/styles';

const intlMessages = defineMessages({
  durationOfBreakout: {
    id: 'app.createBreakoutRoom.durationOfBreakout',
    description: 'Duration of Breakout Room label',
  },
  hoursSingular: {
    id: 'app.timer.aria.hoursSingular',
    description: 'Accessible duration in hours, singular',
  },
  hoursPlural: {
    id: 'app.timer.aria.hoursPlural',
    description: 'Accessible duration in hours, plural',
  },
  minutesSingular: {
    id: 'app.timer.aria.minutesSingular',
    description: 'Accessible duration in minutes, singular',
  },
  minutesPlural: {
    id: 'app.timer.aria.minutesPlural',
    description: 'Accessible duration in minutes, plural',
  },
  secondsSingular: {
    id: 'app.timer.aria.secondsSingular',
    description: 'Accessible duration in seconds, singular',
  },
  secondsPlural: {
    id: 'app.timer.aria.secondsPlural',
    description: 'Accessible duration in seconds, plural',
  },
});

const LABEL_ID = 'breakoutCountdownLabel';
const TIME_ID = 'breakoutCountdownAccessibleTime';

interface BreakoutCountdownProps {
  breakoutDurationInSeconds: number;
  breakoutStartedAt: number;
}

const BreakoutCountdownComponent: React.FC<BreakoutCountdownProps> = ({
  breakoutDurationInSeconds, breakoutStartedAt,
}) => {
  const intl = useIntl();
  const [timeSync] = useTimeSync();
  const timerIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const [remainingTime, setRemainingTime] = useState<number>(0);

  useEffect(() => {
    const calcRemaining = () => {
      const now = Date.now() + timeSync;
      const end = breakoutStartedAt + (breakoutDurationInSeconds * 1000);
      return Math.max(0, Math.floor((end - now) / 1000));
    };

    setRemainingTime(calcRemaining());

    timerIntervalRef.current = setInterval(() => {
      setRemainingTime(calcRemaining());
    }, 1000);

    return () => {
      if (timerIntervalRef.current) clearInterval(timerIntervalRef.current);
    };
  }, [breakoutDurationInSeconds, breakoutStartedAt, timeSync]);

  const hours = Math.floor(remainingTime / 3600);
  const minutes = Math.floor((remainingTime % 3600) / 60);
  const seconds = remainingTime % 60;
  const padNum = (n: number) => n.toString().padStart(2, '0');
  const timeParts = [
    hours > 0 && intl.formatMessage(
      hours === 1 ? intlMessages.hoursSingular : intlMessages.hoursPlural,
      { count: hours },
    ),
    minutes > 0 && intl.formatMessage(
      minutes === 1 ? intlMessages.minutesSingular : intlMessages.minutesPlural,
      { count: minutes },
    ),
    (seconds > 0 || remainingTime === 0) && intl.formatMessage(
      seconds === 1 ? intlMessages.secondsSingular : intlMessages.secondsPlural,
      { count: seconds },
    ),
  ].filter((part): part is string => Boolean(part));
  const accessibleTime = intl.formatList(timeParts, { type: 'unit' });

  return (
    <Styled.TimerSection role="group" aria-labelledby={LABEL_ID} aria-describedby={TIME_ID}>
      <Styled.TimerLabel id={LABEL_ID}>
        {intl.formatMessage(intlMessages.durationOfBreakout)}
      </Styled.TimerLabel>
      <Styled.TimerDisplay data-test="breakoutRemainingTime" aria-hidden>
        {padNum(hours)}
        :
        {padNum(minutes)}
        :
        {padNum(seconds)}
      </Styled.TimerDisplay>
      <span id={TIME_ID} className="sr-only" data-test="breakoutRemainingAccessibleTime">
        {accessibleTime}
      </span>
    </Styled.TimerSection>
  );
};

const BreakoutCountdown = React.memo(BreakoutCountdownComponent);
BreakoutCountdown.displayName = 'BreakoutCountdown';

export default BreakoutCountdown;
