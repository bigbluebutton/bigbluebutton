// The Excalidraw fonts, from @excalidraw/excalidraw 0.18 (fonts/FontMetadata.ts
// and constants.ts there). A text element names its family by number.
import fs from 'fs';
import path from 'path';
import {fileURLToPath} from 'url';
import * as harfbuzz from 'harfbuzzjs';
import wawoff2 from 'wawoff2';

const FONTS_DIR = path.join(
    path.dirname(fileURLToPath(import.meta.url)), 'fonts');

/**
 * Per family number: the font directory and the metrics Excalidraw lays text
 * out with. Helvetica is a local font in Excalidraw; Liberation Sans has the
 * same widths.
 */
const FAMILIES = {
  1: {dir: 'Virgil',
    metrics: {unitsPerEm: 1000, ascender: 886, descender: -374}},
  2: {dir: 'Liberation',
    metrics: {unitsPerEm: 2048, ascender: 1577, descender: -471}},
  3: {dir: 'Cascadia',
    metrics: {unitsPerEm: 2048, ascender: 1900, descender: -480}},
  5: {dir: 'Excalifont',
    metrics: {unitsPerEm: 1000, ascender: 886, descender: -374}},
  6: {dir: 'Nunito',
    metrics: {unitsPerEm: 1000, ascender: 1011, descender: -353}},
  7: {dir: 'Lilita',
    metrics: {unitsPerEm: 1000, ascender: 923, descender: -220}},
  8: {dir: 'ComicShanns',
    metrics: {unitsPerEm: 1000, ascender: 750, descender: -250}},
  9: {dir: 'Liberation',
    metrics: {unitsPerEm: 2048, ascender: 1854, descender: -434}},
};

/** Excalifont, the default family of new text. */
export const DEFAULT_FAMILY = 5;

export const FAMILY_DIRS = Object.fromEntries(
    Object.entries(FAMILIES).map(([id, f]) => [id, f.dir]));

/**
 * Family data of a text element's `fontFamily`.
 * @param {number} id - The Excalidraw font family number.
 * @return {Object} The family, Excalifont for unknown numbers.
 */
export function family(id) {
  return FAMILIES[id] || FAMILIES[DEFAULT_FAMILY];
}

/**
 * Where the first line's baseline sits below the top of a text element, as
 * Excalidraw's getVerticalOffset computes it.
 * @param {number} id - The font family number.
 * @param {number} fontSize - The font size in px.
 * @param {number} lineHeightPx - The line height in px.
 * @return {number} The offset in px.
 */
export function verticalOffset(id, fontSize, lineHeightPx) {
  const {unitsPerEm, ascender, descender} = family(id).metrics;
  const em = fontSize / unitsPerEm;
  const lineGap = (lineHeightPx - em * ascender + em * descender) / 2;
  return em * ascender + lineGap;
}

let decoding = Promise.resolve();

/**
 * Loads a woff2 file into HarfBuzz. Files are decoded one at a time: the
 * decoded font lives in the decoder's memory until it is copied out, and a
 * second decoding would overwrite it.
 * @param {string} file - Path to the woff2 file.
 * @return {Promise<Object>} The HarfBuzz font, its units per em, the code
 * points it covers and its family name.
 */
export function loadFontFile(file) {
  const load = decoding.then(async () => {
    const sfnt = await wawoff2.decompress(fs.readFileSync(file));
    const face = new harfbuzz.Face(new harfbuzz.Blob(sfnt.buffer.slice(
        sfnt.byteOffset, sfnt.byteOffset + sfnt.byteLength)));
    return {
      font: new harfbuzz.Font(face),
      upem: face.upem,
      unicodes: new Set(face.collectUnicodes()),
      // The family name fontconfig, and so CairoSVG, finds the font by.
      name: face.getName(1, 'en'),
    };
  });
  decoding = load.catch(() => {});
  return load;
}

const loaded = new Map();

/**
 * The font files of a family: the one installed for CairoSVG first (marked
 * `installed`), then the files of the other Unicode ranges.
 * @param {number} id - The font family number.
 * @return {Promise<Array<Object>>} The loaded font files.
 */
export function familyFonts(id) {
  const {dir} = family(id);
  if (!loaded.has(dir)) {
    const list = (sub, installed) => {
      const at = path.join(FONTS_DIR, dir, sub);
      if (!fs.existsSync(at)) return [];
      return fs.readdirSync(at).filter((f) => f.endsWith('.woff2')).sort()
          .map((f) => loadFontFile(path.join(at, f))
              .then((font) => ({...font, installed})));
    };
    loaded.set(dir, Promise.all([...list('.', true), ...list('extra', false)]));
  }
  return loaded.get(dir);
}

const buffer = new harfbuzz.Buffer();

/**
 * Shapes a run of text with one font: kerning and the font's contextual
 * forms, as the browser applies them.
 * @param {Object} font - A loaded font file.
 * @param {string} text - The run.
 * @param {number} fontSize - The font size in px.
 * @return {Array<Object>} The glyphs: id, UTF-16 offset of the first
 * character (cluster), advance and offsets in px.
 */
export function shapeRun(font, text, fontSize) {
  buffer.reset();
  buffer.addText(text);
  buffer.setDirection('ltr');
  buffer.guessSegmentProperties();
  harfbuzz.shape(font.font, buffer);
  const scale = fontSize / font.upem;
  return buffer.getGlyphInfosAndPositions().map((g) => ({
    id: g.codepoint,
    cluster: g.cluster,
    advance: (g.xAdvance || 0) * scale,
    dx: (g.xOffset || 0) * scale,
    dy: (g.yOffset || 0) * scale,
  }));
}

/**
 * The outline of a glyph as SVG path data, in font units with y up.
 * @param {Object} font - A loaded font file.
 * @param {number} glyphId - The glyph.
 * @return {string} The path data.
 */
export function glyphPath(font, glyphId) {
  return font.font.glyphToPath(glyphId);
}
