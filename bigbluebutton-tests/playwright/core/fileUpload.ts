import { getOwnUserId } from './graphql';
import { Page } from './page';

export async function signedFileUrl(page: Page, path: string, uploadToken?: string): Promise<string> {
  const userId = await getOwnUserId(page);
  return page.page.evaluate(
    async ({ path, uploadToken, userId }) => {
      const sessionToken = sessionStorage.getItem('sessionToken');
      if (!sessionToken) throw new Error('no participant session');
      const message = uploadToken ? `${path}\n${uploadToken}` : path;
      const key = await crypto.subtle.importKey(
        'raw',
        new TextEncoder().encode(sessionToken),
        { name: 'HMAC', hash: 'SHA-256' },
        false,
        ['sign'],
      );
      const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message));
      const sig = [...new Uint8Array(signature)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
      const query = new URLSearchParams({ u: userId, sig });
      if (uploadToken) query.set('uploadToken', uploadToken);
      return `${path}?${query}`;
    },
    { path, uploadToken, userId },
  );
}
