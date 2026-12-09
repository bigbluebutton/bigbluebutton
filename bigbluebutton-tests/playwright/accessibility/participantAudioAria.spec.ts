import { expect } from '@playwright/test';

import { connectMicrophone } from '../audio/util';
import { elements as e } from '../core/elements';
import { isLiveKit } from '../core/livekit';
import { Page } from '../core/page';
import { test } from '../core/setup/fixtures';
import { MultiUsers } from '../user/multiusers';
import { openUserListIfClosed } from '../user/util';

test(
  'Participant rows expose microphone and listen-only states',
  { tag: ['@ci', '@media'] },
  async ({ browser, context, page }, testInfo) => {
    const session = new MultiUsers(browser, context);
    const options = { clientSettingsOverrides: { public: { app: { autoJoin: false } } }, testInfo };
    await session.initModPage(page, { ...options, fullName: 'Moderator' });
    await session.initUserPage(context, { ...options, fullName: 'Muted participant' });
    await session.initUserPage2(context, { ...options, fullName: 'Listening participant' });
    const silent = new Page(browser, await context.newPage(), testInfo);
    await silent.init(false, {
      ...options,
      fullName: 'Participant without audio',
      meetingId: session.modPage.meetingId,
    });

    await connectMicrophone(session.modPage);
    await session.modPage.waitAndClick(e.unmuteMicButton);
    await connectMicrophone(session.userPage);
    await session.userPage.hasElement(e.unmuteMicButton, 'should join with the microphone muted');

    const listener = session.userPage2;
    await listener.waitAndClick(e.joinAudio);
    if (isLiveKit) {
      await listener.page
        .locator('select')
        .filter({ has: listener.page.locator('option[value="listen-only"]') })
        .selectOption('listen-only');
      await listener.waitAndClick(e.joinEchoTestButton);
    } else {
      await listener.waitAndClick(e.listenOnlyButton);
    }
    await listener.wasRemoved(e.joinAudio, 'should connect in listen-only mode');

    await connectMicrophone(silent);
    await silent.leaveAudio();
    await silent.hasElement(e.joinAudio, 'should be disconnected from audio');

    await openUserListIfClosed(session.modPage);
    const participantList = page.locator(e.usersList);

    const rows = participantList.getByRole('listitem').and(page.locator(`${e.userListItem}, ${e.currentUser}`));
    await expect(rows.filter({ hasText: 'Listening participant' }).locator('[data-test="listenOnly"]')).toBeAttached();
    await expect(rows.filter({ hasText: 'Participant without audio' })).toBeVisible();
    await testInfo.attach('participant-list-aria', {
      body: await participantList.ariaSnapshot(),
      contentType: 'text/plain',
    });
    await expect(rows.and(page.locator(e.currentUser))).toHaveAccessibleName('Moderator, microphone open');
    await expect(rows.filter({ hasText: 'Muted participant' })).toHaveAccessibleName(
      'Muted participant, microphone closed',
    );
    await expect(rows.filter({ hasText: 'Listening participant' })).toHaveAccessibleName(
      'Listening participant, listen only',
    );
    await expect(rows.filter({ hasText: 'Participant without audio' })).toHaveAccessibleName(
      'Participant without audio',
    );

    await session.userPage.waitAndClick(e.unmuteMicButton);
    await expect(
      participantList.getByRole('listitem', { name: 'Muted participant, microphone open', exact: true }),
    ).toHaveCount(1);
    await rows.filter({ hasText: 'Muted participant' }).locator(e.muteUser).click();
    await expect(
      participantList.getByRole('listitem', { name: 'Muted participant, microphone closed', exact: true }),
    ).toHaveCount(1);
  },
);
