# Real-world validation

The fixture corpus under `fixtures/` is deliberately small and hand-written — one file per
scenario, built to exercise a specific classifier/adapter path in isolation. It's good for
regression testing, but it can't tell you how the tool behaves against code nobody wrote for
this project. This folder is that check: the **published `temporal-migrate` npm package**, run
against real, unmodified source from a real open-source repository for each of the three
object-oriented source libraries.

None of the third-party source is vendored into this repo (it's someone else's codebase, under
its own license) — each example instead documents exactly which repo/subdirectory/commit was
used and ships a `reproduce.sh` that re-fetches it (via a narrow `git sparse-checkout`, to avoid
pulling an entire multi-hundred-MB monorepo) and re-runs the real published CLI against it.

| Library | Repo                                                                                                      | Real usage sites found | Rewritten             | Rewrite rate |
| ------- | --------------------------------------------------------------------------------------------------------- | ---------------------- | --------------------- | ------------ |
| Moment  | [RocketChat/Rocket.Chat](https://github.com/RocketChat/Rocket.Chat), `apps/meteor/server`                 | 87                     | 30 (across 13 files)  | 34.5%        |
| Day.js  | [iwangbowen/zenith-admin](https://github.com/iwangbowen/zenith-admin), `packages/{web,server,shared}/src` | 549                    | 178 (across 67 files) | 32.4%        |
| Luxon   | [n8n-io/n8n](https://github.com/n8n-io/n8n), `packages/workflow`                                          | 84                     | 7 (across 2 files)    | 8.3%         |

Each example's own `README.md` has the full breakdown: timing, representative manual-review
reasons, and the bugs this exercise found and fixed along the way.

## Finding #1: a real crash, found and fixed (Milestone 14)

Running the real published package against zenith-admin's 549 Day.js usage sites crashed —
not a missed mapping, but a genuine correctness bug in this project's own code. Real source
calling `.valueOf()` on a dayjs value hit a classic JavaScript footgun: per-adapter lookup
tables are plain object literals, which inherit `Object.prototype` — so
`FIELD_GETTER_RENAME['valueOf']` silently returned the _built-in_ `Object.prototype.valueOf`
function instead of `undefined`, and its stringified source got spliced directly into the
rewritten output, producing invalid syntax ts-morph then rejected. Fixed in all four adapters
via an `Object.hasOwn`-guarded lookup helper.

## Finding #2: real constructor/method coverage gaps, fixed where safe (Milestone 15)

Real API surface no hand-written fixture ever happened to exercise. Fixed, each confirmed
against real Luxon/Day.js via a new differential-battery case:

- Luxon's adapter now maps `fromJSDate`/`fromMillis`/`fromHTTP`/`fromRFC2822` (instant-preserving)
  and `fromSQL` (wall-clock-reinterpreting — a real, confirmed semantic difference), plus
  `DateTime.local()` as an alias for `.now()`.
- Day.js's adapter now maps `.startOf('day'|'month'|'year')` (same pattern already validated
  for Moment), and recognizes `dayjs.tz(date, zone)`'s static two-argument form (confirmed
  **different**, wall-clock-reinterpreting semantics from the chained form — only mapped for an
  offset-less string literal, the one case this tool can statically confirm is safe).

Result at the time: `luxon-n8n` went from 2 to 7 of 84 rewritten; `dayjs-zenith-admin` showed
**no visible change** — nearly every real `.startOf(...)`/`dayjs.tz(...)` call in that specific
repo was still classified `AMBIGUOUS` by the Classifier before the adapter ever got a turn, or
passed a non-literal argument this tool couldn't safely confirm. That asymmetry was the direct
motivation for Milestone 16.

## Finding #3: the Classifier itself, plus two more real bugs it surfaced (Milestone 16)

Milestone 15 proved the Classifier — not the adapters — was the real ceiling on rewrite rate.
Auditing real AMBIGUOUS sites across all three repos found two safe, high-value signals the
Classifier never recognized:

- **A trailing `.isBefore(...)`/`.isAfter(...)`/`.isSame(...)` call** reveals exactly what a
  bare `<`/`>` comparison already does — classified as `Instant` (or whatever field-access
  independently indicates), same confidence tier as the existing bare-operator rule. Added
  `.isBefore`/`.isAfter`/`.isSame` adapter support to Day.js to match (Moment and date-fns
  already had it).
- **A trailing `.format(...)`/`.toFormat(...)` call's own format-string tokens** reveal
  `PlainDate` vs `PlainDateTime` — explicitly flagged as deliberately deferred as far back as
  Milestone 5 (`fixtures/*/03-chained-format.ts` exists in every adapter specifically because of
  this). Both dialects (Moment/Day.js's `YYYY`/`DD`-uppercase vs Luxon/date-fns's
  `yyyy`/`dd`-lowercase, including the lowercase-`d`-is-weekday trap in the first) are handled
  with a small, classifier-local tokenizer. Safe even when wrong: every adapter's own
  format-token translator independently re-verifies a token is actually available on the
  guessed type before rewriting, so a classifier mis-guess here can only ever produce a missed
  rewrite, never a silently-wrong one.

**Two more real bugs were found and fixed while building this, both via the real repos, neither
hypothetical:**

- Classifying date-fns's functional `format(date, fmt)` shape the same way risked reading
  `.year`/`.month`/`.day` off whatever `date` evaluates to at runtime if `date` is itself a
  nested, independently-scanned call (e.g. `format(addDays(parseISO(iso), 7), 'yyyy-MM-dd')`) —
  a plain JS `Date`'s `.year` is `undefined`, not a throw, so this would have silently produced
  `"undefined-undefined-undefined"`. Fixed by declining (staying `AMBIGUOUS`) whenever the
  receiver contains any parentheses at all — only a bare identifier/property access is trusted,
  the same shape the Coherence checker already knows how to flag if **its** origin is left
  unrewritten.
- A real `!parsed.isBefore(threshold)` in zenith-admin crashed: `.isBefore`/`.isAfter`/`.isSame`
  rewrite a `CallExpression` (binds as tightly as any operand) into a bare
  `compareFn(...) <op> 0` (a looser-binding `BinaryExpression`) — unparenthesized,
  `!compareFn(...) < 0` parses as `(!compareFn(...)) < 0`, not the intended
  `!(compareFn(...) < 0)`. This was **pre-existing in Moment and date-fns since Milestones 7/9**,
  just never triggered by any fixture or prior real-world run until this one. Fixed by wrapping
  the generated comparison in defensive parentheses in all three adapters that have this
  pattern (Moment, Day.js, date-fns).

**Concrete, honest result of re-running all three examples after every Milestone 16 fix:**

| Library | Before Milestone 16 | After |
| ------- | ------------------- | ----- |
| Moment  | 11.5%               | 31.0% |
| Day.js  | 9.1%                | 32.6% |
| Luxon   | 2.4%                | 8.3%  |

Luxon's smaller gain is itself informative: Luxon has no `.isBefore`/`.isAfter` methods (it
compares via bare operators, already covered), and n8n's workflow engine makes comparatively
little use of `.toFormat(...)` chains — the two signals Milestone 16 added. Moment's and
Day.js's far larger gains confirm the Classifier really was the dominant bottleneck for those
two, exactly as Milestone 15's asymmetry predicted.

