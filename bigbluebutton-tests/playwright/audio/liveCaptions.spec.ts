import { expect } from '@playwright/test';
import { randomUUID } from 'crypto';

import { ELEMENT_WAIT_LONGER_TIME } from '../core/constants';
import { elements as e } from '../core/elements';
import { graphql, GraphqlResult, readRows, waitForServerToCatchUp } from '../core/graphql';
import { endMeetings } from '../core/helpers';
import { Page } from '../core/page';
import { test } from '../core/setup/fixtures';
import { MultiUsers } from '../user/multiusers';
import { audioCaptionsOverrides } from './audioCaptions';

const SUBMIT_TEXT =
  'mutation SubmitText($transcriptId: String!, $start: Int!, $end: Int!, $text: String!, $transcript: String!, $locale: String!, $isFinal: Boolean!) { captionSubmitText(transcriptId: $transcriptId, start: $start, end: $end, text: $text, transcript: $transcript, locale: $locale, isFinal: $isFinal) }';
const SET_SPEECH_LOCALE =
  'mutation SetSpeechLocale($locale: String!, $provider: String!) { userSetSpeechLocale(locale: $locale, provider: $provider) }';
const ACTIVE_LOCALES = 'subscription { caption_activeLocales { locale } }';
const CAPTION_LOCALE = 'subscription { user_current { captionLocale } }';
// The ui command a plugin sends with captions.setDisplayAudioCaptions
const SET_DISPLAY_AUDIO_CAPTIONS = 'SET_SHOW_AUDIO_CAPTIONS_COMMAND';

const expectAccepted = (result: GraphqlResult, field: string, description: string) => {
  expect(result.errors, description).toBeUndefined();
  expect(result.data?.[field], description).toBe(true);
};

// What the speech recognition of a participant in audio sends (audio-captions/speech)
async function speak(speaker: Page, text: string, locale = 'en-US'): Promise<void> {
  const result = await graphql(speaker, SUBMIT_TEXT, {
    transcriptId: randomUUID(),
    start: 0,
    end: 0,
    text,
    transcript: text,
    locale,
    isFinal: true,
  });
  expectAccepted(result, 'captionSubmitText', `should accept the caption "${text}"`);
}

// What "Disabled" in the transcription select sends: it lists '' among the caption languages
async function turnTranscriptionOff(page: Page): Promise<void> {
  const result = await graphql(page, SET_SPEECH_LOCALE, { locale: '', provider: 'webspeech' });
  expectAccepted(result, 'userSetSpeechLocale', 'should accept turning transcription off');
}

async function captionLanguages(page: Page): Promise<string[]> {
  const rows = await readRows<{ locale: string }>(page, ACTIVE_LOCALES, 'caption_activeLocales');
  return rows.map((row) => row.locale);
}

async function captionLanguage(page: Page): Promise<string> {
  const [user] = await readRows<{ captionLocale: string }>(page, CAPTION_LOCALE, 'user_current');
  return user?.captionLocale ?? '';
}

async function showCaptionsFromPlugin(page: Page, locale: string): Promise<void> {
  await page.page.evaluate(
    ([command, displayAudioCaptions]) => {
      window.dispatchEvent(new CustomEvent(command, { detail: { displayAudioCaptions } }));
    },
    [SET_DISPLAY_AUDIO_CAPTIONS, locale],
  );
}

async function liveCaptionsText(page: Page): Promise<string> {
  const captions = page.page.locator(e.liveCaptions);
  return (await captions.count()) ? captions.first().innerText() : '';
}

// The live captions only show what was written in the last few seconds, so the speaker keeps
// talking until the viewer shows the text
async function speakUntilShown(speaker: Page, viewer: Page, text: string, locale = 'en-US'): Promise<void> {
  await expect
    .poll(
      async () => {
        await speak(speaker, text, locale);
        return liveCaptionsText(viewer);
      },
      { timeout: ELEMENT_WAIT_LONGER_TIME, intervals: [1000], message: `the viewer should show "${text}"` },
    )
    .toContain(text);
}

