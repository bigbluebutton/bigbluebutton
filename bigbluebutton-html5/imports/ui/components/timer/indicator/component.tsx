import { useMutation } from '@apollo/client';
import React, {
  useCallback, useEffect, useRef, useState,
} from 'react';
import cx from 'classnames';
import { defineMessages, useIntl } from 'react-intl';
import Styled from './styles';
import Icon from '/imports/ui/components/common/icon/icon-ts/component';
import humanizeSeconds from '/imports/utils/humanizeSeconds';
import useCurrentUser from '/imports/ui/core/hooks/useCurrentUser';
import { layoutSelectInput } from '../../layout/context';
import { Input } from '../../layout/layoutTypes';
import { TIMER_START, TIMER_STOP } from '../mutations';
import useTimer from '/imports/ui/core/hooks/useTimer';
import usePreviousValue from '/imports/ui/hooks/usePreviousValue';
import TooltipContainer from '/imports/ui/components/common/tooltip/container';
import logger from '/imports/startup/client/logger';

const intlMessages = defineMessages({
  muteMusic: {
    id: 'app.timer.muteMusic',
    description: 'Label of the button that mutes the timer music for the current user only',
  },
  hoursSingular: {
    id: 'app.timer.aria.hoursSingular',
    description: 'Accessible timer duration in hours, singular',
  },
  hoursPlural: {
    id: 'app.timer.aria.hoursPlural',
    description: 'Accessible timer duration in hours, plural',
  },
  minutesSingular: {
    id: 'app.timer.aria.minutesSingular',
    description: 'Accessible timer duration in minutes, singular',
  },
  minutesPlural: {
    id: 'app.timer.aria.minutesPlural',
    description: 'Accessible timer duration in minutes, plural',
  },
  secondsSingular: {
    id: 'app.timer.aria.secondsSingular',
    description: 'Accessible timer duration in seconds, singular',
  },
  secondsPlural: {
    id: 'app.timer.aria.secondsPlural',
    description: 'Accessible timer duration in seconds, plural',
  },
  timerRunningModerator: {
    id: 'app.timer.aria.timerRunningModerator',
    description: 'Accessible name for a running timer that a moderator can pause',
  },
  timerStoppedModerator: {
    id: 'app.timer.aria.timerStoppedModerator',
    description: 'Accessible name for a stopped timer that a moderator can start',
  },
  stopwatchRunningModerator: {
    id: 'app.timer.aria.stopwatchRunningModerator',
    description: 'Accessible name for a running stopwatch that a moderator can pause',
  },
  stopwatchStoppedModerator: {
    id: 'app.timer.aria.stopwatchStoppedModerator',
    description: 'Accessible name for a stopped stopwatch that a moderator can start',
  },
  timerRunningAttendee: {
    id: 'app.timer.aria.timerRunningAttendee',
    description: 'Accessible name for a running timer shown to an attendee',
  },
  timerStoppedAttendee: {
    id: 'app.timer.aria.timerStoppedAttendee',
    description: 'Accessible name for a stopped timer shown to an attendee',
  },
  stopwatchRunningAttendee: {
    id: 'app.timer.aria.stopwatchRunningAttendee',
    description: 'Accessible name for a running stopwatch shown to an attendee',
  },
  stopwatchStoppedAttendee: {
    id: 'app.timer.aria.stopwatchStoppedAttendee',
    description: 'Accessible name for a stopped stopwatch shown to an attendee',
  },
});

interface TimerIndicatorProps {
  timePassed: number;
  songTrack: string;
  elapsed?: boolean;
  running: boolean;
  stopwatch: boolean;
  isModerator: boolean;
  sidebarNavigationIsOpen: boolean;
  sidebarContentIsOpen: boolean;
}

