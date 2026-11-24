import { expect, Locator } from '@playwright/test';
import { parseStringPromise } from 'xml2js';

import { openPublicChat } from '../chat/util';
import { ELEMENT_WAIT_LONGER_TIME, ELEMENT_WAIT_TIME } from '../core/constants';
import { elements as e, playbackElements } from '../core/elements';
import { getRecordings } from '../core/endpoints';
import { Page } from '../core/page';
import { getCurrentSlideAspectRatio, skipSlide, uploadSinglePresentation } from '../presentation/util';
import { startScreenshare } from '../screenshare/util';
import { getBlockNoteEditorLocator, startSharedNotesBlockNote } from '../sharednotes/blocknote/util';
import { MultiUsers } from '../user/multiusers';
import { getWhiteboardCamera } from '../whiteboard/util';

export type RecordingPlaybackFormat = { type?: string[]; url?: string[] };

// A server may publish several formats (podcast, video, etc.) in any order,
// so a format is always selected by its type.
export function findPlaybackFormat(
  recordingData: { playback?: { format?: RecordingPlaybackFormat[] }[] } | undefined,
  type: string,
): RecordingPlaybackFormat | undefined {
  const formats: RecordingPlaybackFormat[] = recordingData?.playback?.[0]?.format ?? [];
  return formats.find((format) => format?.type?.[0] === type);
}

// Width the indicator takes beyond its own height: ~0 for the icon-only circle,
// the label's width once it is revealed. Geometry rather than colour, which
// the dark theme would shift.
const RECORDING_LABEL_SPACE_PX = 20;

async function indicatorLabelSpace(button: Locator): Promise<number> {
  const box = await button.boundingBox();
  return box ? box.width - box.height : -1;
}

