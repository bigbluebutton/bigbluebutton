import { expect, type TestInfo } from '@playwright/test';
import { execFileSync } from 'child_process';

import { ELEMENT_WAIT_LONGER_TIME, UPLOAD_PDF_WAIT_TIME } from '../core/constants';
import { elements as e } from '../core/elements';
import { Presentation } from './presentation';

// Regression coverage for issue #24566 (text overlap in "export with annotations").
//
// The export used to re-wrap text annotations itself, so it could end up with one line more
// than the client had laid out and spill into the annotation placed below it. With the second
// annotation placed half a line height below the first, an extra exported line makes their
// PDF word boxes intersect, while the live shapes remain disjoint.
const WRAPPING_TEXT =
  'a) - mehrere Beispielwörter ergeben zusammen eine lange Übungszeile\n' +
  '- weitere Zeilen prüfen die Umbruchbreite gründlich und zuverlässig\n' +
  '- Prüfkriterien für die Textbreite und die Zeilenhöhe\n' +
  '- übliche Übungswörter mit Umlauten\n' +
  '- Beispieltexte werden mehrfach geprüft';
const NEIGHBOR_TEXT = 'ZWEITE MARKER Zeile darunter bleibt frei';
// the default text of the whiteboard is 20 px Excalifont, line height 1.25
const LINE_HEIGHT_PAGE = 20 * 1.25;

// Regression coverage for the export measuring text with opentype.js glyph advances
// (October 2026 report on 3.0.39). Those advances ignore the draw font's kerning and
// contextual alternates, so long lines measured 2-3% wider than the browser laid them
// out; the report's export wrapped a trailing period and a short word onto lines of
// their own, grew the shape by two lines and pushed its last items below the page edge.
//
// Lines 1 and 2 of "Abschnitt B" are about 200 characters long on purpose, so the client
// wraps them. The text is synthetic filler, metrically similar to the reported annotation
// but not copied from it.
const LINE_BREAKS_TEXT = [
  'Abschnitt A',
  ' - mehrere Beispielwörter ergeben zusammen eine lange Übungszeile',
  '   - weitere Zeilen prüfen die Umbruchbreite gründlich und zuverlässig',
  '   - Prüfkriterien für die Textbreite und die Zeilenhöhe',
  '   - übliche Übungswörter mit Umlauten',
  'Abschnitt B',
  ' 1. Die Prüfung mehrerer Beispielzeilen zeigt, ob der Umbruch im Export dem Umbruch im Client entspricht' +
    ' und ob jede Zeile vollständig bleibt, auch wenn sie sehr lang ist und viele Wörter mit Umlauten enthält.',
  ' 2. Alle Zeilen verwenden dieselbe Schriftart und werden nach denselben Regeln umbrochen und gemessen,' +
    ' damit beide Seiten übereinstimmen und kein Wort und kein Satzzeichen auf eine eigene Zeile rutscht.',
  ' 3. Durch mehrere Messungen und Vergleiche werden Export und Client zuverlässig und sauber abgeglichen,' +
    ' bis kein Unterschied mehr bleibt und jede Zeile im Dokument genau so endet wie im Client.',
  '',
  'Abschnitt C',
  ' 1. Beispielübung als Rollenspiel: In der Übung können Umbruchbreite, Zeilenhöhe, Schriftgröße, Abstand',
  '    und Ausrichtung geprüft werden, damit der exportierte Text dem Text im Client entspricht',
  ' 2. Zweite Übung: In der Übung zeigt sich, ob lange Zeilen mit Umlauten und Satzzeichen erhalten bleiben',
  '    und ob der letzte Satz einer Zeile nicht auf eine eigene Zeile rutscht.',
  ' 3. Dritte Übung: In der Übung werden mehrere Absätze nacheinander umbrochen. Dabei lassen sich Abstand,',
  '    Zeilenhöhe, Breite und Position der Zeilen im exportierten Dokument gründlich prüfen. Dies',
  '    zeigt, ob der Export dieselben Umbrüche wie der Client erzeugt',
  '',
  'Abschnitt D',
  ' 1. Beispielschritt festlegen',
  ' 2. Beispielschritt vorbereiten',
  ' 3. Beteiligte informieren und einladen',
  ' 4. Übung durchführen',
  ' 5. Ergebnisse auswerten',
  ' 6. Entscheiden und Rückmeldung geben',
].join('\n');
const LINE_BREAKS_EXPECTED_LINES = 26; // one line per paragraph, blank ones included
const LINE_BREAKS_SLIDE = 3; // a blank slide, so only the annotation produces text rows

