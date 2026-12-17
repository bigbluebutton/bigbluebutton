import React, {
  useState, useCallback, useRef, useEffect,
} from 'react';
import { defineMessages, useIntl } from 'react-intl';
import { useMutation } from '@apollo/client';
import useTimeSync from '/imports/ui/core/local-states/useTimeSync';
import Styled from '../running-room/styles';
import { BREAKOUT_ROOM_SET_TIME } from '../../mutations';

const DEBOUNCE_DELAY = 1500;

const timeUnits = (totalSeconds: number) => ({
  h: Math.floor(totalSeconds / 3600),
  m: Math.floor((totalSeconds % 3600) / 60),
  s: totalSeconds % 60,
});

const intlMessages = defineMessages({
  durationOfBreakout: {
    id: 'app.createBreakoutRoom.durationOfBreakout',
    description: 'Duration of Breakout Rooms label',
  },
  timerHours: {
    id: 'app.createBreakoutRoom.timerHours',
    description: 'Timer hours field label',
  },
  timerMinutes: {
    id: 'app.createBreakoutRoom.timerMinutes',
    description: 'Timer minutes field label',
  },
  timerSeconds: {
    id: 'app.createBreakoutRoom.timerSeconds',
    description: 'Timer seconds field label',
  },
  decreaseBreakoutTime: {
    id: 'app.createBreakoutRoom.decreaseBreakoutTime',
    description: 'Decrease breakout time button label',
  },
  increaseBreakoutTime: {
    id: 'app.createBreakoutRoom.increaseBreakoutTime',
    description: 'Increase breakout time button label',
  },
});

interface BreakoutTimerEditorProps {
  breakoutDurationInSeconds: number;
  breakoutStartedAt: number;
}

