/**
 * The large files the client fetches in the background once it is up. The
 * browser only lists a download when it is over, so whoever starts one registers
 * it here, for what needs the link to itself.
 */
const pending = new Set<Promise<unknown>>();

export const trackDownload = <T>(download: Promise<T>): Promise<T> => {
  const forget = () => { pending.delete(download); };
  pending.add(download);
  download.then(forget, forget);
  return download;
};

export const hasPendingDownloads = (): boolean => pending.size > 0;

/**
 * Resolves once no download is left, those started meanwhile included, or after
 * the timeout. It also resolves on abort: the caller checks its own signal.
 */
export const whenDownloadsSettle = async (timeout: number, signal: AbortSignal): Promise<void> => {
  let stopped = signal.aborted;
  let stop = () => {};
  const stopping = new Promise<void>((resolve) => {
    stop = () => {
      stopped = true;
      resolve();
    };
  });
  const timer = setTimeout(stop, timeout);
  signal.addEventListener('abort', stop, { once: true });
  try {
    while (!stopped && hasPendingDownloads()) {
      // eslint-disable-next-line no-await-in-loop
      await Promise.race([Promise.allSettled(pending), stopping]);
    }
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', stop);
  }
};
