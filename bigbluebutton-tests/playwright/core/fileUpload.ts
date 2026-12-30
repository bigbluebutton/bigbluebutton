import { createHmac } from 'node:crypto';

import { getOwnUserId } from './graphql';
import { Page } from './page';

export async function signedFileUrl(
  page: Page,
  path: string,
  uploadToken?: string,
  knownUserId?: string,
): Promise<string> {
  const userId = knownUserId ?? (await getOwnUserId(page));
  const sessionToken = await page.page.evaluate(() => sessionStorage.getItem('sessionToken'));
  if (!sessionToken) throw new Error('no participant session');
  const message = uploadToken ? `${path}\n${uploadToken}` : path;
  const sig = createHmac('sha256', sessionToken).update(message).digest('hex');
  const query = new URLSearchParams({ u: userId, sig });
  if (uploadToken) query.set('uploadToken', uploadToken);
  return `${path}?${query}`;
}
