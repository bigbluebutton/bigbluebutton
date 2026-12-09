import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { defineMessages, useIntl } from 'react-intl';
import { useMutation } from '@apollo/client';
import Styled from '../styles';
import {
  TIMER_RESET,
  TIMER_SET_TIME,
} from '../../mutations';
import humanizeSeconds from '/imports/utils/humanizeSeconds';
import TimerSingleton from '/imports/ui/core/singletons/timer';
import TooltipContainer from '/imports/ui/components/common/tooltip/container';
import {
  formatPresetLabel,
  getNextPresetIndex,
  getPrevPresetIndex,
  getVisiblePresets,
  incrementTimeUnit,
  decrementTimeUnit,
  convertSecondsToTime,
  addTimeWithBounds,
} from '../../service';

const MILLI_IN_HOUR = 3600000;
const MILLI_IN_MINUTE = 60000;
const MILLI_IN_SECOND = 1000;

const intlMessages = defineMessages({
  hours: {
    id: 'app.timer.hours',
    description: 'Timer hours label',
  },
  minutes: {
    id: 'app.timer.minutes',
    description: 'Timer minutes label',
  },
  seconds: {
    id: 'app.timer.seconds',
    description: 'Timer seconds label',
  },
  presetHours: {
    id: 'app.timer.preset.hours',
    description: 'Preset label for hours with abbreviation (e.g., 1h)',
  },
  presetMinutes: {
    id: 'app.timer.preset.minutes',
    description: 'Preset label for minutes with abbreviation (e.g., 5min)',
  },
  presetsLabel: {
    id: 'app.timer.presets.label',
    description: 'Visible label explaining that presets set the timer duration',
  },
  setTimerTo: {
    id: 'app.timer.aria.setTo',
    description: 'Aria label for preset buttons: Set timer to {label}',
  },
  prevPreset: {
    id: 'app.timer.aria.prevPreset',
    description: 'Aria label: Previous preset',
  },
  nextPreset: {
    id: 'app.timer.aria.nextPreset',
    description: 'Aria label: Next preset',
  },
  decrementHours: {
    id: 'app.timer.aria.decrementHours',
    description: 'Aria label: Decrease hours by {amount}',
  },
  incrementHours: {
    id: 'app.timer.aria.incrementHours',
    description: 'Aria label: Increase hours by {amount}',
  },
  decrementMinutes: {
    id: 'app.timer.aria.decrementMinutes',
    description: 'Aria label: Decrease minutes by {amount}',
  },
  incrementMinutes: {
    id: 'app.timer.aria.incrementMinutes',
    description: 'Aria label: Increase minutes by {amount}',
  },
  decrementSeconds: {
    id: 'app.timer.aria.decrementSeconds',
    description: 'Aria label: Decrease seconds by {amount}',
  },
  incrementSeconds: {
    id: 'app.timer.aria.incrementSeconds',
    description: 'Aria label: Increase seconds by {amount}',
  },
  addTime: {
    id: 'app.timer.aria.addTime',
    description: 'Aria label: Add {time} to timer',
  },
  addTimeName: {
    id: 'app.timer.aria.addTimeName',
    description: 'Accessible name for quick-add buttons: visible label followed by the action',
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
});

export interface TimerTimeSectionProps {
  stopwatch: boolean;
  running: boolean;
  time: number;
  isPaused: boolean;
  onSyncLocalTime?: (h: number, m: number, s: number) => void;
}

const TimerTimeSectionComponent: React.FC<TimerTimeSectionProps> = ({
  stopwatch,
  running,
  time,
  isPaused,
  onSyncLocalTime,
}) => {
  const intl = useIntl();
  const [timerSetTime] = useMutation(TIMER_SET_TIME);
  const [timerReset] = useMutation(TIMER_RESET);

  const TIMER_CONFIG = window.meetingClientSettings.public.timer;
  const MAX_HOURS = TIMER_CONFIG.maxHours;
  const PRESET_SECONDS = TIMER_CONFIG.presets;
  const QUICK_ADD_BUTTONS: number[] = Array.isArray(TIMER_CONFIG.quickAddButtons)
    ? TIMER_CONFIG.quickAddButtons.filter((item): item is number => typeof item === 'number' && item > 0)
    : [30, 60, 300];

  // Local subscription to TimerSingleton — isolated tick, does not bubble up
  const [timePassed, setTimePassed] = useState<number>(0);
  useEffect(() => {
    return TimerSingleton.subscribe((newTimePassed) => {
      setTimePassed(newTimePassed);
    });
  }, []);

  const timeInSeconds = Math.max(0, Math.floor(timePassed / 1000));
  const serverHours = Math.floor(timeInSeconds / 3600);
  const serverMinutes = Math.floor((timeInSeconds % 3600) / 60);
  const serverSeconds = timeInSeconds % 60;

  const formatAccessibleDuration = (totalSeconds: number) => {
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;
    const timeParts = [
      hours > 0 && intl.formatMessage(
        hours === 1 ? intlMessages.hoursSingular : intlMessages.hoursPlural,
        { count: hours },
      ),
      minutes > 0 && intl.formatMessage(
        minutes === 1 ? intlMessages.minutesSingular : intlMessages.minutesPlural,
        { count: minutes },
      ),
      (seconds > 0 || totalSeconds === 0) && intl.formatMessage(
        seconds === 1 ? intlMessages.secondsSingular : intlMessages.secondsPlural,
        { count: seconds },
      ),
    ].filter((part): part is string => Boolean(part));

    return intl.formatList(timeParts, { type: 'unit' });
  };

  const [focusedUnit, setFocusedUnit] = useState<'hours' | 'minutes' | 'seconds' | null>(null);
  const [localHours, setLocalHours] = useState(0);
  const [localMinutes, setLocalMinutes] = useState(0);
  const [localSeconds, setLocalSeconds] = useState(0);
  const hoursInputRef = useRef<HTMLInputElement>(null);
  const minutesInputRef = useRef<HTMLInputElement>(null);
  const secondsInputRef = useRef<HTMLInputElement>(null);
  const syncTimeoutRef = useRef<NodeJS.Timeout | null>(null);

  const [currentPresetIndex, setCurrentPresetIndex] = useState(0);
  const totalPresets = PRESET_SECONDS.length;

  // Sync local state with server state when stopped
  useEffect(() => {
    if (!running) {
      setLocalHours(serverHours);
      setLocalMinutes(serverMinutes);
      setLocalSeconds(serverSeconds);
    }
  }, [serverHours, serverMinutes, serverSeconds, running]);

  const syncTimeWithBackend = useCallback((h: number, m: number, s: number) => {
    let validSeconds = s;
    if (!stopwatch && h === 0 && m === 0 && s === 0) {
      validSeconds = 1;
    }

    const newTimeInMillis = (h * MILLI_IN_HOUR)
      + (m * MILLI_IN_MINUTE)
      + (validSeconds * MILLI_IN_SECOND);

    if (newTimeInMillis !== time) {
      timerSetTime({ variables: { time: newTimeInMillis } });
      if (isPaused) {
        timerReset();
      }
    }

    if (onSyncLocalTime) {
      onSyncLocalTime(h, m, validSeconds);
    }
  }, [time, timerSetTime, stopwatch, isPaused, timerReset, onSyncLocalTime]);

  const handleHoursChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const value = parseInt(event.target.value || '0', 10);
    if (Number.isNaN(value)) return;
    setLocalHours(Math.max(0, Math.min(value, MAX_HOURS)));
  };

  const handleHoursBlur = () => {
    setFocusedUnit(null);
    syncTimeWithBackend(localHours, localMinutes, localSeconds);
  };

  const handleMinutesChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const value = parseInt(event.target.value || '0', 10);
    if (Number.isNaN(value)) return;
    if (value >= 60) {
      const carryOver = Math.floor(value / 60);
      const newMinutes = value % 60;
      const newHours = Math.min(localHours + carryOver, MAX_HOURS);
      setLocalHours(newHours);
      setLocalMinutes(newMinutes);
      hoursInputRef.current?.focus();
      hoursInputRef.current?.select();
    } else {
      setLocalMinutes(Math.max(0, Math.min(value, 59)));
    }
  };

  const handleMinutesBlur = () => {
    setFocusedUnit(null);
    syncTimeWithBackend(localHours, localMinutes, localSeconds);
  };

  const handleSecondsChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const value = parseInt(event.target.value || '0', 10);
    if (Number.isNaN(value)) return;
    if (value >= 60) {
      const newSeconds = value % 60;
      const totalMinutes = localMinutes + Math.floor(value / 60);
      const additionalHours = Math.floor(totalMinutes / 60);
      const newMinutes = totalMinutes % 60;
      const newHours = Math.min(localHours + additionalHours, MAX_HOURS);
      setLocalHours(newHours);
      setLocalMinutes(newMinutes);
      setLocalSeconds(newSeconds);
      minutesInputRef.current?.focus();
      minutesInputRef.current?.select();
    } else {
      setLocalSeconds(Math.max(0, Math.min(value, 59)));
    }
  };

  const handleSecondsBlur = () => {
    setFocusedUnit(null);
    syncTimeWithBackend(localHours, localMinutes, localSeconds);
  };

  const changeTime = useCallback((amountInSeconds: number) => {
    if (running) return;

    const { hours: h, minutes: m, seconds: s } = addTimeWithBounds(
      localHours,
      localMinutes,
      localSeconds,
      amountInSeconds,
      MAX_HOURS,
    );

    setLocalHours(h);
    setLocalMinutes(m);
    setLocalSeconds(s);
    syncTimeWithBackend(h, m, s);
  }, [running, localHours, localMinutes, localSeconds, syncTimeWithBackend, MAX_HOURS]);

  const setAbsoluteTime = useCallback((totalSeconds: number) => {
    if (running) return;
    const { hours: h, minutes: m, seconds: s } = convertSecondsToTime(totalSeconds);
    setLocalHours(h);
    setLocalMinutes(m);
    setLocalSeconds(s);
    syncTimeWithBackend(h, m, s);
  }, [running, syncTimeWithBackend]);

  const nextPreset = useCallback(() => {
    setCurrentPresetIndex(getNextPresetIndex(currentPresetIndex, totalPresets));
  }, [currentPresetIndex, totalPresets]);

  const prevPreset = useCallback(() => {
    setCurrentPresetIndex(getPrevPresetIndex(currentPresetIndex, totalPresets));
  }, [currentPresetIndex, totalPresets]);

  const visiblePresets = useMemo(
    () => getVisiblePresets(currentPresetIndex, PRESET_SECONDS),
    [currentPresetIndex, PRESET_SECONDS],
  );

  const incUnit = useCallback((unit: 'hours' | 'minutes' | 'seconds') => {
    if (running) return;

    const { hours: newHours, minutes: newMinutes, seconds: newSeconds } = incrementTimeUnit(
      localHours,
      localMinutes,
      localSeconds,
      unit,
      MAX_HOURS,
    );

    setLocalHours(newHours);
    setLocalMinutes(newMinutes);
    setLocalSeconds(newSeconds);
    setFocusedUnit(unit);

    if (syncTimeoutRef.current) clearTimeout(syncTimeoutRef.current);
    syncTimeoutRef.current = setTimeout(() => {
      syncTimeWithBackend(newHours, newMinutes, newSeconds);
      setFocusedUnit(null);
      syncTimeoutRef.current = null;
    }, 1000);
  }, [running, localHours, localMinutes, localSeconds, syncTimeWithBackend, MAX_HOURS]);

  const decUnit = useCallback((unit: 'hours' | 'minutes' | 'seconds') => {
    if (running) return;

    const { hours: newHours, minutes: newMinutes, seconds: newSeconds } = decrementTimeUnit(
      localHours,
      localMinutes,
      localSeconds,
      unit,
    );

    setLocalHours(newHours);
    setLocalMinutes(newMinutes);
    setLocalSeconds(newSeconds);
    setFocusedUnit(unit);

    if (syncTimeoutRef.current) clearTimeout(syncTimeoutRef.current);
    syncTimeoutRef.current = setTimeout(() => {
      syncTimeWithBackend(newHours, newMinutes, newSeconds);
      setFocusedUnit(null);
      syncTimeoutRef.current = null;
    }, 1000);
  }, [running, localHours, localMinutes, localSeconds, syncTimeWithBackend]);

  if (stopwatch) {
    return (
      <>
        <Styled.TimerCurrent
          data-test="stopwatchCurrent"
          aria-hidden
        >
          {humanizeSeconds(timeInSeconds)}
        </Styled.TimerCurrent>
        <span className="sr-only" data-test="stopwatchAccessibleTime">
          {formatAccessibleDuration(timeInSeconds)}
        </span>
      </>
    );
  }

  return (
    <>
      <Styled.TimerPresets role="group" aria-labelledby="timer-presets-label">
        <Styled.TimerPresetsLabel id="timer-presets-label">
          {intl.formatMessage(intlMessages.presetsLabel)}
        </Styled.TimerPresetsLabel>
        <Styled.TimerPresetsRow>
          <Styled.PresetArrowButton
            role="button"
            aria-label={intl.formatMessage(intlMessages.prevPreset)}
            color="default"
            icon="left_arrow"
            size="sm"
            onClick={prevPreset}
            disabled={running}
            hideLabel
            data-test="prevPreset"
          />
          <Styled.TimerPresetOptions>
            {visiblePresets.map(({ secs, idx }) => (
              <Styled.TimerAdjustmentButton
                key={`preset-${secs}-${idx}`}
                onClick={() => setAbsoluteTime(secs)}
                disabled={running}
                aria-label={intl.formatMessage(
                  intlMessages.setTimerTo,
                  { label: formatPresetLabel(secs) },
                )}
                data-test={`preset-${secs}`}
              >
                {formatPresetLabel(secs)}
              </Styled.TimerAdjustmentButton>
            ))}
          </Styled.TimerPresetOptions>
          <Styled.PresetArrowButton
            role="button"
            aria-label={intl.formatMessage(intlMessages.nextPreset)}
            color="default"
            icon="right_arrow"
            size="sm"
            onClick={nextPreset}
            disabled={running}
            hideLabel
            data-test="nextPreset"
          />
        </Styled.TimerPresetsRow>
      </Styled.TimerPresets>
      <Styled.TimeInputWrapper>
        <Styled.TimeInputGroup>
          <Styled.TimeUnitContainer>
            <Styled.TimerInput
              type="number"
              readOnly={running}
              disabled={running}
              value={String(running ? serverHours : localHours).padStart(2, '0')}
              max={MAX_HOURS}
              min="0"
              step="1"
              onChange={handleHoursChange}
              onBlur={handleHoursBlur}
              onFocus={() => setFocusedUnit('hours')}
              ref={hoursInputRef}
              id="timer-hours"
              data-test="timerHoursInput"
              isSelected={!running && focusedUnit === 'hours'}
              tabIndex={running ? -1 : 0}
            />
            <Styled.InputArrows disabled={running} aria-hidden={running}>
              <Styled.InputArrowButton
                role="button"
                aria-label={intl.formatMessage(intlMessages.incrementHours, { amount: 1 })}
                disabled={running}
                onClick={() => incUnit('hours')}
                tabIndex={-1}
                icon="up_arrow"
                size="sm"
                color="default"
                hideLabel
                isSelected={!running && focusedUnit === 'hours'}
              />
              <Styled.InputArrowButtonDown
                role="button"
                aria-label={intl.formatMessage(intlMessages.decrementHours, { amount: 1 })}
                disabled={running}
                onClick={() => decUnit('hours')}
                tabIndex={-1}
                icon="up_arrow"
                size="sm"
                color="default"
                hideLabel
                isSelected={!running && focusedUnit === 'hours'}
              />
            </Styled.InputArrows>
            <Styled.TimeUnitLabel htmlFor="timer-hours">
              {intl.formatMessage(intlMessages.hours)}
            </Styled.TimeUnitLabel>
          </Styled.TimeUnitContainer>
          <Styled.TimeUnitContainer>
            <Styled.TimerInput
              type="number"
              readOnly={running}
              disabled={running}
              value={String(running ? serverMinutes : localMinutes).padStart(2, '0')}
              max="59"
              min="0"
              step="1"
              onChange={handleMinutesChange}
              onBlur={handleMinutesBlur}
              onFocus={() => setFocusedUnit('minutes')}
              ref={minutesInputRef}
              id="timer-minutes"
              data-test="timerMinutesInput"
              isSelected={!running && focusedUnit === 'minutes'}
              tabIndex={running ? -1 : 0}
            />
            <Styled.InputArrows disabled={running} aria-hidden={running}>
              <Styled.InputArrowButton
                role="button"
                aria-label={intl.formatMessage(intlMessages.incrementMinutes, { amount: 1 })}
                disabled={running}
                onClick={() => incUnit('minutes')}
                tabIndex={-1}
                icon="up_arrow"
                size="sm"
                color="default"
                hideLabel
                isSelected={!running && focusedUnit === 'minutes'}
              />
              <Styled.InputArrowButtonDown
                role="button"
                aria-label={intl.formatMessage(intlMessages.decrementMinutes, { amount: 1 })}
                disabled={running}
                onClick={() => decUnit('minutes')}
                tabIndex={-1}
                icon="up_arrow"
                size="sm"
                color="default"
                hideLabel
                isSelected={!running && focusedUnit === 'minutes'}
              />
            </Styled.InputArrows>
            <Styled.TimeUnitLabel htmlFor="timer-minutes">
              {intl.formatMessage(intlMessages.minutes)}
            </Styled.TimeUnitLabel>
          </Styled.TimeUnitContainer>
          <Styled.TimeUnitContainer>
            <Styled.TimerInput
              type="number"
              readOnly={running}
              disabled={running}
              value={String(running ? serverSeconds : localSeconds).padStart(2, '0')}
              max="59"
              min="0"
              step="1"
              onChange={handleSecondsChange}
              onBlur={handleSecondsBlur}
              onFocus={() => setFocusedUnit('seconds')}
              ref={secondsInputRef}
              id="timer-seconds"
              data-test="timerSecondsInput"
              isSelected={!running && focusedUnit === 'seconds'}
              tabIndex={running ? -1 : 0}
            />
            <Styled.InputArrows disabled={running} aria-hidden={running}>
              <Styled.InputArrowButton
                role="button"
                aria-label={intl.formatMessage(intlMessages.incrementSeconds, { amount: 1 })}
                disabled={running}
                onClick={() => incUnit('seconds')}
                tabIndex={-1}
                icon="up_arrow"
                size="sm"
                color="default"
                hideLabel
                isSelected={!running && focusedUnit === 'seconds'}
              />
              <Styled.InputArrowButtonDown
                role="button"
                aria-label={intl.formatMessage(intlMessages.decrementSeconds, { amount: 1 })}
                disabled={running}
                onClick={() => decUnit('seconds')}
                tabIndex={-1}
                icon="up_arrow"
                size="sm"
                color="default"
                hideLabel
                isSelected={!running && focusedUnit === 'seconds'}
              />
            </Styled.InputArrows>
            <Styled.TimeUnitLabel htmlFor="timer-seconds">
              {intl.formatMessage(intlMessages.seconds)}
            </Styled.TimeUnitLabel>
          </Styled.TimeUnitContainer>
        </Styled.TimeInputGroup>
        <Styled.TimerAddsRow>
          {QUICK_ADD_BUTTONS.map((addSeconds) => {
            const testId = `add${addSeconds}s`;
            const h = Math.floor(addSeconds / 3600);
            const m = Math.floor((addSeconds % 3600) / 60);
            const s = addSeconds % 60;
            const timeLabel = formatAccessibleDuration(addSeconds);
            const fmt = (n: number) => (n < 10 ? `0${n}` : n.toString());
            const displayLabel = h > 0
              ? `+${fmt(h)}:${fmt(m)}:${fmt(s)}`
              : `+${fmt(m)}:${fmt(s)}`;
            const tooltipMessage = intl.formatMessage(intlMessages.addTime, { time: timeLabel });
            const accessibleName = intl.formatMessage(intlMessages.addTimeName, {
              label: displayLabel,
              description: tooltipMessage,
            });

            return (
              <TooltipContainer
                key={testId}
                title={tooltipMessage}
              >
                <Styled.TimerAdjustmentButton
                  onClick={() => changeTime(addSeconds)}
                  disabled={running}
                  aria-label={accessibleName}
                  data-test={testId}
                >
                  {displayLabel}
                </Styled.TimerAdjustmentButton>
              </TooltipContainer>
            );
          })}
        </Styled.TimerAddsRow>
      </Styled.TimeInputWrapper>
    </>
  );
};

const TimerTimeSection = React.memo(TimerTimeSectionComponent);
TimerTimeSection.displayName = 'TimerTimeSection';

export default TimerTimeSection;
