// Text elements. Excalidraw stores the text already wrapped the way the
// browser laid it out, so each stored line is one line here. Glyphs are placed
// where HarfBuzz puts them (kerning and contextual forms, as in the browser).
// Characters of the font file installed on the server are written as SVG
// text, which stays text in the PDF; characters of the family's other Unicode
// ranges are drawn as glyph outlines; anything else falls back to the
// server's sans-serif font, one em wide.
import {familyFonts, glyphPath, shapeRun, verticalOffset} from './fonts.js';

/**
 * Escapes text for SVG markup.
 * @param {string} value - The text.
 * @return {string} The escaped text.
 */
export function escapeXml(value) {
  return String(value).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\'': '&#39;',
  })[c]);
}

const round = (value) => Math.round(value * 100) / 100;

/**
 * Splits a line into runs of characters drawn with the same font.
 * @param {Array<string>} chars - The line's characters (code points).
 * @param {Array<Object>} fonts - The family's font files.
 * @return {Array<{font: number, chars: Array<string>}>} The runs; font is
 * an index into `fonts`, or -1 when no file has the character.
 */
function splitRuns(chars, fonts) {
  const runs = [];
  for (const char of chars) {
    const code = char.codePointAt(0);
    const font = fonts.findIndex((f) => f.unicodes.has(code));
    const last = runs[runs.length - 1];
    if (last && last.font === font) last.chars.push(char);
    else runs.push({font, chars: [char]});
  }
  return runs;
}

/**
 * Lays one line out from x = 0.
 * @param {string} line - The line.
 * @param {Array<Object>} fonts - The family's font files.
 * @param {number} fontSize - The font size in px.
 * @return {{width: number, runs: Array<Object>}} The line width and its
 * runs, each with the x of every character and, for outline runs, the
 * glyphs to draw.
 */
function layoutLine(line, fonts, fontSize) {
  let x = 0;
  const runs = splitRuns(Array.from(line), fonts).map((run) => {
    const xs = [];
    const glyphs = [];
    if (run.font < 0) {
      run.chars.forEach(() => {
        xs.push(x);
        x += fontSize;
      });
      return {...run, xs, glyphs};
    }
    // UTF-16 offset of each character, to find it from a glyph's cluster.
    const index = new Map();
    let offset = 0;
    run.chars.forEach((char, i) => {
      index.set(offset, i);
      offset += char.length;
    });
    const start = x;
    for (const glyph of shapeRun(fonts[run.font], run.chars.join(''),
        fontSize)) {
      const i = index.get(glyph.cluster);
      if (i !== undefined && xs[i] === undefined) xs[i] = x;
      glyphs.push({id: glyph.id, x: x + glyph.dx, y: -glyph.dy});
      x += glyph.advance;
    }
    // Characters inside a ligature share its width.
    for (let i = 0; i < run.chars.length; i += 1) {
      if (xs[i] !== undefined) continue;
      let next = i;
      while (next < run.chars.length && xs[next] === undefined) next += 1;
      const from = i === 0 ? start : xs[i - 1];
      const to = next < run.chars.length ? xs[next] : x;
      for (let j = i; j < next; j += 1) {
        xs[j] = from + ((to - from) * (j - i + 1)) / (next - i + 1);
      }
    }
    return {...run, xs, glyphs};
  });
  return {width: x, runs};
}

/**
 * SVG of a text element, in its own coordinates (top left at 0, 0).
 * @param {Object} element - The text element.
 * @param {boolean} asOutlines - Draw every glyph of the bundled fonts as an
 * outline, for SVG renderers that cannot load them (librsvg reads no woff2).
 * @return {Promise<string>} The SVG nodes.
 */
export async function renderText(element, asOutlines = false) {
  const fonts = await familyFonts(element.fontFamily);
  const installed = asOutlines ? 0 : fonts.filter((f) => f.installed).length;
  const {fontSize} = element;
  const lineHeightPx = fontSize * element.lineHeight;
  const baseline = verticalOffset(element.fontFamily, fontSize, lineHeightPx);
  const fill = escapeXml(element.strokeColor);
  const lines = String(element.text).replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  lines.forEach((line, i) => {
    if (!line) return;
    const y = round(i * lineHeightPx + baseline);
    const {width, runs} = layoutLine(line, fonts, fontSize);
    const shift = element.textAlign === 'center' ? (element.width - width) / 2 :
      element.textAlign === 'right' ? element.width - width : 0;
    for (const run of runs) {
      const xs = run.xs.map((x) => round(x + shift)).join(' ');
      const text = escapeXml(run.chars.join(''));
      if (run.font >= 0 && run.font < installed) {
        const name = escapeXml(fonts[run.font].name);
        out.push(`<text x="${xs}" y="${y}" font-family="${name}" ` +
          `font-size="${fontSize}px" fill="${fill}" xml:space="preserve">` +
          `${text}</text>`);
      } else if (run.font >= 0) {
        const font = fonts[run.font];
        const scale = fontSize / font.upem;
        for (const glyph of run.glyphs) {
          const d = glyphPath(font, glyph.id);
          if (!d) continue;
          out.push(`<path transform="translate(${round(glyph.x + shift)} ` +
            `${round(y + glyph.y)}) scale(${scale} ${-scale})" ` +
            `d="${d}" fill="${fill}"/>`);
        }
      } else {
        out.push(`<text x="${xs}" y="${y}" font-family="sans-serif" ` +
          `font-size="${fontSize}px" fill="${fill}" xml:space="preserve">` +
          `${text}</text>`);
      }
    }
  });
  return out.join('');
}
