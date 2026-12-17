import { expect, Locator } from '@playwright/test';

import { elements as e } from '../core/elements';
import { ClientSettingsOverrides } from '../core/page';
import { PresentationArea } from '../presentation-area/presentationArea';

// A moderator who is also presenter gets these three apps, all pinned by default
// (app.appsGallery.maxPinnedApps is 3).
const APP_SIDEBAR_BUTTONS: Record<string, string> = {
  [e.breakoutRoomsApp]: e.breakoutRoomSidebarButton,
  [e.pollingApp]: e.pollSidebarButton,
  [e.timerApp]: e.timerStopwatchFeature,
};
const APP_NAMES = Object.keys(APP_SIDEBAR_BUTTONS);

export const TWO_PINNED_APPS_SETTINGS_OVERRIDE: ClientSettingsOverrides = {
  public: { app: { appsGallery: { maxPinnedApps: 2 } } },
};

export const NEW_TIMER_SETTINGS_OVERRIDE: ClientSettingsOverrides = {
  public: { sidebarNavigation: { appsToLabelAsNew: ['timer'] } },
};

export class AppsGallery extends PresentationArea {
  async searchAndLaunchApp() {
    await this.openGallery();
    await this.hasGalleryApps(APP_NAMES, 'should list every app of a moderator presenter');

    await this.modPage.fill(e.appsGallerySearch, 'poll');
    await this.hasGalleryApps([e.pollingApp], 'should list only the app matching the search');
    await this.modPage.fill(e.appsGallerySearch, 'TIMER');
    await this.hasGalleryApps([e.timerApp], 'should match regardless of letter case');
    await this.modPage.fill(e.appsGallerySearch, 'zzz');
    await this.hasGalleryApps([], 'should list no app when nothing matches');
    await this.modPage.fill(e.appsGallerySearch, '');
    await this.hasGalleryApps(APP_NAMES, 'should list every app again once the search is emptied');

    await this.galleryApp(e.pollingApp).click();
    await this.modPage.hasElement(e.pollPaneTitle, 'should open the polling panel from the gallery');
    await this.modPage.hasElement(e.pollQuestionArea, 'should show the poll creation form');
    await this.modPage.wasRemoved(e.appsGalleryTitle, 'should replace the gallery with the app');
  }

  async unpinAndPinApp() {
    await this.openGallery();
    await this.modPage.hasText(
      e.pinnedAppsCounter,
      '3 out of 3 pinned apps',
      'should count the apps pinned by default',
    );
    const timerPinToggle = this.pinToggle(e.timerApp);
    await expect(timerPinToggle, 'should show the timer as pinned').toHaveAttribute('aria-pressed', 'true');
    await this.modPage.hasElement(e.timerStopwatchFeature, 'should show the pinned timer in the sidebar');

    await timerPinToggle.click();
    await expect(timerPinToggle, 'should show the timer as unpinned').toHaveAttribute('aria-pressed', 'false');
    await expect(timerPinToggle, 'should name the timer pin toggle').toHaveAttribute('aria-label', `Pin ${e.timerApp}`);
    await this.modPage.wasRemoved(e.timerStopwatchFeature, 'should remove the timer button from the sidebar');
    await this.modPage.hasText(e.pinnedAppsCounter, '2 out of 3 pinned apps', 'should count one pinned app less');
    await this.hasGalleryApps(APP_NAMES, 'should keep the unpinned timer in the gallery');

    await timerPinToggle.click();
    await expect(timerPinToggle, 'should show the timer as pinned again').toHaveAttribute('aria-pressed', 'true');
    await expect(timerPinToggle, 'should keep the same accessible name when pressed').toHaveAttribute(
      'aria-label',
      `Pin ${e.timerApp}`,
    );
    await this.modPage.dragResizeHandle(e.resizeSidebarContentMain, 500);
    await this.modPage.page.getByRole('button', { name: 'Grid view' }).click();
    await expect(this.pinToggle(e.timerApp), 'should name the timer pin toggle in grid view').toHaveAttribute(
      'aria-label',
      `Pin ${e.timerApp}`,
    );
    await this.galleryApp(e.timerApp).focus();
    await this.modPage.page.keyboard.press('Tab');
    await expect(
      this.pinToggle(e.timerApp),
      'should focus the grid pin toggle after the app open button',
    ).toBeFocused();
    await this.modPage.hasElement(e.timerStopwatchFeature, 'should bring the timer button back to the sidebar');
    await this.modPage.hasText(e.pinnedAppsCounter, '3 out of 3 pinned apps', 'should count the timer again');
    await this.modPage.waitAndClick(e.timerStopwatchFeature);
    await this.modPage.hasElement(e.timerHeader, 'should open the timer from its sidebar button');
  }

