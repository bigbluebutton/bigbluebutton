import {
  Browser,
  BrowserContext,
  Download,
  expect,
  Locator,
  Page as PlaywrightPage,
  test,
  TestInfo,
} from '@playwright/test';
import * as dotenv from 'dotenv';
import { readFileSync } from 'fs';

import {
  ELEMENT_WAIT_EXTRA_LONG_TIME,
  ELEMENT_WAIT_LONGER_TIME,
  ELEMENT_WAIT_TIME,
  VIDEO_LOADING_WAIT_TIME,
} from './constants';
import { elements as e } from './elements';
import * as helpers from './helpers';
import { getMediaBridgeCreateParam, isLiveKit } from './livekit';
import Logger from './logger';
import { parameters } from './parameters';
import { generateSettingsData, Settings } from './settings';

dotenv.config();

/**
 * A deep-partial of `window.meetingClientSettings`, deep-merged into the live client
 * settings before the app reads them. Lets tests exercise config-only settings that have
 * no per-meeting/userdata override (e.g. `kurento.cameraSortingModes.partitionPrivilegedStreams`).
 */
type ClientSettingsLeaf = string | number | boolean | null;

export interface ClientSettingsOverrides {
  [key: string]: ClientSettingsLeaf | ClientSettingsOverrides | Array<ClientSettingsLeaf | ClientSettingsOverrides>;
}

const isRecord = (val: unknown): val is Record<string, unknown> =>
  typeof val === 'object' && val !== null && !Array.isArray(val);

const isDeepEqual = (a: unknown, b: unknown): boolean => {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => isDeepEqual(v, b[i]));
  if (isRecord(a) && isRecord(b)) {
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every((k) => isDeepEqual(a[k], b[k]));
  }
  return false;
};

/** Lists every leaf of `expected` whose value differs in `actual`, as `a.b.c: expected X, got Y`. */
export function collectOverrideMismatches(expected: ClientSettingsOverrides, actual: unknown, path = ''): string[] {
  return Object.entries(expected).flatMap(([key, value]) => {
    const keyPath = path ? `${path}.${key}` : key;
    const actualValue = isRecord(actual) ? actual[key] : undefined;
    if (isRecord(value) && isRecord(actualValue)) return collectOverrideMismatches(value, actualValue, keyPath);
    return isDeepEqual(value, actualValue)
      ? []
      : [`${keyPath}: expected ${JSON.stringify(value)}, got ${JSON.stringify(actualValue)}`];
  });
}

export interface InitOptionsProps {
  shouldCloseAudioModal?: boolean;
  fullName?: string;
  meetingId?: string;
  createParameter?: string;
  createModules?: string;
  /**
   * Client settings to override server-side, sent as the `clientSettingsOverride` create module so
   * they reach every participant and breakout room. bbb-web drops that module unless
   * `allowOverrideClientSettingsOnCreateCall=true`, so init() checks the delivered settings after
   * join and fails with the remedy when they were ignored. Prefer `clientSettingsOverrides` when
   * patching the one page under test client-side is enough.
   */
  createClientSettingsOverride?: ClientSettingsOverrides;
  joinParameter?: string;
  customMeetingId?: string;
  isRecording?: boolean;
  skipSessionDetailsModal?: boolean;
  shouldCheckAllInitialSteps?: boolean;
  shouldAvoidLayoutCheck?: boolean;
  forceErrorLogFailure?: boolean;
  clientSettingsOverrides?: ClientSettingsOverrides;
  testInfo?: TestInfo | null;
}

interface JoinMicrophoneOptions {
  shouldUnmute?: boolean;
}

interface ShareWebcamOptions {
  shouldConfirmSharing?: boolean;
  videoPreviewTimeout?: number;
}

interface HandleDownloadResult {
  download: Download;
  content: string;
}