## Finding #4: the `.diff(...)` -> Duration gap, and a hidden correctness bug behind it (Milestone 17)

Both Moment's and Day.js's "still manual review" samples kept surfacing the same root cause:
`moment(x).diff(...)`/`dayjs(x).diff(...)` was declining at the very first step —
`classification.guess` is always `Duration` for any chain containing `.diff(`, but `Duration` has
no Temporal "from" constructor to build the chain's ROOT from. `.diff(...)` is fundamentally
epoch-based (confirmed: `moment(x).diff(y)` depends only on each side's underlying instant, never
timezone/display mode), so the root is now anchored as an `Instant` instead whenever `.diff(...)`
is the first call after the constructor — unblocking the `.diff(...)` link handler itself, which
now also resolves its own argument when it's a literal `Date.now()`/`new Date()` or an inline
`moment(...)`/`dayjs(...)` call (no cross-site lookup attempted; a bare identifier argument still
correctly declines).

Making this dispatch path reachable for the first time also exposed a second, more serious issue
hiding behind it: `.diff(...)`'s own math (`.since(other).total({ unit, relativeTo: other })`)
unconditionally supplied `other` as `relativeTo` — but `relativeTo` must be a calendar type
(`PlainDate`/`PlainDateTime`/`ZonedDateTime`), and confirmed directly, passing an `Instant` throws
(`"Missing year"`). Worse: in both real repos, several already-"working" `.diff(...)` rewrites
turned out to be calling `.since()` on a receiver or operand that was _itself never rewritten_ —
still a real `moment`/`dayjs` object at runtime, which has no `.since()` method at all. These
would throw `TypeError` the instant the generated code actually ran; the only safety net was an
easy-to-miss coherence warning. Fixed by restricting the Instant-anchored path to exact-time units
(hours/minutes/seconds/milliseconds — the ones that never need `relativeTo`) and declining
outright, rather than rewriting-with-a-warning, whenever `.diff(...)`'s own argument isn't one of
the recognized, verifiably-safe shapes above.

**Concrete, honest result:**

| Library | Before Milestone 17 | After           | Net rewrites                                   |
| ------- | ------------------- | --------------- | ---------------------------------------------- |
| Moment  | 31.0% (27/87)       | 34.5% (30/87)   | +7 new, −4 corrected-to-decline                |
| Day.js  | 32.6% (179/549)     | 32.4% (178/549) | +3 new, −4 corrected-to-decline                |
| Luxon   | 8.3% (7/84)         | 8.3% (7/84)     | unchanged (no `.diff(...)` in the real sample) |

Day.js's rewrite _count_ went down — not a regression. Every one of the 8 corrected-to-decline
sites (4 in each repo) was the throwing-code bug above; the tool is now more conservative in
exchange for never generating code confirmed to crash. See each library's own README for the
exact diffs.

## Still-open gaps (not yet fixed, honestly documented)

- **Day.js**: `.startOf`/`.endOf` at `'hour'`/`'minute'`/`'second'` granularity (only
  `'day'`/`'month'`/`'year'` are mapped) — real code in zenith-admin uses `'hour'` granularity.
  `dayjs.tz(date, format, zone)` (the three-argument static form with an explicit parse format)
  isn't recognized at all.
- **`.diff(...)`'s argument has no cross-site resolution.** A bare identifier argument (e.g.
  `dayjs(x).diff(someVar, 'hour')`) always declines, even on the real occasions `someVar` was
  itself safely, independently rewritten elsewhere in the same file — this tool has no dataflow
  graph to confirm that (same limitation the Coherence checker's own docs already describe).
- **`.diff(...)` chains with an intervening call before it** (e.g.
  `dayjs(x).startOf('day').diff(y, 'day')`) still decline at root construction — Milestone 17's
  Instant-anchoring only applies when `.diff(...)` is the very first call after the constructor.
- **Coherence warnings** (a rewritten site depending on an un-rewritten origin) scale with the
  rewrite rate itself — more real rewrites means more real cross-site dependencies to review by
  hand; `plan`'s own coherence-warning output is where to look next on any of these three repos.

None of these are silently wrong — they all correctly fall through to manual review — but
they're real, concrete next milestones a hand-written fixture would never have surfaced.