const TimerIndicator: React.FC<TimerIndicatorProps> = ({
  timePassed,
  songTrack,
  elapsed,
  running,
  stopwatch,
  isModerator,
  sidebarNavigationIsOpen,
  sidebarContentIsOpen,
}) => {
  const intl = useIntl();
  const timeRef = useRef<HTMLSpanElement>(null);
  const alarm = useRef<HTMLAudioElement>();
  const music = useRef<HTMLAudioElement>();
  const triggered = useRef<boolean>(true);
  const alreadyNotified = useRef<boolean>(false);
  const [startTimerMutation] = useMutation(TIMER_START);
  const [stopTimerMutation] = useMutation(TIMER_STOP);
  // Each participant can silence the music on their own device; nothing is sent to the server
  const [musicMuted, setMusicMuted] = useState<boolean>(false);
  // Whether the current track should be heard on this device right now; read by the loop below
  const musicShouldPlay = useRef<boolean>(false);
  const prevElapsed = usePreviousValue<boolean | undefined>(elapsed);

  const CDN = window.meetingClientSettings.public.app.cdn;
  const BASENAME = window.meetingClientSettings.public.app.basename;
  const HOST = CDN + BASENAME;
  const trackName = window.meetingClientSettings.public.timer.music;
  const MUSIC_VOLUME = window.meetingClientSettings.public.timer.music.volume;

  type ObjectKey = keyof typeof trackName;

  const hasMusicTrack = songTrack !== 'noTrack' && songTrack in trackName;
  const isMusicPlaying = running && hasMusicTrack;

  const startTimer = () => {
    startTimerMutation();
  };

  const stopTimer = () => {
    stopTimerMutation();
  };

  const toggleMusicMuted = useCallback(() => {
    setMusicMuted((muted) => !muted);
  }, []);

  useEffect(() => {
    if (!hasMusicTrack) {
      music.current = undefined;
      return undefined;
    }
    const audio = new Audio(`${HOST}/resources/sounds/${trackName[songTrack as ObjectKey]}.mp3`);
    audio.volume = MUSIC_VOLUME;
    const loopMusic = () => {
      // pause() queues one more timeupdate, so a muted, stopped or replaced track must not restart here
      if (music.current !== audio || !musicShouldPlay.current) return;
      const buffer = 0.19;
      // Start playing the music before it ends to make the loop gapless
      if (audio.currentTime > audio.duration - buffer) {
        audio.currentTime = 0;
        audio.play();
      }
    };
    audio.addEventListener('timeupdate', loopMusic);
    music.current = audio;

    return () => {
      audio.removeEventListener('timeupdate', loopMusic);
      audio.pause();
      if (music.current === audio) music.current = undefined;
    };
  }, [songTrack]);

  // Declared after the effect above, so a track change mid-run creates the new track before it plays
  useEffect(() => {
    musicShouldPlay.current = isMusicPlaying && !musicMuted;
    if (!music.current) return;
    if (musicShouldPlay.current) {
      music.current.play().catch((error) => {
        logger.warn({
          logCode: 'timer_music_play_failed',
          extraInfo: { errorName: error?.name, errorMessage: error?.message },
        }, `Timer music could not be played: ${error?.message}`);
      });
    } else {
      music.current.pause();
    }
  }, [isMusicPlaying, musicMuted, songTrack]);

  useEffect(() => {
    alarm.current = new Audio(`${HOST}/resources/sounds/alarm.mp3`);
  }, []);

  useEffect(() => {
    // Prevent the alarm from triggering for users that join the conference
    // after the timer has elapsed. It only triggers for users that see the
    // elapsed property of timer change from false to true
    if (elapsed && prevElapsed === false) {
      if (!alreadyNotified.current) {
        triggered.current = false;
        alreadyNotified.current = true;
        if (alarm.current) alarm.current.play();
      }
    }
  }, [elapsed]);

  useEffect(() => {
    if (!timeRef.current) {
      musicShouldPlay.current = false;
      if (music.current) music.current.pause();
      if (alarm.current) alarm.current.pause();
    }
  }, [timePassed]);

  useEffect(() => {
    if (running && alreadyNotified.current) {
      alreadyNotified.current = false;
    }
  }, [running]);

  const onClick = running ? stopTimer : startTimer;
  const timeInSeconds = Math.max(0, Math.floor(timePassed / 1000));
  const hours = Math.floor(timeInSeconds / 3600);
  const minutes = Math.floor((timeInSeconds % 3600) / 60);
  const seconds = timeInSeconds % 60;
  const timeParts = [
    hours > 0 && intl.formatMessage(
      hours === 1 ? intlMessages.hoursSingular : intlMessages.hoursPlural,
      { count: hours },
    ),
    minutes > 0 && intl.formatMessage(
      minutes === 1 ? intlMessages.minutesSingular : intlMessages.minutesPlural,
      { count: minutes },
    ),
    (seconds > 0 || timeInSeconds === 0) && intl.formatMessage(
      seconds === 1 ? intlMessages.secondsSingular : intlMessages.secondsPlural,
      { count: seconds },
    ),
  ].filter((part): part is string => Boolean(part));
  const accessibleTime = intl.formatList(timeParts, { type: 'unit' });
  let accessibleMessage = intlMessages.timerStoppedAttendee;
  if (stopwatch && running && isModerator) accessibleMessage = intlMessages.stopwatchRunningModerator;
  else if (stopwatch && running) accessibleMessage = intlMessages.stopwatchRunningAttendee;
  else if (stopwatch && isModerator) accessibleMessage = intlMessages.stopwatchStoppedModerator;
  else if (stopwatch) accessibleMessage = intlMessages.stopwatchStoppedAttendee;
  else if (running && isModerator) accessibleMessage = intlMessages.timerRunningModerator;
  else if (running) accessibleMessage = intlMessages.timerRunningAttendee;
  else if (isModerator) accessibleMessage = intlMessages.timerStoppedModerator;
  const accessibleName = intl.formatMessage(accessibleMessage);

  return (
    <Styled.TimerWrapper
      className={cx('bbb-timer-indicator', { 'bbb-timer-indicator--running': running })}
    >
      <Styled.Timer>
        <Styled.TimerButton
          running={running}
          $disabled={!isModerator}
          hide={sidebarNavigationIsOpen && sidebarContentIsOpen && !running}
          role="button"
          aria-label={accessibleName}
          aria-describedby="timerIndicatorAccessibleTime"
          aria-disabled={!isModerator}
          tabIndex={0}
          onClick={isModerator ? onClick : () => {}}
          className="bbb-timer-indicator__button"
          data-test="timeIndicator"
        >
          <Styled.TimerContent>
            <Styled.TimerIcon>
              <Icon iconName="time" />
            </Styled.TimerIcon>
            <Styled.TimerTime
              aria-hidden
              ref={timeRef}
            >
              {humanizeSeconds(timeInSeconds)}
            </Styled.TimerTime>
          </Styled.TimerContent>
        </Styled.TimerButton>
        <span id="timerIndicatorAccessibleTime" className="sr-only" data-test="timerIndicatorAccessibleTime">
          {accessibleTime}
        </span>
        {isMusicPlaying && (
          <TooltipContainer title={intl.formatMessage(intlMessages.muteMusic)}>
            <Styled.MusicMuteButton
              type="button"
              aria-pressed={musicMuted}
              aria-label={intl.formatMessage(intlMessages.muteMusic)}
              onClick={toggleMusicMuted}
              className="bbb-timer-indicator__music-mute-button"
              data-test="timerMusicMuteButton"
            >
              <Icon iconName={musicMuted ? 'no_audio' : 'volume_level_2'} />
            </Styled.MusicMuteButton>
          </TooltipContainer>
        )}
      </Styled.Timer>
    </Styled.TimerWrapper>
  );
};

const TimerIndicatorContainer: React.FC = () => {
  const { data: currentUser } = useCurrentUser((u) => ({
    isModerator: u.isModerator,
  }));

  const {
    data: timerData,
  } = useTimer(true);

  const sidebarNavigation = layoutSelectInput((i: Input) => i.sidebarNavigation);
  const sidebarContent = layoutSelectInput((i: Input) => i.sidebarContent);
  const sidebarNavigationIsOpen = sidebarNavigation.isOpen;
  const sidebarContentIsOpen = sidebarContent.isOpen;

  const currentTimer = timerData;
  if (!currentTimer?.active) return null;
  const {
    timePassed = 0,
    songTrack,
    elapsed,
    running,
    stopwatch,
  } = currentTimer;

  return (
    <TimerIndicator
      timePassed={timePassed}
      songTrack={songTrack}
      elapsed={elapsed}
      running={running}
      stopwatch={stopwatch}
      isModerator={currentUser?.isModerator ?? false}
      sidebarNavigationIsOpen={sidebarNavigationIsOpen}
      sidebarContentIsOpen={sidebarContentIsOpen}
    />
  );
};

export default TimerIndicatorContainer;
