# bbb-excalidraw-svg

Draws the elements of an Excalidraw whiteboard page as SVG, without a browser. The annotated PDF
export uses it: the collector fetches each page's elements from bbb-whiteboard-server
(`GET /loopback/meetings/<meetingId>/pages/<pageId>/elements`), and `workers/process.js` puts the
SVG over the slide.

```js
import {renderElementsToSvg} from './lib/excalidraw-svg/index.js';

const svg = await renderElementsToSvg(elements); // SVG nodes, in scene coordinates
```

The video format of the recordings (bbb-presentation-video, Python) uses the same renderer as a
process: `cli.js` reads one `{"elements": [...]}` request per line on stdin and answers each with
one `{"svg": "..."}` (or `{"error": "..."}`) line on stdout. With `--text-as-outlines` the text
comes as glyph outlines, for SVG renderers that cannot load woff2 fonts (librsvg).

## How it matches the board

It is a port of the SVG export of `@excalidraw/excalidraw` 0.18.1, the version bigbluebutton-html5
ships (`renderer/staticSvgScene.ts`, `scene/Shape.ts`, `element/bounds.ts`, `scene/export.ts`; MIT
licence):

- Shapes, lines and arrows are drawn with `roughjs` 4.6.4, the version Excalidraw uses, from each
  element's `seed`, so the strokes are the ones the board drew. Freedraw strokes are outlined with
  `perfect-freehand` and Excalidraw's options.
- Text is stored already wrapped by the client, so every stored line is one line in the PDF. Glyph
  positions come from HarfBuzz (kerning and contextual forms, as in the browser).
- Frames clip their elements and get their name above them, as in Excalidraw's export.
- Images are not drawn: the board accepts none, and the slide under the drawings is drawn by the
  export itself.

Known differences: the label of a curved arrow with more than two points sits at the middle of its
middle segment (Excalidraw follows the curve), right-to-left text is laid out left to right, and
characters no bundled font covers (CJK, emoji) use the server's sans-serif font.

## Fonts

`fonts/` holds the Excalidraw fonts the board offers, copied from `@excalidraw/excalidraw` by
`update-fonts.js` (run it again after an Excalidraw upgrade):

```
node lib/excalidraw-svg/update-fonts.js ../bigbluebutton-html5/node_modules/@excalidraw/excalidraw
```

Excalidraw splits each family into files per Unicode range. The file covering Latin
(`fonts/<Family>/*.woff2`) is installed in `/usr/local/share/fonts/excalidraw/` by the package (and
by `deploy.sh`), and CairoSVG writes the text with it, so the text stays text in the PDF. The files
of the other ranges (`fonts/<Family>/extra/`) are not installed; their glyphs are drawn as outlines.

Licences, also inside each font file: Excalifont, Virgil, Nunito, Lilita One, Cascadia Code and
Liberation Sans are under the SIL Open Font License 1.1; Comic Shanns is under the MIT licence.
