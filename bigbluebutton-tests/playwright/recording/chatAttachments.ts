import { existsSync } from 'node:fs';

import { expect, test } from '@playwright/test';

import {
  assertSafeImageTraffic,
  choose,
  enabled,
  lastMessage,
  NetworkLog,
  png,
  send,
  watchNetwork,
} from '../chat/attachments';
import { openPrivateChat, openPublicChat } from '../chat/util';
import { ELEMENT_WAIT_LONGER_TIME } from '../core/constants';
import { elements as e } from '../core/elements';
import { getMeetingInfo } from '../core/endpoints';
import { formatUrl, RecordedMeeting, RecordedPlayback, waitForPublishedRecording } from './recordedPlayback';

export const attachmentNames = {
  single: 'recorded-single.png',
  first: 'recorded-first.png',
  second: 'recorded-second.png',
  deleted: 'recorded-deleted.png',
  private: 'recorded-private.png',
  beforeClear: 'recorded-before-clear.png',
};

export interface RecordedChatAttachments extends RecordedMeeting {
  internalMeetingId: string;
  storedNames: Record<keyof typeof attachmentNames, string>;
  network: NetworkLog;
}

async function storedNameForLastMessage(recording: RecordedPlayback, displayName: string): Promise<string> {
  const message = await lastMessage(recording.modPage.page);
  const src = await message.locator(`img[alt="${displayName}"]`).getAttribute('src');
  expect(src, `${displayName} should have a signed source URL`).toBeTruthy();
  return new URL(src!, process.env.BBB_URL).pathname.split('/').pop()!;
}

export class ChatAttachmentsRecording extends RecordedPlayback {
  async recordChatAttachments(): Promise<RecordedChatAttachments> {
    await this.modPage.waitForSelector(e.whiteboard, ELEMENT_WAIT_LONGER_TIME);
    await this.userPage.waitForSelector(e.whiteboard, ELEMENT_WAIT_LONGER_TIME);
    await openPublicChat(this.modPage);
    const network = watchNetwork(this.modPage.page);
    const storedNames = {} as Record<keyof typeof attachmentNames, string>;
    const startedAt = await this.toggleRecording('Pause recording', 'the recording should start');

    await choose(this.modPage.page, [png(attachmentNames.single)]);
    await send(this.modPage.page, 'single attachment');
    storedNames.single = await storedNameForLastMessage(this, attachmentNames.single);

    await choose(this.modPage.page, [png(attachmentNames.first), png(attachmentNames.second)]);
    await send(this.modPage.page, 'two attachments');
    const pair = await lastMessage(this.modPage.page);
    const pairImages = pair.locator('img');
    await expect(pairImages, 'both attachment images should finish loading').toHaveCount(2);
    const pairSources = await pairImages.evaluateAll((images) => images.map((image) => image.getAttribute('src')));
    storedNames.first = new URL(pairSources[0]!, process.env.BBB_URL).pathname.split('/').pop()!;
    storedNames.second = new URL(pairSources[1]!, process.env.BBB_URL).pathname.split('/').pop()!;

    await choose(this.modPage.page, [png(attachmentNames.deleted)]);
    await send(this.modPage.page, 'deleted attachment');
    storedNames.deleted = await storedNameForLastMessage(this, attachmentNames.deleted);
    const deleted = await lastMessage(this.modPage.page);
    await deleted.hover();
    await deleted.locator(e.deleteMessageButton).click();
    await this.modPage.page.locator(e.confirmDeleteChatMessageButton).click();

    await openPrivateChat(this.modPage);
    await choose(this.modPage.page, [png(attachmentNames.private)]);
    await send(this.modPage.page, 'private attachment');
    storedNames.private = await storedNameForLastMessage(this, attachmentNames.private);
    await this.modPage.waitAndClick(e.publicChatButton);

    await choose(this.modPage.page, [png(attachmentNames.beforeClear)]);
    await send(this.modPage.page, 'before clear');
    storedNames.beforeClear = await storedNameForLastMessage(this, attachmentNames.beforeClear);
    const beforeClear = (Date.now() - startedAt) / 1000;
    await this.modPage.waitAndClick(e.chatOptions);
    await this.modPage.waitAndClick(e.chatClear);
    await this.modPage.hasText(
      e.chatNotificationMessageText,
      'The public chat history has been cleared by a moderator',
      'the chat should show the clear marker',
    );
    const afterClear = (Date.now() - startedAt) / 1000;
    await this.modPage.page.waitForTimeout(2000); // keep a recorded interval after the clear event

    const meetingInfo = await getMeetingInfo(this.modPage.meetingId);
    const internalMeetingId = meetingInfo.data.response.internalMeetingID?.[0];
    expect(internalMeetingId, 'the running meeting should expose its internal id').toBeTruthy();
    const endedAt = await this.endRecordedMeeting();
    const { recordId, recording } = await waitForPublishedRecording(this.modPage.page, this.modPage.meetingId, [
      'video',
    ]);
    await assertSafeImageTraffic(network, this.modPage.page, this.userPage.page);
    return {
      meetingId: this.modPage.meetingId,
      internalMeetingId: internalMeetingId!,
      recordId,
      recording,
      recordedSeconds: (endedAt - startedAt) / 1000,
      marks: { beforeClear, afterClear },
      storedNames,
      network,
    };
  }

  async openFormat(recorded: RecordedMeeting, type: 'presentation' | 'video') {
    const url = formatUrl(recorded, type);
    const response = await this.playbackPage.page.goto(url);
    expect(response?.ok(), `${type} playback should be accessible`).toBeTruthy();
    await expect(this.playbackPage.page.locator('#chat')).toBeAttached({ timeout: ELEMENT_WAIT_LONGER_TIME });
  }
}

export function expectPrivateAttachmentAbsentFromRaw(recorded: RecordedChatAttachments) {
  const directory = `/var/bigbluebutton/recording/raw/${recorded.internalMeetingId}/file-uploads`;
  test.skip(!existsSync(directory), `raw recording directory is not readable at ${directory}`);
  const publicPath = `${directory}/${recorded.storedNames.single}`;
  const privatePath = `${directory}/${recorded.storedNames.private}`;
  expect(existsSync(publicPath), `public attachment should be archived at ${publicPath}`).toBe(true);
  expect(existsSync(privatePath), `private attachment should not be archived at ${privatePath}`).toBe(false);
}

export function playbackNetwork(page: import('@playwright/test').Page) {
  const network = watchNetwork(page);
  return () => assertSafeImageTraffic(network, page);
}

export { enabled };