// Runs in the browser before the client: merges `settingsOverrides` into window.meetingClientSettings
// whenever the client sets it, so the page runs on the overridden settings
const clientSettingsOverridesInitScript = (settingsOverrides: ClientSettingsOverrides) => {
  const isPlainObject = (val: unknown): val is Record<string, unknown> =>
    typeof val === 'object' && val !== null && !Array.isArray(val);
  const deepMerge = (base: Record<string, unknown>, source: Record<string, unknown>): Record<string, unknown> => {
    const merged: Record<string, unknown> = { ...base };
    Object.keys(source).forEach((key) => {
      const sourceValue = source[key];
      const baseValue = merged[key];
      merged[key] =
        isPlainObject(sourceValue) && isPlainObject(baseValue) ? deepMerge(baseValue, sourceValue) : sourceValue;
    });
    return merged;
  };

  let storedSettings: unknown;
  Object.defineProperty(window, 'meetingClientSettings', {
    configurable: true,
    get() {
      return storedSettings;
    },
    set(value: unknown) {
      // Keep the unpatched server value aside for expectServerClientSettingsOverride.
      // eslint-disable-next-line no-underscore-dangle
      (window as unknown as { __serverMeetingClientSettings?: unknown }).__serverMeetingClientSettings = value;
      storedSettings = isPlainObject(value) ? deepMerge(value, settingsOverrides) : value;
    },
  });
};

// Installs the same patch on a browser context, so a tab it opens later (a breakout room) gets it too
export async function applyClientSettingsOverridesToContext(
  context: BrowserContext,
  overrides: ClientSettingsOverrides,
): Promise<void> {
  await context.addInitScript(clientSettingsOverridesInitScript, overrides);
}

export class Page {
  public browser: Browser;

  public page: PlaywrightPage;

  public logger: Logger;

  public testInfo: TestInfo | null;

  public context?: BrowserContext;

  public username: string;

  public isModerator: boolean;

  public meetingId: string;

  public settings?: Settings;

  constructor(browser: Browser, page: PlaywrightPage, testInfo: TestInfo | null = null) {
    this.browser = browser;
    this.page = page;
    this.logger = new Logger(this);
    this.testInfo = testInfo || null;
    this.username = '';
    this.isModerator = false;
    this.meetingId = '';

    if (testInfo) {
      this.logger.setTestInfo(testInfo);
    }

    if ('context' in page) {
      this.context = page.context();
    }
  }

  async getLastTargetPage(context: BrowserContext): Promise<Page> {
    const contextPages = await context.pages();
    return new Page(this.browser, contextPages[contextPages.length - 1], this.testInfo);
  }

