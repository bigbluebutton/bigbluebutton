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
  // Null when nothing at all was measured.
  measureBandwidth: () => Promise<number | null>;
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

const VIDEO_DURATION = 6000;
const DATA_DURATION = 3000;
const DATA_CHUNK_BYTES = 16 * 1024;
const DATA_BUFFER_BYTES = 256 * 1024;
const SAMPLE_INTERVAL = 250;
// The figure is the best stretch of this length: the congestion control starts
// low and backs off at times, and a link never delivers more than it can.
const RATE_WINDOW = 1500;
// Past this the answer is known, and the test ends early.
export const BANDWIDTH_MAX_MBPS = 4;
const VIDEO_MAX_BITRATE = 5_000_000;
// Chromium would otherwise start at 300 kbps and spend the test ramping up.
const VIDEO_START_KBPS = 2000;
const VIDEO_WIDTH = 640;
const VIDEO_HEIGHT = 360;
const VIDEO_FPS = 30;
const VIDEO_NOISE_FRAMES = 6;

export class RelayLoopError extends Error {
  // Whether the relay answered. When it did the network lets the transport
  // through, however slow or lossy it is.
  readonly relayReached: boolean;

  constructor(relayReached: boolean) {
    super(relayReached ? 'relay reached but not connected in time' : 'relay not reached');
    this.relayReached = relayReached;
  }
}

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

// Noise does not compress: the encoder fills whatever bitrate it is given.
const createNoiseTrack = (): { track: MediaStreamTrack; stop: () => void } => {
  const canvas = document.createElement('canvas');
  canvas.width = VIDEO_WIDTH;
  canvas.height = VIDEO_HEIGHT;
  const context = canvas.getContext('2d') as CanvasRenderingContext2D;
  const frames = Array.from({ length: VIDEO_NOISE_FRAMES }, () => {
    const frame = context.createImageData(VIDEO_WIDTH, VIDEO_HEIGHT);
    for (let i = 0; i < frame.data.length; i += 4) {
      frame.data.fill(Math.random() * 255, i, i + 3);
      frame.data[i + 3] = 255;
    }
    return frame;
  });
  let count = 0;
  const draw = () => {
    context.putImageData(frames[count % frames.length], 0, 0);
    count += 1;
  };
  draw();
  const timer = setInterval(draw, 1000 / VIDEO_FPS);
  const [track] = canvas.captureStream(VIDEO_FPS).getVideoTracks();

  return {
    track,
    stop: () => {
      clearInterval(timer);
      track.stop();
    },
  };
};

const getVideoBytesReceived = async (pc: RTCPeerConnection): Promise<number> => {
  let bytes = 0;
  (await pc.getStats()).forEach((report) => {
    if (report.type === 'inbound-rtp' && report.kind === 'video') {
      bytes += (report.bytesReceived ?? 0) + (report.headerBytesReceived ?? 0);
    }
  });
  return bytes;
};

// The best rate, in Mbps, that a growing byte count reaches over RATE_WINDOW.
const measureRate = async (
  getBytes: () => number | Promise<number>,
  duration: number,
  signal: AbortSignal,
): Promise<number> => {
  const startedAt = performance.now();
  const samples = [{ at: startedAt, bytes: await getBytes() }];
  let best = 0;

  while (performance.now() - startedAt < duration && best < BANDWIDTH_MAX_MBPS) {
    // eslint-disable-next-line no-await-in-loop
    await wait(SAMPLE_INTERVAL, signal);
    // eslint-disable-next-line no-await-in-loop
    const sample = { at: performance.now(), bytes: await getBytes() };
    samples.push(sample);
    const from = samples.filter(({ at }) => sample.at - at >= RATE_WINDOW).pop();
    if (from) {
      best = Math.max(best, ((sample.bytes - from.bytes) * 8) / 1000 / (sample.at - from.at));
    }
  }

  return best;
};

// Sends video, as a camera would.
const probeVideoRate = async (
  sender: RTCRtpSender,
  receiver: RTCPeerConnection,
  signal: AbortSignal,
): Promise<number> => {
  const noise = createNoiseTrack();
  try {
    await sender.replaceTrack(noise.track);
    return await measureRate(() => getVideoBytesReceived(receiver), VIDEO_DURATION, signal);
  } finally {
    noise.stop();
    sender.replaceTrack(null).catch(() => {});
  }
};

