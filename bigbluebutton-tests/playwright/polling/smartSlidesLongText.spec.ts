import { Browser, BrowserContext, expect, TestInfo } from '@playwright/test';
import fs from 'fs';
import path from 'path';

import { ELEMENT_WAIT_EXTRA_LONG_TIME, ELEMENT_WAIT_LONGER_TIME, ELEMENT_WAIT_TIME } from '../core/constants';
import { elements as e } from '../core/elements';
import { initializePages } from '../core/helpers';
import { Page } from '../core/page';
import { test } from '../core/setup/fixtures';
import { uploadSinglePresentation } from '../presentation/util';
import { MultiUsers } from '../user/multiusers';

// A slide with one very long line of ordinary text must not keep the presenter's tab busy much longer than a
// regular quick-poll slide does. Both are measured in the same run, so a slow machine raises both.
const LONG_LINE_LENGTH = 25000;
const ALLOWED_FACTOR = 5;
const MIN_ALLOWED_BUSY_MS = 1000;
const FIRST_SLIDE_TEXT = 'Which colour do you prefer?';
const CONTROL_SLIDE_TEXT = 'Which city is the capital of France?';
const LONG_LINE = 'Lorem ipsum dolor sit amet consectetur adipiscing elit. '
  .repeat(Math.ceil(LONG_LINE_LENGTH / 56))
  .slice(0, LONG_LINE_LENGTH);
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
    await uploadSinglePresentation(this.modPage, path.relative(mediaDir, pdfPath));
    await expect(
      this.modPage.page.locator(e.skipSlide).locator('option'),
      'the uploaded deck should offer exactly its three pages',
    ).toHaveCount(3, { timeout: ELEMENT_WAIT_EXTRA_LONG_TIME });
    await expect(
      this.modPage.page.locator(e.currentSlideText),
      'the uploaded deck should be the current presentation',
    ).toContainText(FIRST_SLIDE_TEXT, { timeout: ELEMENT_WAIT_EXTRA_LONG_TIME });
    await this.userPage.hasElement(e.userListItem, 'should display the user list item for the attendee');
    await this.modPage.closeAllToastNotifications();
  }

  async quickPollOffersAnswers(slide: number, question: string, answers: string[]) {
    const { quickPollConfirmationStep } = this.modPage.settings || {};
    await goToSlide(this.modPage, slide);
    await this.modPage.hasElement(
      e.quickPoll,
      `should display the quick poll button on slide ${slide}`,
      ELEMENT_WAIT_EXTRA_LONG_TIME,
    );
    await expect(
      this.userPage.page.locator(e.quickPoll),
      'the attendee should not get presenter quick-poll controls',
    ).toHaveCount(0);
    await this.modPage.waitAndClick(e.quickPoll, ELEMENT_WAIT_LONGER_TIME);
    if (quickPollConfirmationStep) await this.modPage.waitAndClick(e.startPoll);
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

  static async installBusyProbe(testPage: Page) {
    await testPage.page.evaluate(() => {
      const w = window as unknown as { busyProbe?: { last: number; max: number; label: HTMLDivElement } };
      if (!w.busyProbe) {
        const label = document.createElement('div');
        label.textContent = 'longest pause since slide change: 0 ms';
        Object.assign(label.style, {
          background: 'rgba(0, 0, 0, 0.8)',
          bottom: '12px',
          color: 'white',
          font: '14px sans-serif',
          padding: '6px 8px',
          position: 'fixed',
          right: '12px',
          zIndex: '2147483647',
        });
        document.body.appendChild(label);
        const probe = { last: performance.now(), max: 0, label };
        w.busyProbe = probe;
        setInterval(() => {
          const now = performance.now();
          probe.max = Math.max(probe.max, now - probe.last - 50);
          probe.last = now;
          probe.label.textContent = `longest pause since slide change: ${Math.round(probe.max)} ms`;
        }, 50);
      }
    });
  }

  static async resetBusyProbe(testPage: Page) {
    await SmartSlidesLongText.installBusyProbe(testPage);
    await testPage.page.evaluate(() => {
      const w = window as unknown as { busyProbe: { last: number; max: number; label: HTMLDivElement } };
      w.busyProbe.last = performance.now();
      w.busyProbe.max = 0;
      w.busyProbe.label.textContent = 'longest pause since slide change: 0 ms';
    });
  }

  static async readBusyProbe(testPage: Page): Promise<number> {
    return testPage.page.evaluate(() => {
      const probe = (window as unknown as { busyProbe: { last: number; max: number } }).busyProbe;
      return Math.max(probe.max, performance.now() - probe.last - 50);
    });
  }

  async busyTimesOnSlideChange(slide: number): Promise<{ presenter: number; viewer: number }> {
    await Promise.all([
      SmartSlidesLongText.resetBusyProbe(this.modPage),
      SmartSlidesLongText.resetBusyProbe(this.userPage),
    ]);
    await goToSlide(this.modPage, slide);
    await Promise.all([this.modPage.page.waitForTimeout(SETTLE_MS), this.userPage.page.waitForTimeout(SETTLE_MS)]);
    const [presenter, viewer] = await Promise.all([
      SmartSlidesLongText.readBusyProbe(this.modPage),
      SmartSlidesLongText.readBusyProbe(this.userPage),
    ]);
    return { presenter, viewer };
  }
}