// The closed captions button picks the caption language of a user who has none
test.describe('Live captions', { tag: '@ci' }, () => {
  test('Show the captions after another participant turned transcription off', async ({
    browser,
    context,
    page,
    request,
  }, testInfo) => {
    const multiUsers = new MultiUsers(browser, context);
    await multiUsers.initModPage(page, {
      testInfo,
      shouldCloseAudioModal: false,
      clientSettingsOverrides: audioCaptionsOverrides('disabled'),
    });
    try {
      await multiUsers.initUserPage(multiUsers.modPage.context, {
        testInfo,
        clientSettingsOverrides: audioCaptionsOverrides('disabled'),
      });
      const { modPage, userPage } = multiUsers;
      await modPage.joinMicrophone({ shouldUnmute: false });
      await speak(modPage, 'the first caption');
      await turnTranscriptionOff(userPage);
      await expect
        .poll(() => captionLanguages(userPage), { message: "should list '' next to the speaker's language" })
        .toEqual(expect.arrayContaining(['', 'en-US']));

      await userPage.waitAndClick(e.startClosedCaptions);
      await userPage.hasElement(e.stopClosedCaptions, 'should turn the captions on');
      await speakUntilShown(modPage, userPage, 'captions after transcription was turned off');
    } finally {
      await endMeetings(request, [multiUsers.modPage.meetingId]);
    }
  });

  test('Show the captions of a speaker who starts after the captions were turned on', async ({
    browser,
    context,
    page,
    request,
  }, testInfo) => {
    const multiUsers = new MultiUsers(browser, context);
    await multiUsers.initModPage(page, {
      testInfo,
      shouldCloseAudioModal: false,
      clientSettingsOverrides: audioCaptionsOverrides('disabled'),
    });
    try {
      await multiUsers.initUserPage(multiUsers.modPage.context, {
        testInfo,
        clientSettingsOverrides: audioCaptionsOverrides('disabled'),
      });
      const { modPage, userPage } = multiUsers;
      await modPage.joinMicrophone({ shouldUnmute: false });
      await turnTranscriptionOff(userPage);
      await expect.poll(() => captionLanguages(userPage), { message: "should list only ''" }).toEqual(['']);

      await userPage.waitAndClick(e.startClosedCaptions);
      await userPage.hasElement(e.stopClosedCaptions, 'should turn the captions on');
      await speakUntilShown(modPage, userPage, 'captions of a speaker who started later');
    } finally {
      await endMeetings(request, [multiUsers.modPage.meetingId]);
    }
  });

  test("Pick the viewer's browser language when it is listed", async ({
    browser,
    context,
    page,
    request,
  }, testInfo) => {
    const multiUsers = new MultiUsers(browser, context);
    await multiUsers.initModPage(page, {
      testInfo,
      shouldCloseAudioModal: false,
      clientSettingsOverrides: audioCaptionsOverrides('disabled'),
    });
    try {
      const { modPage } = multiUsers;
      await modPage.joinMicrophone({ shouldUnmute: false });
      await speak(modPage, 'the first caption');
      await speak(modPage, 'a primeira legenda', 'pt-BR');
      await expect
        .poll(() => captionLanguages(modPage), { message: 'should list both languages' })
        .toEqual(expect.arrayContaining(['en-US', 'pt-BR']));
      const viewerContext = await browser.newContext({ locale: 'pt-BR' });
      await multiUsers.initUserPage(viewerContext, {
        testInfo,
        clientSettingsOverrides: audioCaptionsOverrides('disabled'),
      });
      const { userPage } = multiUsers;

      await userPage.waitAndClick(e.startClosedCaptions);
      await userPage.hasElement(e.stopClosedCaptions, 'should turn the captions on');
      await expect
        .poll(() => captionLanguage(userPage), { message: "should pick the browser's language" })
        .toBe('pt-BR');
      await speakUntilShown(modPage, userPage, 'legendas no idioma do navegador', 'pt-BR');
    } finally {
      await endMeetings(request, [multiUsers.modPage.meetingId]);
    }
  });

  test('Keep the caption language a plugin turns the captions on with', async ({
    browser,
    context,
    page,
    request,
  }, testInfo) => {
    const multiUsers = new MultiUsers(browser, context);
    await multiUsers.initModPage(page, {
      testInfo,
      shouldCloseAudioModal: false,
      clientSettingsOverrides: audioCaptionsOverrides('disabled'),
    });
    try {
      const { modPage } = multiUsers;
      await modPage.joinMicrophone({ shouldUnmute: false });
      await speak(modPage, 'the first caption');
      await expect
        .poll(() => captionLanguages(modPage), { message: "should list the speaker's language" })
        .toContain('en-US');
      // Joining afterwards, the viewer's closed captions button already has a language it could pick
      await multiUsers.initUserPage(modPage.context, {
        testInfo,
        clientSettingsOverrides: audioCaptionsOverrides('disabled'),
      });
      const { userPage } = multiUsers;

      await showCaptionsFromPlugin(userPage, 'pt-BR');
      await userPage.hasElement(e.stopClosedCaptions, 'should turn the captions on');
      await waitForServerToCatchUp(userPage);
      expect(await captionLanguage(userPage), 'should keep the language the plugin chose').toBe('pt-BR');
    } finally {
      await endMeetings(request, [multiUsers.modPage.meetingId]);
    }
  });
});
