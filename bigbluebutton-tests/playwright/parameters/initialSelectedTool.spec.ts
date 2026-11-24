import { expect, type Page as PlaywrightPage } from '@playwright/test';

import { elements as e } from '../core/elements';
import { Page } from '../core/page';
import { test } from '../core/setup/fixtures';
import { MultiUsers } from '../user/multiusers';
import { dragAcrossWhiteboard } from '../whiteboard/util';

// The tools of the whiteboard toolbar (button data-test="wbTool-<id>"); the shapes draw a geo element.
const tools = ['select', 'hand', 'draw', 'highlight', 'eraser', 'arrow', 'text', 'note', 'line', 'frame', 'laser'];
const shapes = ['rectangle', 'ellipse', 'diamond', 'triangle'];
// Not a tool of the whiteboard: an action of the toolbar settings lists, a shape the whiteboard does
// not have, or no tool name at all. The whiteboard then starts on the selection tool.
const invalidTools = [
  'more',
  'actions',
  'delete-selected-items',
  'unknown-tool',
  'cloud',
  'false',
  'null',
  '42',
  '[]',
  '{}',
];
// What the whiteboard picks when the initial tool is not usable (tool-state.ts fallbackTool).
const FALLBACK_TOOL = 'select';

const autoJoinAudioOff = 'userdata-bbb_auto_join_audio=false';
const joinParameter = (tool: string) =>
  new URLSearchParams({
    'userdata-bbb_initial_selected_tool': tool,
    'userdata-bbb_auto_join_audio': 'false',
  }).toString();
const initialSelectedToolSetting = (initialSelectedTool: string) => ({
  public: { excalidrawWhiteboard: { toolbar: { initialSelectedTool } } },
});

const pressedTool = '[data-test^="wbTool-"][aria-pressed="true"]';

// `noop`: no tool is selected (no write access, or no drawing tool allowed).
async function expectTool(page: PlaywrightPage, tool: string) {
  await expect(page.locator(e.whiteboard)).toBeVisible();
  if (tool === 'noop') {
    await expect(page.locator(pressedTool)).toHaveCount(0);
  } else {
    await expect(page.locator(pressedTool)).toHaveCount(1);
    await expect(page.locator(pressedTool)).toHaveAttribute('data-test', `wbTool-${tool}`);
  }
  await expect(page.getByText("Something's gone wrong.", { exact: true })).toBeHidden();
}

async function expectDrawnShape(testPage: Page) {
  const before = await testPage.page.locator(e.wbDrawnShape).count();
  await dragAcrossWhiteboard(testPage, 0.3, 0.6);
  await expect.poll(() => testPage.page.locator(e.wbDrawnShape).count()).toBeGreaterThan(before);
}

// Keep representative cases in CI; run the remaining variants with @nightly or the full file.
test.describe.parallel('Initial selected whiteboard tool', () => {
  for (const tool of [...tools, ...shapes]) {
    test(
      `selects ${tool}`,
      { tag: ['draw', 'rectangle'].includes(tool) ? '@ci' : '@nightly' },
      async ({ browser, page }, testInfo) => {
        const errors: string[] = [];
        page.on('pageerror', (error) => errors.push(error.message));
        const presenter = new Page(browser, page, testInfo);
        await presenter.init(true, { shouldCloseAudioModal: false, joinParameter: joinParameter(tool) });
        await expectTool(page, tool);
        if (shapes.includes(tool)) await expectDrawnShape(presenter);
        expect(errors).toEqual([]);
      },
    );
  }

  for (const tool of invalidTools) {
    test(
      `falls back to ${FALLBACK_TOOL} for ${JSON.stringify(tool)}`,
      { tag: ['more', 'null'].includes(tool) ? '@ci' : '@nightly' },
      async ({ browser, page }, testInfo) => {
        const presenter = new Page(browser, page, testInfo);
        await presenter.init(true, { shouldCloseAudioModal: false, joinParameter: joinParameter(tool) });
        await expectTool(page, FALLBACK_TOOL);
      },
    );
  }

  test('uses the configured initial tool by default', { tag: '@nightly' }, async ({ browser, page }, testInfo) => {
    const presenter = new Page(browser, page, testInfo);
    await presenter.init(true, {
      shouldCloseAudioModal: false,
      joinParameter: autoJoinAudioOff,
      clientSettingsOverrides: initialSelectedToolSetting('ellipse'),
    });
    await expectTool(page, 'ellipse');
    await expectDrawnShape(presenter);
  });

  test(
    `uses ${FALLBACK_TOOL} if the configured initial tool is invalid`,
    { tag: '@nightly' },
    async ({ browser, page }, testInfo) => {
      const presenter = new Page(browser, page, testInfo);
      await presenter.init(true, {
        shouldCloseAudioModal: false,
        joinParameter: autoJoinAudioOff,
        clientSettingsOverrides: initialSelectedToolSetting('actions'),
      });
      await expectTool(page, FALLBACK_TOOL);
    },
  );

  for (const [allowedTools, expected] of [
    [['arrow'], 'arrow'],
    [['ellipse', 'more'], 'ellipse'],
    [['actions', 'delete-selected-items'], 'noop'],
    [[], 'rectangle'],
  ] as const) {
    test(
      `respects presenter tools ${JSON.stringify(allowedTools)}`,
      { tag: expected === 'arrow' ? '@ci' : '@nightly' },
      async ({ browser, page }, testInfo) => {
        const presenter = new Page(browser, page, testInfo);
        await presenter.init(true, {
          shouldCloseAudioModal: false,
          joinParameter: `${joinParameter('rectangle')}&userdata-bbb_presenter_tools=${encodeURIComponent(JSON.stringify(allowedTools))}`,
        });
        await expectTool(page, expected);
      },
    );
  }

  for (const [tool, extra, expected] of [
    ['rectangle', '', 'rectangle'],
    ['unknown-tool', '', FALLBACK_TOOL],
    ['rectangle', '&userdata-bbb_multi_user_tools=%5B%22ellipse%22%5D', 'ellipse'],
    ['rectangle', '&userdata-bbb_multi_user_pen_only=true', 'draw'],
  ]) {
    test(
      `selects ${expected} when a viewer gets access (${tool}${extra})`,
      { tag: tool === 'rectangle' && extra === '' ? '@ci' : '@nightly' },
      async ({ browser, context, page }, testInfo) => {
        const users = new MultiUsers(browser, context);
        await users.initModPage(page, { shouldCloseAudioModal: false, joinParameter: joinParameter('draw'), testInfo });
        await users.initUserPage(context, {
          shouldCloseAudioModal: false,
          joinParameter: joinParameter(tool) + extra,
          testInfo,
        });
        await expectTool(users.userPage.page, 'noop');
        await users.modPage.waitAndClick(e.multiUsersWhiteboardOn);
        await expectTool(users.userPage.page, expected);
        if (tool === 'rectangle' && extra === '') {
          await users.userPage.page.reload();
          await expectTool(users.userPage.page, 'rectangle');
        }
        if (shapes.includes(expected)) await expectDrawnShape(users.userPage);
        await users.modPage.waitAndClick(e.multiUsersWhiteboardOff);
        await expectTool(users.userPage.page, 'noop');
      },
    );
  }
});
