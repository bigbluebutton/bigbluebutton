// The page number stripes fixture: what its pages look like and how a test reads them back. Shared by the generator
// (core/scripts/pageNumberStripesPdf.js), which draws the pages, and by expectSlideShows (presentation/util.ts), which
// reads them, so the encoding lives in one place. Plain CommonJS, so the generator runs with plain node.
//
// Every page is covered by nine horizontal stripes of equal height, top to bottom S d1 S d2 S d3 S d4 S. S is the
// separator colour and d1..d4 are the page number in base 4, most significant digit first, each drawn in its digit
// colour. Every even position is S and every odd one a digit, and S is not a digit colour, so no two neighbouring
// stripes share a colour whatever the digits are: a read of the page gives nine runs, with S at both ends.

const PAGE_NUMBER_STRIPES_PDF = 'page-number-stripes-100.pdf';
const PAGE_COUNT = 100;
const PAGE_WIDTH = 612; // US letter, in points; the converted slide image has the same size in pixels
const PAGE_HEIGHT = 792;
const DIGITS = 4;

// Separator first, then the colour of digit 0 to 3. Pure primaries, as far apart as five colours without white can be:
// the closest pair is 255 apart in RGB. On a 4.0 server built from source, the slide conversion kept them unchanged
// (the slide SVG carried the values written in the PDF, and a canvas read 0 or 255 per channel).
const STRIPE_COLORS = [
  { name: 'black', rgb: [0, 0, 0] },
  { name: 'red', rgb: [255, 0, 0] },
  { name: 'green', rgb: [0, 255, 0] },
  { name: 'blue', rgb: [0, 0, 255] },
  { name: 'magenta', rgb: [255, 0, 255] },
];
const SEPARATOR = STRIPE_COLORS[0];
const DIGIT_COLORS = STRIPE_COLORS.slice(1);

// A colour read further than this from every stripe colour is unknown. Under half the distance between the closest
// two stripe colours, so a colour never matches two of them; the generator checks that.
const STRIPE_MAX_COLOR_DISTANCE = 64;
// The thinnest stripe, in pixels of the slide image, that a read accepts, and the height from which a run it drops is
// no longer taken for the blended pixels on a stripe edge: one such pixel per edge was measured where an edge falls
// between pixels, none at the natural size, where a stripe is 88px tall.
const STRIPE_MIN_HEIGHT_PX = 8;

// The stripe colours of a page, top to bottom
function pageStripes(pageNumber) {
  if (!Number.isInteger(pageNumber) || pageNumber < 1 || pageNumber >= DIGIT_COLORS.length ** DIGITS) {
    throw new Error(`page ${pageNumber} cannot be encoded in ${DIGITS} base ${DIGIT_COLORS.length} digits`);
  }
  const stripes = [SEPARATOR];
  for (let position = DIGITS - 1; position >= 0; position -= 1) {
    const digit = Math.floor(pageNumber / DIGIT_COLORS.length ** position) % DIGIT_COLORS.length;
    stripes.push(DIGIT_COLORS[digit], SEPARATOR);
  }
  return stripes;
}

module.exports = {
  PAGE_NUMBER_STRIPES_PDF,
  PAGE_COUNT,
  PAGE_WIDTH,
  PAGE_HEIGHT,
  STRIPE_COLORS,
  STRIPE_MAX_COLOR_DISTANCE,
  STRIPE_MIN_HEIGHT_PX,
  pageStripes,
};
