// Generates core/media/page-number-stripes-100.pdf, the page number stripes fixture described in
// core/pageNumberStripes.js: one uncompressed content stream of filled rectangles per page.
//   node core/scripts/pageNumberStripesPdf.js          rewrite the fixture
//   node core/scripts/pageNumberStripesPdf.js --check  compare the sha256 of a fresh build with the committed fixture
//                                                      (npm run fixtures:check)
// The output is a pure function of core/pageNumberStripes.js and this file: no dates, no document ID, no compression,
// fixed number formatting. Before writing anything it checks the properties the reading side relies on.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const {
  PAGE_NUMBER_STRIPES_PDF,
  PAGE_COUNT,
  PAGE_WIDTH,
  PAGE_HEIGHT,
  STRIPE_COLORS,
  STRIPE_MAX_COLOR_DISTANCE,
  STRIPE_MIN_HEIGHT_PX,
  pageStripes,
} = require('../pageNumberStripes');

const FIXTURE = path.join(__dirname, '../media', PAGE_NUMBER_STRIPES_PDF);
const WHITE = [255, 255, 255];

const distance = (a, b) => Math.hypot(...a.map((channel, c) => channel - b[c]));

function checkInvariants(pages) {
  const fail = (message) => {
    throw new Error(`page number stripes: ${message}`);
  };
  STRIPE_COLORS.forEach((a, i) => {
    STRIPE_COLORS.slice(i + 1).forEach((b) => {
      if (distance(a.rgb, b.rgb) <= 2 * STRIPE_MAX_COLOR_DISTANCE) {
        fail(`${a.name} and ${b.name} are within twice the read tolerance of ${STRIPE_MAX_COLOR_DISTANCE}`);
      }
    });
    // A blank or missing slide is drawn over white, which must not read as a stripe
    if (distance(a.rgb, WHITE) <= 2 * STRIPE_MAX_COLOR_DISTANCE) fail(`${a.name} is too close to white`);
  });
  const separator = STRIPE_COLORS[0].name;
  const sequences = new Set();
  pages.forEach((stripes, i) => {
    const names = stripes.map(({ name }) => name);
    if (names.length !== pages[0].length)
      fail(`page ${i + 1} has ${names.length} stripes, page 1 has ${pages[0].length}`);
    if (names[0] !== separator || names[names.length - 1] !== separator)
      fail(`page ${i + 1} does not start and end with ${separator}`);
    if (names.some((name, j) => j > 0 && name === names[j - 1]))
      fail(`page ${i + 1} has two neighbouring stripes of one colour`);
    sequences.add(names.join(' '));
  });
  if (sequences.size !== pages.length) fail('two pages share a stripe sequence');
  if (PAGE_HEIGHT % pages[0].length !== 0)
    fail(`${pages[0].length} stripes do not divide the page height of ${PAGE_HEIGHT}`);
  if (PAGE_HEIGHT / pages[0].length < STRIPE_MIN_HEIGHT_PX) fail(`stripes are thinner than ${STRIPE_MIN_HEIGHT_PX}px`);
}

function pageContent(stripes) {
  const height = PAGE_HEIGHT / stripes.length;
  // PDF y grows upwards, so the first stripe sits at the top of the page
  return stripes
    .map(({ rgb }, i) => {
      const color = rgb.map((channel) => channel / 255).join(' ');
      return `${color} rg 0 ${PAGE_HEIGHT - (i + 1) * height} ${PAGE_WIDTH} ${height} re f\n`;
    })
    .join('');
}

function buildPageNumberStripesPdf() {
  const pages = Array.from({ length: PAGE_COUNT }, (_, i) => pageStripes(i + 1));
  checkInvariants(pages);
  const kids = pages.map((_, i) => `${3 + 2 * i} 0 R`).join(' ');
  const objects = ['<</Type/Catalog/Pages 2 0 R>>', `<</Type/Pages/Kids[${kids}]/Count ${PAGE_COUNT}>>`];
  pages.forEach((stripes, i) => {
    const content = pageContent(stripes);
    objects.push(
      `<</Type/Page/Parent 2 0 R/MediaBox[0 0 ${PAGE_WIDTH} ${PAGE_HEIGHT}]/Resources<<>>/Contents ${4 + 2 * i} 0 R>>`,
    );
    objects.push(`<</Length ${Buffer.byteLength(content, 'latin1')}>>stream\n${content}\nendstream\n`);
  });
  // The document is written as latin1, so its byte offsets are latin1 lengths
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((body, i) => {
    const offset = Buffer.byteLength(pdf, 'latin1');
    pdf += `${i + 1} 0 obj${body}endobj\n`;
    return offset;
  });
  const xrefOffset = Buffer.byteLength(pdf, 'latin1');
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  pdf += offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('');
  pdf += `trailer<</Size ${objects.length + 1}/Root 1 0 R>>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(pdf, 'latin1');
}

const sha256 = (buffer) => crypto.createHash('sha256').update(buffer).digest('hex');

const pdf = buildPageNumberStripesPdf();
const relative = path.relative(process.cwd(), FIXTURE);
if (process.argv[2] === '--check') {
  const committed = fs.existsSync(FIXTURE) ? sha256(fs.readFileSync(FIXTURE)) : 'missing';
  if (committed !== sha256(pdf)) {
    console.error(
      `FAIL: ${relative} (${committed}) differs from the generated file (${sha256(pdf)}); run ${__filename}`,
    );
    process.exit(1);
  }
  console.log(`ok ${relative} ${committed}`);
} else if (process.argv.length > 2) {
  console.error(`usage: node ${path.relative(process.cwd(), __filename)} [--check]`);
  process.exit(2);
} else {
  fs.writeFileSync(FIXTURE, pdf);
  console.log(`wrote ${relative} ${sha256(pdf)}`);
}