const BreakoutTimerEditorComponent: React.FC<BreakoutTimerEditorProps> = ({
  breakoutDurationInSeconds, breakoutStartedAt,
}) => {
  const intl = useIntl();
  const [timeSync] = useTimeSync();
  const synchronizedTime = useRef(timeSync);
  const canRefreshInputTime = useRef(true);
  const [inputTime, setInputTime] = useState(0);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const innerTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [selectedTimerField, setSelectedTimerField] = useState<'h' | 'm' | 's'>('m');
  const [remainingTime, setRemainingTime] = useState<number>(0);
  const [editingTime, setEditingTime] = useState<number | null>(null);
  const [focusedValue, setFocusedValue] = useState<{ field: 'h' | 'm' | 's'; value: number } | null>(null);
  const [breakoutRoomSetTime] = useMutation(BREAKOUT_ROOM_SET_TIME);

  useEffect(() => {
    synchronizedTime.current = timeSync;
  }, [timeSync]);

  useEffect(() => {
    canRefreshInputTime.current = focusedValue === null && editingTime === null;
  }, [focusedValue, editingTime]);

  const calculateRemaining = useCallback(() => {
    if (!Number.isFinite(breakoutStartedAt) || breakoutStartedAt === 0
        || !Number.isFinite(breakoutDurationInSeconds)) {
      return 0;
    }
    const now = Date.now() + synchronizedTime.current;
    const end = breakoutStartedAt + (breakoutDurationInSeconds * 1000);
    return Math.max(0, Math.floor((end - now) / 1000));
  }, [breakoutStartedAt, breakoutDurationInSeconds]);

  useEffect(() => {
    const remaining = calculateRemaining();
    setInputTime(remaining);
    setRemainingTime(remaining);
    const interval = setInterval(() => {
      const nextRemaining = calculateRemaining();
      setRemainingTime(nextRemaining);
      if (canRefreshInputTime.current) {
        setInputTime((previous) => (
          nextRemaining === 0 || Math.floor(previous / 60) !== Math.floor(nextRemaining / 60)
            ? nextRemaining : previous
        ));
      }
    }, 1000);
    return () => clearInterval(interval);
  }, [calculateRemaining]);

  useEffect(() => () => {
    if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    if (innerTimerRef.current) clearTimeout(innerTimerRef.current);
  }, []);

  const displayedTime = editingTime ?? remainingTime;
  const { h: hours, m: minutes, s: seconds } = timeUnits(displayedTime);
  const padNum = (n: number) => n.toString().padStart(2, '0');
  const exposedValue = (field: 'h' | 'm' | 's') => (
    focusedValue?.field === field && editingTime === null
      ? focusedValue.value
      : timeUnits(editingTime ?? inputTime)[field]
  );
  const handleFocus = (field: 'h' | 'm' | 's') => {
    const current = editingTime ?? calculateRemaining();
    setInputTime(current);
    setFocusedValue({ field, value: timeUnits(current)[field] });
  };
  const handleBlur = () => {
    setInputTime(editingTime ?? calculateRemaining());
    setFocusedValue(null);
  };

  const commitTimeChange = useCallback((newTotalSeconds: number) => {
    const clamped = Math.max(60, newTotalSeconds);
    setEditingTime(clamped);

    if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);

    debounceTimerRef.current = setTimeout(() => {
      breakoutRoomSetTime({ variables: { timeInSeconds: clamped } });
      if (innerTimerRef.current) clearTimeout(innerTimerRef.current);
      innerTimerRef.current = setTimeout(() => {
        setInputTime(clamped);
        setEditingTime(null);
      }, 500);
    }, DEBOUNCE_DELAY);

    return clamped;
  }, [breakoutRoomSetTime]);

  const adjustTime = useCallback((deltaSeconds: number) => {
    const base = editingTime ?? remainingTime;
    const committed = commitTimeChange(base + deltaSeconds);
    setFocusedValue((prev) => (prev ? {
      field: prev.field,
      value: timeUnits(committed)[prev.field],
    } : prev));
  }, [editingTime, remainingTime, commitTimeChange]);

  const handleTimerInputKeyDown = useCallback((
    event: React.KeyboardEvent<HTMLInputElement>,
    stepSeconds: 3600 | 60 | 1,
  ) => {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    event.preventDefault();

    const unitValue = { 3600: hours, 60: minutes, 1: seconds }[stepSeconds];
    const max = Number(event.currentTarget.max);
    if (event.key === 'ArrowDown' && unitValue === 0) return;
    if (event.key === 'ArrowUp' && unitValue >= max) return;

    adjustTime(event.key === 'ArrowUp' ? stepSeconds : -stepSeconds);
  }, [adjustTime, hours, minutes, seconds]);

  const handleTimerInputChange = useCallback((
    field: 'h' | 'm' | 's',
    value: number,
  ) => {
    const newH = field === 'h' ? Math.max(0, Math.min(23, value)) : hours;
    const newM = field === 'm' ? Math.max(0, Math.min(59, value)) : minutes;
    const newS = field === 's' ? Math.max(0, Math.min(59, value)) : seconds;
    const totalSeconds = (newH * 3600) + (newM * 60) + newS;
    const committedTotalSeconds = commitTimeChange(totalSeconds);
    const newValues = timeUnits(committedTotalSeconds);
    setFocusedValue((prev) => (prev ? {
      field: prev.field,
      value: newValues[prev.field],
    } : prev));
  }, [hours, minutes, seconds, commitTimeChange]);

  return (
    <Styled.TimerSection>
      <Styled.TimerLabel>
        {intl.formatMessage(intlMessages.durationOfBreakout)}
      </Styled.TimerLabel>
      <Styled.TimeInputGroup data-test="breakoutRemainingTime">
        <Styled.TimeUnitContainer>
          <Styled.TimerInput
            type="number"
            min={0}
            max={23}
            value={padNum(exposedValue('h'))}
            $selected={selectedTimerField === 'h'}
            onClick={() => setSelectedTimerField('h')}
            onFocus={() => handleFocus('h')}
            onBlur={handleBlur}
            onChange={(e: React.ChangeEvent<HTMLInputElement>) => {
              handleTimerInputChange('h', Number(e.target.value));
            }}
            onKeyDown={(e) => handleTimerInputKeyDown(e, 3600)}
            aria-label={intl.formatMessage(intlMessages.timerHours)}
            aria-valuetext={String(exposedValue('h'))}
            data-test="breakoutRoomTimerHoursInput"
          />
          <Styled.TimerDisplay aria-hidden="true">
            {padNum(hours)}
          </Styled.TimerDisplay>
          <Styled.InputArrows $selected={selectedTimerField === 'h'}>
            <Styled.InputArrowButton
              type="button"
              onClick={() => adjustTime(3600)}
              aria-label={`${intl.formatMessage(intlMessages.increaseBreakoutTime)}
              ${intl.formatMessage(intlMessages.timerHours)}`}
            />
            <Styled.InputArrowButtonDown
              type="button"
              onClick={() => adjustTime(-3600)}
              aria-label={`${intl.formatMessage(intlMessages.decreaseBreakoutTime)}
              ${intl.formatMessage(intlMessages.timerHours)}`}
            />
          </Styled.InputArrows>
          <Styled.TimeUnitLabel>
            {intl.formatMessage(intlMessages.timerHours)}
          </Styled.TimeUnitLabel>
        </Styled.TimeUnitContainer>
        <Styled.TimeUnitContainer>
          <Styled.TimerInput
            type="number"
            min={0}
            max={59}
            value={padNum(exposedValue('m'))}
            $selected={selectedTimerField === 'm'}
            onClick={() => setSelectedTimerField('m')}
            onFocus={() => handleFocus('m')}
            onBlur={handleBlur}
            onChange={(e: React.ChangeEvent<HTMLInputElement>) => {
              handleTimerInputChange('m', Number(e.target.value));
            }}
            onKeyDown={(e) => handleTimerInputKeyDown(e, 60)}
            aria-label={intl.formatMessage(intlMessages.timerMinutes)}
            aria-valuetext={String(exposedValue('m'))}
            data-test="breakoutRoomTimerMinutesInput"
          />
          <Styled.TimerDisplay aria-hidden="true" data-test="breakoutRoomTimerMinutesDisplay">
            {padNum(minutes)}
          </Styled.TimerDisplay>
          <Styled.InputArrows $selected={selectedTimerField === 'm'}>
            <Styled.InputArrowButton
              type="button"
              onClick={() => adjustTime(60)}
              aria-label={`${intl.formatMessage(intlMessages.increaseBreakoutTime)}
              ${intl.formatMessage(intlMessages.timerMinutes)}`}
              data-test="increaseBreakoutTimeButton"
            />
            <Styled.InputArrowButtonDown
              type="button"
              onClick={() => adjustTime(-60)}
              aria-label={`${intl.formatMessage(intlMessages.decreaseBreakoutTime)}
              ${intl.formatMessage(intlMessages.timerMinutes)}`}
              data-test="decreaseBreakoutTimeButton"
            />
          </Styled.InputArrows>
          <Styled.TimeUnitLabel>
            {intl.formatMessage(intlMessages.timerMinutes)}
          </Styled.TimeUnitLabel>
        </Styled.TimeUnitContainer>
        <Styled.TimeUnitContainer>
          <Styled.TimerInput
            type="number"
            min={0}
            max={59}
            value={padNum(exposedValue('s'))}
            $selected={selectedTimerField === 's'}
            onClick={() => setSelectedTimerField('s')}
            onFocus={() => handleFocus('s')}
            onBlur={handleBlur}
            onChange={(e: React.ChangeEvent<HTMLInputElement>) => {
              handleTimerInputChange('s', Number(e.target.value));
            }}
            onKeyDown={(e) => handleTimerInputKeyDown(e, 1)}
            aria-label={intl.formatMessage(intlMessages.timerSeconds)}
            aria-valuetext={String(exposedValue('s'))}
            data-test="breakoutRoomTimerSecondsInput"
          />
          <Styled.TimerDisplay aria-hidden="true" data-test="breakoutRoomTimerSecondsDisplay">
            {padNum(seconds)}
          </Styled.TimerDisplay>
          <Styled.InputArrows $selected={selectedTimerField === 's'}>
            <Styled.InputArrowButton
              type="button"
              onClick={() => adjustTime(1)}
              aria-label={`${intl.formatMessage(intlMessages.increaseBreakoutTime)}
              ${intl.formatMessage(intlMessages.timerSeconds)}`}
            />
            <Styled.InputArrowButtonDown
              type="button"
              onClick={() => adjustTime(-1)}
              aria-label={`${intl.formatMessage(intlMessages.decreaseBreakoutTime)}
              ${intl.formatMessage(intlMessages.timerSeconds)}`}
            />
          </Styled.InputArrows>
          <Styled.TimeUnitLabel>
            {intl.formatMessage(intlMessages.timerSeconds)}
          </Styled.TimeUnitLabel>
        </Styled.TimeUnitContainer>
      </Styled.TimeInputGroup>
    </Styled.TimerSection>
  );
};

const BreakoutTimerEditor = React.memo(BreakoutTimerEditorComponent);
BreakoutTimerEditor.displayName = 'BreakoutTimerEditor';

export default BreakoutTimerEditor;
