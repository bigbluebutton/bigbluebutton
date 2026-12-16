import { test } from '../core/setup/fixtures';
import { PluginCurrentUser } from './pluginCurrentUser';

test.describe('useCurrentUser of the plugins', { tag: '@ci' }, () => {
  test('Follows the state of the user', async ({ browser, context, page }, testInfo) => {
    const currentUser = new PluginCurrentUser(browser, context);
    await currentUser.initPages(page, testInfo);
    await currentUser.followsTheStateOfTheUser();
  });
});
