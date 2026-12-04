interface ThrottleOptions {
  leading?: boolean;
  trailing?: boolean;
}

// eslint-disable-next-line import/prefer-default-export
export function throttle<A extends unknown[]>(
  func: (...args: A) => unknown,
  delay: number,
  options: ThrottleOptions = {},
) {
  let timeoutId: ReturnType<typeof setTimeout> | null | undefined;
  let lastExecTime = 0;
  let leadingExec = true;

  const { leading = true, trailing = true } = options;

  let cancelPendingExecution = false; // Flag to track cancellation

  const throttledFunction = function throttledFunction(this: unknown, ...args: A) {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const context = this;
    const elapsed = Date.now() - lastExecTime;

    function execute() {
      if (!cancelPendingExecution) { // Only execute if not cancelled
        func.apply(context, args);
        lastExecTime = Date.now();
      }
    }

    if (leadingExec && leading) {
      execute();
      leadingExec = false;
      const nextExecDelay = elapsed < delay ? delay - elapsed : delay;
      setTimeout(() => {
        leadingExec = true;
      }, nextExecDelay);
    } else if (!timeoutId && trailing) {
      timeoutId = setTimeout(() => {
        execute();
        timeoutId = null;
      }, delay - elapsed);
    }
  };

  // Add a cancel method to the throttled function
  throttledFunction.cancel = function cancel() {
    cancelPendingExecution = true;
    clearTimeout(timeoutId ?? undefined);
    timeoutId = null;
  };

  return throttledFunction;
}
