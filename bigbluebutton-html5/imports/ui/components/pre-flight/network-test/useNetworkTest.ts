import {
  useCallback, useEffect, useMemo, useRef, useState,
} from 'react';
import logger from '/imports/startup/client/logger';
import Auth from '/imports/ui/services/auth';
import { fetchWebRTCMappedStunTurnServers } from '/imports/utils/fetchStunTurnServers';
import openRelayLoop, { RelayLoop } from './relay-loop';
import { NetworkTestResult, overallVerdict } from './verdict';

// A dropped connection reports nothing, so a filtered network takes this long to tell.
const CONNECT_TIMEOUT = 10000;
const FETCH_TIMEOUT = 10000;

export type NetworkTestStep = 'connection' | 'quality' | 'bandwidth';

export type NetworkTestState =
  | { status: 'idle' }
  | { status: 'running'; step: NetworkTestStep }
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
  signal: AbortSignal,
  onStep: (step: NetworkTestStep) => void,
): Promise<NetworkTestResult> => {
  const udpServers = turnServers.filter(isUdp);
  const tcpServers = turnServers.filter((server) => !isUdp(server));
  const errors: Record<string, string> = {};

  const open = async (transport: string, servers: RTCIceServer[]): Promise<RelayLoop | null> => {
    if (servers.length === 0) return null;
    try {
      return await openRelayLoop(servers, CONNECT_TIMEOUT, signal);
    } catch (error) {
      errors[transport] = (error as Error)?.message ?? 'unknown error';
      return null;
    }
  };

  // Side by side, so a network that drops UDP costs one timeout and not two.
  // UDP is what a session prefers, and the TCP loop only matters without it.
  onStep('connection');
  const tcpOpening = open('tcp', tcpServers);
  const udpLoop = await open('udp', udpServers);
  if (udpLoop) tcpOpening.then((loop) => loop?.close());
  const loop = udpLoop ?? await tcpOpening;

  const result: NetworkTestResult = {
    path: 'blocked',
    udpOffered: udpServers.length > 0,
    quality: null,
    bandwidthMbps: null,
  };

  if (loop) {
    result.path = udpLoop ? 'udp' : 'tcp';
    try {
      // One after the other: the bandwidth measure fills the link on purpose.
      onStep('quality');
      result.quality = await loop.measureQuality();
      onStep('bandwidth');
      result.bandwidthMbps = await loop.measureBandwidth();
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

    update({ status: 'running', step: 'connection' });
    try {
      const turnServers = await fetchTurnServers();
      if (controller.signal.aborted) return;
      if (turnServers.length === 0) {
        update({ status: 'unavailable' });
        return;
      }
      const result = await runNetworkTest(
        turnServers,
        controller.signal,
        (step) => update({ status: 'running', step }),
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