  async init(isModerator: boolean, initOptions?: InitOptionsProps): Promise<void> {
    const {
      shouldCloseAudioModal = true,
      fullName,
      meetingId,
      createParameter: callerCreateParameter,
      createModules,
      createClientSettingsOverride,
      joinParameter,
      customMeetingId,
      skipSessionDetailsModal = true,
      shouldCheckAllInitialSteps,
      shouldAvoidLayoutCheck,
      forceErrorLogFailure,
      clientSettingsOverrides,
      testInfo,
    } = initOptions || {};

    // Route meeting creation through the configured media bridge. On the default
    // (LiveKit) run no extra params are needed - LiveKit is the server default.
    // The legacy run appends explicit bbb-webrtc-sfu bridge params to override it.
    const bridgeParam = getMediaBridgeCreateParam();
    const createParameter =
      callerCreateParameter && bridgeParam
        ? `${callerCreateParameter}&${bridgeParam}`
        : (callerCreateParameter ?? bridgeParam);

    if (!this.testInfo && testInfo) this.testInfo = testInfo;

    this.username = fullName ?? parameters.fullName;
    this.isModerator = isModerator;

    await helpers.setBrowserLogs(this, forceErrorLogFailure);

    if (createModules !== undefined && createClientSettingsOverride !== undefined) {
      throw new Error('Pass either createModules (raw XML) or createClientSettingsOverride, not both');
    }
    const modules =
      createClientSettingsOverride !== undefined
        ? helpers.buildClientSettingsOverrideModule(createClientSettingsOverride)
        : createModules;
    this.meetingId = meetingId || (await helpers.createMeeting(createParameter, customMeetingId, modules));
    const joinUrl = helpers.getJoinURL({
      meetingID: this.meetingId,
      fullName: this.username,
      options: { isModerator, joinParameter, skipSessionDetailsModal },
    });
    if (clientSettingsOverrides) await this.applyClientSettingsOverrides(clientSettingsOverrides);
    const response = await this.page.goto(joinUrl);
    await expect(response!.ok()).toBeTruthy();
    const hasErrorLabel = await this.checkElement(e.errorMessageLabel);
    await expect(
      hasErrorLabel,
      'should pass the authentication and the layout element should be displayed',
    ).toBeFalsy();
    if (createClientSettingsOverride) await this.expectServerClientSettingsOverride(createClientSettingsOverride);
    if (shouldCheckAllInitialSteps !== undefined ? shouldCheckAllInitialSteps : true) {
      // a page expected not to reach the client (shouldAvoidLayoutCheck) has no settings to read
      if (!shouldAvoidLayoutCheck) {
        await this.waitForSelector('div#layout', ELEMENT_WAIT_EXTRA_LONG_TIME);
        this.settings = await generateSettingsData(this.page);
      }
      const { autoJoinAudioModal } = this.settings || {};
      if (shouldCloseAudioModal && autoJoinAudioModal) await this.closeAudioModal();
    }
    // overwrite for font used in CI
    await this.page.addStyleTag({
      content: `
        body {
          font-family: 'Liberation Sans', Arial, sans-serif;
        }`,
    });
  }

  /**
   * Patches `window.meetingClientSettings` before the client reads it, so tests can drive
   * config-only settings that have no per-meeting/userdata override. The client assigns
   * `window.meetingClientSettings` exactly once (settings-loader/component.tsx); we install
   * an accessor ahead of that assignment and deep-merge the overrides into the value.
   * Must run before `page.goto()`.
   */
  async applyClientSettingsOverrides(overrides: ClientSettingsOverrides): Promise<void> {
    await this.page.addInitScript(clientSettingsOverridesInitScript, overrides);
  }

  /**
   * Asserts that the client settings the server delivered contain every leaf of `expected`.
   * bbb-web only logs a warning when it drops the `clientSettingsOverride` create module
   * (allowOverrideClientSettingsOnCreateCall=false, the default), so without this check such a
   * test runs on stock settings and fails later on an assertion that says nothing about the cause.
   */
  async expectServerClientSettingsOverride(expected: ClientSettingsOverrides): Promise<void> {
    await this.page.waitForFunction(
      () => (window as unknown as { meetingClientSettings?: unknown }).meetingClientSettings !== undefined,
      undefined,
      { timeout: ELEMENT_WAIT_EXTRA_LONG_TIME },
    );
    const delivered = await this.page.evaluate(() => {
      const w = window as unknown as { meetingClientSettings?: unknown; __serverMeetingClientSettings?: unknown };
      // eslint-disable-next-line no-underscore-dangle
      return w.__serverMeetingClientSettings ?? w.meetingClientSettings;
    });
    const mismatches = collectOverrideMismatches(expected, delivered);
    expect(
      mismatches,
      `The clientSettingsOverride create module was not applied by ${parameters.server}:\n` +
        `  ${mismatches.join('\n  ')}\n` +
        'bbb-web ignores that module unless allowOverrideClientSettingsOnCreateCall=true is set in ' +
        '/etc/bigbluebutton/bbb-web.properties (then restart bbb-web). CI sets it in .github/actions/install-bbb.',
    ).toEqual([]);
  }

