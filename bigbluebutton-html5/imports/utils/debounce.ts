interface DebounceOptions {
  leading?: boolean;
  trailing?: boolean;
}

/**
 * Debounce function, includes leading and trailing options (lodash-like)
 * @param func - function to be debounced
 * @param delay - delay in milliseconds
 * @param options - options object
 * @param options.leading - whether to invoke the function on the leading edge
 * @param options.trailing - whether to invoke the function on the trailing edge
 * @returns debounced function; cancel() drops a pending trailing call
 */
// eslint-disable-next-line import/prefer-default-export
export function debounce<A extends unknown[]>(
  func: (...args: A) => unknown,
  delay: number,
  options: DebounceOptions = {},
) {
  let timeoutId: ReturnType<typeof setTimeout> | null | undefined;
  let lastArgs: A | null | undefined;
  let lastThis: unknown;
  let calledOnce = false;

  const { leading = false, trailing = true } = options;

  function invokeFunc() {
    // lastArgs is null on the trailing call that follows a leading one
    func.apply(lastThis, lastArgs as A);
    lastArgs = null;
    lastThis = null;
  }

  function scheduleTimeout() {
    timeoutId = setTimeout(() => {
      if (!trailing) {
        clearTimeout(timeoutId ?? undefined);
        timeoutId = null;
      } else {
        invokeFunc();
        timeoutId = null;
      }
      calledOnce = false;
    }, delay);
  }

  function debounced(this: unknown, ...args: A) {
    lastArgs = args;
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    lastThis = this;

    if (!timeoutId) {
      if (leading && !calledOnce) {
        invokeFunc();
        calledOnce = true;
      }

      scheduleTimeout();
    } else if (trailing) {
      clearTimeout(timeoutId);
      timeoutId = setTimeout(() => {
        invokeFunc();
        timeoutId = null;
      }, delay);
    } else if (leading && calledOnce) {
      clearTimeout(timeoutId);
      scheduleTimeout();
    }
  }

  debounced.cancel = () => {
    if (timeoutId) {
      clearTimeout(timeoutId);
      timeoutId = null;
    }
    lastArgs = null;
    lastThis = null;
    calledOnce = false;
  };

  return debounced;
}
