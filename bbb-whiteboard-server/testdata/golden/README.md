# Domain goldens of the whiteboard server

Cases computed by the Node server's own modules, so the Go server (this module) can check that its
fractional indices, merge rule, index repair and board give the same results. The Node server lived in
`bbb-whiteboard-server/` before this Go server replaced it and took the name; it is no longer in the
tree, and the paths below are its own. Written by its `test/goldens/generate.ts` (`npm run goldens`,
optional arguments `<outDir>`, `--scale=<x>` and `--limit=<bytes>`; `--limit=0` is no byte limit, for a
full-volume run written outside the repository and read through `GOLDEN_DIR`) from:

- `fractional-indexing` 3.2.0 (the version is in `MANIFEST.json`),
- `src/model/merge.ts` (`mergeChange`), `src/model/indices.ts` (`repairIndices`),
- `src/model/board.ts` (`MeetingBoard`), `src/model/access.ts` (`MeetingAccess`), `src/model/poll.ts` (poll result elements).

The same `MeetingBoard` also answers, live, behind the Node server's `test/goldens/oracle.ts` (the G3
differential test): one JSON command per stdin line, one JSON line out, in the G2 step form below. Commands:
`{"cmd":"new","users","limits","nonceStart"?,"now"?,"meetingId"?}` (the G2 header; the absent fields take the
G2 values; the answer is the access step `{"permissions":...}` of the users given), `{"cmd":"op",...<G2 op>}`
(the answer is the op's G2 step) and `{"cmd":"pages"}` (the answer is `{"pages":...}` as the last G2 step
carries it). A line that is not JSON, an unknown `cmd` or an `op` before `new` answers `{"error":"..."}`
and leaves the board as it was.

Do not edit these files by hand: regenerate them. The Node server's `test/goldens.test.ts` checked that a
fresh run gives the same sha256 as the manifest here.

## Common rules

- Every `.jsonl` file holds one JSON object per line, UTF-8, each line ended by `\n`.
- Every line is **canonical JSON**: what ECMAScript `JSON.stringify` writes, with the keys of every object
  sorted (plain string order, every key here is ASCII) and no whitespace. Numbers are ECMAScript number
  text (`1`, `0.5`, `-3`, `2.7`): Go's `encoding/json` writes the same text for float64.
  A key whose value would be `undefined` in JavaScript is absent.
- Compare canonically: decode the recorded value and the port's value, sort keys, compare as JSON values.
  Byte equality of whole lines is not required.
- Every line has the inputs at the top level and the expected result under `out`.
- Inputs are deliberately loose JSON where the server receives client JSON: an index may be a number or
  null, a version may be a string or a fraction, an `id` may be missing or a number. A port must treat
  them as the Node code does (described per file below), not refuse them while decoding.
- Errors: a call of the library that throws is recorded as `{"error": "<message>"}` with the exact
  message of fractional-indexing 3.2.0 (list in G0). Rejections of the merge and the board are not errors:
  they are results with `status: "rejected"` and a `reason`.
- Fixed values: clock `now` = `1700000000000` (ms), nonces from a counter (`nonceStart`, then +1 for
  every nonce the code asks for). Both are in each entry that uses them and in the manifest.
- Seeds: every section of a file is drawn from its own Park-Miller stream (`s = s * 16807 % 2147483647`,
  value `s / 2147483647`) seeded with the file seed plus the section number. The seeds are in the
  manifest; the port does not need them (every entry carries its inputs).

## MANIFEST.json

```
gitHead             git HEAD of the source tree that generated the files
gitTreeClean        false when bbb-whiteboard-server had modified or untracked files at generation
                    time (then gitHead alone does not identify the generator; regenerate after the commit)
fractionalIndexing  "3.2.0"
scale               volume multiplier of the drawn sections (1 = section 7 volumes of S0-SPEC.md); the
                    enumerated G-access is whole at every scale
clock, nonceStart   1700000000000, 1000
limitBytes          byte limit of the .jsonl files with a share together (7900000; 0 means no limit)
totalBytes          bytes written (every file, G-access included)
reduction           null, or what was cut to stay under limitBytes
files.<name>        count (lines), bytes, sha256 (of the file bytes), seed, volume (lines asked for),
                    share, reduced, sections.<section> {seed, volume, count}
```

**Reduction.** At full volume the drawn files would hold about 60 MB. When their total passes `limitBytes`
the generator keeps only the first lines of each section: the limit is split between the files by
`share` (G2 counts double), a file under its part keeps everything and passes the unused part on, and a
file over its part keeps the same fraction of each of its sections. Because every section is one
sequential random stream, a reduced file is the head of the full one. The counts actually kept are
in `files.<name>.sections`. At scale 1 the current files keep: G0 23348 of 55000 lines (21226 pairs,
2122 N-key cases), G1 2064 of 10000, G2 68 of 1000 scenarios (3400 operations), G-repair 5000 of 5000.
A file with `share` 0 (G-access) is outside the limit: it is always written whole and takes nothing from
the other files' parts, so adding it did not change a byte of the four earlier files.

