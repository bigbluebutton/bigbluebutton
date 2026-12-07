import assert from 'node:assert/strict';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {createSVGWindow} from 'svgdom';
import {registerWindow} from '@svgdotjs/svg.js';
import {ImageShape} from '../shapes/Image.js';

const window = createSVGWindow();
registerWindow(window, window.document);

const shape = (source) => ({
  id: 'shape:image',
  type: 'image',
  x: 0,
  y: 0,
  rotation: 0,
  opacity: 1,
  props: {w: 320, h: 200},
  meta: {bbbImageSrc: source},
});

test('embeds a collected image and keeps its dimensions', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'bbb-image-shape-'));
  const filename = '0f8fad5b-d9cb-469f-a165-70867728950e.png';
  try {
    await writeFile(path.join(directory, filename), 'png');
    const image = new ImageShape(shape(`/bigbluebutton/fileUpload/m/${filename}`), directory);
    assert.equal(image.dataUrl(), 'data:image/png;base64,cG5n');
    assert.match((await image.draw()).svg(), /width="320" height="200"/);
  } finally {
    await rm(directory, {recursive: true, force: true});
  }
});

test('returns an empty group for a missing or unsupported image', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'bbb-image-shape-'));
  try {
    for (const source of [
      '/bigbluebutton/fileUpload/m/0f8fad5b-d9cb-469f-a165-70867728950e.png',
      '/bigbluebutton/fileUpload/m/0f8fad5b-d9cb-469f-a165-70867728950e.svg',
    ]) {
      const image = new ImageShape(shape(source), directory);
      assert.equal(image.dataUrl(), null);
      assert.doesNotMatch((await image.draw()).svg(), /<image/);
    }
  } finally {
    await rm(directory, {recursive: true, force: true});
  }
});