  async handleDownload(
    locator: Locator,
    testInfo?: TestInfo,
    timeout: number = ELEMENT_WAIT_TIME,
  ): Promise<HandleDownloadResult> {
    await locator.waitFor({ state: 'visible', timeout });
    const [download] = await Promise.all([this.page.waitForEvent('download', { timeout }), locator.click({ timeout })]);
    await expect(download).toBeTruthy();
    const filePath = await download.path();
    const content = await readFileSync(filePath!, 'utf8');

    const currentTestInfo = testInfo ?? this.testInfo;
    if (currentTestInfo) {
      await currentTestInfo.attach('downloaded', { path: filePath! });
    }

    return {
      download,
      content,
    };
  }

  async handleNewTab(selector: string, context: BrowserContext): Promise<PlaywrightPage> {
    const [newPage] = await Promise.all([context.waitForEvent('page'), this.waitAndClick(selector)]);
    return newPage;
  }

  async clickMicrophoneButton(): Promise<void> {
    // LiveKit meetings do not expose the Microphone/Listen Only phase of the
    // audio modal, so clicking the microphone button is a no-op there.
    if (!isLiveKit) await this.waitAndClick(e.microphoneButton);
  }

  async joinMicrophone(options: JoinMicrophoneOptions = {}): Promise<void> {
    const { shouldUnmute = true } = options;
    // Firefox holds enumerateDevices() until the tab is the selected one, and the audio
    // modal needs it before it enables its join button
    await this.page.bringToFront();
    await this.waitForSelector(e.audioModal);
    await this.clickMicrophoneButton();
    await this.waitForSelector(e.stopHearingButton);
    await this.waitAndClick(e.joinEchoTestButton);
    await this.wasRemoved(
      e.establishingAudioLabel,
      'should have the establish audio label element removed when established',
      ELEMENT_WAIT_LONGER_TIME,
    );
    await this.hasElement(e.unmuteMicButton, 'should display the unmute mic button after joining microphone');
    if (shouldUnmute) {
      await this.waitAndClick(e.unmuteMicButton);
      await this.hasElement(e.muteMicButton, 'should display the mute mic button after clicking to unmute');
      await this.checkUserTalkingIndicator();
    }
  }

  async leaveAudio(): Promise<void> {
    await this.waitAndClick(e.audioDropdownMenu);
    await this.waitAndClick(e.leaveAudio);
    await this.hasElement(e.joinAudio, 'should display the join audio button');
  }

  async logoutFromMeeting(): Promise<void> {
    const { directLeaveButton } = this.settings || {};

    if (directLeaveButton) {
      await this.waitAndClick(e.leaveMeetingDropdown);
      await this.waitAndClick(e.directLogoutButton);
    } else {
      await this.waitAndClick(e.optionsButton);
      await this.waitAndClick(e.optionsLogoutButton);
    }
  }

  async shareWebcam(options: ShareWebcamOptions = {}): Promise<void> {
    const { shouldConfirmSharing = true, videoPreviewTimeout = ELEMENT_WAIT_TIME } = options;
    const { webcamSharingEnabled } = this.settings || (await generateSettingsData(this.page)) || {};

    test.skip(!webcamSharingEnabled, 'Webcam sharing is disabled');

    await this.waitAndClick(e.joinVideo);
    if (shouldConfirmSharing) {
      await this.page.bringToFront();
      await this.hasElement(
        e.webcamMirroredVideoPreview,
        'should display the video preview when sharing webcam ',
        videoPreviewTimeout,
      );
      await this.waitAndClick(e.startSharingWebcam);
    }
    await this.waitForSelector(e.webcamMirroredVideoContainer, VIDEO_LOADING_WAIT_TIME);
    await this.waitForSelector(e.leaveVideo, VIDEO_LOADING_WAIT_TIME);
    await this.wasRemoved(
      e.webcamConnecting,
      'should stop showing the webcam sharing element after full connection',
      VIDEO_LOADING_WAIT_TIME,
    );
  }

