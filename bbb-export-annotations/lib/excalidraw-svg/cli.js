#!/usr/bin/env node
// bbb-excalidraw-svg as a process, for renderers outside Node (the video
// format of the recordings, bbb-presentation-video). It reads one JSON request
// per line on stdin, {"elements": [...]}, and answers each with one line on
// stdout, {"svg": "<svg nodes>"} or {"error": "..."}, in order. The SVG nodes
// are in scene coordinates, as renderElementsToSvg returns them. With
// --text-as-outlines, text is drawn as glyph outlines (librsvg cannot load the
// woff2 fonts).
import readline from 'readline';
import {renderElementsToSvg} from './index.js';

const options = {
  textAsOutlines: process.argv.includes('--text-as-outlines'),
};
const lines = readline.createInterface({input: process.stdin});
let queue = Promise.resolve();

lines.on('line', (line) => {
  queue = queue.then(async () => {
    let answer;
    try {
      const {elements} = JSON.parse(line);
      answer = {svg: await renderElementsToSvg(elements || [], options)};
    } catch (error) {
      answer = {error: String(error && error.message || error)};
    }
    process.stdout.write(`${JSON.stringify(answer)}\n`);
  });
});
