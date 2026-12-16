import { expect } from '@playwright/test';

import { ELEMENT_WAIT_LONGER_TIME } from '../core/constants';
import { elements as e } from '../core/elements';
import { Page } from '../core/page';
import { LockViewers } from './lockViewers';
import { openUserListIfClosed } from './util';

// Plugins get the users from the client through window CustomEvents: they announce the hook they use
// with PLUGIN_SUBSCRIBED_TO_BBB_CORE and receive BBB_CORE_SENT_NEW_DATA. These tests speak that
// contract directly, standing in for a plugin.
const USERS_BASIC_INFO = 'Hooks::UseUsersBasicInfo';
const LOADED_USER_LIST = 'Hooks::UseLoadedUserList';

interface HookUser {
  name: string;
  role: string;
}

type ProbeWindow = Window & { bbbUserHooksProbe?: Record<string, HookUser[]> };

async function subscribeAsPlugin(testPage: Page) {
  await testPage.page.evaluate(
    (hooks) => {
      const received: Record<string, HookUser[]> = {};
      (window as ProbeWindow).bbbUserHooksProbe = received;
      window.addEventListener('BBB_CORE_SENT_NEW_DATA', (event) => {
        const { detail } = event as CustomEvent;
        if (!hooks.includes(detail?.hook)) return;
        // useUsersBasicInfo brings { user: [...] } and useLoadedUserList the list itself
        const users: HookUser[] = detail.data?.data?.user ?? detail.data?.data ?? [];
        received[detail.hook] = users.map(({ name, role }) => ({ name, role }));
      });
      hooks.forEach((hook) =>
        window.dispatchEvent(new CustomEvent('PLUGIN_SUBSCRIBED_TO_BBB_CORE', { detail: { hook } })),
      );
    },
    [USERS_BASIC_INFO, LOADED_USER_LIST],
  );
}

export class PluginUserHooks extends LockViewers {
  async lockedViewerStaysInTheUsersGivenToPlugins() {
    const moderator = { name: this.modPage.username, role: 'MODERATOR' };
    const viewer = { name: this.userPage.username, role: 'VIEWER' };
    const otherViewer = { name: this.userPage2.username, role: 'VIEWER' };
    const expectUsers = async (expected: HookUser[], when: string) => {
      for (const hook of [USERS_BASIC_INFO, LOADED_USER_LIST]) {
        await expect
          .poll(
            async () => {
              const users = await this.userPage.page.evaluate(
                (name) => (window as ProbeWindow).bbbUserHooksProbe?.[name] ?? [],
                hook,
              );
              return users.map(({ name, role }) => `${name} ${role}`).sort();
            },
            { message: `${hook} of a viewer ${when}`, timeout: ELEMENT_WAIT_LONGER_TIME },
          )
          .toEqual(expected.map(({ name, role }) => `${name} ${role}`).sort());
      }
    };

    // useLoadedUserList brings the users the panel has loaded
    await openUserListIfClosed(this.userPage);
    await subscribeAsPlugin(this.userPage);
    await expectUsers([moderator, viewer, otherViewer], 'before the lock');

    await this.setParticipantLocks([e.lockUserList], true);
    await expectUsers([moderator, viewer], 'while the user list is hidden');

    await this.setParticipantLocks([e.lockUserList], false);
    await expectUsers([moderator, viewer, otherViewer], 'after the lock is lifted');
  }
}