## G0-fracindex.jsonl

Two kinds of line, told apart by `op`:

```
{"a":<key|null>,"b":<key|null>,"op":"between","out":<outcome>}
{"a":<key|null>,"b":<key|null>,"n":<int>,"op":"nkeys","out":<outcome>}
```

- `between`: `generateKeyBetween(a, b)`; `out` is `{"key": "<key>"}` or `{"error": "<message>"}`.
- `nkeys`: `generateNKeysBetween(a, b, n)`, `n` from 0 to 40; `out` is `{"keys": [...]}` (empty for
  `n` 0) or `{"error": "<message>"}`. In this library `nkeys` with `n` 1 is exactly `between`, and with
  both ends set it recurses on the middle key (order of the keys in `keys` is ascending).
- `a` and `b` are strings or null (null is an open end). They cover ordered valid pairs, open ends,
  `b` extending `a` (midpoint past a common prefix), equal and reversed pairs, invalid keys, the
  integer extremes (`z` + 26 `z`, `A` + 25 `0` + `1`, `A` + 26 `0` + `V`) and valid keys holding ASCII
  characters outside base 62 in the fraction (the library accepts them; its midpoint then works with
  digit index -1). Only ASCII appears; string order is byte order.
- Error messages (exact text, `<k>` the offending key as given):
  - `invalid order key head: <head>`: first character not in `a..z` or `A..Z`. For the empty string the
    head is JavaScript `undefined`, so the message is `invalid order key head: undefined`.
  - `invalid order key: <k>`: key shorter than its integer part, fraction ending in `0`, or the key
    `A` + 26 `0` (the smallest integer, refused alone).
  - `<a> >= <b>`: both keys valid and `a >= b`.
  - The library also has `trailing zero`, `invalid integer part of order key: ...`,
    `cannot increment any more` and `cannot decrement any more`; validation reaches first, so none of
    them occurs in these cases.
- Validation order: `a` is validated before `b`; the `>=` check comes after both.

## G-repair.jsonl

```
{"items":[{"id":"<id>","index":<any>},...],"out":{"repairs":[["<id>","<new key>"],...]}}
```

`repairIndices(items)` for the elements of one page, 0 to 20 items, ids unique. `index` is any JSON
value: only a non-empty string the library accepts (`generateKeyBetween(index, null)` does not throw)
counts as a key; anything else (number, null, `""`, `"a"`, `"!!"`, `"a00"`) is treated as no key.
`repairs` lists the re-indexed elements **in the order the repair visits them** (a JSON array of
`[id, key]`, compare it as an ordered list): sort by key (no key sorts first, as the empty string), then
id; walk in order keeping `previous`, the last key kept; an item whose key is missing or not greater
than `previous` gets `generateKeyBetween(previous, next)`, `next` being the first later valid key greater
than `previous` (or null). `out` would be `{"error": ...}` if the library threw; no case does.
Every case is also checked, at generation, against the earlier repair (keys validated at each
comparison, PR 176 step A): both give the same `repairs`.

## G1-merge.jsonl

```
{"change":<change>,"ctx":<ctx>,"out":<outcome>,"stored":<stored|null>}
```

`mergeChange(stored, change, ctx)` for one change.

- `stored`: `null` (no element with that id) or `{"element": {...}, "pageId", "seq", "createdBy",
  "updatedBy"}`. The Node `StoredElement` also has `json` (the element as JSON); merge does not read it.
- `change`: as a client sends it: `id`, `baseVersion` (number, null, absent, a fraction or a string),
  then `element`, `patch`, both, or neither (`patch` may be null or a string). `id` may be absent, `""`,
  65 characters, 64 characters or a number.
- `ctx`: `userId`, `pageId`, `canWrite`, `canEdit` (the answer the `canEdit(stored)` predicate gives,
  asked only when the element exists), `pageElementCount` (live elements on the page), `maxElementsPerPage`,
  `maxElementBytes`, `now`, `nonceStart` (the first nonce the counter gives).
- `out`, rejected: `{"status":"rejected","reason":"<reason>","element":<stored element>?,"nonces":<0|1>}`.
  `element` is present when the merge returns the stored copy (every rejection of an existing element).
