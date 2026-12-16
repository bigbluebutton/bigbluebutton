import { test } from '../core/setup/fixtures';
import { PluginUserHooks } from './pluginUserHooks';

test.describe('User hooks of the plugins', { tag: '@ci' }, () => {
  test('A locked viewer stays in the users given to plugins', async ({ browser, context, page }, testInfo) => {
    const hooks = new PluginUserHooks(browser, context);
    await hooks.initModPage(page, { testInfo });
    await hooks.initUserPage(context, { testInfo });
    await hooks.initUserPage2(context, { testInfo });
    await hooks.lockedViewerStaysInTheUsersGivenToPlugins();
  });
});
