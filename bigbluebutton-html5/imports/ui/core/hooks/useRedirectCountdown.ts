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
  // true while the countdown runs; false once it is stopped or has expired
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
  // Ticks and expiry are kept with the duration they belong to, so a countdown that
  // starts or restarts shows its full duration from its first render
  const [tick, setTick] = useState<{ duration: number; seconds: number } | null>(null);
  const [expiredDuration, setExpiredDuration] = useState<number | null>(null);
  const [stopped, setStopped] = useState(false);
  const onExpireRef = useRef(onExpire);
  onExpireRef.current = onExpire;

  useEffect(() => {
    if (duration === null) {
      // a later countdown with the same duration is a new run: nothing of this one carries over
      setTick(null);
      setExpiredDuration(null);
      return undefined;
    }
    if (stopped) return undefined;

    const endsAt = Date.now() + duration;
    const interval = setInterval(() => {
      setTick({ duration, seconds: Math.max(0, Math.ceil((endsAt - Date.now()) / ONE_SECOND)) });
    }, ONE_SECOND);
    const timeout = setTimeout(() => {
      clearInterval(interval);
      setExpiredDuration(duration);
      onExpireRef.current();
    }, duration);

    return () => {
      clearInterval(interval);
      clearTimeout(timeout);
    };
  }, [duration, stopped]);

  const stop = useCallback(() => setStopped(true), []);

  let secondsLeft = 0;
  if (duration !== null) {
    secondsLeft = tick?.duration === duration ? tick.seconds : Math.ceil(duration / ONE_SECOND);
  }

  return {
    secondsLeft,
    // once expired the page is leaving: the countdown and its stop button have nothing left to stop
    active: duration !== null && !stopped && expiredDuration !== duration,
    stopped,
    stop,
  };
};

export default useRedirectCountdown;
