import { expect } from '@playwright/test';

import { ELEMENT_WAIT_LONGER_TIME } from '../core/constants';
import { elements as e } from '../core/elements';
import { LockViewers } from './lockViewers';

// Stands in for a plugin that uses useCurrentUser: the SDK asks the client for the data of a hook
// and receives it through these window CustomEvents
const HOOK = 'Hooks::UseCurrentUser';

type CurrentUserData = Record<string, unknown>;
type ProbeWindow = Window & { bbbCurrentUserProbe?: CurrentUserData };

export class PluginCurrentUser extends LockViewers {
  private async expectCurrentUser(expected: CurrentUserData, when: string) {
    await expect
      .poll(() => this.userPage.page.evaluate(() => (window as ProbeWindow).bbbCurrentUserProbe), {
        message: `useCurrentUser ${when}`,
        timeout: ELEMENT_WAIT_LONGER_TIME,
      })
      .toMatchObject(expected);
  }

  async followsTheStateOfTheUser() {
    await this.userPage.page.evaluate((hook) => {
      window.addEventListener('BBB_CORE_SENT_NEW_DATA', (event) => {
        const { detail } = event as CustomEvent;
        if (detail?.hook === hook) (window as ProbeWindow).bbbCurrentUserProbe = detail.data?.data;
      });
      window.dispatchEvent(new CustomEvent('PLUGIN_SUBSCRIBED_TO_BBB_CORE', { detail: { hook } }));
    }, HOOK);

    await this.expectCurrentUser(
      {
        name: this.userPage.username,
        nameSortable: expect.any(String),
        avatar: expect.any(String),
        color: expect.stringMatching(/^#/),
        bot: false,
        isModerator: false,
        presenter: false,
        locked: true,
        raiseHand: false,
        reactionEmoji: null,
        cameras: [],
      },
      'after joining',
    );

    await this.userPage.waitAndClick(e.raiseHandBtn);
    await this.expectCurrentUser({ raiseHand: true }, 'after raising the hand');

    await this.userPage.waitAndClick(e.reactionsButton);
    await this.userPage.waitAndClick(`${e.singleReactionButton}:nth-child(1)`);
    await this.expectCurrentUser({ raiseHand: true, reactionEmoji: expect.any(String) }, 'after reacting');
  }
}
