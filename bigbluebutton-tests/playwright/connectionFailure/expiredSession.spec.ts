import { expect } from '@playwright/test';

import { clientSessionUrl, isClusterRun } from '../core/cluster';
import { elements as e } from '../core/elements';
import { test } from '../core/setup/fixtures';

// Every stale invite link ends up here: nginx answers 401, the client never gets its settings (nor
// an intl), and the screen used to be a bare "Oops, something went wrong" with nothing else on it.
test.describe('Expired session link', { tag: ['@ci', '@cluster'] }, () => {
  test.beforeEach(async ({ page }) => {
    // No meeting on purpose - a token bbb-web has never heard of fails exactly like an expired one.
    await page.goto(clientSessionUrl('expiredsessiontoken0'));
  });

  test('Names the ended session instead of a generic failure', async ({ page }) => {
    // Through a cluster proxy the node's 401 carries no CORS headers, so the client cannot read the
    // status and shows the generic failure instead of the session's end
    test.fail(isClusterRun(), 'https://github.com/bigbluebutton/bigbluebutton/issues/27074');
    // The screen only paints once the settings loaders give up, which is not instant in CI.
    await expect(page.locator(e.errorScreenMessage)).toBeVisible({ timeout: 60_000 });
    await expect(page.locator(e.errorScreenCode)).toHaveText('410');
    // The actionable part: what the user can do next, not just that something broke.
    await expect(page.locator(e.errorScreenDescription)).not.toBeEmpty();
  });
});
