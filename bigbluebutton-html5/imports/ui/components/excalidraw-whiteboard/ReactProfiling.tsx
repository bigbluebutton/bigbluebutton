import React, { Profiler, ProfilerOnRenderCallback, useCallback } from 'react';
import type { WhiteboardDiagnostics } from './sync/diagnostics';

interface ReactProfilingProps {
  /** The subtree's name in the diagnostics (window.bbbWhiteboardDiagnostics ... react.ids). */
  id: string;
  /** The board's diagnostics (public.excalidrawWhiteboard.diagnostics); null when off. */
  diagnostics: WhiteboardDiagnostics | null;
  children: React.ReactNode;
}

const Profiled: React.FC<ReactProfilingProps & { diagnostics: WhiteboardDiagnostics }> = ({
  id, diagnostics, children,
}) => {
  const onRender = useCallback<ProfilerOnRenderCallback>(
    (profilerId, phase, actualDuration, baseDuration, _startTime, commitTime) => {
      diagnostics.reactRendered(profilerId, phase, actualDuration, baseDuration, commitTime);
    },
    [diagnostics],
  );
  return <Profiler id={id} onRender={onRender}>{children}</Profiler>;
};

/**
 * The render durations of a subtree of the board, for the diagnostics. React reports them only in its
 * profiling build (webpack REACT_PROFILING=1 aliases react-dom to react-dom/profiling); in the normal
 * build a <Profiler> never calls back. With the diagnostics off there is no Profiler at all: the
 * children as they are. The diagnostics are fixed for the life of the board, so the two never swap.
 */
const ReactProfiling: React.FC<ReactProfilingProps> = ({ id, diagnostics, children }) => {
  if (!diagnostics) return <>{children}</>;
  return <Profiled id={id} diagnostics={diagnostics}>{children}</Profiled>;
};

export default ReactProfiling;
