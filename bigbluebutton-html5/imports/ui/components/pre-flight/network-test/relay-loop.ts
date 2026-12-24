import { getProbeStats, ProbeStats } from './verdict';

/**
 * Two peer connections of this page, joined through the server's TURN relay:
 * whatever one sends goes up to the server and comes back down to the other.
 * It is the one media path to the server open before the join, when the user
 * has no LiveKit token yet, and it needs nothing new on the server: the stock
 * coturn relays only to itself, which is all this does.
 */
export interface RelayLoop {
  measureQuality: () => Promise<ProbeStats | null>;
  measureBandwidth: () => Promise<number>;
  close: () => void;
}

// One packet every 50 ms, the size of an audio one: a single lost packet is
// then 1%, below the threshold that flags the network.
const PROBE_COUNT = 100;
const PROBE_INTERVAL = 50;
const PROBE_BYTES = 160;
// A hidden tab's timers run once a second: the probe stops here whatever it sent.
const PROBE_MAX_DURATION = 7000;
// For the last packets, on a link just short of the worst verdict and beyond.
const PROBE_GRACE = 1500;

const BULK_DURATION = 4000;
// Left out of the measure, for the congestion control to open up.
const BULK_RAMP = 1000;
// Ends the measure early on a fast link: past this the answer is known, and the
// server relays every byte twice.
const BULK_MAX_BYTES = 8 * 1024 * 1024;
const BULK_CHUNK_BYTES = 16 * 1024;
const BULK_BUFFER_BYTES = 512 * 1024;

const wait = (ms: number, signal: AbortSignal): Promise<void> => new Promise((resolve, reject) => {
  if (signal.aborted) {
    reject(signal.reason);
    return;
  }
  const onAbort = () => {
    // eslint-disable-next-line @typescript-eslint/no-use-before-define
    clearTimeout(timer);
    reject(signal.reason);
  };
  const timer = setTimeout(() => {
    signal.removeEventListener('abort', onAbort);
    resolve();
  }, ms);
  signal.addEventListener('abort', onAbort, { once: true });
});

const probeQuality = async (
  sender: RTCDataChannel,
  receiver: RTCDataChannel,
  signal: AbortSignal,
): Promise<ProbeStats | null> => {
  const sentAt: number[] = [];
  const rtts = new Map<number, number>();
  // Both ends share this page's clock, so one pass through the loop is timed
  // directly: up to the server and back, one round trip.
  const onMessage = ({ data }: MessageEvent<ArrayBuffer>) => {
    const seq = new DataView(data).getUint32(0);
    if (!rtts.has(seq)) rtts.set(seq, performance.now() - sentAt[seq]);
  };
  receiver.addEventListener('message', onMessage);

  try {
    const startedAt = performance.now();
    while (
      sentAt.length < PROBE_COUNT
      && performance.now() - startedAt < PROBE_MAX_DURATION
      && sender.readyState === 'open'
    ) {
      const packet = new DataView(new ArrayBuffer(PROBE_BYTES));
      packet.setUint32(0, sentAt.length);
      sentAt.push(performance.now());
      sender.send(packet.buffer);
      // eslint-disable-next-line no-await-in-loop
      await wait(PROBE_INTERVAL, signal);
    }

    const graceEndsAt = performance.now() + PROBE_GRACE;
    while (rtts.size < sentAt.length && performance.now() < graceEndsAt) {
      // eslint-disable-next-line no-await-in-loop
      await wait(PROBE_INTERVAL, signal);
    }
  } finally {
    receiver.removeEventListener('message', onMessage);
  }

  return getProbeStats(sentAt.length, rtts);
};

