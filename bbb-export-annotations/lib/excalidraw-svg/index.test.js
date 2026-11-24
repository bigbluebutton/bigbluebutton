import {test} from 'node:test';
import assert from 'node:assert/strict';
import {renderElementsToSvg} from './index.js';

const base = {
  angle: 0, opacity: 100, strokeColor: '#1e1e1e',
  backgroundColor: 'transparent', fillStyle: 'solid', strokeWidth: 2,
  strokeStyle: 'solid', roughness: 1, seed: 1234, isDeleted: false,
  roundness: null, boundElements: null, x: 10, y: 20, width: 100,
  height: 60,
};
const rect = (extra = {}) => ({...base, id: 'r', type: 'rectangle',
  index: 'a1', ...extra});
const text = (value, extra = {}) => ({...base, id: 't', type: 'text',
  index: 'a2', text: value, fontSize: 20, fontFamily: 5, lineHeight: 1.25,
  textAlign: 'left', verticalAlign: 'top', ...extra});

test('the seed decides the strokes, as on the board', async () => {
  const once = await renderElementsToSvg([rect()]);
  assert.equal(await renderElementsToSvg([rect()]), once);
  assert.notEqual(await renderElementsToSvg([rect({seed: 99})]), once);
  assert.match(once, /translate\(10 20\)/);
});

test('deleted, image and client-local elements are not drawn', async () => {
  const svg = await renderElementsToSvg([
    rect({isDeleted: true}),
    rect({id: 'i', type: 'image'}),
    rect({id: 's', customData: {bbbLocal: true}}),
  ]);
  assert.equal(svg, '');
});

test('elements are drawn in index order', async () => {
  const svg = await renderElementsToSvg([
    rect({id: 'top', index: 'a5', strokeColor: '#ff0000'}),
    rect({id: 'bottom', index: 'a1', strokeColor: '#00ff00'}),
  ]);
  assert.ok(svg.indexOf('#00ff00') < svg.indexOf('#ff0000'));
});

test('text of the installed font stays text, one line per stored line',
    async () => {
      const svg = await renderElementsToSvg([text('Hello\nWorld')]);
      const lines = svg.match(/<text [^>]*font-family="Excalifont"/g);
      assert.equal(lines.length, 2);
      assert.match(svg, />Hello</);
      assert.match(svg, />World</);
      // 20 px Excalifont, line height 1.25: the second baseline is 25 px
      // below the first
      const ys = [...svg.matchAll(/<text [^>]* y="([\d.]+)"/g)]
          .map((m) => Number(m[1]));
      assert.ok(Math.abs(ys[1] - ys[0] - 25) < 0.01);
    });

test('characters of the other font files are outlines, others fall back',
    async () => {
      const svg = await renderElementsToSvg([text('aŁ漢')]);
      assert.match(svg, /font-family="Excalifont"[^>]*>a</);
      // 20 px of a 1000 units per em font, y up
      assert.match(svg, /<path transform="[^"]* scale\(0\.02 -0\.02\)"/);
      assert.match(svg, /font-family="sans-serif"[^>]*>漢</);
    });

test('text can be drawn as outlines only', async () => {
  const svg = await renderElementsToSvg([text('Hello')],
      {textAsOutlines: true});
  assert.doesNotMatch(svg, /<text /);
  assert.equal(svg.match(/<path transform/g).length, 5);
});

test('a container is followed by its text', async () => {
  const svg = await renderElementsToSvg([
    text('Label', {index: 'a0', containerId: 'r'}),
    rect({boundElements: [{type: 'text', id: 't'}]}),
  ]);
  assert.ok(svg.indexOf('<g stroke-linecap') < svg.indexOf('>Label<'));
});

test('elements of a frame are clipped to it', async () => {
  const svg = await renderElementsToSvg([
    {...base, id: 'f', type: 'frame', index: 'a0', name: 'Group'},
    rect({frameId: 'f'}),
  ]);
  assert.match(svg, /<clipPath id="excalidraw-frame-f">/);
  assert.match(svg, /clip-path="url\(#excalidraw-frame-f\)"/);
  assert.match(svg, />Group</);
});
