// Selects a duration-balanced subset of Playwright spec files for a CI shard (`<index>/<total>`).
//
// Motivation:
//   Playwright's built-in `--shard=i/N` balances by test count rather than runtime. Across 16 CI
//   runs on `v4.0.x-develop`, the slowest shard averaged ~22m24s while the fastest finished in
//   ~10m29s, making shard imbalance determine overall PR wall-clock time on every run.
//
// Algorithm (Longest Processing Time first — LPT):
//   1. Recursively discover all `**/*.spec.ts` files under `bigbluebutton-tests/playwright/` so
//      newly added spec files are automatically included and can never be skipped.
//   2. Assign each spec its estimated CI duration from `ESTIMATED_CI_SPEC_DURATION_SECONDS`.
//      Unlisted specs containing a `@ci` tag receive `DEFAULT_UNLISTED_CI_SPEC_DURATION_SECONDS`;
//      specs without `@ci` (e.g. `@nightly` or `@stress`) receive weight `0` so they do not skew
//      CI shard estimates, while still being assigned to a shard so no file is ever omitted.
//   3. Sort specs by estimated duration descending (with deterministic path tie-breaking) and
//      greedily assign each spec to the shard with the lowest accumulated weight (breaking ties
//      by fewest assigned files).
//   4. Emit one regex-escaped, `^...$`-anchored absolute path per line for the requested shard.
//      Anchoring is required because Playwright treats positional CLI arguments as unanchored
//      case-insensitive regexes matched against absolute file paths.
//
// Recalibrating weights:
//   If heavy spec files are added or test durations shift significantly, measure per-spec `@ci`
//   durations from recent nightly `chromium-livekit` list-reporter logs (plus a PR CI Shard report
//   for `presentationArea.spec.ts`, whose plugin tests require `PLUGIN_STUB_MANIFEST_URL`) and
//   update `ESTIMATED_CI_SPEC_DURATION_SECONDS` for specs taking ~70s or longer.
//
// Usage:
//   node core/scripts/selectBalancedPlaywrightShardSpecs.js <shardIndex>/<totalShards>

const fs = require('fs');
const path = require('path');

const PLAYWRIGHT_TEST_ROOT_DIR = path.resolve(__dirname, '../..');

// Non-test output and dependency directories skipped during recursive spec discovery.
const EXCLUDED_DISCOVERY_DIRECTORIES = new Set([
  'blob-report',
  'dist',
  'logs',
  'node_modules',
  'playwright-report',
  'test-results',
]);

