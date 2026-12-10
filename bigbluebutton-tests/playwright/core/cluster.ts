import { parameters } from './parameters';

// A cluster-proxy run (docs/docs/administration/cluster-proxy.md): BBB_CLIENT_URL names the client as
// the proxy serves it, e.g. https://proxy.bbb-ci.test/bbb-ci/html5client, while BBB_URL stays the node.
// The join lands on the proxy, which serves the client files and the API index; everything else the
// client loads comes from the node, as cross-origin requests with credentials.

export const isClusterRun = (): boolean => parameters.clientUrl !== undefined;

// The client URL a session link opens: the one bbb-web redirects a join to
export function clientSessionUrl(sessionToken: string): string {
  const base = parameters.clientUrl
    ? `${parameters.clientUrl}/`
    : new URL('../html5client/', parameters.server).toString();
  return `${base}?sessionToken=${sessionToken}`;
}

// Whether the browser sees the proxy and the node as different sites, which decides whether the
// node's cookies reach it from a page of the proxy. Browsers compare registrable domains; for the
// host names a test setup uses (proxy.bbb-ci.test and bbb-ci.test share one, bbb-proxy.test and
// bbb-ci.test do not) the last two labels are that domain.
export function isCrossSiteClient(): boolean {
  if (!parameters.clientUrl || !parameters.hostname) return false;
  const site = (hostname: string) => hostname.split('.').slice(-2).join('.');
  return site(new URL(parameters.clientUrl).hostname) !== site(parameters.hostname);
}

// Requests the browser refused for CORS, collected from the console of every page of a test and
// checked by the fixture once the test is over. Through a proxy the client fetches its settings,
// slides, uploads and more from the node with credentials; a missing or wrong CORS header on the
// node fails those requests quietly, so a test would pass by luck or fail far from the cause.
const blockedRequests: string[] = [];
// Chromium's and Firefox's wording
const BLOCKED_BY_CORS = /blocked by CORS policy|Cross-Origin Request Blocked/;
// livekit-client warms its connection up with a HEAD to the signalling URL without a trailing slash,
// which nginx answers with a redirect that carries no CORS headers (#27074, item 4). The websocket
// connects regardless. Drop this once that fix is in.
const KNOWN_BLOCKED = [/ at 'https:\/\/[^']*\/livekit' /];

export function startTrackingBlockedRequests(): void {
  blockedRequests.length = 0;
}

export function recordConsoleMessage(user: string, text: string): void {
  if (!isClusterRun() || !BLOCKED_BY_CORS.test(text) || KNOWN_BLOCKED.some((known) => known.test(text))) return;
  blockedRequests.push(`${user}: ${text}`);
}

export function blockedRequestsSeen(): string[] {
  return [...blockedRequests];
}
