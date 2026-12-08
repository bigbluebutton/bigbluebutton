import { expect } from '@playwright/test';

import { ELEMENT_WAIT_LONGER_TIME } from '../core/constants';
import { elements as e } from '../core/elements';
import { getCurrentSlideSvgPath, SVG_PAGE_PATH } from '../presentation/util';
import { MultiUsers } from '../user/multiusers';

const moreMenuItems = 'button[data-testid^="tools.more."]';
const colorButtons = '.tlui-popover__content .tlui-buttons__grid button[data-testid^="style.color."]';

// Regression tests for issue 26773 (arrow keys inside the whiteboard menus).
//
// The whiteboard keydown handlers listen in the capture phase on the element that wraps
// tldraw, and the tldraw menus are portaled inside it. Before the fix, every arrow key
// nudged the selected shapes (and changed the slide for the presenter) instead of moving
// the focus between the items of the open menu or style picker.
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
    const shapeTransform = await shape.evaluate((el) => el.style.transform);

    // "More" menu: ArrowDown moves the focus to the next shape and does not nudge the selection
    await this.modPage.waitAndClick(e.wbShapesButton);
    const menuItems = this.modPage.page.locator(moreMenuItems);
    await menuItems.first().focus();
    const secondItemId = await menuItems.nth(1).getAttribute('data-testid');
    await this.modPage.press('ArrowDown');
    await expect
      .poll(() => this.modPage.page.evaluate(() => document.activeElement?.getAttribute('data-testid')), {
        message: 'should move the focus to the next item of the "More" menu',
      })
      .toBe(secondItemId);
    expect(
      await shape.evaluate((el) => el.style.transform),
      'should keep the selected shape in place while the focus is in the "More" menu',
    ).toBe(shapeTransform);

    // close the menu and clear the selection
    await this.modPage.press('Escape');
    await this.modPage.page.locator(e.whiteboard).click({ position: { x: 10, y: 10 } });
    await this.modPage.press('Escape');

    // style picker: ArrowRight moves the focus to the next color and keeps the slide
    await this.modPage.waitAndClick(e.whiteboardStyles);
    const colors = this.modPage.page.locator(colorButtons);
    await colors.first().focus();
    const secondColorId = await colors.nth(1).getAttribute('data-testid');
    await this.modPage.press('ArrowRight');
    await expect
      .poll(() => this.modPage.page.evaluate(() => document.activeElement?.getAttribute('data-testid')), {
        message: 'should move the focus to the next color of the style picker',
      })
      .toBe(secondColorId);
    // a slide change is asynchronous: give it the time it would take before checking
    await this.modPage.page.waitForTimeout(1000);
    expect(await getCurrentSlideSvgPath(this.modPage), 'should stay on the first slide').toBe(firstSlide);
  }
}
