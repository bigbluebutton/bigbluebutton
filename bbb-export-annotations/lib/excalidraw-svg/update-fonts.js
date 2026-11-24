// Copies the Excalidraw fonts the renderer uses from an installed
// @excalidraw/excalidraw package (the one bigbluebutton-html5 ships):
//
//   node lib/excalidraw-svg/update-fonts.js \
//     ../bigbluebutton-html5/node_modules/@excalidraw/excalidraw
//
// Excalidraw splits each family into files per Unicode range. The file that
// covers Latin goes to fonts/<Family>/ and is installed for CairoSVG, which
// draws text with it; the others go to fonts/<Family>/extra/, and the
// renderer draws their glyphs as outlines.
import fs from 'fs';
import path from 'path';
import {fileURLToPath} from 'url';
import {FAMILY_DIRS} from './fonts.js';
import {loadFontFile} from './fonts.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const source = path.join(process.argv[2] || '', 'dist', 'prod', 'fonts');
if (!fs.existsSync(source)) {
  console.error(`No Excalidraw fonts at ${source}`);
  process.exit(1);
}

/**
 * Counts the code points of U+0020 to U+00FF a font file covers.
 * @param {string} file - Path to a woff2 file.
 * @return {Promise<number>} The number of covered code points.
 */
async function latinCoverage(file) {
  const font = await loadFontFile(file);
  let count = 0;
  for (let c = 0x20; c <= 0xff; c += 1) {
    if (font.unicodes.has(c)) count += 1;
  }
  return count;
}

const target = path.join(here, 'fonts');
for (const dir of new Set(Object.values(FAMILY_DIRS))) {
  const files = fs.readdirSync(path.join(source, dir))
      .filter((f) => f.endsWith('.woff2'))
      .map((f) => path.join(source, dir, f));
  const coverage = await Promise.all(files.map(latinCoverage));
  const primary = files[coverage.indexOf(Math.max(...coverage))];
  fs.rmSync(path.join(target, dir), {recursive: true, force: true});
  fs.mkdirSync(path.join(target, dir, 'extra'), {recursive: true});
  for (const file of files) {
    const into = file === primary ?
      path.join(target, dir) : path.join(target, dir, 'extra');
    fs.copyFileSync(file, path.join(into, path.basename(file)));
  }
  console.log(`${dir}: ${path.basename(primary)}, ` +
    `${files.length - 1} extra`);
}
