import { expect } from '@playwright/test';

import { ELEMENT_WAIT_EXTRA_LONG_TIME, ELEMENT_WAIT_LONGER_TIME, ELEMENT_WAIT_TIME } from '../core/constants';
import { elements as e } from '../core/elements';
import { readRows } from '../core/graphql';
import { getDefaultLocaleValue } from '../core/util';
import { MultiUsers } from '../user/multiusers';
import { checkNetworkStatus, expectHeartbeatsAccepted, type HeartbeatFrames, openConnectionStatus } from './util';

// public.stats.lastEntriesCap in settings.yml
const MAX_TAB_PRESSES = 40;
const HISTORY_CAP = 20;
const HISTORY_FILL_TIMEOUT = 60000;
const HISTORY_QUERY =
  'subscription { user_connectionStatusHistory(order_by: { statusUpdatedAt: desc }) { statusUpdatedAt } }';
interface HistoryRow {
  statusUpdatedAt: string;
}

export class ConnectionStatus extends MultiUsers {
  async connectionStatusModal() {
    await openConnectionStatus(this.modPage);
    await this.modPage.hasElement(e.connectionStatusModal, 'should display the connection status modal');
  }

  async usersConnectionStatus() {
    await this.modPage.shareWebcam();
    await this.initUserPage();
    await this.userPage.waitAndClick(e.joinAudio);
    await this.userPage.joinMicrophone();
    await this.userPage.shareWebcam();
    await openConnectionStatus(this.modPage);

    await this.userPage.page.waitForFunction(checkNetworkStatus, e.connectionDataContainer, {
      timeout: ELEMENT_WAIT_TIME,
    });
  }

  async reportUserInConnectionIssues() {
    const connectionStatusButton = this.modPage.page.locator(e.connectionStatusBtn);
    const normalAccessibleName = await connectionStatusButton.getAttribute('aria-label');

    await openConnectionStatus(this.modPage);
    await this.modPage.waitAndClick(e.connectionStatusTab2);
    await this.modPage.hasElement(e.connectionStatusItemEmpty, 'should display no users with connection issues');

    // Delay /rtt-check responses to simulate ~1500ms RTT ('danger' status).
    await this.modPage.page.route('**/rtt-check**', async (route) => {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 1500);
      });
      await route.continue();
    });

    try {
      await this.modPage.wasRemoved(
        e.connectionStatusItemEmpty,
        'should not display empty item element with connection issues',
        ELEMENT_WAIT_EXTRA_LONG_TIME,
      );
      await this.modPage.hasElementCount(
        e.connectionStatusItemUser,
        1,
        'should display one user with connection issues',
      );
      await expect(connectionStatusButton).not.toHaveAttribute('aria-label', normalAccessibleName || '');
      await this.modPage.hasElement(e.connectionStatusLevel, 'should expose the connection level as text');
    } finally {
      await this.modPage.page.unroute('**/rtt-check**');
    }
  }

  // The link is a native button: it is reachable with Tab and Enter or Space open the data savings settings.
  async linkToSettingsKeyboardTest(key: 'Enter' | 'Space') {
    await this.modPage.page.route('**/rtt-check**', async (route) => {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 1500);
      });
      await route.continue();
    });

    try {
      await openConnectionStatus(this.modPage);
      await this.modPage.hasElement(
        e.connectionStatusLinkToSettings,
        'should display the link to settings',
        ELEMENT_WAIT_EXTRA_LONG_TIME,
      );
      const link = this.modPage.page.locator(e.connectionStatusLinkToSettings);
      await expect(link).toHaveAccessibleName(getDefaultLocaleValue('app.connection-status.settings'));

      let reachedByTab = false;
      for (let i = 0; i < MAX_TAB_PRESSES && !reachedByTab; i += 1) {
        await this.modPage.page.keyboard.press('Tab');
        reachedByTab = await link.evaluate((element) => element === document.activeElement);
      }
      expect(reachedByTab, 'should reach the link to settings with Tab').toBe(true);

      await this.modPage.page.keyboard.press(key);
      await this.modPage.waitForSelector(e.dataSavingsTab);
    } finally {
      await this.modPage.page.unroute('**/rtt-check**');
    }
  }

  async linkToSettingsTest() {
    // Same approach as reportUserInConnectionIssues: delay /rtt-check to simulate high RTT.
    await this.modPage.page.route('**/rtt-check**', async (route) => {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 1500);
      });
      await route.continue();
    });

    try {
      await openConnectionStatus(this.modPage);
      await this.modPage.hasElement(
        e.connectionStatusLinkToSettings,
        'should display the link to settings',
        ELEMENT_WAIT_EXTRA_LONG_TIME,
      );
      await this.modPage.waitAndClick(e.connectionStatusLinkToSettings);
      await this.modPage.waitForSelector(e.dataSavingsTab);
    } finally {
      await this.modPage.page.unroute('**/rtt-check**');
    }
  }

  async copyStatsTest() {
    await openConnectionStatus(this.modPage);
    await this.modPage.hasElementEnabled(e.copyStats, 'should enable the copy stats button');
    await this.modPage.grantClipboardPermissions();
    await this.modPage.waitAndClick(e.copyStats);
    await expect
      .poll(() => this.modPage.getCopiedText(), { message: 'should copy the connection stats to the clipboard' })
      .toContain('audioCurrentUploadRate');
  }

  // The server only learns that a client is still there from this heartbeat (clientNotResponding in
  // user_connectionStatusReport is derived from the connectionAliveAt it stamps), so it has to run whether
  // or not the connection status UI is shown.
  async heartbeatWithoutConnectionStatusUi(heartbeats: HeartbeatFrames) {
    await this.modPage.hasHiddenElementCount(
      e.connectionStatusBtn,
      0,
      'should not render the connection status button when public.stats.enabled is false',
    );
    await expectHeartbeatsAccepted(heartbeats, ELEMENT_WAIT_LONGER_TIME);
  }

  async heartbeatWithHiddenNavBar(heartbeats: HeartbeatFrames) {
    await this.modPage.hasHiddenElementCount(e.navbarBackground, 0, 'should not render the navigation bar');
    await expectHeartbeatsAccepted(heartbeats, ELEMENT_WAIT_LONGER_TIME);
  }

  async historyKeepsLatestReports() {
    const readHistory = () => readRows<HistoryRow>(this.modPage, HISTORY_QUERY, 'user_connectionStatusHistory');

    await expect
      .poll(async () => (await readHistory()).length, {
        message: 'should fill the connection status history up to the default public.stats.lastEntriesCap',
        timeout: HISTORY_FILL_TIMEOUT,
        intervals: [2000],
      })
      .toBe(HISTORY_CAP);

    const [newest] = await readHistory();
    await expect
      .poll(
        async () => {
          const rows = await readHistory();
          return { rows: rows.length, hasNewerReport: rows[0]?.statusUpdatedAt !== newest?.statusUpdatedAt };
        },
        { message: 'should drop the oldest report when a new one arrives', timeout: ELEMENT_WAIT_EXTRA_LONG_TIME },
      )
      .toEqual({ rows: HISTORY_CAP, hasNewerReport: true });
  }
}
