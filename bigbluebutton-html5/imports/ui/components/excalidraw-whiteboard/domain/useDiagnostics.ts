import { useEffect, useRef } from 'react';
import logger from '/imports/startup/client/logger';
import { createDiagnostics, DiagnosticsDeps, WhiteboardDiagnostics } from '../sync/diagnostics';

type DiagnosticsWindow = Window & { bbbWhiteboardDiagnostics?: unknown };

/** The browser side of the diagnostics: performance clock and entries, the interval, the logger, window. */
const browserDeps = (): DiagnosticsDeps => ({
  now: () => performance.now(),
  setInterval: (fn, ms) => window.setInterval(fn, ms),
  clearInterval: (handle) => window.clearInterval(handle as number),
  log: (summary) => logger.debug({ logCode: 'excalidraw_whiteboard_diagnostics', extraInfo: summary },
    'Excalidraw whiteboard diagnostics'),
  publish: (snapshot) => {
    // Read by the load harness's browser probe and by whoever opens the console.
    const w = window as DiagnosticsWindow;
    if (snapshot) w.bbbWhiteboardDiagnostics = snapshot;
    else delete w.bbbWhiteboardDiagnostics;
  },
  measure: (name, start, end) => { performance.measure(name, { start, end }); },
  clearMeasures: (name) => performance.clearMeasures(name),
});

/**
 * The diagnostics of the visible board (public.excalidrawWhiteboard.diagnostics, read once at mount):
 * one instance shared by the socket and the scene writer, its windows running while mounted. Off, it
 * is null and nothing is created.
 */
export default function useDiagnostics(enabled: boolean | undefined): WhiteboardDiagnostics | null {
  const ref = useRef<WhiteboardDiagnostics | null | undefined>(undefined);
  if (ref.current === undefined) ref.current = enabled === true ? createDiagnostics(true, browserDeps()) : null;
  const diagnostics = ref.current;

  useEffect(() => {
    if (!diagnostics) return undefined;
    diagnostics.start();
    return () => diagnostics.stop();
  }, [diagnostics]);

  return diagnostics;
}
