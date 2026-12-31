import { initializePages, linkIssue } from '../core/helpers';
import { test } from '../core/setup/fixtures';
import { JOIN_PARAMETERS } from '../parameters/userdataParameters';
import { Options } from './options';

// Shown as "Join by URL" in the session details; the client never opens it.
const JOIN_URL = 'https://bbb-test-stub.local/join/session-details';

test.describe.parallel('Options', { tag: '@ci' }, () => {
  let options: Options;

  test.beforeEach(async ({ browser, context }, testInfo) => {
    options = new Options(browser, context);
    await initializePages(options, browser, { testInfo });
  });

  test('Open about modal', async () => {
    await options.openedAboutModal();
  });

  test('Open Help Button', async () => {
    await options.openHelp();
  });

  test('Locales', { tag: '@nightly' }, async () => {
    await options.localesTest();
  });

  test('Dark mode', async () => {
    await options.darkMode();
  });

  test('Font size', async () => {
    await options.fontSizeTest();
  });

  test('Auto hide whiteboard toolbar', { tag: '@known-issue' }, async () => {
    linkIssue(24367);
    await options.autoHideWhiteboardToolbar();
  });

  test('Single option replaces the options dropdown', async () => {
    await options.singleOptionBecomesDirectButton();
  });

  test('Unsaved settings changes', async () => {
    await options.unsavedSettingsChanges();
  });

  test('Dark mode kept after reload', async () => {
    await options.darkModeKeptAfterReload();
  });

  test('Font size kept after reload', async () => {
    linkIssue(26129);
    await options.fontSizeKeptAfterReload();
  });

  test('Right-to-left layout', async () => {
    await options.rightToLeftLayout();
  });

  test('Locale kept after reload', async () => {
    await options.localeKeptAfterReload();
  });

  test.describe('Data savings', () => {
    test('Webcam sharing settings', { tag: '@media' }, async () => {
      await options.initUserPage(options.modPage.context);
      await options.enableOtherParticipantsWebcams();
    });

    test('Desktop sharing settings', { tag: '@media' }, async () => {
      await options.initUserPage(options.modPage.context);
      await options.enableOtherParticipantsDesktopSharing();
    });
  });
});

test.describe.parallel('Session details', { tag: '@ci' }, () => {
  test('Open from the meeting title and copy the join URL', async ({ browser, context, page }, testInfo) => {
    const options = new Options(browser, context);
    await options.initModPage(page, { createParameter: `loginURL=${encodeURIComponent(JOIN_URL)}`, testInfo });
    await options.sessionDetails(JOIN_URL);
  });
});

// Client-settings override checks for public.app.shortcuts; like the other override-driven checks
// they run nightly rather than in the gate. The direct leave button is off so that the options menu
// has more than one option and keeps its trigger, which carries the openOptions access key.
test.describe.parallel('Keyboard shortcuts settings', { tag: '@nightly' }, () => {
  test('Remapped access keys apply to the buttons and to the shortcuts tab', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    const options = new Options(browser, context);
    await options.initModPage(page, {
      testInfo,
      joinParameter: JOIN_PARAMETERS.directLeaveButtonOff,
      clientSettingsOverrides: {
        public: { app: { shortcuts: { openOptions: { accesskey: 'Q' }, toggleUserList: { accesskey: 'W' } } } },
      },
    });
    await options.remappedAccessKeys('Q', 'W');
  });

  test('A stale descId field in an override is ignored', async ({ browser, context, page }, testInfo) => {
    const options = new Options(browser, context);
    await options.initModPage(page, {
      testInfo,
      joinParameter: JOIN_PARAMETERS.directLeaveButtonOff,
      clientSettingsOverrides: { public: { app: { shortcuts: { openOptions: { descId: 'renamed' } } } } },
    });
    await options.shortcutsUnaffectedByStaleDescId();
  });
});

test.describe('Options dropdown with more than one option', { tag: '@ci' }, () => {
  test('Options dropdown keyboard navigation', async ({ browser, context }, testInfo) => {
    const options = new Options(browser, context);
    await initializePages(options, browser, {
      testInfo,
      joinParameter: JOIN_PARAMETERS.directLeaveButtonOff,
    });
    await options.keyboardNavigationOptionsDropdown();
  });
});
