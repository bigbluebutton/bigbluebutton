import type { Page as PlaywrightPage } from '@playwright/test';

import { ELEMENT_WAIT_EXTRA_LONG_TIME } from '../core/constants';
import { elements as e } from '../core/elements';
import { Page } from '../core/page';

// Chromium's fake display can be silent. Keep its video capture and feed a
// continuous tone into the audio track when the picker supplies one.
export async function useScreenAudioTone(page: PlaywrightPage) {
  await page.addInitScript(() => {
    const devices = navigator.mediaDevices;
    if (!devices?.getDisplayMedia) return;
    const capture = devices.getDisplayMedia.bind(devices);
    let tone: MediaStreamTrack;
    devices.getDisplayMedia = async (options) => {
      const stream = await capture(options);
      const [audio] = stream.getAudioTracks();
      if (audio) {
        if (!tone) {
          const context = new AudioContext();
          const oscillator = context.createOscillator();
          const output = context.createMediaStreamDestination();
          oscillator.connect(output);
          oscillator.start();
          await context.resume();
          [tone] = output.stream.getAudioTracks();
        }
        stream.removeTrack(audio);
        audio.stop();
        stream.addTrack(tone.clone());
      }
      return stream;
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
