// Dynamically balances Playwright CI shards using cached per-spec runtimes (no hardcoded weights).
//
// Subcommands:
//   plan <totalShards> <timingsJson>
//     Computes a single run-wide shard plan once from cached timings and prints compact JSON to stdout
//     (either `{"mode":"native","totalShards":N}` when cold/invalid or `{"mode":"balanced","totalShards":N,"shards":[...]}`
//     using LPT scheduling, heaviest specs first). Unlisted `@ci` specs get the median cached duration;
//     non-`@ci` specs get weight 0 (assigned by fewest files so none drop).
//   select <index>/<total> [planJsonFile]
//     Reads the frozen plan from `planJsonFile` or `PLAYWRIGHT_SHARD_PLAN` and prints either
//     `--shard=<index>/<total>` or `--pass-with-no-tests` followed by `^<absPath>$` regex filters
//     for the requested shard (matching native `--shard`, which exits 0 when a shard has no
//     runnable tests after grep filtering). If the checked-out spec set drifted after planning
//     (e.g. `refs/pull/N/merge` updated mid-run), deleted specs are skipped and newly added specs
//     are deterministically routed to one shard without reshuffling the frozen plan or failing
//     the job.
//   merge <timingsJson> <logsDir>
//     Sums `shard-timings.json` files across shards (recombining specs split by native `--shard`),
//     blends with previous timings via EMA (70% previous / 30% current), and prunes deleted specs.

const fs = require('fs');
const path = require('path');

