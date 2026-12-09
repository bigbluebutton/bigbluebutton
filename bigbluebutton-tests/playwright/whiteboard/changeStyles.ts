import { expect } from '@playwright/test';

import { elements as e } from '../core/elements';
import { DrawShape } from './drawShape';
import { snapshotComparison } from './util';

const referenceDrawnShape = () => `${e.wbDrawnShape} svg path`;

// The style the whiteboard applies for the buttons the tests click: "fill" is the light red
// background swatch; the largest stroke is 4px ("extra bold").
const filledColor = 'rgb(255, 201, 201)';
const largeStroke = '4px';

export class ChangeStyles extends DrawShape {
  async changingColor() {
    await this.drawShape(e.wbEllipseShape, 'ellipse');
    await this.modPage.page.keyboard.press('v');
    // change the color of the shape
    await this.modPage.waitAndClick(e.whiteboardStyles);
    await this.modPage.waitAndClick(e.wbColorRed);
    await this.modPage.press('Escape');
    // check for the new shape color
    await expect(
      await this.modPage.page.$eval(referenceDrawnShape(), (element) => getComputedStyle(element).stroke),
      'should the color of the shape be red',
    ).toBe('rgb(224, 49, 49)');
    await expect(
      this.userPage.page.locator(referenceDrawnShape()).first(),
      'should the color of the shape be red for the viewer',
    ).toHaveCSS('stroke', 'rgb(224, 49, 49)');
    await snapshotComparison(this.modPage, this.userPage, 'change-color');
  }

  async fillDrawing() {
    await this.drawShape(e.wbEllipseShape, 'ellipse');
    await this.modPage.page.keyboard.press('v');
    // fill the shape
    await this.modPage.waitAndClick(e.whiteboardStyles);
    await this.modPage.waitAndClick(e.wbFillDrawing);
    await this.modPage.press('Escape');
    // check for the filled shaped
    await expect(
      await this.modPage.page.$eval(referenceDrawnShape(), (element) => getComputedStyle(element).fill),
      'should the inner color of the shape be light red',
    ).toBe(filledColor);
    await expect(
      this.userPage.page.locator(referenceDrawnShape()).first(),
      'should the inner color of the shape be light red for the viewer',
    ).toHaveCSS('fill', filledColor);
    await snapshotComparison(this.modPage, this.userPage, 'fill-drawing');
  }

  async dashDrawing() {
    await this.drawShape(e.wbEllipseShape, 'ellipse');
    await this.modPage.page.keyboard.press('v');
    // dash the shape
    await this.modPage.waitAndClick(e.whiteboardStyles);
    await this.modPage.waitAndClick(e.wbDashDotted);
    await this.modPage.press('Escape');
    // check for the dashed shape
    await expect(
      await this.modPage.page.$eval(referenceDrawnShape(), (element) => getComputedStyle(element).strokeDasharray),
      'should the shape be dashed',
    ).not.toBe('none');
    await expect(
      this.userPage.page.locator(referenceDrawnShape()).first(),
      'should the shape be dashed for the viewer',
    ).not.toHaveCSS('stroke-dasharray', 'none');
    await snapshotComparison(this.modPage, this.userPage, 'dash-drawing');
  }

  async sizeDrawing() {
    await this.drawShape(e.wbEllipseShape, 'ellipse');
    await this.modPage.page.keyboard.press('v');
    // change the size of the shape
    await this.modPage.waitAndClick(e.whiteboardStyles);
    await this.modPage.waitAndClick(e.wbSizeLarge);
    await this.modPage.press('Escape');
    // check for the larger shape
    await expect(
      await this.modPage.page.$eval(referenceDrawnShape(), (element) => getComputedStyle(element).strokeWidth),
      'should the shape be with a larger stroke',
    ).toBe(largeStroke);
    await expect(
      this.userPage.page.locator(referenceDrawnShape()).first(),
      'should the shape be with a larger stroke for the viewer',
    ).toHaveCSS('stroke-width', largeStroke);
    await snapshotComparison(this.modPage, this.userPage, 'size-drawing');
  }
}
