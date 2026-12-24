// A frame is only complete when all of its shapes are drawn: those with text take longer, because
// they are measured first.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { registerWindow } from '@svgdotjs/svg.js';
import { createSVGWindow } from 'svgdom';

// Importing the worker starts an export, so its overlayAnnotation is replaced by one that takes
// as long as the shape says.
const worker = `
  export async function overlayAnnotation(svg, { id, delay }) {
    await new Promise((resolve) => setTimeout(resolve, delay));
    svg.group().id(id);
  }`;
registerHooks({
  resolve: (specifier, context, next) => (specifier.endsWith('/workers/process.js')
    ? { url: 'test:worker', shortCircuit: true }
    : next(specifier, context)),
  load: (url, context, next) => (url === 'test:worker'
    ? { format: 'module', source: worker, shortCircuit: true }
    : next(url, context)),
});

const window = createSVGWindow();
registerWindow(window, window.document);
const { Frame } = await import('../shapes/Frame.js');

const frame = (children) => new Frame({
  id: 'shape:frame', x: 0, y: 0, rotation: 0, opacity: 1, props: { w: 100, h: 50, name: 'Frame' }, children,
});

test('draw() waits for every shape in the frame and keeps their order', async () => {
  const children = [{ id: 'slow', delay: 30 }, { id: 'fast', delay: 0 }, { id: 'slower', delay: 60 }];
  const clipped = (await frame(children).draw()).children().at(-1);
  assert.deepEqual([...clipped.children()].map((child) => child.id()), ['slow', 'fast', 'slower']);
});

test('draw() draws a frame without shapes', async () => {
  const clipped = (await frame(undefined).draw()).children().at(-1);
  assert.equal(clipped.children().length, 0);
});