// The client wraps text itself and stores it wrapped; the export draws the stored lines
// (docs/whiteboard-excalidraw/DESIGN.md 9.3). The tests check that text the client laid out in
// several lines, a neighbour half a line below it, and long lines the client wrapped inside a
// container, all come out of the export with the client's lines and nothing more.

type Box = { x1: number; y1: number; x2: number; y2: number };

export class ExportedAnnotationsOverlap extends Presentation {
  async textAnnotationsDoNotOverlapInExport(testInfo: TestInfo) {
    try {
      execFileSync('pdftotext', ['-v'], { stdio: 'ignore' });
    } catch {
      testInfo.skip(true, 'pdftotext (poppler-utils) is not installed');
      return;
    }
    const { presentationWithAnnotationsDownloadable } = this.modPage.settings || {};
    if (!presentationWithAnnotationsDownloadable) {
      testInfo.skip(true, 'presentation.allowDownloadWithAnnotations is disabled');
      return;
    }

    await this.modPage.waitForSelector(e.whiteboard, ELEMENT_WAIT_LONGER_TIME);
    const wbBox = await this.modPage.page.locator(e.whiteboard).boundingBox();
    if (!wbBox) throw new Error('whiteboard boundingBox is null');

    // First annotation: top-left area
    await this.drawTextAnnotation(wbBox.x + wbBox.width * 0.1, wbBox.y + wbBox.height * 0.12, WRAPPING_TEXT);

    // Second annotation: half a line height below the first one's live bottom
    const first = await this.getShapeScreenRect('Beispielwörter');
    const zoom = await this.getWhiteboardZoom('Beispielwörter');
    const neighborY = first.y2 + (LINE_HEIGHT_PAGE / 2) * zoom;
    // The text tool edits a text clicked that close to it, so the neighbour is typed further
    // down and dragged into place.
    await this.drawTextAnnotation(first.x1, first.y2 + 4 * LINE_HEIGHT_PAGE * zoom, NEIGHBOR_TEXT);
    const typed = await this.getShapeScreenRect('ZWEITE');
    const grabY = (typed.y1 + typed.y2) / 2;
    await this.modPage.page.mouse.move(typed.x1 + 20, grabY);
    await this.modPage.page.mouse.down();
    await this.modPage.page.mouse.move(typed.x1 + 20, grabY - (typed.y1 - neighborY), { steps: 10 });
    await this.modPage.page.mouse.up();
    await this.modPage.page.waitForTimeout(1000);

    // sanity: the two shapes must not overlap in the live session
    const liveFirst = await this.getShapeScreenRect('Beispielwörter');
    const liveSecond = await this.getShapeScreenRect('ZWEITE');
    expect(
      ExportedAnnotationsOverlap.boxesIntersect(liveFirst, liveSecond),
      'live annotations must be disjoint before exporting',
    ).toBe(false);

    const pdfPath = await this.downloadCurrentStateExport(testInfo, 'annotated-export.pdf');

    // locate both annotations' words in the PDF and assert their boxes are disjoint
    const words = ExportedAnnotationsOverlap.pdfWords(pdfPath);
    const boxFirst = ExportedAnnotationsOverlap.unionBox(words, [
      'Beispielwörter',
      'Umbruchbreite',
      'Prüfkriterien',
      'Übungswörter',
      'Beispieltexte',
    ]);
    const boxSecond = ExportedAnnotationsOverlap.unionBox(words, ['ZWEITE', 'MARKER', 'darunter']);
    expect(boxFirst, 'first annotation text must be present in the exported PDF').not.toBeNull();
    expect(boxSecond, 'second annotation text must be present in the exported PDF').not.toBeNull();
    expect(
      ExportedAnnotationsOverlap.boxesIntersect(boxFirst as Box, boxSecond as Box),
      `exported annotations must not overlap: ${JSON.stringify({ boxFirst, boxSecond })}`,
    ).toBe(false);
  }