const probeDataRate = async (
  sender: RTCDataChannel,
  receiver: RTCDataChannel,
  signal: AbortSignal,
): Promise<number> => {
  const chunk = new ArrayBuffer(DATA_CHUNK_BYTES);
  let receivedBytes = 0;
  const onMessage = ({ data }: MessageEvent<ArrayBuffer>) => { receivedBytes += data.byteLength; };
  const fill = () => {
    while (sender.readyState === 'open' && sender.bufferedAmount < DATA_BUFFER_BYTES) {
      sender.send(chunk);
    }
  };
  receiver.addEventListener('message', onMessage);
  // eslint-disable-next-line no-param-reassign
  sender.bufferedAmountLowThreshold = DATA_BUFFER_BYTES / 2;
  sender.addEventListener('bufferedamountlow', fill);

  try {
    fill();
    return await measureRate(() => receivedBytes, DATA_DURATION, signal);
  } finally {
    receiver.removeEventListener('message', onMessage);
    sender.removeEventListener('bufferedamountlow', fill);
  }
};

const withVideoStartBitrate = ({ type, sdp }: RTCSessionDescription): RTCSessionDescriptionInit => ({
  type,
  sdp: sdp.replace(
    /^(a=rtpmap:(\d+) VP8\/90000)(\r?\n)/gm,
    `$1$3a=fmtp:$2 x-google-start-bitrate=${VIDEO_START_KBPS}$3`,
  ),
});

const whenOpen = (channel: RTCDataChannel): Promise<void> => new Promise((resolve) => {
  if (channel.readyState === 'open') resolve();
  else channel.addEventListener('open', () => resolve(), { once: true });
});

/**
 * Opens the loop through the given relay servers. Rejects with a RelayLoopError
 * when the relay has not answered within reachTimeout, the usual outcome on a
 * filtered network, where packets are dropped and nothing reports back; or when
 * it did answer but the loop is not up by connectTimeout.
 */
const openRelayLoop = async (
  iceServers: RTCIceServer[],
  reachTimeout: number,
  connectTimeout: number,
  signal: AbortSignal,
): Promise<RelayLoop> => {
  const configuration: RTCConfiguration = { iceServers, iceTransportPolicy: 'relay' };
  const near = new RTCPeerConnection(configuration);
  const far = new RTCPeerConnection(configuration);
  let relayReached = false;

  const close = () => {
    near.close();
    far.close();
  };
  signal.addEventListener('abort', close, { once: true });

  const forwardCandidates = (from: RTCPeerConnection, to: RTCPeerConnection) => {
    from.addEventListener('icecandidate', ({ candidate }) => {
      if (!candidate?.candidate) return;
      relayReached = true;
      // Fails once the loop is closed; a candidate that is no use times out.
      to.addIceCandidate(candidate).catch(() => {});
    });
  };
  forwardCandidates(near, far);
  forwardCandidates(far, near);

  // Negotiated: both ends exist up front, so nothing sent early is missed.
  const openChannel = (pc: RTCPeerConnection, label: string, init: RTCDataChannelInit) => {
    const channel = pc.createDataChannel(label, { negotiated: true, ...init });
    channel.binaryType = 'arraybuffer';
    return channel;
  };
  const probeInit = { id: 0, ordered: false, maxRetransmits: 0 };
  const nearProbe = openChannel(near, 'probe', probeInit);
  const farProbe = openChannel(far, 'probe', probeInit);
  const nearBulk = openChannel(near, 'bulk', { id: 1 });
  const farBulk = openChannel(far, 'bulk', { id: 1 });
  // Idle until the bandwidth is measured, so it does not disturb the quality.
  const { sender: videoSender } = near.addTransceiver('video', {
    direction: 'sendonly',
    sendEncodings: [{ maxBitrate: VIDEO_MAX_BITRATE }],
  });

  const connect = async () => {
    await near.setLocalDescription(await near.createOffer());
    await far.setRemoteDescription(near.localDescription as RTCSessionDescription);
    await far.setLocalDescription(await far.createAnswer());
    await near.setRemoteDescription(
      withVideoStartBitrate(far.localDescription as RTCSessionDescription),
    );
    await Promise.all([nearProbe, farProbe, nearBulk, farBulk].map(whenOpen));
  };

  const timer = new AbortController();
  const cancelTimer = () => timer.abort();
  signal.addEventListener('abort', cancelTimer, { once: true });
  try {
    await Promise.race([
      connect(),
      wait(reachTimeout, timer.signal)
        .then(() => (relayReached
          ? wait(connectTimeout - reachTimeout, timer.signal)
          : undefined))
        .then(() => { throw new RelayLoopError(relayReached); }),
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
    measureQuality: () => probeQuality(nearProbe, farProbe, signal),
    // Both only ever understate the link, so the higher one stands. A data
    // channel gives up most of it on a little loss or jitter, where video does
    // not; but Firefox takes longer than this to bring video up to speed. The
    // loop goes both ways, so the slower direction sets the figure.
    measureBandwidth: async () => {
      const videoRate = await probeVideoRate(videoSender, far, signal);
      const rate = videoRate >= BANDWIDTH_MAX_MBPS
        ? videoRate
        : Math.max(videoRate, await probeDataRate(nearBulk, farBulk, signal));
      return rate > 0 ? rate : null;
    },
    close,
  };
};

export default openRelayLoop;