const PLAYWRIGHT_ROOT = path.resolve(__dirname, '../..');
const EXCLUDED_DIRS = new Set(['blob-report', 'dist', 'logs', 'node_modules', 'playwright-report', 'test-results']);
const CI_TAG_PATTERN = /['"`][^`'"\n]*@ci\b/; // Matches `@ci` in string literals, ignoring comments.
const EMA_CURRENT_WEIGHT = 0.3;

function readTimings(filePath) {
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function discoverSpecPaths() {
  return fs
    .readdirSync(PLAYWRIGHT_ROOT, { withFileTypes: true })
    .flatMap((entry) => {
      if (entry.isFile() && entry.name.endsWith('.spec.ts')) return [entry.name];
      if (!entry.isDirectory() || entry.name.startsWith('.') || EXCLUDED_DIRS.has(entry.name)) return [];
      return fs
        .readdirSync(path.join(PLAYWRIGHT_ROOT, entry.name), { recursive: true })
        .filter((rel) => rel.endsWith('.spec.ts'))
        .map((rel) => `${entry.name}/${rel.replace(/\\/g, '/')}`);
    })
    .sort((a, b) => a.localeCompare(b));
}

function planShards(rawTotalShards, timingsPath) {
  const totalShards = /^\d+$/.test(rawTotalShards || '') ? Number(rawTotalShards) : 0;
  if (!totalShards) throw new Error(`Invalid totalShards: "${rawTotalShards || ''}"`);

  const cached = timingsPath ? readTimings(timingsPath) : {};
  const specPaths = discoverSpecPaths();
  const knownDurations = specPaths
    .map((specPath) => cached[specPath])
    .filter((n) => Number.isFinite(n) && n > 0)
    .sort((a, b) => a - b);

  if (knownDurations.length === 0 || specPaths.length < totalShards) {
    const reason = knownDurations.length === 0 ? 'no-cached-timings' : 'fewer-specs-than-shards';
    process.stderr.write(`[shard-balancer] mode=native totalShards=${totalShards} reason=${reason}\n`);
    console.log(JSON.stringify({ mode: 'native', totalShards }));
    return;
  }

  const medianSeconds = knownDurations[Math.floor(knownDurations.length / 2)];
  const weightedSpecs = specPaths
    .map((specPath) => ({
      specPath,
      seconds:
        cached[specPath] > 0
          ? cached[specPath]
          : Number(CI_TAG_PATTERN.test(fs.readFileSync(path.join(PLAYWRIGHT_ROOT, specPath), 'utf8'))) * medianSeconds,
    }))
    .sort((a, b) => b.seconds - a.seconds || a.specPath.localeCompare(b.specPath));

  const shards = Array.from({ length: totalShards }, () => ({ totalSeconds: 0, specs: [] }));
  for (const { specPath, seconds } of weightedSpecs) {
    const lightest = shards.reduce((best, cur) => {
      const diff =
        seconds > 0
          ? cur.totalSeconds - best.totalSeconds || cur.specs.length - best.specs.length
          : cur.specs.length - best.specs.length || cur.totalSeconds - best.totalSeconds;
      return diff < 0 ? cur : best;
    });
    lightest.totalSeconds += seconds;
    lightest.specs.push(specPath);
  }

  process.stderr.write(
    `[shard-balancer] mode=balanced totalShards=${totalShards} specs=${specPaths.length} cached=${knownDurations.length} median=${medianSeconds}s\n`,
  );
  shards.forEach((s, idx) => {
    process.stderr.write(
      `[shard-balancer] shard ${idx + 1}/${totalShards}: ${s.specs.length} specs (~${s.totalSeconds}s)\n`,
    );
  });
  console.log(JSON.stringify({ mode: 'balanced', totalShards, shards: shards.map((s) => s.specs) }));
}

function hashSpecPath(specPath) {
  let hash = 0;
  for (let i = 0; i < specPath.length; i++) {
    hash = (hash * 31 + specPath.charCodeAt(i)) % 2147483647;
  }
  return hash;
}

function selectShardArgs(rawShard, planPath) {
  const [, shardIndex, totalShards] = (/^(\d+)\/(\d+)$/.exec(rawShard || '') || []).map(Number);
  if (!shardIndex || !totalShards || shardIndex > totalShards) throw new Error(`Invalid shard: "${rawShard || ''}"`);

  const rawPlan = planPath ? fs.readFileSync(planPath, 'utf8') : process.env.PLAYWRIGHT_SHARD_PLAN;
  if (!rawPlan || !rawPlan.trim()) {
    throw new Error('Missing shard plan: pass a plan file or set PLAYWRIGHT_SHARD_PLAN');
  }

  let plan;
  try {
    plan = JSON.parse(rawPlan);
  } catch (err) {
    throw new Error(`Invalid shard plan JSON: ${err.message}`);
  }

  if (!plan || typeof plan !== 'object' || Array.isArray(plan)) {
    throw new Error('Invalid shard plan: expected a JSON object');
  }
  if (plan.totalShards !== totalShards) {
    throw new Error(`Shard plan totalShards (${plan.totalShards}) does not match requested shard "${rawShard}"`);
  }

  if (plan.mode === 'native') {
    console.log(`--shard=${rawShard}`);
    return;
  }

  if (plan.mode !== 'balanced') {
    throw new Error(`Invalid shard plan mode: "${plan.mode}"`);
  }
  if (!Array.isArray(plan.shards) || plan.shards.length !== totalShards) {
    throw new Error(`Invalid shard plan: expected ${totalShards} shard entries`);
  }

  const plannedSpecs = new Set();
  for (const shardSpecs of plan.shards) {
    if (!Array.isArray(shardSpecs) || shardSpecs.length === 0) {
      throw new Error('Invalid shard plan: every shard must contain at least one spec');
    }
    for (const specPath of shardSpecs) {
      if (typeof specPath !== 'string' || !specPath) {
        throw new Error('Invalid shard plan: spec path must be a non-empty string');
      }
      if (plannedSpecs.has(specPath)) {
        throw new Error(`Invalid shard plan: duplicate spec "${specPath}"`);
      }
      plannedSpecs.add(specPath);
    }
  }

  const localSpecs = discoverSpecPaths();
  const localSpecSet = new Set(localSpecs);
  const shardSpecs = plan.shards[shardIndex - 1].filter((specPath) => localSpecSet.has(specPath));
  const droppedCount = plan.shards[shardIndex - 1].length - shardSpecs.length;
  const addedForShard = localSpecs.filter(
    (specPath) => !plannedSpecs.has(specPath) && hashSpecPath(specPath) % totalShards === shardIndex - 1,
  );
  if (droppedCount > 0 || addedForShard.length > 0) {
    process.stderr.write(
      `[shard-balancer] shard ${rawShard} reconciled checkout drift (skipped ${droppedCount} deleted, added ${addedForShard.length} new)\n`,
    );
  }

  const finalSpecs = [...shardSpecs, ...addedForShard];
  if (finalSpecs.length === 0) {
    process.stderr.write(`[shard-balancer] shard ${rawShard} has no remaining specs after drift; skipping\n`);
    return;
  }

  const toExactRegex = (specPath) => `^${path.join(PLAYWRIGHT_ROOT, specPath).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`;
  console.log(['--pass-with-no-tests', ...finalSpecs.map(toExactRegex)].join('\n'));
}

function mergeShardTimings(timingsPath, shardLogsDir) {
  if (!timingsPath || !shardLogsDir) throw new Error('Usage: merge <timingsJson> <logsDir>');
  const currentTotals = {};
  const timingFiles = fs.existsSync(shardLogsDir)
    ? fs.readdirSync(shardLogsDir, { recursive: true }).filter((f) => path.basename(f) === 'shard-timings.json')
    : [];

  for (const file of timingFiles) {
    for (const [specPath, sec] of Object.entries(readTimings(path.join(shardLogsDir, file)))) {
      if (Number.isFinite(sec) && sec > 0) currentTotals[specPath] = (currentTotals[specPath] || 0) + sec;
    }
  }
  if (Object.keys(currentTotals).length === 0) return;

  const previous = readTimings(timingsPath);
  const merged = Object.fromEntries(
    Object.keys(currentTotals)
      .sort()
      .map((specPath) => {
        const curr = currentTotals[specPath];
        const prev = previous[specPath] > 0 ? previous[specPath] : curr;
        return [specPath, Math.max(1, Math.round(prev * (1 - EMA_CURRENT_WEIGHT) + curr * EMA_CURRENT_WEIGHT))];
      }),
  );
  fs.mkdirSync(path.dirname(timingsPath), { recursive: true });
  fs.writeFileSync(timingsPath, `${JSON.stringify(merged, null, 2)}\n`);
}

const [subcommand, ...args] = process.argv.slice(2);
try {
  if (subcommand === 'plan') planShards(args[0], args[1]);
  else if (subcommand === 'select') selectShardArgs(args[0], args[1]);
  else if (subcommand === 'merge') mergeShardTimings(args[0], args[1]);
  else {
    throw new Error(
      'Usage: balancePlaywrightShards.js <plan <N> <timingsJson> | select <i/N> [planJson] | merge <timingsJson> <logsDir>>',
    );
  }
} catch (err) {
  process.stderr.write(`[shard-balancer] ${err.message}\n`);
  process.exit(1);
}