- `out`, written: `{"status":"accepted"|"merged","element":{...},"created":bool,"revived":bool,
  "jsonBytes":<int>,"nonces":1}`. `jsonBytes` is the UTF-8 length of `JSON.stringify(element)`, the size
  the `too-large` check compares with `maxElementBytes` (key order does not change it).
- `nonces`: how many nonces the merge took (0 or 1). The nonce is taken when the new copy is built,
  **before** the type and size checks, so `type-not-allowed` and `too-large` rejections take one. This
  matters in G2, where the counter is shared.
- Reasons covered: `invalid-id`, `forbidden`, `unknown-element`, `invalid-element`, `page-full`,
  `wrong-page`, `exists`, `stale-base`, `type-not-allowed`, `too-large`.
- Numbers through `toInt` (floor of a finite number, otherwise the fallback): `baseVersion` `"3"` is -1,
  `2.5` is 2; element `version` `"4"` is 1 on a create; `isDeleted` is true only for the JSON `true`.
- `customData.bbb` sent by a client is dropped; the server's copy comes from the stored element, or
  from the row (`createdBy`, `pageId`) when the stored element has none. A `customData` that is not an
  object is replaced by `{}` before `bbb` is added.

## G2-board.jsonl

One scenario per line: a fresh board, then 50 operations; `out[i]` is the result of `ops[i]`.

```
{"limits":{"maxElementBytes":<int>,"maxElementsPerPage":<int>},"meetingId":"meeting-1",
 "nonceStart":1000,"now":1700000000000,"users":{"<userId>":<access>,...},"ops":[<op>,...],"out":[<step>,...]}
```

Board setup: `new MeetingBoard(meetingId, access, limits, nonce, clock)` with `access.users` from
`users` (`{"role":"VIEWER"|"MODERATOR","presenter":bool,"writeAccess":bool,"locked":bool}`),
`hideViewersAnnotation` false, the two limits given (the other limits of `test/helpers.ts` do not take
part in the board), one nonce counter from `nonceStart` shared by every write of the scenario, and
`now` as the clock. Pages: `pres-1/1` and `pres-1/2`. The user `ghost` is not in `users` at the start
(it can write only after an access operation adds it).

Operations (`op`):

| op | fields | call |
|---|---|---|
| `commit` | `userId, clientId, txId, pageId, changes` | `board.commit(userId, clientId, txId, pageId, changes)` |
| `clearPage` | `userId, clientId, txId, pageId` | `board.clearPage(...)`: one change `{id, baseVersion: version, patch: {isDeleted: true}}` per live element of the page the user may edit, in the order the page lists them (insertion order of the page), then a commit |
| `commitPoll` | `userId, pageId, result` (a `PollResult`) | `board.commitPoll(userId, pageId, result)` |
| `setPresenter` | `userId` | `access.setPresenter(userId)` |
| `updateUser` | `userId, change` (part of an access record) | `access.update(userId, change)` |
| `ensureUser` | `userId, isModerator, isPresenter` | `access.ensureUser(...)` |
| `hideViewersAnnotation` | `value` | `access.hideViewersAnnotation = value` |

Steps (`out[i]`):

- `commit` and `clearPage`:
  `{"ack":{"txId","seq","results":[<result>...]},"duplicate":bool,"written":[<row>...],"page":<page>,"lastSeq":<int>}`
  - `results`, one per change in order: `{"id","status","reason"?,"element"?}`, where `element`, when the
    board's result carries one, is reduced to `{"version","versionNonce","index","isDeleted"}` (index
    null when absent). For a written change it is the copy after the index repair of the same commit.
    The full copies are in `written` and in the final `pages`.
  - `duplicate`: true when `(clientId, txId)` was already applied: the remembered ack is returned
    unchanged (its `seq` is the one of the first time), nothing is written. The key is the client id
    and the tx id only: the changes of the re-send are not looked at (some re-sends carry other changes).
    The board remembers the last 200 tx ids per client; scenarios never reach that.
  - `written`: the board's written rows in order, `{"seq","pageId","createdBy","updatedBy","element"}`,
    full element. Changes get `seq` = lastSeq + 1 in order; then, when the page holds an invalid or
    shared index, the page is repaired (`repairIndices` over the page, see G-repair) and every repaired
    element is written again with `version + 1`, a new nonce, `updated = now` and a new seq. An element
    written by the commit and then repaired appears once, at the end, in its repaired state.
  - `lastSeq`: the board's last sequence number after the operation (equal to `ack.seq` unless duplicate).
- `commitPoll`: `{"written":[<row>...],"page":<page>,"lastSeq"}`. Poll elements are the server's own
  write (no permission check, no page cap, no size check).
- access operations: `{"permissions":{"<userId>":{"canWrite","canEditOthers","hideOthers"}}}` for every
  user known to the access after the operation (`permissionsFor`).