// Recorded time shown by the indicator, or null while it shows none (not recording).
async function recordingTimerSeconds(button: Locator): Promise<number | null> {
  const match = (await button.textContent())?.match(/(\d+):(\d+)/);
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

const RECORDED_BEFORE_PAUSE_SECONDS = 4;
const PAUSE_TIME = 8000;
// The resumed timer may be a little ahead of the value read just before pausing (the
// pause takes a moment to reach the server), but far less than the pause itself.
const RESUME_SLACK_SECONDS = 4;

export class Recording extends MultiUsers {
  public playbackPage!: Page;

  async getRecordingsWithRetry(maxAttempts = 8, delayMs = 5000) {
    await this.modPage.page.waitForTimeout(5000); // minimum wait time expected before first attempt
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const { data } = await getRecordings(this.modPage.meetingId);
      const { response } = data;

      // Wait for the presentation playback format specifically: a server may publish several
      // formats (podcast, video, screenshare, notes) and presentation is not guaranteed to be ready first.
      const recording = response.recordings?.[0]?.recording?.[0];
      const hasPresentationFormat = !!findPlaybackFormat(recording, 'presentation');
      if (
        response.returncode?.[0] === 'SUCCESS' &&
        response.messageKey?.[0] !== 'noRecordings' &&
        response.recordings &&
        Array.isArray(response.recordings) &&
        response.recordings.length > 0 &&
        hasPresentationFormat
      ) {
        return { response };
      }

      if (attempt < maxAttempts) {
        console.log(
          `getRecordings (attempt ${attempt}/${maxAttempts}): presentation format not ready, retrying in ${delayMs}ms`,
        );
        await this.modPage.page.waitForTimeout(delayMs);
      }
    }

    throw new Error(`Failed to retrieve recordings after ${maxAttempts} attempts`);
  }

  async recordMeeting() {
    // check recording modal
    const recordingIndicatorButton = this.modPage.page.locator(`${e.recordingIndicator} button`);
    await this.modPage.waitForSelector(e.whiteboard, ELEMENT_WAIT_LONGER_TIME);
    await this.modPage.hasElement(
      e.recordingIndicator,
      'should the recording indicator to be displayed once the user join the meeting',
    );
    // Structural assertions, not exact colors: the palette is themeable and
    // dark theme shifts every computed color.
    await expect(
      recordingIndicatorButton,
      'recording indicator button should have no visible border when not recording',
    ).toHaveCSS('border-top-style', 'none');
    const idleBackground = await recordingIndicatorButton.evaluate((el) => getComputedStyle(el).backgroundColor);

    // start recording
    await this.modPage.waitAndClick(e.recordingIndicator);
    await this.modPage.hasNElements(
      e.toastContainer,
      2,
      'should display 2 toasts when starting recording, one for no mic and one for the options',
    );
    await this.modPage.hasElement(e.cancelRecordingButton, 'should display the Cancel button in the recording toast');
    await this.modPage.hasElement(e.confirmRecordingButton, 'should display the Confirm button in the recording toast');
    await this.modPage.waitAndClick(e.confirmRecordingButton);
    await expect(
      recordingIndicatorButton,
      'recording indicator button should gain a 1px outline when recording',
    ).toHaveCSS('border-top-style', 'solid');
    await expect(recordingIndicatorButton, 'recording outline should be 1px wide').toHaveCSS('border-top-width', '1px');
    await expect(
      recordingIndicatorButton,
      'recording indicator button background should change when recording starts',
    ).not.toHaveCSS('background-color', idleBackground);

    // send chat message
    await openPublicChat(this.modPage);
    await this.modPage.fill(e.chatBox, e.message);
    await this.modPage.waitAndClick(e.sendButton);
    await this.modPage.hasElementCount(e.chatUserMessageText, 1, 'should have on message on the public chat');

    // skip slide
    await skipSlide(this.modPage);

    // type on shared notes
    await startSharedNotesBlockNote(this.modPage);
    const notesLocator = getBlockNoteEditorLocator(this.modPage);
    await notesLocator.click();
    await notesLocator.pressSequentially(e.testMessage);
    await expect(notesLocator, 'should contain the typed text on shared notes').toContainText(e.testMessage, {
      timeout: ELEMENT_WAIT_TIME,
    });

    // stop recording and end meeting
    await expect(async () => {
      const text = await recordingIndicatorButton.textContent();
      const match = text?.match(/(\d+):(\d+)/);
      expect(match, 'should find time pattern in recording button text').not.toBeNull();
      const [, minutes, seconds] = match!;
      const totalSeconds = Number.parseInt(minutes, 10) * 60 + Number.parseInt(seconds, 10);
      expect(totalSeconds).toBeGreaterThan(5);
    }, 'should display more than 5 seconds on the recording button counter').toPass({
      timeout: ELEMENT_WAIT_LONGER_TIME,
    });
    await this.modPage.waitAndClick(e.leaveMeetingDropdown);
    await this.modPage.waitAndClick(e.endMeetingButton);
    await this.modPage.hasElement(e.simpleModal, 'should display the confirm meeting end modal');
    await this.modPage.waitAndClick(e.confirmEndMeetingButton);
    await this.modPage.hasElement(e.meetingEndedModal, 'should display the meeting ended modal for the moderator');

    // request recording API endpoint with retry logic
    const { response } = await this.getRecordingsWithRetry();
    const recordings = response?.recordings?.[0];
    const recordingData = recordings?.recording?.[0];
    if (!recordingData) {
      throw new Error('Invalid recording data structure in API response');
    }
    expect(response?.returncode?.[0], 'getRecordings API call should return "SUCCESS"').toEqual('SUCCESS');
    expect(recordingData?.metadata?.[0]?.isBreakout?.[0], 'metadata.isBreakout should not be true').toEqual('false');
    const playbackData = findPlaybackFormat(recordingData, 'presentation');
    expect(playbackData?.type?.[0], 'playback type should be presentation').toEqual('presentation');
    // validate playback URL
    const playbackUrl = playbackData?.url?.[0];
    if (!playbackUrl) {
      throw new Error('Playback URL not found in API response');
    }
    expect(() => new URL(playbackUrl), 'playback URL should be valid').not.toThrow();
    expect(playbackUrl, 'playback URL should contain "/playback/presentation/"').toContain('/playback/presentation/');
    return playbackUrl;
  }

  // Records a meeting in which the moderator joins the microphone, so the fake audio device
  // (core/media/fakespeech.wav) is captured into the recording. Exercises the audio-mux path in
  // publish:presentation that recordMeeting() (which stays mic-less) does not.
  // The mod page must be initialized with { shouldCloseAudioModal: false } so joinMicrophone can run.
  async recordMeetingWithAudio() {
    const recordingIndicatorButton = this.modPage.page.locator(`${e.recordingIndicator} button`);
    await this.modPage.waitForSelector(e.whiteboard, ELEMENT_WAIT_LONGER_TIME);

    // join audio with the fake microphone, then confirm the fake speech is actually flowing
    await this.modPage.joinMicrophone();
    await this.modPage.hasElement(e.isTalking, 'moderator should be talking after joining the fake microphone');

    // start recording — with an active mic there is no "no active microphone" warning toast
    await this.modPage.waitAndClick(e.recordingIndicator);
    await this.modPage.hasElement(e.confirmRecordingButton, 'should display the Confirm button in the recording toast');
    await this.modPage.waitAndClick(e.confirmRecordingButton);
    await expect(
      recordingIndicatorButton,
      'recording indicator button should gain a 1px outline when recording',
    ).toHaveCSS('border-top-style', 'solid');

    // keep the fake audio flowing so the recording captures several seconds of audio
    await expect(async () => {
      const text = await recordingIndicatorButton.textContent();
      const match = text?.match(/(\d+):(\d+)/);
      expect(match, 'should find time pattern in recording button text').not.toBeNull();
      const [, minutes, seconds] = match!;
      const totalSeconds = Number.parseInt(minutes, 10) * 60 + Number.parseInt(seconds, 10);
      expect(totalSeconds).toBeGreaterThan(8);
    }, 'should display more than 8 seconds on the recording button counter').toPass({
      timeout: ELEMENT_WAIT_LONGER_TIME,
    });

    // stop recording and end meeting
    await this.modPage.waitAndClick(e.leaveMeetingDropdown);
    await this.modPage.waitAndClick(e.endMeetingButton);
    await this.modPage.hasElement(e.simpleModal, 'should display the confirm meeting end modal');
    await this.modPage.waitAndClick(e.confirmEndMeetingButton);
    await this.modPage.hasElement(e.meetingEndedModal, 'should display the meeting ended modal for the moderator');

    const { response } = await this.getRecordingsWithRetry();
    const playbackUrl = findPlaybackFormat(response?.recordings?.[0]?.recording?.[0], 'presentation')?.url?.[0];
    if (!playbackUrl) {
      throw new Error('Playback URL not found in API response');
    }
    expect(playbackUrl, 'playback URL should contain "/playback/presentation/"').toContain('/playback/presentation/');
    return playbackUrl;
  }

  async recordScreensharePresentationTransition(switchPresentation: boolean) {
    await this.modPage.waitForSelector(e.whiteboard, ELEMENT_WAIT_LONGER_TIME);

    await this.modPage.waitAndClick(e.recordingIndicator);
    await this.modPage.hasElement(e.confirmRecordingButton, 'recording confirmation should be visible');
    await this.modPage.waitAndClick(e.confirmRecordingButton);

    const initialCamera = (await getWhiteboardCamera(this.modPage.page))!;
    for (const zoomLevel of [125, 150, 175, 200]) {
      await this.modPage.waitAndClick(e.zoomInButton);
      await expect(this.modPage.page.locator(e.resetZoomButton)).toContainText(`${zoomLevel}%`);
    }
    await expect(
      this.modPage.page.locator(e.resetZoomButton),
      'the presentation should be zoomed before screenshare starts',
    ).toContainText('200%');

    await this.initUserPage();
    await this.userPage.waitForSelector(e.whiteboard, ELEMENT_WAIT_LONGER_TIME);
    // The toolbar updates before the debounced zoom and camera animation finish.
    await expect
      .poll(async () => (await getWhiteboardCamera(this.modPage.page))?.z, {
        message: 'the presenter camera should reach the final 200% zoom',
        timeout: ELEMENT_WAIT_LONGER_TIME,
      })
      .toBeCloseTo(initialCamera.z * 2, 3);
    await expect
      .poll(
        async () => {
          const before = await getWhiteboardCamera(this.modPage.page);
          await this.modPage.page.waitForTimeout(800);
          const after = await getWhiteboardCamera(this.modPage.page);
          return JSON.stringify(before) === JSON.stringify(after);
        },
        { message: 'the presenter camera should settle before screenshare', timeout: ELEMENT_WAIT_LONGER_TIME },
      )
      .toBe(true);
    const zoomedCamera = (await getWhiteboardCamera(this.modPage.page))!;
    await expect
      .poll(async () => getWhiteboardCamera(this.userPage.page), {
        message: 'the final presentation camera should reach the viewer before screenshare',
        timeout: ELEMENT_WAIT_LONGER_TIME,
      })
      .toMatchObject({
        x: expect.closeTo(zoomedCamera.x, 2),
        y: expect.closeTo(zoomedCamera.y, 2),
        z: expect.closeTo(zoomedCamera.z, 3),
      });

    await startScreenshare(this.modPage);
    if (switchPresentation) await uploadSinglePresentation(this.modPage, 'sample.pdf');
    // Give the recording a distinct screenshare interval before restoring the slide.
    await this.modPage.page.waitForTimeout(3_000);
    await this.modPage.waitAndClick(e.stopScreenSharing);
    await this.modPage.wasRemoved(e.isSharingScreen, 'screenshare should stop');
    if (switchPresentation) {
      const aspectRatio = await getCurrentSlideAspectRatio(this.modPage);
      expect(aspectRatio, 'the presentation uploaded during screenshare should be current').toBeLessThan(1);
    }
    await this.modPage.page.waitForTimeout(10_000);
    await skipSlide(this.modPage);

    await this.modPage.waitAndClick(e.leaveMeetingDropdown);
    await this.modPage.waitAndClick(e.endMeetingButton);
    await this.modPage.waitAndClick(e.confirmEndMeetingButton);
    await this.modPage.hasElement(e.meetingEndedModal, 'meeting should end');

    const { response } = await this.getRecordingsWithRetry(24, 5_000);
    const recordingData = response.recordings?.[0]?.recording?.[0];
    const formats: RecordingPlaybackFormat[] = recordingData?.playback?.[0]?.format ?? [];
    const playbackUrl = formats.find((format) => format?.type?.[0] === 'presentation')?.url?.[0];
    if (!playbackUrl) throw new Error('Presentation playback URL not found');

    const recordId = new URL(playbackUrl).pathname.split('/').pop();
    if (!recordId) throw new Error('Recording ID not found in playback URL');
    const serverOrigin = new URL(process.env.BBB_URL!).origin;
    const [shapesResponse, panzoomsResponse] = await Promise.all([
      this.modPage.page.request.get(`${serverOrigin}/presentation/${recordId}/shapes.svg`),
      this.modPage.page.request.get(`${serverOrigin}/presentation/${recordId}/panzooms.xml`),
    ]);
    expect(shapesResponse.ok(), 'shapes.svg should be accessible').toBeTruthy();
    expect(panzoomsResponse.ok(), 'panzooms.xml should be accessible').toBeTruthy();

    const shapes = await parseStringPromise(await shapesResponse.text());
    const panzooms = await parseStringPromise(await panzoomsResponse.text());
    const slides = shapes.svg.image.map((image: { $: Record<string, string> }) => image.$);
    const deskshareSlides = slides.filter(
      (slide: Record<string, string>) => slide['xlink:href'] === 'presentation/deskshare.png',
    );
    expect(deskshareSlides.length, 'recording should contain a screenshare slide').toBeGreaterThan(0);
    const screenshareStart = Number(deskshareSlides[0].in);
    const screenshareStop = Number(deskshareSlides.at(-1).out);
    const returnedSlide = slides.find((slide: Record<string, string>) => Number(slide.in) === screenshareStop);
    expect(returnedSlide, 'a presentation slide should replace the screenshare at its stop time').toBeTruthy();
    const initialSlide = slides.find(
      (slide: Record<string, string>) => slide['xlink:href'] !== 'presentation/deskshare.png',
    );
    expect(initialSlide, 'recording should contain the initial presentation').toBeTruthy();
    if (switchPresentation) {
      expect(
        returnedSlide!['xlink:href'],
        'the returning slide should belong to the presentation uploaded during screenshare',
      ).not.toEqual(initialSlide!['xlink:href']);
    } else {
      expect(returnedSlide!['xlink:href'], 'the same slide should return after screenshare stops').toEqual(
        initialSlide!['xlink:href'],
      );
    }

    const panzoomEvents: { timestamp: number; viewbox: number[] }[] = panzooms.recording.event.map(
      (event: { $: { timestamp: string }; viewBox: string[] }) => ({
        timestamp: Number(event.$.timestamp),
        viewbox: event.viewBox[0].split(' ').map(Number),
      }),
    );
    const preScreensharePanzooms = panzoomEvents.filter((event) => event.timestamp < screenshareStart);
    const zoomedPresentation = preScreensharePanzooms[preScreensharePanzooms.length - 1]?.viewbox;
    expect(zoomedPresentation, 'a presentation panzoom should be recorded before screenshare starts').toBeTruthy();
    expect(
      zoomedPresentation![2],
      'the pre-screenshare viewBox should preserve the deliberate presentation zoom',
    ).toBeLessThan(Number(initialSlide!.width));

    const viewboxes = panzoomEvents.filter((event) => event.timestamp <= screenshareStop).map((event) => event.viewbox);
    expect(viewboxes.length, 'a panzoom should be active when screenshare stops').toBeGreaterThan(0);
    const [viewboxX, viewboxY, viewboxWidth, viewboxHeight] = viewboxes[viewboxes.length - 1];
    const returnedSlideWidth = Number(returnedSlide!.width);
    const returnedSlideHeight = Number(returnedSlide!.height);
    if (switchPresentation) {
      expect(viewboxWidth, 'a new presentation should reset the viewBox width').toBeCloseTo(returnedSlideWidth, 0);
      expect(viewboxHeight, 'a new presentation should reset the viewBox height').toBeCloseTo(returnedSlideHeight, 0);
      expect(viewboxX, 'a new presentation should reset the horizontal position').toBeCloseTo(0, 4);
      expect(viewboxY, 'a new presentation should reset the vertical position').toBeCloseTo(0, 4);
    } else {
      const zoomScale = 2;
      expect(viewboxWidth, 'viewBox width should restore the deliberate zoom on the returning slide').toBeCloseTo(
        returnedSlideWidth / zoomScale,
        0,
      );
      expect(viewboxHeight, 'viewBox height should restore the deliberate zoom on the returning slide').toBeCloseTo(
        returnedSlideHeight / zoomScale,
        0,
      );
      expect(viewboxX / returnedSlideWidth, 'the restored zoom should preserve its horizontal position').toBeCloseTo(
        zoomedPresentation![0] / Number(initialSlide!.width),
        4,
      );
      expect(viewboxY / returnedSlideHeight, 'the restored zoom should preserve its vertical position').toBeCloseTo(
        zoomedPresentation![1] / Number(initialSlide!.height),
        4,
      );
    }
  }

  async recordingToastDoesNotBlockModals() {
    await this.modPage.waitForSelector(e.whiteboard, ELEMENT_WAIT_LONGER_TIME);
    await this.modPage.hasElement(
      e.recordingIndicator,
      'should display the recording indicator once the moderator joins the meeting',
    );

    // open the recording confirmation toast (non-blocking, lives in react-toastify)
    await this.modPage.waitAndClick(e.recordingIndicator);
    await this.modPage.hasElement(
      e.confirmRecordingButton,
      'should display the Confirm button in the recording confirmation toast',
    );
    await this.modPage.hasElement(
      e.cancelRecordingButton,
      'should display the Cancel button in the recording confirmation toast',
    );

    // with the toast still open, opening the webcam settings modal must not be blocked by it
    await this.modPage.waitAndClick(e.joinVideo);
    await this.modPage.hasElement(
      e.webcamSettingsModal,
      'should open the webcam settings modal immediately while the recording confirmation toast is still open',
    );
    await this.modPage.hasElement(
      e.confirmRecordingButton,
      'recording confirmation toast should coexist with the webcam settings modal',
    );
  }

  async accessPlayback() {
    // check elements
    await this.playbackPage.hasElement(playbackElements.topBar, 'should display the playback top bar');
    await this.playbackPage.hasElement(playbackElements.mediaArea, 'should display the playback media area');
    await this.playbackPage.hasElement(
      playbackElements.applicationArea,
      'should display the playback application area',
    );
    await this.playbackPage.hasElement(playbackElements.topContentArea, 'should display the playback top content area');
    await this.playbackPage.hasElement(
      playbackElements.bottomContentArea,
      'should display the playback bottom content area',
    );
    await this.playbackPage.hasElement(
      playbackElements.sectionLeftButton,
      'should display the playback section left button',
    );
    await this.playbackPage.hasElement(playbackElements.searchButton, 'should display the playback search button');
    await this.playbackPage.hasElement(
      playbackElements.swapContentButton,
      'should display the playback swap content button',
    );
    await this.playbackPage.hasElementCount(
      playbackElements.applicationControlButton,
      2,
      'should display both chat and notes application buttons',
    );
  }

  async darkMode() {
    const getBackgroundColorComputed = (node: Element) => getComputedStyle(node).backgroundColor;
    const getTextColorComputed = (node: Element) => getComputedStyle(node).color;

    // set all locators
    const [
      topBarLocator,
      mediaAreaLocator,
      applicationAreaLocator,
      topContentAreaLocator,
      bottomContentAreaLocator,
      titleLocator,
      sectionLeftLocator,
      searchButtonLocator,
      swapContentLocator,
    ] = [
      playbackElements.topBar,
      playbackElements.mediaArea,
      playbackElements.applicationArea,
      playbackElements.topContentArea,
      playbackElements.bottomContentArea,
      playbackElements.title,
      playbackElements.sectionLeftButton,
      playbackElements.searchButton,
      playbackElements.swapContentButton,
    ].map((element) => this.playbackPage.page.locator(element));

    // background color elements that should be changed (light mode)
    const topBarBackgroundColor = await topBarLocator.evaluate(getBackgroundColorComputed);
    const mediaAreaBackgroundColor = await mediaAreaLocator.evaluate(getBackgroundColorComputed);
    const applicationAreaBackgroundColor = await applicationAreaLocator.evaluate(getBackgroundColorComputed);
    const topContentAreaBackgroundColor = await topContentAreaLocator.evaluate(getBackgroundColorComputed);
    const bottomContentAreaBackgroundColor = await bottomContentAreaLocator.evaluate(getBackgroundColorComputed);
    // text colors that should be changed (light mode)
    const titleColor = await titleLocator.evaluate(getTextColorComputed);
    const sectionLeftColor = await sectionLeftLocator.evaluate(getTextColorComputed);
    const searchButtonColor = await searchButtonLocator.evaluate(getTextColorComputed);
    const swapContentColor = await swapContentLocator.evaluate(getTextColorComputed);

    // toggle to dark mode
    await this.playbackPage.hasElement(
      `${playbackElements.toggleThemeButton} span.icon-dark`,
      'should display the toggle theme with the dark mode icon by default',
    );
    await this.playbackPage.waitAndClick(playbackElements.toggleThemeButton);
    await this.playbackPage.hasElement(
      `${playbackElements.toggleThemeButton} span.icon-light`,
      'should display the light icon when in dark mode',
    );
    await this.playbackPage.wasRemoved(
      `${playbackElements.toggleThemeButton} span.icon-dark`,
      'should remove the dark mode icon when in dark mode',
    );

    // assert light mode element styles
    expect
      .soft(topBarBackgroundColor, 'should the top bar background color be changed')
      .not.toEqual(await topBarLocator.evaluate(getBackgroundColorComputed));
    expect
      .soft(mediaAreaBackgroundColor, 'should the media area background color be changed')
      .not.toEqual(await mediaAreaLocator.evaluate(getBackgroundColorComputed));
    expect
      .soft(applicationAreaBackgroundColor, 'should the application area background color be changed')
      .not.toEqual(await applicationAreaLocator.evaluate(getBackgroundColorComputed));
    expect
      .soft(topContentAreaBackgroundColor, 'should the top content area background color be changed')
      .not.toEqual(await topContentAreaLocator.evaluate(getBackgroundColorComputed));
    expect
      .soft(bottomContentAreaBackgroundColor, 'should the bottom content area background color be changed')
      .not.toEqual(await bottomContentAreaLocator.evaluate(getBackgroundColorComputed));
    expect
      .soft(titleColor, 'should the title color be changed')
      .not.toEqual(await titleLocator.evaluate(getTextColorComputed));
    expect
      .soft(sectionLeftColor, 'should the section left color be changed')
      .not.toEqual(await sectionLeftLocator.evaluate(getTextColorComputed));
    expect
      .soft(searchButtonColor, 'should the search button color be changed')
      .not.toEqual(await searchButtonLocator.evaluate(getTextColorComputed));
    expect
      .soft(swapContentColor, 'should the swap content color be changed')
      .not.toEqual(await swapContentLocator.evaluate(getTextColorComputed));
  }

  async swapContent() {
    await this.playbackPage.hasElement(playbackElements.title, 'should display the playback title');
    const titleLocator = this.playbackPage.page.locator(playbackElements.title);
    // The webcams video is left out too: the frames of a recording without webcams depend on
    // the server (deployments render them on different backgrounds), not on the layout.
    const webcamsLocator = this.playbackPage.page.locator(playbackElements.webcamsVideo);
    await expect(this.playbackPage.page, 'top content area should be visible').toHaveScreenshot(
      'default-content-disposition.png',
      {
        mask: [titleLocator, webcamsLocator],
      },
    );

    await this.playbackPage.waitAndClick(playbackElements.swapContentButton);
    await expect(
      this.playbackPage.page,
      'bottom content area should be visible after swapping content',
    ).toHaveScreenshot('swapped-content-disposition.png', {
      mask: [titleLocator, webcamsLocator],
    });
  }

  async toggleChatNotes() {
    const notesButtonLocator = this.playbackPage.page
      .locator(playbackElements.applicationControlButton)
      .filter({ has: this.playbackPage.page.locator('span.icon-notes') });
    const chatButtonLocator = this.playbackPage.page
      .locator(playbackElements.applicationControlButton)
      .filter({ has: this.playbackPage.page.locator('span.icon-chat') });

    // toggle to notes - expected chat by default
    await notesButtonLocator.click();
    await this.playbackPage.hasElement(
      playbackElements.notesContentArea,
      'should display the notes content area when notes button is clicked',
    );
    await this.playbackPage.wasRemoved(
      playbackElements.chatContentArea,
      'should not display the chat content area when notes is visible',
    );
    await this.playbackPage.hasText(
      playbackElements.notesContentArea,
      e.testMessage,
      'should display the notes text typed during the meeting',
    );
    // check chat
    await chatButtonLocator.click();
    await this.playbackPage.hasElement(
      playbackElements.chatContentArea,
      'should display the chat content area by default',
    );
    await this.playbackPage.wasRemoved(
      playbackElements.notesContentArea,
      'should not display the notes content area when chat is visible',
    );
    await this.playbackPage.hasText(
      playbackElements.chatContentArea,
      e.message,
      'should display the chat message sent during the meeting',
    );
  }

  async playPause() {
    await this.playbackPage.waitForSelector(playbackElements.title);
    const titleLocator = this.playbackPage.page.locator(playbackElements.title);
    const webcamsLocator = this.playbackPage.page.locator(playbackElements.webcamsVideo);

    // Assert that progress bar width is 0 at the start
    const progressBarLocator = this.playbackPage.page.locator(playbackElements.progressBar);
    const progressBarInitialWidth = await progressBarLocator.evaluate((el: HTMLDivElement) => el.offsetWidth);
    expect(progressBarInitialWidth, 'progress bar width should be 0 at the start').toEqual(0);
    await expect(this.playbackPage.page, 'placeholder BBB icon should be visible').toHaveScreenshot('placeholder.png', {
      mask: [titleLocator, webcamsLocator],
    });

    const playPauseButtonLocator = this.playbackPage.page.locator(playbackElements.playPauseButton);

    // Resume 500ms playback to display first slide
    await playPauseButtonLocator.click();
    await this.playbackPage.page.waitForTimeout(500);
    await playPauseButtonLocator.click();
    await expect(playPauseButtonLocator, 'play/pause button should display "Play" when paused').toHaveText(/Play/, {
      timeout: ELEMENT_WAIT_TIME,
    });
    await expect(this.playbackPage.page, 'first slide should be visible').toHaveScreenshot('first-slide.png', {
      mask: [titleLocator, webcamsLocator],
    });

    // Resume playback to the next slide
    await playPauseButtonLocator.click();
    await this.playbackPage.page.waitForTimeout(2000);
    const progressBarResumed = await progressBarLocator.evaluate((el: HTMLDivElement) => el.offsetWidth);

    expect(progressBarResumed, 'progress bar width should not be 0 after resuming playback').not.toEqual(0);
    await expect(this.playbackPage.page, 'second slide should be visible').toHaveScreenshot('slide-changed.png', {
      mask: [titleLocator, webcamsLocator],
    });

    // Pause playback and verify the frame does not advance over time
    await playPauseButtonLocator.click();
    await expect(playPauseButtonLocator, 'play/pause button should display "Play" when paused').toHaveText(/Play/, {
      timeout: ELEMENT_WAIT_TIME,
    });
    const mediaLocator = this.playbackPage.page.locator(playbackElements.mediaElement);
    const getPlaybackTime = () => mediaLocator.evaluate((el: HTMLMediaElement) => el.currentTime);
    const getProgressBarWidth = () => progressBarLocator.evaluate((el: HTMLDivElement) => el.offsetWidth);
    expect(
      await mediaLocator.evaluate((el: HTMLMediaElement) => el.paused),
      'media element should be paused',
    ).toBeTruthy();
    const playbackTimePaused = await getPlaybackTime();
    // the progress bar is repainted a few frames after the pause, wait for it to settle
    let progressBarPaused = await getProgressBarWidth();
    await expect(async () => {
      const previousWidth = progressBarPaused;
      await this.playbackPage.page.waitForTimeout(250);
      progressBarPaused = await getProgressBarWidth();
      expect(progressBarPaused).toEqual(previousWidth);
    }, 'progress bar should settle after pausing').toPass({ timeout: ELEMENT_WAIT_TIME });
    const screenshotBeforeWait = await this.playbackPage.page.screenshot({ mask: [titleLocator] });
    await this.playbackPage.page.waitForTimeout(2000);
    expect(await getPlaybackTime(), 'playback time should not advance when playback is paused').toEqual(
      playbackTimePaused,
    );
    expect(await getProgressBarWidth(), 'progress bar width should not change when playback is paused').toEqual(
      progressBarPaused,
    );
    const screenshotAfterWait = await this.playbackPage.page.screenshot({ mask: [titleLocator] });
    expect(screenshotBeforeWait, 'should display the same frame when paused — screenshot should not change').toEqual(
      screenshotAfterWait,
    );
  }

  async seekBarForwardBackward() {
    await this.playbackPage.waitForSelector(playbackElements.title);
    const titleLocator = this.playbackPage.page.locator(playbackElements.title);
    const webcamsLocator = this.playbackPage.page.locator(playbackElements.webcamsVideo);

    // Assert that progress bar width is 0 at the start
    const progressBarLocator = this.playbackPage.page.locator(playbackElements.progressBar);
    const progressBarInitialWidth = await progressBarLocator.evaluate((el: HTMLDivElement) => el.offsetWidth);
    expect(progressBarInitialWidth, 'progress bar width should be 0 at the start').toEqual(0);
    await expect(this.playbackPage.page, 'placeholder BBB icon should be visible').toHaveScreenshot('placeholder.png', {
      mask: [titleLocator, webcamsLocator],
    });

    // play video and seek forward
    await this.playbackPage.waitAndClick(playbackElements.playPauseButton);
    await this.playbackPage.page.waitForTimeout(500);
    await this.playbackPage.waitAndClick(playbackElements.seekForwardButton);
    await expect
      .poll(() => progressBarLocator.evaluate((el: HTMLDivElement) => el.style.width), {
        message: 'progress bar width should be 100% after seeking forward',
        timeout: ELEMENT_WAIT_TIME,
      })
      .toBe('100%');
    await expect(
      this.playbackPage.page,
      'second slide should be visible when seeking forward till the end',
    ).toHaveScreenshot('seek-forward.png', {
      mask: [titleLocator, webcamsLocator],
    });

    // seek backward
    await this.playbackPage.waitAndClick(playbackElements.seekBackButton);
    await expect
      .poll(() => progressBarLocator.evaluate((el: HTMLDivElement) => el.offsetWidth), {
        message: 'progress bar width should be 0 after seeking backward',
        timeout: ELEMENT_WAIT_TIME,
      })
      .toEqual(0);
    await expect(this.playbackPage.page, 'first slide should be visible when seeking backward').toHaveScreenshot(
      'seek-backward.png',
      {
        mask: [titleLocator, webcamsLocator],
      },
    );
  }

  // Records an explicit per-user choice, so these checks hold whatever the
  // server's recordingIndicatorAutoCollapse default is.
  async setRecordingIndicatorAutoCollapse(enabled: boolean) {
    await this.modPage.waitAndClick(e.settingsSidebarButton);
    const toggle = this.modPage.page.locator(e.recordingIndicatorAutoCollapseToggleBtn);
    await expect(toggle, 'the collapse switch should be in the application settings').toBeAttached({
      timeout: ELEMENT_WAIT_TIME,
    });
    if ((await toggle.isChecked()) !== enabled) await toggle.click();
    await this.modPage.waitAndClick(e.saveSettingsButton);
  }

  async recordingIndicatorKeepsLabelAtRest() {
    const button = this.modPage.page.locator(`${e.recordingIndicator} button`);
    await this.setRecordingIndicatorAutoCollapse(false);
    await this.modPage.page.mouse.move(0, 0);
    await expect
      .poll(() => indicatorLabelSpace(button), {
        message: 'with the collapse off, the indicator should show its label at rest',
        timeout: ELEMENT_WAIT_TIME,
      })
      .toBeGreaterThan(RECORDING_LABEL_SPACE_PX);
  }

  async recordingIndicatorCollapsesAtRest() {
    const { page } = this.modPage;
    const button = this.modPage.page.locator(`${e.recordingIndicator} button`);
    await this.setRecordingIndicatorAutoCollapse(true);

    await page.mouse.move(0, 0);
    await expect
      .poll(() => indicatorLabelSpace(button), {
        message: 'with the collapse on, the indicator should rest as an icon-only circle',
        timeout: ELEMENT_WAIT_TIME,
      })
      .toBeLessThan(1);

    // The client opens the indicator on hover only under (hover: hover) and
    // (pointer: fine); headless Firefox matches neither, so it is keyboard-only there.
    const hoverCapable = await page.evaluate(() => window.matchMedia('(hover: hover) and (pointer: fine)').matches);
    if (hoverCapable) {
      await button.hover();
      await expect
        .poll(() => indicatorLabelSpace(button), {
          message: 'hovering the indicator should reveal its label',
          timeout: ELEMENT_WAIT_TIME,
        })
        .toBeGreaterThan(RECORDING_LABEL_SPACE_PX);

      await page.mouse.move(0, 0);
      await expect
        .poll(() => indicatorLabelSpace(button), {
          message: 'the indicator should collapse again once the pointer leaves',
          timeout: ELEMENT_WAIT_TIME,
        })
        .toBeLessThan(1);
    }

    // Tab away and back, so the focus comes from the keyboard and matches
    // :focus-visible - a programmatic focus alone would not.
    await button.focus();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Shift+Tab');
    await expect(button, 'the indicator should take keyboard focus').toBeFocused();
    await expect
      .poll(() => indicatorLabelSpace(button), {
        message: 'keyboard focus should reveal the label with no pointer involved',
        timeout: ELEMENT_WAIT_TIME,
      })
      .toBeGreaterThan(RECORDING_LABEL_SPACE_PX);
  }

  async recordingIndicatorIsReadOnlyForViewers() {
    await this.modPage.waitAndClick(e.recordingIndicator);
    await this.modPage.waitAndClick(e.confirmRecordingButton);
    await expect(
      this.modPage.page.locator(`${e.recordingIndicator} button`),
      'the moderator should be offered the pause action while recording',
    ).toHaveAttribute('aria-label', 'Pause recording');
    await expect(
      this.userPage.page.locator(`${e.recordingIndicator} button`),
      'a viewer should be told the meeting is recording, not offered to pause it',
    ).toHaveAttribute('aria-label', 'Recording');
  }

  // Records for a few seconds, then pauses. Returns the recorded time read just before pausing.
  private async recordThenPause(): Promise<number> {
    const modIndicator = this.modPage.page.locator(`${e.recordingIndicator} button`);
    await this.modPage.waitAndClick(e.recordingIndicator);
    await this.modPage.waitAndClick(e.confirmRecordingButton);
    await expect
      .poll(() => recordingTimerSeconds(modIndicator), {
        message: 'the recording timer should run while recording',
        timeout: ELEMENT_WAIT_LONGER_TIME,
      })
      .toBeGreaterThanOrEqual(RECORDED_BEFORE_PAUSE_SECONDS);

    await this.modPage.waitAndClick(e.recordingIndicator);
    await this.modPage.hasText(e.toastContainer, 'Pause recording', 'should ask the moderator to confirm the pause');
    const recordedBeforePause = await recordingTimerSeconds(modIndicator);
    if (recordedBeforePause === null) throw new Error('the recording timer disappeared before the pause');
    await this.modPage.waitAndClick(e.confirmRecordingButton);
    return recordedBeforePause;
  }

  async pausingShowsThePausedState() {
    const modIndicator = this.modPage.page.locator(`${e.recordingIndicator} button`);
    const userIndicator = this.userPage.page.locator(`${e.recordingIndicator} button`);
    await this.recordThenPause();

    await expect(modIndicator, 'the moderator should be offered to resume the paused recording').toHaveAttribute(
      'aria-label',
      'Resume recording',
    );
    await expect(userIndicator, 'a viewer should be told the recording is paused').toHaveAttribute(
      'aria-label',
      'Paused recording',
    );
    await expect(modIndicator, 'the timer should stop for the moderator').not.toHaveText(/\d+:\d+/);
    await expect(userIndicator, 'the timer should stop for the viewer').not.toHaveText(/\d+:\d+/);
  }

  async resumingContinuesFromThePausedTime() {
    const modIndicator = this.modPage.page.locator(`${e.recordingIndicator} button`);
    const userIndicator = this.userPage.page.locator(`${e.recordingIndicator} button`);
    const recordedBeforePause = await this.recordThenPause();
    await expect(modIndicator, 'the recording should be paused').toHaveAttribute('aria-label', 'Resume recording');
    await this.modPage.page.waitForTimeout(PAUSE_TIME);

    await this.modPage.waitAndClick(e.recordingIndicator);
    await this.modPage.hasText(e.toastContainer, 'Resume recording', 'should ask the moderator to confirm resuming');
    await this.modPage.waitAndClick(e.confirmRecordingButton);
    await expect(modIndicator, 'the recording should run again').toHaveAttribute('aria-label', 'Pause recording');

    for (const [indicator, who] of [
      [modIndicator, 'moderator'],
      [userIndicator, 'viewer'],
    ] as const) {
      await expect
        .poll(() => recordingTimerSeconds(indicator), {
          message: `the ${who}'s timer should run again after the resume`,
          timeout: ELEMENT_WAIT_TIME,
        })
        .not.toBeNull();
      const resumedSeconds = (await recordingTimerSeconds(indicator)) ?? Number.NaN;
      expect(
        resumedSeconds,
        `the ${who}'s timer should continue from the paused value, not restart`,
      ).toBeGreaterThanOrEqual(recordedBeforePause - 1);
      expect(
        resumedSeconds,
        `the ${who}'s timer should not count the ${PAUSE_TIME / 1000} s pause`,
      ).toBeLessThanOrEqual(recordedBeforePause + RESUME_SLACK_SECONDS);
    }
  }
}
