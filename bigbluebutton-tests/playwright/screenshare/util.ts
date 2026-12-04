import type { Page as PlaywrightPage } from '@playwright/test';

import { ELEMENT_WAIT_EXTRA_LONG_TIME } from '../core/constants';
import { elements as e } from '../core/elements';
import { Page } from '../core/page';

// Chromium's fake display can be silent. Keep its video capture and feed a
// continuous tone into the audio track when the picker supplies one.
export async function installScreenshareAudioTone(page: PlaywrightPage) {
  await page.addInitScript(() => {
    const { mediaDevices } = navigator;
    if (!mediaDevices?.getDisplayMedia) return;
    const getDisplayMedia = mediaDevices.getDisplayMedia.bind(mediaDevices);
    // Each screen share gets a clone so stopping it keeps the tone available for the next capture.
    let toneTrack: MediaStreamTrack;
    mediaDevices.getDisplayMedia = async (displayMediaOptions) => {
      const displayStream = await getDisplayMedia(displayMediaOptions);
      const [capturedAudioTrack] = displayStream.getAudioTracks();
      if (capturedAudioTrack) {
        if (!toneTrack) {
          const audioContext = new AudioContext();
          const oscillator = audioContext.createOscillator();
          const toneDestination = audioContext.createMediaStreamDestination();
          oscillator.connect(toneDestination);
          oscillator.start();
          await audioContext.resume();
          [toneTrack] = toneDestination.stream.getAudioTracks();
        }
        displayStream.removeTrack(capturedAudioTrack);
        capturedAudioTrack.stop();
        displayStream.addTrack(toneTrack.clone());
      }
      return displayStream;
    };
  });
}

export async function startScreenshare(testPage: Page) {
  await testPage.waitAndClick(e.startScreenSharing);
  await testPage.hasElement(
    e.screenShareVideo,
    'should display the screen share video when start sharing',
    ELEMENT_WAIT_EXTRA_LONG_TIME,
  );
  await testPage.hasElement(e.stopScreenSharing, 'should display the stop screen sharing button when start sharing');
}