- `page` (state of the operation's page after it): `{"live":<live elements>,"rows":<elements listed>,
  "hash":<16 hex>}`. `hash` is the first 16 hex digits of the sha256 of the canonical JSON of the page
  rows: `[[id, seq, version, index|null, isDeleted, createdBy], ...]` sorted by id (string order),
  deleted elements included. Example: an empty page is `sha256("[]")`, `4f53cda18c2baa0c`.
- The last step also has `"pages":{"pres-1/1":[<rows>],"pres-1/2":[<rows>]}`: the rows of both pages at
  the end of the scenario, in the same row form as the hash.

Nonces in a scenario: each change that reaches the copy build takes one (written, `type-not-allowed`,
`too-large`), each repaired element takes one, each poll element written takes one and each tombstone
of a part a re-published poll no longer has takes one. Nonce order is the write order above.

Rejections covered (`reason`): `forbidden`, `stale-base`, `exists`, `page-full`, `wrong-page`,
`invalid-element`, `unknown-element`, `invalid-id`, `type-not-allowed`, `too-large`. `too-many-changes`
and `rate-limited` are decided by the socket layer (`src/ws/connection.ts`) before the board and are
not part of these goldens (the conformance suite covers them on the wire). A `clearPage` may be
rejected `too-large` for poll elements: the poll write skips the size check, the later tombstone does not.

Every scenario was also run, at generation, on a board that repairs the whole page on every write
(`incrementalRepair: false`, PR 176 step B): its steps are the same, so a port may use either strategy.

Not covered on purpose: re-publishing a poll on a page other than the one it was first drawn on. The
Node board then keeps the moved elements listed on the old page too (`put` never removes an id from its
old page set), and the incremental and full repairs disagree; the scenarios re-publish a poll only on
its own page.

## G-access.jsonl

The whole truth table of `MeetingAccess` (`src/model/access.ts`), enumerated rather than drawn (the seed in
the manifest is recorded but unused). Two kinds of line, told apart by `op`; 64 `user` lines first, then
2048 `pair` lines:

```
{"hide":<bool>,"op":"user","out":<user outcome>,"user":<state>}
{"author":<state>,"hide":<bool>,"op":"pair","out":<pair outcome>,"recipient":<state>}
```

- A `state` is `{"known":<bool>,"role":"VIEWER"|"MODERATOR","presenter":<bool>,"writeAccess":<bool>,"locked":<bool>}`.
  `known` false means the user is not in the access at all (`access.users` has no entry; the other four
  fields are then enumerated anyway and change nothing). The 32 states are numbered 0..31: bit 4 `known`,
  bit 3 `role` MODERATOR, bit 2 `presenter`, bit 1 `writeAccess`, bit 0 `locked`.
- `hide` is `access.hideViewersAnnotation`. `multiUserWhiteboardEnabled` is not read by any rule.
- Setup: a fresh `MeetingAccess`, `hideViewersAnnotation = hide`, then `users.set(id, {role, presenter,
  writeAccess, locked})` for each known state. User ids: `user` on a user line; `author` and `recipient`
  on a pair line (two different users; the own-element cases are on the user lines).
- `user` line i (0..63): `hide` is `i >= 32`, `user` is state `i mod 32`. `out` is
  `{"canWrite":canWrite(user),"hidesOthers":hidesOthersFor(user),"permissions":permissionsFor(user),
  "canEditOwn":canEdit(user, stored created by user),"visibleToSelf":isVisibleTo(user, user)}`, with
  `permissions` the `{"canWrite","canEditOthers","hideOthers"}` of the G2 access steps.
- `pair` line i (0..2047): `hide` is `i >= 1024`, `author` is state `(i mod 1024) div 32`, `recipient`
  is state `i mod 32`. `out` is `{"visible":isVisibleTo(author, recipient),"canEdit":canEdit(recipient,
  stored created by author)}`.
- The stored element passed to `canEdit` is `{"element":{"id":"e0","type":"rectangle","version":1,
  "versionNonce":1,"isDeleted":false,"index":"a0"},"pageId":"pres-1/1","seq":1,"createdBy":<author id>,
  "updatedBy":<author id>}`; only `createdBy` is read.
- Rules, as the code has them: `canWrite` is known and (presenter or writeAccess); `canEdit` is `canWrite`
  and (own element or presenter or MODERATOR); `hidesOthersFor` is known and `hide` and not MODERATOR and
  not presenter and locked; `isVisibleTo` is true unless the recipient hides others, then true for the
  recipient's own elements and for authors known as MODERATOR or presenter; `canEditOthers` is known and
  (presenter or MODERATOR) and `canWrite`. An unknown user can do nothing and hides nothing.