  async textAnnotationKeepsClientLineBreaks(testInfo: TestInfo) {
    try {
      execFileSync('pdftotext', ['-v'], { stdio: 'ignore' });
    } catch {
      testInfo.skip(true, 'pdftotext (poppler-utils) is not installed');
      return;
    }
    const { presentationWithAnnotationsDownloadable } = this.modPage.settings || {};
    if (!presentationWithAnnotationsDownloadable) {
      testInfo.skip(true, 'presentation.allowDownloadWithAnnotations is disabled');
      return;
    }

    await this.modPage.waitForSelector(e.whiteboard, ELEMENT_WAIT_LONGER_TIME);
    for (let slide = 1; slide < LINE_BREAKS_SLIDE; slide += 1) {
      await this.modPage.waitAndClick(e.nextSlide);
      await this.modPage.page.waitForTimeout(1000);
    }
    const wbBox = await this.modPage.page.locator(e.whiteboard).boundingBox();
    if (!wbBox) throw new Error('whiteboard boundingBox is null');

    await this.containerLineBreaks(testInfo, wbBox);
  }

  // The long lines go into a rectangle as wide as most of the slide: the client wraps them to
  // its width (the container grows downwards) and stores the wrapped lines.
  private async containerLineBreaks(
    testInfo: TestInfo,
    wbBox: { x: number; y: number; width: number; height: number },
  ) {
    await this.modPage.waitAndClick(e.wbRectangleShape);
    await this.modPage.page.mouse.move(wbBox.x + wbBox.width * 0.03, wbBox.y + wbBox.height * 0.03);
    await this.modPage.page.mouse.down();
    await this.modPage.page.mouse.move(wbBox.x + wbBox.width * 0.97, wbBox.y + wbBox.height * 0.1, { steps: 10 });
    await this.modPage.page.mouse.up();
    await this.modPage.hasElement(e.wbDrawnShape, 'should draw the container');
    // Enter on the selected container edits the text it holds
    await this.modPage.page.keyboard.press('Enter');
    await this.typeIntoFocusedEditor(LINE_BREAKS_TEXT);

    const live = await this.modPage.page.evaluate(() => {
      const item = document.querySelector('[data-test="wbElement"][data-element-kind="geo"]');
      return item?.textContent ?? '';
    });
    const liveLines = live.split('\n');
    expect(liveLines.join(' ').replace(/\s+/g, ' ').trim(), 'the container must hold the typed text').toBe(
      LINE_BREAKS_TEXT.split('\n').join(' ').replace(/\s+/g, ' ').trim(),
    );
    expect(
      liveLines.length,
      `the client must wrap some of the ${LINE_BREAKS_EXPECTED_LINES} typed lines: retune the fixture`,
    ).toBeGreaterThan(LINE_BREAKS_EXPECTED_LINES);
    await this.expectExportedRows(testInfo, liveLines.filter((line) => line.trim()).length);
  }