  getVisibleLocator(selector: string): Locator {
    return this.page.locator(`${selector}:visible`);
  }

  getLocatorByIndex(selector: string, index: number): Locator {
    return this.page.locator(selector).nth(index);
  }

  async getSelectorCount(selector: string): Promise<number> {
    const locator = this.page.locator(selector);
    return locator.count();
  }

  async grantClipboardPermissions(): Promise<void> {
    console.log('==> Granting clipboard permissions');
    await this.context!.grantPermissions(['clipboard-write', 'clipboard-read'], { origin: process.env.BBB_URL });
  }

  async getCopiedText(): Promise<string> {
    return this.page.evaluate(async () => navigator.clipboard.readText());
  }

  async closeAudioModal(): Promise<void> {
    await this.hasElement(e.audioModal, 'should display the audio modal', ELEMENT_WAIT_EXTRA_LONG_TIME);
    await this.waitAndClick(e.closeModal);
    // Under LiveKit, closing the audio modal auto-joins audio muted. Leave it so
    // closeAudioModal consistently ends with the user not in audio, matching the
    // legacy bridge behavior the tests rely on.
    if (isLiveKit) {
      // The actions bar (and its audio controls) can be hidden by some create
      // params (e.g. hideActionsBar); only leave audio when the dropdown is
      // actually reachable, otherwise the muted auto-join is harmless and left.
      if (await this.checkElement(e.actionsBarBackground)) {
        await this.waitForSelector(e.audioDropdownMenu, ELEMENT_WAIT_LONGER_TIME);
        await this.leaveAudio();
      }
    }
  }

  async waitForSelector(selector: string, timeout: number = ELEMENT_WAIT_TIME): Promise<void> {
    await this.page.waitForSelector(selector, { timeout });
  }

  async waitForSelectorDetached(selector: string, timeout: number = ELEMENT_WAIT_TIME): Promise<void> {
    await this.page.waitForSelector(selector, { state: 'detached', timeout });
  }

  async getElementBoundingBox(selector: string) {
    const element = await this.page.$(selector);
    return element!.boundingBox();
  }

  async waitUntilHaveCountSelector(
    selector: string,
    count: number,
    timeout: number = ELEMENT_WAIT_TIME,
  ): Promise<void> {
    await this.page.waitForFunction(
      ([selector, count]) => document.querySelectorAll(selector as string).length === count,
      [selector, count],
      { timeout },
    );
  }

  async type(selector: string, text: string): Promise<void> {
    const handle = this.page.locator(selector);
    await handle.pressSequentially(text, { timeout: ELEMENT_WAIT_TIME });
  }

  async fill(selector: string, text: string): Promise<void> {
    const locator = this.page.locator(selector);
    await locator.fill(text);
  }

  /**
   * The whiteboard toolbar keeps as many tools as the board size allows (like tldraw) and puts the
   * others in its "more" menu, rendered only while open: for a tool button (`wbTool-<id>`) that is
   * not in the bar, open that menu. Other selectors are left alone.
   */
  async revealWhiteboardTool(selector: string, timeout: number = ELEMENT_WAIT_TIME): Promise<void> {
    if (!selector.includes('data-test="wbTool-')) return;
    const tool = this.page.locator(selector);
    const more = this.page.locator(e.wbMoreToolsButton);
    try {
      await tool.or(more).first().waitFor({ state: 'visible', timeout });
    } catch {
      return; // neither shows: let the caller's own wait report the missing tool
    }
    if ((await tool.count()) === 0 && (await more.isVisible())) {
      await more.click();
      await this.page.locator(e.wbMoreToolsMenu).waitFor({ state: 'visible', timeout });
    }
    await this.dismissToastsOver(selector, timeout);
  }