async function prepareSmartSlides(browser: Browser, context: BrowserContext, testInfo: TestInfo) {
  const smartSlides = new SmartSlidesLongText(browser, context);
  await initializePages(smartSlides, browser, { isMultiUser: true, recordVideo: true, testInfo });
  test.skip(!smartSlides.modPage.settings?.pollEnabled, 'Polling is disabled');

  const pdfPath = testInfo.outputPath('long-text-line.pdf');
  fs.writeFileSync(
    pdfPath,
    buildPdf([
      { lines: [FIRST_SLIDE_TEXT, '', 'a) Blue', 'b) Green'], size: 18 },
      // tiny font so that the whole line stays on the page and is extracted as one line
      { lines: [LONG_LINE], size: 0.03 },
      { lines: [CONTROL_SLIDE_TEXT, '', 'a) Paris', 'b) Rome'], size: 18 },
    ]),
  );
  await smartSlides.uploadDeck(pdfPath);
  return smartSlides;
}

test.describe.parallel('Polling', { tag: '@ci' }, () => {
  test.describe('Smart Slides', () => {
    test('Regular quick-poll slide', async ({ browser, context }, testInfo) => {
      const smartSlides = await prepareSmartSlides(browser, context, testInfo);
      await smartSlides.quickPollOffersAnswers(1, FIRST_SLIDE_TEXT, ['a) Blue', 'b) Green']);

      const { presenter } = await smartSlides.busyTimesOnSlideChange(3);
      testInfo.annotations.push({
        type: 'busy time',
        description: `regular quick-poll slide presenter ${Math.round(presenter)} ms`,
      });
      expect(presenter, 'the presenter tab should stay responsive on a regular quick-poll slide').toBeLessThanOrEqual(
        MIN_ALLOWED_BUSY_MS,
      );
    });

    test('Slide with a very long text line', async ({ browser, context }, testInfo) => {
      const smartSlides = await prepareSmartSlides(browser, context, testInfo);
      const control = await smartSlides.busyTimesOnSlideChange(3);
      await Promise.all([
        expect(
          smartSlides.modPage.page.locator(e.currentSlideText),
          'the presenter should measure the third page of the uploaded deck as the control',
        ).toContainText(CONTROL_SLIDE_TEXT),
        expect(
          smartSlides.userPage.page.locator(e.currentSlideText),
          'the attendee should show the third page of the uploaded deck during the control',
        ).toContainText(CONTROL_SLIDE_TEXT),
      ]);
      await smartSlides.busyTimesOnSlideChange(1);
      const longLine = await smartSlides.busyTimesOnSlideChange(2);
      await Promise.all([
        expect(
          smartSlides.modPage.page.locator(e.currentSlideText),
          'the presenter should receive the long line on page two',
        ).toContainText(LONG_LINE),
        expect(
          smartSlides.userPage.page.locator(e.currentSlideText),
          'the attendee should receive the long line on page two',
        ).toContainText(LONG_LINE),
      ]);
      const viewerAllowedMs = Math.max(control.viewer * ALLOWED_FACTOR, MIN_ALLOWED_BUSY_MS);
      const presenterAllowedMs = Math.max(control.presenter * ALLOWED_FACTOR, MIN_ALLOWED_BUSY_MS);
      testInfo.annotations.push({
        type: 'busy time',
        description: [
          `regular slide presenter ${Math.round(control.presenter)} ms`,
          `regular slide viewer ${Math.round(control.viewer)} ms`,
          `long text line presenter ${Math.round(longLine.presenter)} ms`,
          `long text line viewer ${Math.round(longLine.viewer)} ms`,
        ].join(', '),
      });

      expect(
        longLine.viewer,
        'the attendee tab should stay about as responsive as it is on a regular slide',
      ).toBeLessThanOrEqual(viewerAllowedMs);
      expect(
        longLine.presenter,
        'the presenter tab should stay about as responsive on a slide with a long text line as on a regular quick-poll slide',
      ).toBeLessThanOrEqual(presenterAllowedMs);
    });
  });
});