  // The rows of the exported annotation: the client's non-blank lines, no punctuation of its
  // own, and the last typed word on the last row.
  private async expectExportedRows(testInfo: TestInfo, expectedRows: number) {
    const pdfPath = await this.downloadCurrentStateExport(testInfo, 'annotated-export-line-breaks.pdf');

    // group the page's words into text rows; every row between the annotation's first and
    // last line belongs to it (a blank slide carries only the "left blank" label, below it)
    const words = ExportedAnnotationsOverlap.pdfWordsOnPage(pdfPath, LINE_BREAKS_SLIDE);
    const rows = ExportedAnnotationsOverlap.groupIntoRows(words);
    const vocabulary = new Set(
      LINE_BREAKS_TEXT.split(/\s+/)
        .map(ExportedAnnotationsOverlap.lettersOnly)
        .filter((w) => w.length >= 4),
    );
    const isContent = (row: Array<Box & { t: string }>) =>
      row.some((w) => vocabulary.has(ExportedAnnotationsOverlap.lettersOnly(w.t)));
    const first = rows.findIndex(isContent);
    const last = rows.length - 1 - [...rows].reverse().findIndex(isContent);
    expect(first, 'the annotation text must be present in the exported PDF').toBeGreaterThanOrEqual(0);
    const annotationRows = rows.slice(first, last + 1);
    const punctuationRows = annotationRows.filter((row) => row.every((w) => /^[.,;:!?]+$/.test(w.t)));
    const describe = (list: Array<Array<Box & { t: string }>>) =>
      list
        .map(
          (row) =>
            `y=${row[0].y1.toFixed(0)}: ${row
              .map((w) => w.t)
              .join(' ')
              .slice(0, 60)}`,
        )
        .join('\n');

    expect(
      punctuationRows.length,
      `the export must not wrap punctuation onto lines of its own:\n${describe(punctuationRows)}`,
    ).toBe(0);
    expect(
      annotationRows.length,
      `the export must have the client's ${expectedRows} text rows, got ${annotationRows.length}:
${describe(annotationRows)}`,
    ).toBe(expectedRows);
    expect(
      annotationRows[annotationRows.length - 1].some(
        (w) => ExportedAnnotationsOverlap.lettersOnly(w.t) === 'Rückmeldung',
      ),
      'the last line of the annotation must be the last row on the page',
    ).toBe(true);
  }

  private async downloadCurrentStateExport(testInfo: TestInfo, fileName: string): Promise<string> {
    // the download link arrives as a public chat message, so the chat panel must be open
    if (!(await this.modPage.page.locator(e.chatMessages).isVisible())) {
      await this.modPage.waitAndClick(e.messagesSidebarButton);
      await this.modPage.hasElement(e.chatMessages, 'should display the public chat messages');
    }

    await this.modPage.waitAndClick(e.mediaAreaButton);
    await this.modPage.waitAndClick(e.managePresentations);
    await this.modPage.waitAndClick(e.presentationOptionsDownloadBtn);
    await this.modPage.waitAndClick(e.sendPresentationInCurrentStateBtn);
    await this.modPage.page.keyboard.press('Escape');
    const link = this.modPage.page.locator(e.downloadPresentation).last();
    await link.waitFor({ state: 'visible', timeout: UPLOAD_PDF_WAIT_TIME });
    const [download] = await Promise.all([this.modPage.page.waitForEvent('download'), link.click()]);
    const pdfPath = testInfo.outputPath(fileName);
    await download.saveAs(pdfPath);
    return pdfPath;
  }

  private static lettersOnly(word: string): string {
    return word.replace(/[^\p{L}]/gu, '');
  }

  private static pdfWordsOnPage(pdfPath: string, pageNo: number) {
    const page = String(pageNo);
    const xml = execFileSync('pdftotext', ['-bbox', '-f', page, '-l', page, pdfPath, '-'], {
      encoding: 'utf8',
    });
    const words: Array<Box & { t: string }> = [];
    for (const line of xml.split('\n')) {
      const m = line.match(/<word xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="([\d.]+)">(.*?)<\/word>/);
      if (m) words.push({ x1: +m[1], y1: +m[2], x2: +m[3], y2: +m[4], t: m[5] });
    }
    return words;
  }

