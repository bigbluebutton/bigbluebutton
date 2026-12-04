import {
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';

const ONE_SECOND = 1000;

interface RedirectCountdown {
  // whole seconds until onExpire runs, rounded up
  secondsLeft: number;
  // true while the countdown runs (and after it expired, while the page leaves)
  active: boolean;
  // true once the user stopped the countdown; it does not start again
  stopped: boolean;
  stop: () => void;
}

// Counts down timeoutMs and then calls onExpire, unless stop() is called first.
// A timeoutMs that is not a number means no countdown. The countdown starts when
// timeoutMs becomes a number, so a screen can turn it on after it is mounted.
const useRedirectCountdown = (timeoutMs: number | null, onExpire: () => void): RedirectCountdown => {
  const duration = typeof timeoutMs === 'number' && timeoutMs >= 0 ? timeoutMs : null;
  const [secondsLeft, setSecondsLeft] = useState(duration === null ? 0 : Math.ceil(duration / ONE_SECOND));
  const [stopped, setStopped] = useState(false);
  const onExpireRef = useRef(onExpire);
  onExpireRef.current = onExpire;

  useEffect(() => {
    if (duration === null || stopped) return undefined;

    const endsAt = Date.now() + duration;
    setSecondsLeft(Math.ceil(duration / ONE_SECOND));
    const interval = setInterval(() => {
      setSecondsLeft(Math.max(0, Math.ceil((endsAt - Date.now()) / ONE_SECOND)));
    }, ONE_SECOND);
    const timeout = setTimeout(() => {
      clearInterval(interval);
      setSecondsLeft(0);
      onExpireRef.current();
    }, duration);

    return () => {
      clearInterval(interval);
      clearTimeout(timeout);
    };
  }, [duration, stopped]);

  const stop = useCallback(() => setStopped(true), []);

  return {
    secondsLeft,
    active: duration !== null && !stopped,
    stopped,
    stop,
  };
};

export default useRedirectCountdown;
