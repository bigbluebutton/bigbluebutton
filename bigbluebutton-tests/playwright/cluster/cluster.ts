import { expect } from '@playwright/test';

import { parameters } from '../core/parameters';
import { MultiUsers } from '../user/multiusers';
import { SeenResponse } from './util';

export class Cluster extends MultiUsers {
  // the node: BBB_URL, where the API and every direct request of the client go
  readonly node = parameters.hostname as string;

  // the client as the proxy serves it: BBB_CLIENT_URL, with its trailing slash
  readonly client = new URL(`${parameters.clientUrl}/`);

  // the path the proxy mounts this node under: /bbb-ci for /bbb-ci/html5client/
  get mountPath(): string {
    return this.client.pathname.replace(/\/html5client\/$/, '');
  }

  // The headers that let the client, on the proxy's origin, read an answer of the node
  expectCorsForClient(response: SeenResponse, { credentials = true } = {}): void {
    const what = `${response.method} ${response.url.pathname}`;
    expect(response.headers['access-control-allow-origin'], `${what} should allow the proxy origin`).toBe(
      this.client.origin,
    );
    if (credentials) {
      expect(response.headers['access-control-allow-credentials'], `${what} should allow credentials`).toBe('true');
    }
  }
}
