import {
  useCallback, useEffect, useMemo, useRef, useState,
} from 'react';
import logger from '/imports/startup/client/logger';
import Auth from '/imports/ui/services/auth';
import { fetchWebRTCMappedStunTurnServers } from '/imports/utils/fetchStunTurnServers';
import { hasPendingDownloads, whenDownloadsSettle } from '/imports/utils/pendingDownloads';
import openRelayLoop, { RelayLoop, RelayLoopError } from './relay-loop';
import { NetworkTestResult, overallVerdict } from './verdict';

// A filtered network reports nothing, so it takes this long to tell. The relay
// takes two round trips to answer: a link so slow or busy that the request for
// its credentials crawled gets twice that request's time on top.
const REACH_TIMEOUT = 10000;
const REACH_TIMEOUT_MAX = 40000;
// Past this, a relay that did not answer does not prove a firewall.
const SLOW_FETCH = 3000;
// Added once the relay has answered, for the rest of the connection.
const CONNECT_EXTRA_TIMEOUT = 15000;
const FETCH_TIMEOUT = 20000;
// The client's own downloads, some 3 MB for the noise suppression alone, would
// be measured as a weak network. That is about 80 seconds at 0.3 Mbps; past
// this the test goes on with whatever is left of the link.
const DOWNLOADS_TIMEOUT = 120000;

export type NetworkTestStep = 'downloads' | 'connection' | 'quality' | 'bandwidth';

export type NetworkTestState =
  | { status: 'idle' }
  // The result holds what the steps before this one found.
  | { status: 'running'; step: NetworkTestStep; result: NetworkTestResult | null }
  | { status: 'done'; result: NetworkTestResult }
  // The server has no relay to test against.
  | { status: 'unavailable' }
  | { status: 'failed' };

export interface NetworkTest {
  state: NetworkTestState;
  run: () => void;
}

const urlsOf = ({ urls }: RTCIceServer): string[] => (Array.isArray(urls) ? urls : [urls]);

const isTurn = (server: RTCIceServer) => urlsOf(server).some((url) => /^turns?:/i.test(url));

// turn: is UDP unless it says otherwise, turns: is TLS over TCP.
const isUdp = (server: RTCIceServer) => urlsOf(server)
  .every((url) => /^turn:/i.test(url) && !/[?&]transport=tcp/i.test(url));

const fetchTurnServers = async (): Promise<RTCIceServer[]> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('STUN/TURN fetch timed out')), FETCH_TIMEOUT);
  });
  try {
    const servers = await Promise.race([
      fetchWebRTCMappedStunTurnServers(Auth.sessionToken) as Promise<RTCIceServer[]>,
      timeout,
    ]);
    return servers.filter(isTurn);
  } finally {
    clearTimeout(timer);
  }
};