// The loop goes both ways, so the slower direction sets the figure.
const probeBandwidth = async (
  sender: RTCDataChannel,
  receiver: RTCDataChannel,
  signal: AbortSignal,
): Promise<number> => {
  const chunk = new ArrayBuffer(BULK_CHUNK_BYTES);
  const startedAt = performance.now();
  let stopped = false;
  let sentBytes = 0;
  let receivedBytes = 0;
  let lastAt = startedAt;
  let rampAt = 0;
  let rampBytes = 0;
  let onAllReceived = () => {};
  const allReceived = new Promise<void>((resolve) => { onAllReceived = resolve; });

  const onMessage = ({ data }: MessageEvent<ArrayBuffer>) => {
    if (stopped) return;
    receivedBytes += data.byteLength;
    lastAt = performance.now();
    if (!rampAt && lastAt - startedAt >= BULK_RAMP) {
      rampAt = lastAt;
      rampBytes = receivedBytes;
    }
    if (receivedBytes >= BULK_MAX_BYTES) onAllReceived();
  };
  const fill = () => {
    while (
      !stopped
      && sender.readyState === 'open'
      && sentBytes < BULK_MAX_BYTES
      && sender.bufferedAmount < BULK_BUFFER_BYTES
    ) {
      sender.send(chunk);
      sentBytes += chunk.byteLength;
    }
  };

  receiver.addEventListener('message', onMessage);
  // eslint-disable-next-line no-param-reassign
  sender.bufferedAmountLowThreshold = BULK_BUFFER_BYTES / 2;
  sender.addEventListener('bufferedamountlow', fill);

  try {
    fill();
    await Promise.race([allReceived, wait(BULK_DURATION, signal)]);
  } finally {
    stopped = true;
    receiver.removeEventListener('message', onMessage);
    sender.removeEventListener('bufferedamountlow', fill);
  }

  const complete = receivedBytes >= BULK_MAX_BYTES;
  // Without the ramp, unless the transfer was over within it. An unfinished one
  // is timed to now rather than to its last chunk: a stall counts.
  const skipRamp = rampAt > 0 && (!complete || lastAt - rampAt >= BULK_RAMP);
  const elapsed = (complete ? lastAt : performance.now()) - (skipRamp ? rampAt : startedAt);
  const measuredBytes = receivedBytes - (skipRamp ? rampBytes : 0);
  return (measuredBytes * 8) / 1000 / Math.max(elapsed, 1);
};

const whenOpen = (channel: RTCDataChannel): Promise<void> => new Promise((resolve) => {
  if (channel.readyState === 'open') resolve();
  else channel.addEventListener('open', () => resolve(), { once: true });
});

/**
 * Opens the loop through the given relay servers. Rejects when it is not up
 * within the timeout, which on a filtered network is the usual outcome: the
 * packets are dropped, nothing reports back.
 */
const openRelayLoop = async (
  iceServers: RTCIceServer[],
  timeout: number,
  signal: AbortSignal,
): Promise<RelayLoop> => {
  const configuration: RTCConfiguration = { iceServers, iceTransportPolicy: 'relay' };
  const near = new RTCPeerConnection(configuration);
  const far = new RTCPeerConnection(configuration);
  let relayCandidates = 0;

  const close = () => {
    near.close();
    far.close();
  };
  signal.addEventListener('abort', close, { once: true });

  const forwardCandidates = (from: RTCPeerConnection, to: RTCPeerConnection) => {
    from.addEventListener('icecandidate', ({ candidate }) => {
      if (!candidate?.candidate) return;
      relayCandidates += 1;
      // Fails once the loop is closed; a candidate that is no use times out.
      to.addIceCandidate(candidate).catch(() => {});
    });
  };
  forwardCandidates(near, far);
  forwardCandidates(far, near);

  // Negotiated: both ends exist up front, so nothing sent early is missed.
  const openChannels = (pc: RTCPeerConnection) => {
    const probe = pc.createDataChannel('probe', {
      negotiated: true, id: 0, ordered: false, maxRetransmits: 0,
    });
    const bulk = pc.createDataChannel('bulk', { negotiated: true, id: 1 });
    probe.binaryType = 'arraybuffer';
    bulk.binaryType = 'arraybuffer';
    return { probe, bulk };
  };
  const nearEnd = openChannels(near);
  const farEnd = openChannels(far);

  const connect = async () => {
    await near.setLocalDescription(await near.createOffer());
    await far.setRemoteDescription(near.localDescription as RTCSessionDescription);
    await far.setLocalDescription(await far.createAnswer());
    await near.setRemoteDescription(far.localDescription as RTCSessionDescription);
    await Promise.all([nearEnd.probe, nearEnd.bulk, farEnd.probe, farEnd.bulk].map(whenOpen));
  };

  const timer = new AbortController();
  const cancelTimer = () => timer.abort();
  signal.addEventListener('abort', cancelTimer, { once: true });
  try {
    await Promise.race([
      connect(),
      wait(timeout, timer.signal).then(() => {
        throw new Error(relayCandidates > 0
          ? 'relay allocated but not connected'
          : 'no relay allocated');
      }),
    ]);
    if (signal.aborted) throw new Error('aborted');
  } catch (error) {
    close();
    throw error;
  } finally {
    timer.abort();
    signal.removeEventListener('abort', cancelTimer);
  }

  return {
    measureQuality: () => probeQuality(nearEnd.probe, farEnd.probe, signal),
    measureBandwidth: () => probeBandwidth(nearEnd.bulk, farEnd.bulk, signal),
    close,
  };
};

export default openRelayLoop;
