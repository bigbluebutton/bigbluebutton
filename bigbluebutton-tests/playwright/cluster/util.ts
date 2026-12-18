import { BrowserContext, Page as PlaywrightPage } from '@playwright/test';

import { getDefaultLocaleValue } from '../core/util';

export interface SeenResponse {
  url: URL;
  method: string;
  resourceType: string;
  status: number;
  headers: Record<string, string>;
}

// What the browser sent and received over every page of a context, so a test can say which host
// answered a request and with which CORS headers. Attach it before the join.
export class TrafficLog {
  requests: URL[] = [];

  responses: SeenResponse[] = [];

  websockets: URL[] = [];

  constructor(context: BrowserContext, ...openPages: PlaywrightPage[]) {
    context.on('request', (request) => this.requests.push(new URL(request.url())));
    context.on('response', (response) => {
      const request = response.request();
      this.responses.push({
        url: new URL(response.url()),
        method: request.method(),
        resourceType: request.resourceType(),
        status: response.status(),
        headers: response.headers(),
      });
    });
    const watchWebsockets = (page: PlaywrightPage) =>
      page.on('websocket', (websocket) => this.websockets.push(new URL(websocket.url())));
    openPages.forEach(watchWebsockets);
    context.on('page', watchWebsockets);
  }

  requestsTo(hostname: string): URL[] {
    return this.requests.filter((url) => url.hostname === hostname);
  }

  responsesTo(hostname: string, path: RegExp): SeenResponse[] {
    return this.responses.filter((response) => response.url.hostname === hostname && path.test(response.url.pathname));
  }

  websocketsTo(hostname: string, path: RegExp): URL[] {
    return this.websockets.filter((url) => url.hostname === hostname && path.test(url.pathname));
  }
}

// Flags the whiteboard's "Attempting to recover" screen. It shows for 3 s after an unhandled
// rejection (a slide preload the browser refused, for one) and is gone before a test can look.
export async function watchRecoveryScreen(page: PlaywrightPage): Promise<() => Promise<boolean>> {
  await page.addInitScript((message: string) => {
    const win = window as Window & { recoveryScreenShown?: boolean };
    setInterval(() => {
      if (document.body?.textContent?.includes(message)) win.recoveryScreenShown = true;
    }, 100);
  }, getDefaultLocaleValue('app.errorBoundary.attemptingToRecover'));
  return () => page.evaluate(() => (window as Window & { recoveryScreenShown?: boolean }).recoveryScreenShown ?? false);
}
