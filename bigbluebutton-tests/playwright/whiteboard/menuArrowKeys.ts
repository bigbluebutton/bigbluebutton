import { expect } from '@playwright/test';

import { ELEMENT_WAIT_LONGER_TIME } from '../core/constants';
import { elements as e } from '../core/elements';
import { getCurrentSlideSvgPath, SVG_PAGE_PATH } from '../presentation/util';
import { MultiUsers } from '../user/multiusers';

// The buttons of the style panel: the Excalidraw properties panel the styles button opens.
const stylePanelButtons = `${e.whiteboard} .App-menu__left button`;

// Regression tests for issue 26773 (arrow keys inside the whiteboard menus).
//
// The whiteboard listens for the presenter's arrow keys in the capture phase on the element that
// wraps the board, and Excalidraw handles the keys of its own container, the style panel included.
// An arrow typed while a button of the toolbar or of the style panel has the focus belongs to them:
// it moves the focus between their buttons, and neither nudges the selected shapes nor, for the
// presenter, changes the slide.
export class MenuArrowKeys extends MultiUsers {
  async arrowKeysInsideMenus() {
    await this.modPage.waitForSelector(e.whiteboard, ELEMENT_WAIT_LONGER_TIME);
    const firstSlide = await getCurrentSlideSvgPath(this.modPage);
    expect(firstSlide, 'should display the first slide, at /svg/<pageId>').toMatch(SVG_PAGE_PATH);

    // draw a rectangle; it stays selected once drawn
    await this.modPage.waitAndClick(e.wbRectangleShape);
    const wbBox = await this.modPage.page.locator(e.whiteboard).boundingBox();
    if (!wbBox) throw new Error('whiteboard boundingBox is null');
    await this.modPage.page.mouse.move(wbBox.x + 0.3 * wbBox.width, wbBox.y + 0.3 * wbBox.height, { steps: 20 });
    await this.modPage.page.mouse.down();
    await this.modPage.page.mouse.move(wbBox.x + 0.6 * wbBox.width, wbBox.y + 0.6 * wbBox.height, { steps: 20 });
    await this.modPage.page.mouse.up();
    await this.modPage.hasElement(e.wbDrawnShape, 'should display the drawn rectangle');
    const shape = this.modPage.page.locator(e.wbDrawnShape).first();
    const position = () => shape.evaluate((el) => `${el.style.left},${el.style.top}`);
    const shapePosition = await position();

    // toolbar: an arrow moves the focus to the next tool and does not nudge the selection
    const tools = this.modPage.page.locator(`${e.wbToolbar} ${e.wbToolButton}`);
    await tools.first().focus();
    const secondTool = await tools.nth(1).getAttribute('data-test');
    await this.modPage.press('ArrowDown');
    await expect
      .poll(() => this.modPage.page.evaluate(() => document.activeElement?.getAttribute('data-test')), {
        message: 'should move the focus to the next tool of the toolbar',
      })
      .toBe(secondTool);
    await this.modPage.press('ArrowRight');

    // nor does a key typed in the style panel
    await this.modPage.waitAndClick(e.whiteboardStyles);
    const styleButton = this.modPage.page.locator(stylePanelButtons).first();
    await expect(styleButton, 'should open the style panel').toBeVisible();
    await styleButton.focus();
    await this.modPage.press('ArrowRight');
    await this.modPage.press('ArrowDown');
    // a nudge is synchronous on the board, but give the mirror a frame to follow it
    await this.modPage.page.waitForTimeout(500);
    expect(await position(), 'should keep the selected shape in place while the focus is in the menus').toBe(
      shapePosition,
    );

    // clear the selection: an arrow key typed on a toolbar button does not change the slide
    await this.modPage.press('Escape');
    await this.modPage.page.locator(e.whiteboard).click({ position: { x: 10, y: 10 } });
    await this.modPage.press('Escape');
    await this.modPage.page.locator(`${e.wbToolbar} ${e.wbToolButton}`).first().focus();
    await this.modPage.press('ArrowRight');
    // a slide change is asynchronous: give it the time it would take before checking
    await this.modPage.page.waitForTimeout(1000);
    expect(await getCurrentSlideSvgPath(this.modPage), 'should stay on the first slide').toBe(firstSlide);
  }
}