  // with the maximum lowered to 2, one of the three apps starts unpinned
  async pinBeyondTheMaximum() {
    await this.openGallery();
    await this.modPage.hasText(e.pinnedAppsCounter, '2 out of 2 pinned apps', 'should pin no more apps than allowed');
    await expect.poll(() => this.sidebarPinnedApps(), { message: 'should show two pinned apps' }).toHaveLength(2);
    await this.hasAppLists(2, 1);
    await this.modPage.dragResizeHandle(e.resizeSidebarContentMain, 500);
    await this.modPage.page.getByRole('button', { name: 'Grid view' }).click();
    await this.hasAppLists(2, 1);
    const [oldestPinnedApp, newestPinnedApp] = await this.sidebarPinnedApps();
    const unpinnedApp = APP_NAMES.find((name) => name !== oldestPinnedApp && name !== newestPinnedApp)!;
    await expect(this.pinToggle(unpinnedApp), 'should show the third app as unpinned').toHaveAttribute(
      'aria-pressed',
      'false',
    );

    // there is no warning: the app pinned first makes room for the new one
    await this.pinToggle(unpinnedApp).click();
    await expect(this.pinToggle(unpinnedApp), 'should pin the third app').toHaveAttribute('aria-pressed', 'true');
    await expect(this.pinToggle(oldestPinnedApp), 'should unpin the app pinned first').toHaveAttribute(
      'aria-pressed',
      'false',
    );
    await expect
      .poll(() => this.sidebarPinnedApps(), { message: 'should replace the app pinned first in the sidebar' })
      .toEqual([newestPinnedApp, unpinnedApp]);
    await this.modPage.hasText(e.pinnedAppsCounter, '2 out of 2 pinned apps', 'should still count two pinned apps');
  }

  async openGallery() {
    await this.modPage.waitAndClick(e.appsGallerySidebarButton);
    await this.modPage.hasElement(e.appsGalleryTitle, 'should open the apps gallery');
  }

  galleryApp(name: string): Locator {
    return this.modPage.page
      .locator(e.appsGalleryItem)
      .filter({ has: this.modPage.page.getByText(name, { exact: true }) });
  }

  pinToggle(name: string): Locator {
    return this.galleryApp(name).locator('xpath=..').locator(e.appsGalleryPinToggle);
  }

  async hasGalleryApps(names: string[], description: string) {
    await expect(this.modPage.page.locator(e.appsGalleryItem), description).toHaveCount(names.length);
    await Promise.all(
      names.map(async (name) => {
        await expect(this.galleryApp(name), `${description}: ${name}`).toHaveCount(1);
      }),
    );
  }

  async hasAppLists(pinnedCount: number, otherCount: number) {
    await expect(
      this.modPage.page.getByRole('list', { name: 'Pinned apps' }).getByRole('listitem'),
      'should expose pinned apps as list items',
    ).toHaveCount(pinnedCount);
    await expect(
      this.modPage.page.getByRole('list', { name: 'Other apps' }).getByRole('listitem'),
      'should expose other apps as list items',
    ).toHaveCount(otherCount);
  }

  async hasNewAppAccessibleName() {
    await this.openGallery();
    await expect(this.galleryApp(e.timerApp)).toHaveAccessibleName(`${e.timerApp} New`);
    await this.modPage.dragResizeHandle(e.resizeSidebarContentMain, 500);
    await this.modPage.page.getByRole('button', { name: 'Grid view' }).click();
    await expect(this.galleryApp(e.timerApp)).toHaveAccessibleName(`${e.timerApp} New`);
  }

  async hasPluginBadgeAccessibleName() {
    const itemId = 'apps-gallery-badge-item';
    const itemName = 'Accessibility test app';
    await this.modPage.page.waitForFunction(
      ({ pluginName, id, name }) => {
        const api = Object.values(
          (
            window as Window & {
              bbb_plugins?: Record<
                string,
                {
                  pluginName?: string;
                  setGenericContentItems: (items: unknown[]) => string[];
                }
              >;
            }
          ).bbb_plugins || {},
        ).find((plugin) => plugin.pluginName === pluginName);
        if (!api) return false;
        const items = api.setGenericContentItems([
          {
            id,
            type: 'GENERIC_CONTENT_SIDEKICK_AREA',
            name,
            section: 'Tests',
            buttonIcon: 'apps',
            open: false,
            dataTest: id,
            contentFunction: () => ({ render: () => {}, unmount: () => {} }),
          },
        ]);
        return items.length === 1;
      },
      { pluginName: this.pluginName, id: itemId, name: itemName },
    );
    await this.modPage.page.evaluate((id) => {
      window.dispatchEvent(
        new CustomEvent('SET_GENERIC_CONTENT_SIDEKICK_AREA_BADGE', {
          detail: { id, badgeContent: '3' },
        }),
      );
    }, itemId);
    await this.openGallery();
    await expect(this.galleryApp(itemName)).toHaveAccessibleName(`${itemName} 3`);
  }

  // the apps pinned to the sidebar, in the order they were pinned
  async sidebarPinnedApps(): Promise<string[]> {
    const sidebarButtons = await this.modPage.page
      .locator(e.navigationSidebarContainer)
      .locator(Object.values(APP_SIDEBAR_BUTTONS).join(', '))
      .evaluateAll((buttons) => buttons.map((button) => button.getAttribute('data-test') ?? ''));
    return sidebarButtons.map(
      (dataTest) => APP_NAMES.find((name) => APP_SIDEBAR_BUTTONS[name].includes(`"${dataTest}"`)) ?? dataTest,
    );
  }
}