  // words whose top edges lie within a few points of each other form one text row
  private static groupIntoRows(words: Array<Box & { t: string }>) {
    const sorted = [...words].sort((a, b) => a.y1 - b.y1 || a.x1 - b.x1);
    const rows: Array<Array<Box & { t: string }>> = [];
    for (const w of sorted) {
      const row = rows[rows.length - 1];
      if (row && Math.abs(row[0].y1 - w.y1) <= 4) row.push(w);
      else rows.push([w]);
    }
    return rows;
  }

  private async drawTextAnnotation(screenX: number, screenY: number, text: string) {
    await this.modPage.waitAndClick(e.wbTextShape);
    await this.modPage.page.mouse.click(screenX, screenY);
    await this.typeIntoFocusedEditor(text);
  }

  private async typeIntoFocusedEditor(text: string) {
    // typing before the shape editor takes focus sends keystrokes to canvas hotkeys
    await this.modPage.page.waitForFunction(
      () => {
        const a = document.activeElement as HTMLElement | null;
        return !!a && (a.isContentEditable || a.tagName === 'TEXTAREA') && !!a.closest('.excalidraw');
      },
      { timeout: ELEMENT_WAIT_LONGER_TIME },
    );
    const lines = text.split('\n');
    for (let i = 0; i < lines.length; i += 1) {
      await this.modPage.page.keyboard.type(lines[i], { delay: 5 });
      if (i < lines.length - 1) await this.modPage.page.keyboard.press('Enter');
    }
    await this.modPage.page.keyboard.press('Escape');
    await this.modPage.page.waitForTimeout(300);
  }

  // The element mirror of the whiteboard stores the element width in page units on its inline
  // style, while getBoundingClientRect is in screen px - the ratio is the current zoom.
  private async getShapeInfo(needle: string) {
    const selector = '[data-test="wbElement"]';
    return this.modPage.page.evaluate(
      ([n, sel]) => {
        const el = Array.from(document.querySelectorAll(sel)).find((s) => (s.textContent || '').includes(n)) as
          | HTMLElement
          | undefined;
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return {
          pageW: parseFloat(el.style.width),
          rect: { x1: r.x, y1: r.y, x2: r.x + r.width, y2: r.y + r.height },
          screenW: r.width,
        };
      },
      [needle, selector] as const,
    );
  }

  private async getShapeScreenRect(needle: string): Promise<Box> {
    const info = await this.getShapeInfo(needle);
    if (!info) throw new Error(`shape containing "${needle}" not found`);
    return info.rect;
  }

  private async getWhiteboardZoom(needle: string): Promise<number> {
    const info = await this.getShapeInfo(needle);
    if (!info || !info.pageW) throw new Error('cannot determine zoom');
    return info.screenW / info.pageW;
  }

  private static pdfWords(pdfPath: string) {
    const xml = execFileSync('pdftotext', ['-bbox', pdfPath, '-'], { encoding: 'utf8' });
    const words: Array<Box & { t: string }> = [];
    for (const line of xml.split('\n')) {
      const m = line.match(/<word xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="([\d.]+)">(.*?)<\/word>/);
      if (m) words.push({ x1: +m[1], y1: +m[2], x2: +m[3], y2: +m[4], t: m[5] });
    }
    return words;
  }

  private static unionBox(words: Array<Box & { t: string }>, tokens: string[]): Box | null {
    const hits = words.filter((w) => tokens.some((t) => w.t.includes(t)));
    if (!hits.length) return null;
    return {
      x1: Math.min(...hits.map((w) => w.x1)),
      y1: Math.min(...hits.map((w) => w.y1)),
      x2: Math.max(...hits.map((w) => w.x2)),
      y2: Math.max(...hits.map((w) => w.y2)),
    };
  }

  private static boxesIntersect(a: Box, b: Box): boolean {
    const w = Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1);
    const h = Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1);
    return w > 1 && h > 1;
  }
}