const runNetworkTest = async (
  turnServers: RTCIceServer[],
  fetchDuration: number,
  settleDownloads: () => Promise<void>,
  signal: AbortSignal,
  onStep: (step: NetworkTestStep, result: NetworkTestResult) => void,
): Promise<NetworkTestResult> => {
  const udpServers = turnServers.filter(isUdp);
  const tcpServers = turnServers.filter((server) => !isUdp(server));
  const reachTimeout = Math.min(REACH_TIMEOUT + 2 * fetchDuration, REACH_TIMEOUT_MAX);
  const errors: Record<string, string> = {};
  const reached = { udp: false, tcp: false };

  const open = async (
    transport: 'udp' | 'tcp',
    servers: RTCIceServer[],
  ): Promise<RelayLoop | null> => {
    if (servers.length === 0) return null;
    try {
      const opened = await openRelayLoop(
        servers,
        reachTimeout,
        reachTimeout + CONNECT_EXTRA_TIMEOUT,
        signal,
      );
      reached[transport] = true;
      return opened;
    } catch (error) {
      reached[transport] = error instanceof RelayLoopError && error.relayReached;
      errors[transport] = (error as Error)?.message ?? 'unknown error';
      return null;
    }
  };

  // Side by side, so a network that drops UDP costs one timeout and not two.
  // UDP is what a session prefers, and the TCP loop only matters without it.
  const tcpOpening = open('tcp', tcpServers);
  const udpLoop = await open('udp', udpServers);
  if (udpLoop) tcpOpening.then((loop) => loop?.close());
  const loop = udpLoop ?? await tcpOpening;

  const result: NetworkTestResult = {
    path: fetchDuration < SLOW_FETCH ? 'blocked' : 'unknown',
    udpOffered: udpServers.length > 0,
    quality: null,
    bandwidthMbps: null,
  };

  // Reached but never connected still passes the firewall: what is left out is
  // the measurements, which counts as a poor connection.
  if (reached.tcp) result.path = 'tcp';
  if (reached.udp) result.path = 'udp';

  // A download can still start during the test, as when the user only then allows
  // the microphone. One that outlasts the measure spoiled it: take it once more.
  const measureUndisturbed = async <T>(measure: () => Promise<T>): Promise<T> => {
    await settleDownloads();
    const measured = await measure();
    if (!hasPendingDownloads()) return measured;
    await settleDownloads();
    return measure();
  };

  if (loop) {
    result.path = udpLoop ? 'udp' : 'tcp';
    try {
      // One after the other: the bandwidth measure fills the link on purpose.
      onStep('quality', { ...result });
      result.quality = await measureUndisturbed(loop.measureQuality);
      onStep('bandwidth', { ...result });
      result.bandwidthMbps = await measureUndisturbed(loop.measureBandwidth);
    } catch (error) {
      errors.measure = (error as Error)?.message ?? 'unknown error';
    } finally {
      loop.close();
    }
  }

  if (!signal.aborted) {
    logger.info({
      logCode: 'pre_flight_network_test',
      extraInfo: { ...result, verdict: overallVerdict(result), errors },
    }, `Pre-flight network test: ${overallVerdict(result)}`);
  }

  return result;
};

/**
 * Runs the network test and holds its state, above the layouts that show it: a
 * result outlives a device error or the phone breakpoint. Leaving the
 * pre-flight, the join included, ends a test still running.
 */
const useNetworkTest = (): NetworkTest => {
  const [state, setState] = useState<NetworkTestState>({ status: 'idle' });
  const controllerRef = useRef<AbortController | null>(null);

  useEffect(() => () => controllerRef.current?.abort(), []);

  const run = useCallback(async () => {
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    const update = (next: NetworkTestState) => {
      if (!controller.signal.aborted) setState(next);
    };

    const downloadsDeadline = performance.now() + DOWNLOADS_TIMEOUT;
    const settleDownloads = () => whenDownloadsSettle(
      Math.max(0, downloadsDeadline - performance.now()),
      controller.signal,
    );

    update({
      status: 'running',
      step: hasPendingDownloads() ? 'downloads' : 'connection',
      result: null,
    });
    try {
      await settleDownloads();
      if (controller.signal.aborted) return;
      update({ status: 'running', step: 'connection', result: null });
      const fetchedFrom = performance.now();
      const turnServers = await fetchTurnServers();
      const fetchDuration = performance.now() - fetchedFrom;
      if (controller.signal.aborted) return;
      if (turnServers.length === 0) {
        update({ status: 'unavailable' });
        return;
      }
      const result = await runNetworkTest(
        turnServers,
        fetchDuration,
        settleDownloads,
        controller.signal,
        (step, result) => update({ status: 'running', step, result }),
      );
      update({ status: 'done', result });
    } catch (error) {
      if (controller.signal.aborted) return;
      logger.warn({
        logCode: 'pre_flight_network_test_failed',
        extraInfo: { errorMessage: (error as Error)?.message },
      }, 'Pre-flight network test could not run');
      update({ status: 'failed' });
    }
  }, []);

  return useMemo(() => ({ state, run }), [state, run]);
};

export default useNetworkTest;
