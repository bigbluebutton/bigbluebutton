// Read the presenter flag when the ping is sent. The heartbeat handler is created
// once, so a closed-over boolean stays stuck on the role from the first render.
export function connectionAliveTraceLog(
  isPresenter: () => boolean,
  syncedNow: Date,
): string {
  return isPresenter() ? `traceLog@client|${syncedNow.toISOString()}` : '';
}
