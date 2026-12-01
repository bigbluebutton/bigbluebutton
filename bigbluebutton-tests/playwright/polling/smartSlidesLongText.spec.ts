import { expect } from '@playwright/test';
import fs from 'fs';
import path from 'path';

import { ELEMENT_WAIT_EXTRA_LONG_TIME, ELEMENT_WAIT_LONGER_TIME, ELEMENT_WAIT_TIME } from '../core/constants';
import { elements as e } from '../core/elements';
import { initializePages } from '../core/helpers';
import { Page } from '../core/page';
import { test } from '../core/setup/fixtures';
import { MultiUsers } from '../user/multiusers';
import * as util from './util';

// A slide with one very long line of ordinary text must not keep the presenter's tab busy much longer than a
// regular quick-poll slide does. Both are measured in the same run, so a slow machine raises both.
const LONG_LINE_LENGTH = 25000;
const ALLOWED_FACTOR = 5;
const MIN_ALLOWED_BUSY_MS = 1000;
// The toolbar can take several seconds to pick up a new slide's text after the slide is selected, so each
// measurement window is long enough to include it.
const SETTLE_MS = 15000;

// Builds a small PDF: each page holds some text lines in Helvetica at a given size.
function buildPdf(pages: { lines: string[]; size: number }[]): Buffer {
  const escapeText = (text: string) => text.replace(/[\\()]/g, (c) => `\\${c}`);
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', ''];
  const fontRef = 3 + pages.length * 2;
  const kids: string[] = [];
  pages.forEach(({ lines, size }) => {
    const pageRef = objects.length + 1;
    kids.push(`${pageRef} 0 R`);
    const text = lines.map((line) => `(${escapeText(line)}) Tj T*`).join('\n');
    const stream = `BT /F1 ${size} Tf ${size * 1.2} TL 36 740 Td\n${text}\nET`;
    const resources = `<< /Font << /F1 ${fontRef} 0 R >> >>`;
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources ${resources} /Contents ${pageRef + 1} 0 R >>`,
    );
    objects.push(`<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream`);
  });
  objects[1] = `<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${pages.length} >>`;
  objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  let body = '%PDF-1.4\n';
  const offsets = objects.map((object, i) => {
    const offset = Buffer.byteLength(body, 'latin1');
    body += `${i + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const xref = Buffer.byteLength(body, 'latin1');
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  body += offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('');
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, 'latin1');
}

async function goToSlide(testPage: Page, slide: number) {
  await testPage.page.locator(e.skipSlide).selectOption(String(slide));
}

class SmartSlidesLongText extends MultiUsers {
  async uploadDeck(pdfPath: string) {
    await this.modPage.waitForSelector(e.whiteboard, ELEMENT_WAIT_LONGER_TIME);
    // the upload helper resolves file names inside core/media
    const mediaDir = path.join(__dirname, '../core/media');
    await util.uploadSPresentationForTestingPolls(this.modPage, path.relative(mediaDir, pdfPath));
    await this.userPage.hasElement(e.userListItem, 'should display the user list item for the attendee');
    await this.modPage.closeAllToastNotifications();
  }

  async quickPollOffersAnswers(slide: number, question: string, answers: string[]) {
    await goToSlide(this.modPage, slide);
    await this.modPage.hasElement(
      e.quickPoll,
      `should display the quick poll button on slide ${slide}`,
      ELEMENT_WAIT_EXTRA_LONG_TIME,
    );
    await this.modPage.waitAndClick(e.quickPoll, ELEMENT_WAIT_LONGER_TIME);
    await this.modPage.waitAndClick(e.startPoll);
    await this.modPage.hasText(
      e.currentPollQuestion,
      question,
      `the quick poll should take its question from slide ${slide}`,
    );
    await expect(
      this.userPage.page.locator(e.pollAnswerOptionBtn),
      `the attendee should get exactly the answers of slide ${slide}`,
    ).toHaveText(answers, { timeout: ELEMENT_WAIT_TIME });
    await this.modPage.waitAndClick(e.cancelPollBtn);
    await this.userPage.wasRemoved(e.pollingContainer, 'should remove the poll for the attendee once it is cancelled');
  }

  // Longest time the presenter's main thread stayed busy while moving to a slide, from a 50 ms heartbeat.
  static async busyTimeOnSlideChange(testPage: Page, slide: number): Promise<number> {
    await testPage.page.evaluate(() => {
      const w = window as unknown as { busyProbe?: { last: number; max: number } };
      if (!w.busyProbe) {
        const probe = { last: performance.now(), max: 0 };
        w.busyProbe = probe;
        setInterval(() => {
          const now = performance.now();
          probe.max = Math.max(probe.max, now - probe.last - 50);
          probe.last = now;
        }, 50);
      }
      w.busyProbe.last = performance.now();
      w.busyProbe.max = 0;
    });
    await goToSlide(testPage, slide);
    await testPage.page.waitForTimeout(SETTLE_MS);
    return testPage.page.evaluate(() => (window as unknown as { busyProbe: { max: number } }).busyProbe.max);
  }
}

test.describe.parallel('Polling', { tag: '@ci' }, () => {
  test.describe('Smart Slides', () => {
    test('Slide with a very long text line', async ({ browser, context }, testInfo) => {
      const smartSlides = new SmartSlidesLongText(browser, context);
      await initializePages(smartSlides, browser, { isMultiUser: true, testInfo });

      const longLine = 'Lorem ipsum dolor sit amet consectetur adipiscing elit. '
        .repeat(Math.ceil(LONG_LINE_LENGTH / 56))
        .slice(0, LONG_LINE_LENGTH);
      const pdfPath = testInfo.outputPath('long-text-line.pdf');
      fs.writeFileSync(
        pdfPath,
        buildPdf([
          { lines: ['Which colour do you prefer?', '', 'a) Blue', 'b) Green'], size: 18 },
          // tiny font so that the whole line stays on the page and is extracted as one line
          { lines: [longLine], size: 0.03 },
          { lines: ['Which city is the capital of France?', '', 'a) Paris', 'b) Rome'], size: 18 },
        ]),
      );
      await smartSlides.uploadDeck(pdfPath);

      await smartSlides.quickPollOffersAnswers(1, 'Which colour do you prefer?', ['a) Blue', 'b) Green']);

      const controlBusyMs = await SmartSlidesLongText.busyTimeOnSlideChange(smartSlides.modPage, 3);
      await SmartSlidesLongText.busyTimeOnSlideChange(smartSlides.modPage, 1);
      const longLineBusyMs = await SmartSlidesLongText.busyTimeOnSlideChange(smartSlides.modPage, 2);
      const allowedMs = Math.max(controlBusyMs * ALLOWED_FACTOR, MIN_ALLOWED_BUSY_MS);
      testInfo.annotations.push({
        type: 'busy time',
        description: [
          `regular quick-poll slide ${Math.round(controlBusyMs)} ms`,
          `long text line ${Math.round(longLineBusyMs)} ms`,
          `allowed ${Math.round(allowedMs)} ms`,
        ].join(', '),
      });
      expect(
        longLineBusyMs,
        'the presenter tab should stay about as responsive on a slide with a long text line as on a regular quick-poll slide',
      ).toBeLessThanOrEqual(allowedMs);

      await smartSlides.quickPollOffersAnswers(1, 'Which colour do you prefer?', ['a) Blue', 'b) Green']);
    });
  });
});