// Matches a `@ci` tag inside a string/template literal (ignoring comments like `// @ci Note:`).
const CI_TAG_LITERAL_PATTERN = /['"`][^`'"\n]*@ci\b/;

// Approximate mean runtime of unlisted `@ci` specs (<70s); ensures new specs are evenly spread.
const DEFAULT_UNLISTED_CI_SPEC_DURATION_SECONDS = 25;

// Measured CI durations (seconds) for the heaviest `@ci` spec files (>=70s), averaged from recent
// `v4.0.x-develop` Chromium/LiveKit runs (with `presentationArea.spec.ts` measured from PR CI where
// `PLUGIN_STUB_MANIFEST_URL` enables all 34 tests).
const ESTIMATED_CI_SPEC_DURATION_SECONDS = {
  'user/user.spec.ts': 932,
  'parameters/parameters.spec.ts': 770,
  'presentation-area/presentationArea.spec.ts': 603,
  'breakout/breakout.spec.ts': 542,
  'presentation/presentation.spec.ts': 532,
  'chat/chat.spec.ts': 477,
  'whiteboard/whiteboard.spec.ts': 390,
  'polling/polling.spec.ts': 274,
  'audio/audio.spec.ts': 249,
  'learningdashboard/learningdashboard.spec.ts': 198,
  'api/api.spec.ts': 189,
  'notifications/notifications.spec.ts': 188,
  'webcam/webcam.spec.ts': 180,
  'breakout/listenToRoom.spec.ts': 175,
  'layouts/layouts.spec.ts': 160,
  'sharednotes/blocknote/sharednotes.spec.ts': 143,
  'screenshare/screenshare.spec.ts': 131,
  'webcam/gridTileCount.spec.ts': 127,
  'options/options.spec.ts': 105,
  'meetingEnded/meetingEnded.spec.ts': 97,
  'sharednotes/blocknote/markdown.spec.ts': 92,
  'options/audioProcessingModeTrack.spec.ts': 82,
  'audio/lastN.spec.ts': 75,
  'audio/audioStateSync.spec.ts': 74,
};

function parseShardArgument(rawShardArgument) {
  const [, rawShardIndex, rawTotalShards] = /^(\d+)\/(\d+)$/.exec(rawShardArgument || '') || [];
  const shardIndex = Number(rawShardIndex);
  const totalShards = Number(rawTotalShards);
  if (!shardIndex || !totalShards || shardIndex > totalShards) {
    throw new Error(`Invalid shard "${rawShardArgument ?? ''}"; expected <index>/<total> with 1 <= index <= total`);
  }
  return { shardIndex, totalShards };
}

function discoverSpecRelativePaths(directoryPath, relativePrefix = '') {
  const discoveredSpecs = [];
  for (const entry of fs.readdirSync(directoryPath, { withFileTypes: true })) {
    const entryRelativePath = relativePrefix ? `${relativePrefix}/${entry.name}` : entry.name;
    if (entry.isDirectory() && !EXCLUDED_DISCOVERY_DIRECTORIES.has(entry.name)) {
      discoveredSpecs.push(...discoverSpecRelativePaths(path.join(directoryPath, entry.name), entryRelativePath));
    } else if (entry.isFile() && entry.name.endsWith('.spec.ts')) {
      discoveredSpecs.push(entryRelativePath);
    }
  }
  return discoveredSpecs;
}

function estimateSpecDurationSeconds(specRelativePath) {
  const measuredDuration = ESTIMATED_CI_SPEC_DURATION_SECONDS[specRelativePath];
  if (measuredDuration !== undefined) return measuredDuration;
  const specSource = fs.readFileSync(path.join(PLAYWRIGHT_TEST_ROOT_DIR, specRelativePath), 'utf8');
  return CI_TAG_LITERAL_PATTERN.test(specSource) ? DEFAULT_UNLISTED_CI_SPEC_DURATION_SECONDS : 0;
}

function assignSpecsToBalancedShards(specRelativePaths, totalShards) {
  const weightedSpecs = specRelativePaths
    .map((specRelativePath) => ({
      specRelativePath,
      estimatedDurationSeconds: estimateSpecDurationSeconds(specRelativePath),
    }))
    .sort(
      (first, second) =>
        second.estimatedDurationSeconds - first.estimatedDurationSeconds ||
        first.specRelativePath.localeCompare(second.specRelativePath),
    );

  const shards = Array.from({ length: totalShards }, () => ({ estimatedDurationSeconds: 0, specRelativePaths: [] }));
  for (const spec of weightedSpecs) {
    const lightestShard = shards.reduce((currentLightest, candidateShard) =>
      candidateShard.estimatedDurationSeconds < currentLightest.estimatedDurationSeconds ||
      (candidateShard.estimatedDurationSeconds === currentLightest.estimatedDurationSeconds &&
        candidateShard.specRelativePaths.length < currentLightest.specRelativePaths.length)
        ? candidateShard
        : currentLightest,
    );
    lightestShard.estimatedDurationSeconds += spec.estimatedDurationSeconds;
    lightestShard.specRelativePaths.push(spec.specRelativePath);
  }
  return shards;
}

function toExactPlaywrightFileFilterRegex(specRelativePath) {
  const absoluteSpecPath = path.join(PLAYWRIGHT_TEST_ROOT_DIR, specRelativePath);
  return `^${absoluteSpecPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`;
}

const { shardIndex, totalShards } = parseShardArgument(process.argv[2]);
const balancedShards = assignSpecsToBalancedShards(discoverSpecRelativePaths(PLAYWRIGHT_TEST_ROOT_DIR), totalShards);
const selectedSpecRelativePaths = balancedShards[shardIndex - 1].specRelativePaths;
if (selectedSpecRelativePaths.length === 0) throw new Error(`Shard ${shardIndex}/${totalShards} has no specs`);
console.log(selectedSpecRelativePaths.map(toExactPlaywrightFileFilterRegex).join('\n'));