  /**
   * The vertical whiteboard toolbar sits at the right of the board, where the notifications stack
   * up: a toast over a tool button takes its clicks. Closes (toasts close on click) only the toasts
   * that cover the button, so the other notifications a test may check stay.
   */
  async dismissToastsOver(selector: string, timeout: number = ELEMENT_WAIT_TIME): Promise<void> {
    const target = await this.page.locator(selector).first().boundingBox();
    if (!target) return;
    const overlaps = (b: { x: number; y: number; width: number; height: number } | null) =>
      !!b &&
      b.x < target.x + target.width &&
      b.x + b.width > target.x &&
      b.y < target.y + target.height &&
      b.y + b.height > target.y;
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      // The whole Toastify toast (its padding included) takes the clicks, not only its content.
      const toasts = this.page.locator('.Toastify__toast');
      let covering = null;
      for (let i = 0; i < (await toasts.count()); i += 1) {
        if (
          overlaps(
            await toasts
              .nth(i)
              .boundingBox()
              .catch(() => null),
          )
        )
          covering = toasts.nth(i);
      }
      if (!covering) return;
      await covering.click({ timeout: ELEMENT_WAIT_TIME }).catch(() => {});
      await this.page.mouse.move(0, 0);
      await this.page.waitForTimeout(300);
    }
  }

  async waitAndClickElement(element: string, index: number = 0, timeout: number = ELEMENT_WAIT_TIME): Promise<void> {
    await this.waitForSelector(element, timeout);
    await this.page.evaluate(
      ([element, index]) => {
        const elements = document.querySelectorAll(element as string);
        if (elements.length > Number(index) && elements[Number(index)]) {
          (elements[Number(index)] as HTMLElement).click();
        }
      },
      [element, index],
    );
  }

  async waitAndClick(selector: string, timeout: number = ELEMENT_WAIT_TIME): Promise<void> {
    await this.revealWhiteboardTool(selector, timeout);
    await this.waitForSelector(selector, timeout);
    await this.page.focus(selector);
    if (!selector.includes('data-test="wbTool-')) {
      await this.page.click(selector, { timeout });
      return;
    }
    // A notification can appear over the tool between the check and the click (the "whiteboard is
    // now available" toast follows a write-access grant): close it and click again.
    const deadline = Date.now() + timeout;
    for (;;) {
      try {
        await this.page.click(selector, { timeout: 1500 });
        return;
      } catch (error) {
        if (Date.now() > deadline) throw error;
        await this.dismissToastsOver(selector, 3000);
      }
    }
  }

  async getByLabelAndClick(label: string, timeout: number = ELEMENT_WAIT_TIME): Promise<void> {
    await this.page.getByLabel(label).first().click({ timeout });
  }

  async checkUserTalkingIndicator(): Promise<void> {
    const isTalkingLocator = this.page.locator(e.isTalking).locator(`:text-is("${this.username}")`);
    await expect(
      isTalkingLocator,
      `should display the "${this.username}" user's talking indicator to himself`,
    ).toBeVisible();
  }

  async checkElement(selector: string, index: number = 0): Promise<boolean> {
    return this.page.evaluate(
      ([selector, index]) => {
        const elements = document.querySelectorAll(selector as string);
        return elements.length > Number(index) && elements[Number(index)] !== null;
      },
      [selector, index],
    );
  }

  async wasRemoved(selector: string, description: string, timeout: number = ELEMENT_WAIT_TIME): Promise<void> {
    const locator = this.page.locator(selector);
    await expect(locator, description).not.toBeVisible({ timeout });
  }

  async wasNthElementRemoved(selector: string, count: number, timeout: number = ELEMENT_WAIT_TIME): Promise<void> {
    const locator = this.page.locator(`:nth-match(${selector},${count})`);
    await expect(locator).not.toBeVisible({ timeout });
  }

  async hasElement(selector: string, description: string, timeout: number = ELEMENT_WAIT_TIME): Promise<void> {
    const locator = this.page.locator(selector);
    await expect(locator, description).toBeVisible({ timeout });
  }

  async hasNElements(
    selector: string,
    count: number,
    description: string,
    timeout: number = ELEMENT_WAIT_TIME,
  ): Promise<void> {
    const locator = this.page.locator(`:nth-match(${selector},${count})`);
    await expect(locator, description).toBeVisible({ timeout });
  }

  async hasElementDisabled(selector: string, description: string, timeout: number = ELEMENT_WAIT_TIME): Promise<void> {
    const locator = this.page.locator(selector);
    await expect(locator, description).toBeDisabled({ timeout });
  }

  async hasElementEnabled(selector: string, description: string, timeout: number = ELEMENT_WAIT_TIME): Promise<void> {
    const locator = this.page.locator(`${selector}:not([disabled])`);
    await expect(locator, description).toBeEnabled({ timeout });
  }

  async hasText(
    selector: string,
    text: string | RegExp | ReadonlyArray<string | RegExp>,
    description: string,
    timeout: number = ELEMENT_WAIT_TIME,
  ): Promise<void> {
    const isToast = /toast/i.test(selector);
    // for toast elements, check for visibility with hasText option (can't guarantee text is in the first toast)
    if (isToast && (typeof text === 'string' || text instanceof RegExp)) {
      const locator = this.page.locator(selector, { hasText: text });
      await expect(locator.first(), description).toBeVisible({ timeout });
    } else {
      const locator = this.page.locator(selector).first();
      await expect(locator, description).toContainText(text, { timeout });
    }
  }

  async haveTitle(title: string): Promise<void> {
    await expect(this.page).toHaveTitle(title);
  }

  async hasNotificationIcon(selector: string, description: string, timeout = ELEMENT_WAIT_TIME) {
    await expect(async () => {
      const hasNotificationIcon = await this.page.evaluate(
        ({ el, publicIndicator, privateIndicator }) => {
          const element = document.querySelector(el);
          if (!element) return false;

          const afterElement = getComputedStyle(element, '::after');
          if (afterElement && afterElement.content !== 'none') {
            return true;
          }

          // Check for unread indicator in public/private buttons inside the chat panel
          const publicBadge = element.querySelector(publicIndicator);
          if (publicBadge) {
            return true;
          }
          const privateBadge = element.querySelector(privateIndicator);
          if (privateBadge) {
            return true;
          }

          return false;
        },
        {
          el: selector,
          publicIndicator: e.publicUnreadIndicator,
          privateIndicator: e.privateUnreadIndicator,
        },
      );
      expect(hasNotificationIcon).toBeTruthy();
    }, description).toPass({ timeout });
  }

  async press(key: string): Promise<void> {
    await this.page.keyboard.press(key);
  }

  async down(key: string): Promise<void> {
    await this.page.keyboard.down(key);
  }

  async up(key: string): Promise<void> {
    await this.page.keyboard.up(key);
  }

  async mouseDoubleClick(x: number, y: number): Promise<void> {
    await this.page.mouse.dblclick(x, y);
  }

  async dragDropSelector(selector: string, position: string): Promise<void> {
    await this.page.locator(selector).dragTo(this.page.locator(position), { timeout: ELEMENT_WAIT_TIME });
  }

  async hoverElement(selector: string): Promise<void> {
    await this.page.locator(selector).hover();
  }

  async dragWebcam(
    cameraSelector: string,
    targetSelector: string | null,
    midDragCallback?: () => Promise<void>,
  ): Promise<void> {
    await this.page.locator(cameraSelector).first().hover({ timeout: 5000 });
    await this.page.mouse.down();
    await this.page.locator(e.whiteboard).hover({ timeout: 5000 }); // dispatches isDragging event
    if (midDragCallback) {
      await midDragCallback();
    }
    if (targetSelector) {
      await this.page.locator(targetSelector).hover({ timeout: 5000 });
    }
    await this.page.mouse.up();
  }

  async dragResizeHandle(selector: string, deltaX: number): Promise<void> {
    const handle = this.page.locator(selector).first();
    await handle.hover({ timeout: 5000 });
    const box = await handle.boundingBox();
    if (!box) throw new Error(`Resize handle not found: ${selector}`);
    await this.page.mouse.down();
    await this.page.mouse.move(box.x + box.width / 2 + deltaX, box.y + box.height / 2, { steps: 10 });
    await this.page.mouse.up();
  }

  async hasElementCount(selector: string, count: number, description: string): Promise<void> {
    const locator = await this.getVisibleLocator(selector);
    await expect(locator, description).toHaveCount(count, { timeout: ELEMENT_WAIT_TIME });
  }

  async hasHiddenElementCount(selector: string, count: number, description: string): Promise<void> {
    const locator = await this.page.locator(selector);
    await expect(locator, description).toHaveCount(count, { timeout: ELEMENT_WAIT_TIME });
  }

  async hasElementChecked(selector: string, description: string) {
    const locator = await this.page.locator(selector);
    await expect(locator, description).toBeChecked();
  }

  async hasElementNotChecked(selector: string, description: string) {
    const locator = await this.page.locator(selector);
    await expect(locator, description).not.toBeChecked();
  }

  async hasValue(selector: string, value: string, description: string): Promise<void> {
    const locator = await this.page.locator(selector);
    await expect(locator, description).toHaveValue(value);
  }

  async backgroundColorTest(selector: string, color: string): Promise<void> {
    await expect(await this.page.$eval(selector, (e) => getComputedStyle(e).backgroundColor)).toBe(color);
  }

  async textColorTest(selector: string, color: string): Promise<void> {
    await expect(await this.page.$eval(selector, (e) => getComputedStyle(e).color)).toBe(color);
  }

  async fontSizeCheck(selector: string, size: string): Promise<void> {
    await expect(await this.page.$eval(selector, (e) => getComputedStyle(e).fontSize)).toBe(size);
  }

  async comparingSelectorsBackgroundColor(selector1: string, selector2: string): Promise<void> {
    const getBackgroundColorComputed = (locator: Locator) =>
      locator.evaluate((elem) => getComputedStyle(elem).backgroundColor);
    const avatarInToastElementColor = this.page.locator(selector1);
    const avatarInUserListColor = this.page.locator(selector2);
    await expect(await getBackgroundColorComputed(avatarInToastElementColor)).toStrictEqual(
      await getBackgroundColorComputed(avatarInUserListColor),
    );
  }

  async reloadPage(): Promise<void> {
    await this.page.reload();
  }

  async selectSlide(slideOption: string, timeout: number = ELEMENT_WAIT_TIME): Promise<void> {
    await this.page.locator(e.skipSlide).selectOption({ label: slideOption }, { timeout });
  }

  async closeAllToastNotifications(): Promise<void> {
    const toastNotificationElement = this.page.locator(e.toastContainer);
    const deadline = Date.now() + ELEMENT_WAIT_LONGER_TIME;
    while ((await toastNotificationElement.count()) > 0 && Date.now() < deadline) {
      try {
        await toastNotificationElement.first().click({ timeout: ELEMENT_WAIT_TIME });
        // A click while the toast is still entering can be ignored, and a pointer
        // left on it pauses its auto-close (pauseOnHover), so move the pointer away.
        await this.page.mouse.move(0, 0);
        await expect(toastNotificationElement.first()).toBeHidden({ timeout: ELEMENT_WAIT_TIME });
      } catch {
        // ignore and retry until deadline
      }
    }
    await this.hasElementCount(e.toastContainer, 0, 'should not display any toast notification after closing all');
  }

  async setHeightWidthViewPortSize({ width = 1366, height = 768 } = {}) {
    await this.page.setViewportSize({ width, height });
  }

  async checkTooltip(selector: string, text: string) {
    await this.hoverElement(selector);
    const locatorTooltip = this.page.locator(`text=${text}`);
    await expect(locatorTooltip).toBeVisible({ timeout: 10000 });
  }
}
