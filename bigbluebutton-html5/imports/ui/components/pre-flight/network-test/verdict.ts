/**
 * What the measurements of the network test mean for a session. Kept free of
 * browser APIs.
 */

export type Verdict = 'good' | 'limited' | 'bad';

// How the browser reached the server's media relay: over UDP, over TCP or TLS
// only, or not at all. Unknown: not at all either, but on a link too slow to
// tell a firewall from packets lost in a full queue.
export type NetworkPath = 'udp' | 'tcp' | 'blocked' | 'unknown';

export interface ProbeStats {
  rttMs: number;
  jitterMs: number;
  lossPct: number;
}

export interface NetworkTestResult {
  path: NetworkPath;
  // False when the server has no relay over UDP: a TCP path then says nothing
  // about the user's network.
  udpOffered: boolean;
  // Null when the relay could not be reached, or was lost half way.
  quality: ProbeStats | null;
  bandwidthMbps: number | null;
}

interface Threshold {
  limited: number;
  bad: number;
}

// The self-test page's thresholds (browser-webrtc-tester). A value at the
// threshold already counts as the worse verdict, except for the bandwidth.
const RTT_MS: Threshold = { limited: 300, bad: 600 };
const JITTER_MS: Threshold = { limited: 30, bad: 100 };
const LOSS_PCT: Threshold = { limited: 2, bad: 5 };
// Here less is worse. From the default bitrates in settings.yml: 2.5 Mbps
// carries a page of five webcams (0.2 each) and a screen share (1.5), 0.5 Mbps
// the audio, the user's own webcam and little else.
const BANDWIDTH_MBPS: Threshold = { limited: 2.5, bad: 0.5 };

const SEVERITY: Verdict[] = ['good', 'limited', 'bad'];

const worst = (verdicts: Verdict[]): Verdict => verdicts.reduce<Verdict>(
  (a, b) => (SEVERITY.indexOf(b) > SEVERITY.indexOf(a) ? b : a),
  'good',
);

const above = (value: number, { limited, bad }: Threshold): Verdict => {
  if (value >= bad) return 'bad';
  return value >= limited ? 'limited' : 'good';
};

const below = (value: number, { limited, bad }: Threshold): Verdict => {
  if (value < bad) return 'bad';
  return value < limited ? 'limited' : 'good';
};

export const pathVerdict = ({ path, udpOffered }: NetworkTestResult): Verdict => {
  if (path === 'blocked' || path === 'unknown') return 'bad';
  return path === 'tcp' && udpOffered ? 'limited' : 'good';
};

// A relay that was reached but carried nothing measurable is not a pass.
export const qualityVerdict = ({ quality }: NetworkTestResult): Verdict => (quality
  ? worst([
    above(quality.rttMs, RTT_MS),
    above(quality.jitterMs, JITTER_MS),
    above(quality.lossPct, LOSS_PCT),
  ])
  : 'bad');

// Without a figure the link is unproven, not weak: the quality has its own say.
export const bandwidthVerdict = ({ bandwidthMbps }: NetworkTestResult): Verdict => (
  bandwidthMbps === null ? 'limited' : below(bandwidthMbps, BANDWIDTH_MBPS)
);

export const overallVerdict = (result: NetworkTestResult): Verdict => (
  worst([pathVerdict(result), qualityVerdict(result), bandwidthVerdict(result)])
);

/**
 * Round trip, jitter and loss from the packets that arrived, by sequence
 * number. Jitter only pairs neighbours, so a lost packet does not widen it.
 */
export const getProbeStats = (sent: number, rtts: Map<number, number>): ProbeStats | null => {
  if (sent === 0 || rtts.size === 0) return null;

  const sorted = [...rtts.values()].sort((a, b) => a - b);
  const deltas: number[] = [];
  rtts.forEach((rtt, seq) => {
    const previous = rtts.get(seq - 1);
    if (previous !== undefined) deltas.push(Math.abs(rtt - previous));
  });

  return {
    // The median: a busy page (the camera preview starting) delays a few packets.
    rttMs: sorted[Math.floor(sorted.length / 2)],
    jitterMs: deltas.length > 0 ? deltas.reduce((a, b) => a + b, 0) / deltas.length : 0,
    lossPct: ((sent - rtts.size) / sent) * 100,
  };
};
