import { test } from '../core/setup/fixtures';
import { Audio } from './audio';

const RIGHT_CTRL_PUSH_TO_TALK = { public: { app: { pushToTalkKey: 'ControlRight' } } };

test.describe.parallel('Push to talk', { tag: '@ci' }, () => {
  test(
    'Holding M unmutes, releasing it mutes again',
    { tag: '@media' },
    async ({ browser, context, page }, testInfo) => {
      const audio = new Audio(browser, context);
      await audio.initModPage(page, { testInfo });
      await audio.pushToTalk();
    },
  );

  test(
    'Holding M in the chat input does not unmute',
    { tag: '@media' },
    async ({ browser, context, page }, testInfo) => {
      const audio = new Audio(browser, context);
      await audio.initModPage(page, { testInfo });
      await audio.pushToTalkIgnoredInChatInput();
    },
  );

  test(
    'With pushToTalkKey set to ControlRight, holding Right Ctrl unmutes and M does not',
    { tag: '@media' },
    async ({ browser, context, page }, testInfo) => {
      const audio = new Audio(browser, context);
      await audio.initModPage(page, { testInfo, clientSettingsOverrides: RIGHT_CTRL_PUSH_TO_TALK });
      await audio.pushToTalkWithRightCtrl();
    },
  );

  test(
    'The mute button tooltip and the shortcuts list show M as the push-to-talk key',
    { tag: '@media' },
    async ({ browser, context, page }, testInfo) => {
      const audio = new Audio(browser, context);
      await audio.initModPage(page, { testInfo });
      await audio.pushToTalkKeyHints('M');
    },
  );

  test(
    'With pushToTalkKey set to ControlRight, the tooltip and the shortcuts list show Right Ctrl',
    { tag: '@media' },
    async ({ browser, context, page }, testInfo) => {
      const audio = new Audio(browser, context);
      await audio.initModPage(page, { testInfo, clientSettingsOverrides: RIGHT_CTRL_PUSH_TO_TALK });
      await audio.pushToTalkKeyHints('Right Ctrl');
    },
  );
});

test.describe.parallel('Away status', { tag: ['@ci', '@media'] }, () => {
  test('Going away mutes the user and shows them away', async ({ browser, context, page }, testInfo) => {
    const audio = new Audio(browser, context);
    await audio.initModPage(page, { testInfo });
    await audio.initUserPage(context, { testInfo });
    await audio.setAwayWhileTalking();
  });
});
