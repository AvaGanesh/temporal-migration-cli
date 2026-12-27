# temporal-migrate

A CLI that scans a JS/TS codebase for usages of **Moment**, **date-fns**, **Day.js**, and
**Luxon**, classifies each usage by the `Temporal` type it should become, and (eventually)
rewrites the call sites, injects a polyfill, and validates the result against a battery of
date edge cases before anything is applied. Every run produces a diff + report — the tool
never auto-commits a rewrite.

> **Status: early build.** Scanner, Classifier, Adapter+Rewriter, the Validation harness, and
> format-token translation are wired up for all four source libraries this tool originally set
> out to cover — **Luxon, Day.js, Moment, and date-fns**. See [Build status](#build-status)
> below for what's implemented vs. planned, including known correctness gaps the Validation
> harness surfaces.

## Why

`Temporal` is landing as the modern date/time API, and most JS/TS codebases have years of
accumulated Moment/date-fns/Day.js/Luxon call sites. Migrating by hand is tedious and
risky — this tool automates the mechanical parts (finding usages, guessing intent, rewriting)
while treating anything ambiguous as a hard stop for manual review rather than a silent guess.

## Build status

| Module                                 | Status                             | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| -------------------------------------- | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1. Scanner                             | ✅ Luxon, Day.js, Moment, date-fns | Finds import bindings, climbs full call chains into one `UsageSite`, follows reassigned variables, tags `flowContext` signals. Adding a library is one entry in `LIBRARY_MATCHERS` — date-fns needed nothing beyond that: its named-function imports and bare function calls already fit the existing generic import/chain-root logic exactly, confirmed rather than assumed (see [Known Limitations](#known-limitations)).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| 2. Classifier                          | ✅ library-agnostic                | Heuristic rule set: `UsageSite[] → Classification[]`, everything not confidently matched is flagged `AMBIGUOUS`. Pure text/regex heuristics, untouched from Milestone 2 through Milestone 15 — every adapter in between (Day.js, Moment, date-fns included) worked within what it already detected rather than extending it. **Milestone 16** finally extended it (trailing `.isBefore`/`.isAfter`/`.isSame` as a comparison signal, and a trailing `.format(...)`/`.toFormat(...)` literal's own tokens as a `PlainDate`/`PlainDateTime` signal) once `examples/` runs confirmed the Classifier, not the adapters, was the real ceiling on rewrite rate. For date-fns the text/regex design still has real teeth: see [Known Limitations](#known-limitations).                                                                                                                                                                                                                                                                                  |
| 3. Adapter system + Rewriter           | ✅ Luxon, Day.js, Moment, date-fns | `ParsedCallChain → RewriteRule \| ManualReviewFlag` lookup table + ts-morph rewrite, unified diff per file. See [Known Limitations](#known-limitations). `runRewriter` filters `UsageSite`s to `site.library === adapter.libraryName` (Milestone 6) — needed the moment a second library existed to scan alongside the first. `ParsedCallChain.resultUsage` (Milestone 7) adds one more AST-derived fact — how a chain's own result is syntactically consumed — needed by Moment's mutation-safety gating. **Milestone 10** added a library-agnostic post-pass, `resolveComparisonRewrites`, that rewrites whole bare relational comparisons (`a < b` → `Temporal.X.compare(a, b) < 0`) wherever both sides trace to the same confidently-rewritten Temporal type, and downgrades to manual review otherwise. **Milestone 11** fixed `fromISO(s).setZone(tz)`/`dayjs(s).tz(tz)`'s construction to route through `Instant.from(...).toZonedDateTimeISO(...)` instead of the bracketed-zone-requiring `ZonedDateTime.from(...).withTimeZone(...)`. |
| 4. Validation harness                  | ✅ Luxon, Day.js, Moment, date-fns | Two parts, both wired into the CLI's `validate --library <name>` command: a **coherence checker** (flags a rewritten site that reads a variable whose own origin was left un-rewritten) and an **execution-based battery** (runs real `luxon`/`dayjs`/`moment`/`date-fns` vs. real `Temporal` code over DST/leap-year/boundary seeds and reports disagreements). Findings in [Known Limitations](#known-limitations).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| 5. Polyfill & format-token translation | ✅ Luxon, Day.js, Moment, date-fns | Polyfill injection was already covered by Milestone 3's import management (swaps the source-library import for `temporal-polyfill`'s `Temporal`, reference-counted). `.toFormat(...)`/`.format(...)` (a safelisted set of numeric tokens per library's own token dialect) and `.toISODate()` translate to exact Temporal equivalents, confirmed byte-for-byte against the real library by the Validation harness. Everything else format/serialization-shaped stays manual-review — confirmed, not assumed, to have no exact equivalent. Scoped adapter-only throughout: the Classifier is untouched, so a chain with no _other_ confident signal still falls through to `AMBIGUOUS` before ever reaching the translator.                                                                                                                                                                                                                                                                                                                        |
| 6. date-fns / Day.js / Moment adapters | ✅ Day.js, Moment, date-fns        | All three done. Day.js (Milestone 6) went first — closest to Luxon's API shape (fluent, immutable). Moment (Milestone 7) needed its own mutation-safety gating. date-fns (Milestone 9) is structurally the most different (functional, not fluent) — done too, but with a real limit on how much of it the real pipeline can ever reach. See [Known Limitations](#known-limitations) for all three.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |

Full milestone-by-milestone plan lives in project history/planning docs, not checked into
the repo.

## Known Limitations

Two cross-cutting correctness bugs were found (one via probing while building Moment, one via
a deliberate re-audit afterward) and fixed; everything else below is either a deliberate,
documented scope boundary (falls through to manual review rather than guessing) or an
architectural tradeoff this tool makes on purpose. Nothing below is silently wrong — every item
either produces a `ManualReviewFlag` or is caught by the Validation harness.

### Fixed

- **Milestone 10 — bare `<`/`>`/`<=`/`>=` threw on Temporal values.** Temporal disallows
  implicit `valueOf()`-based comparison (`Temporal.Instant.from(a) < Temporal.Instant.from(b)`
  throws `TypeError`, confirmed the same for `PlainDate`/`ZonedDateTime`). Every adapter's own
  fixture 02 (`parsed < today`) was rewriting the operands but leaving the bare operator in
  place — a real runtime-throwing bug in already-shipped Luxon/Day.js/Moment code; date-fns
  inherited the same shape. Fixed by `resolveComparisonRewrites` in
  `packages/core/src/rewriter.ts`, a library-agnostic post-pass that rewrites the whole
  comparison into `Temporal.X.compare(a, b) <op> 0` wherever both sides trace to the same
  confidently-rewritten Temporal type, and downgrades to manual review otherwise. Covered by
  `packages/core/src/rewriter.test.ts` plus every adapter's e2e fixture 02.
- **Milestone 11 — `fromISO(s).setZone(tz)` / `dayjs(s).tz(tz)` threw for almost any realistic
  `s`.** The rewrite used to go through `Temporal.ZonedDateTime.from(s).withTimeZone(tz)`, but
  `ZonedDateTime.from` demands a _bracketed_ IANA zone identifier the source string never has —
  an offset alone isn't enough. Fixed in `adapter-luxon`/`adapter-dayjs`'s `index.ts` by routing
  through `Temporal.Instant.from(s).toZonedDateTimeISO(tz)` instead, which only needs an offset
  (confirmed by direct probing) — fixes every offset-bearing seed. An `s` with **no offset at
  all** still throws (see below — that part is by design, not a bug).
- **Milestone 14 — a prototype-pollution crash, found by running the real published package
  against real open-source code (see `examples/`).** `FIELD_GETTER_RENAME`/`METHOD_MAP`/
  `UNIT_TO_DURATION_KEY`/etc. in every adapter are plain object literals keyed by text scanned
  out of real source (a method name, a unit string). Plain objects inherit `Object.prototype`,
  so `table['valueOf']` silently returned the _inherited_ `Object.prototype.valueOf` function
  instead of `undefined` (confirmed: `({}).valueOf` is `[Function: valueOf]`) — real code
  calling `.valueOf()`/`.toString()` on a moment/dayjs/luxon value (both extremely common)
  spliced that function's stringified source directly into the rewritten output, which
  `ts-morph` then correctly rejected as a syntax error. Fixed in all four adapters via an
  `Object.hasOwn`-guarded lookup helper; regression tests cover `.valueOf()`/`.toString()`/
  `.constructor()`/`.hasOwnProperty()` in every adapter's `index.test.ts`.
- **Milestone 15 — expanded adapter mappings found missing by `examples/`.** Luxon's adapter now
  maps `DateTime.fromJSDate`/`fromMillis`/`fromHTTP`/`fromRFC2822` (confirmed instant-preserving —
  an explicit `{ zone }` only changes display, routed through
  `Temporal.Instant.fromEpochMilliseconds(...).toZonedDateTimeISO(...)`) and `DateTime.fromSQL`
  (confirmed **wall-clock-reinterpreting** instead — a `{ zone }` changes the resulting instant,
  routed through `Temporal.PlainDateTime.from(...).toZonedDateTime(...)`), plus `DateTime.local()`
  as an alias for `.now()`. Day.js's adapter now maps `.startOf('day'|'month'|'year')` (same
  `.with({...})` pattern already validated for Moment) and recognizes `dayjs.tz(date, zone)` (the
  timezone plugin's _static_ two-argument form — confirmed to have **different**,
  wall-clock-reinterpreting semantics from the chained `dayjs(date).tz(zone)` form, and only
  mapped for an offset-less string literal, since `Temporal.PlainDateTime.from` throws on a bare
  `Z` suffix and a non-literal argument can't be statically confirmed safe). All of it covered by
  new differential-battery cases against real Luxon/Day.js, not just unit tests.
  Concretely verified against `examples/luxon-n8n`: rewrites went from 2 to 7 of 84 real sites.
  `examples/dayjs-zenith-admin` saw no visible change despite the fix being independently
  verified correct — nearly every real `.startOf(...)`/`dayjs.tz(...)` call in that specific repo
  is still classified `AMBIGUOUS` before the adapter is ever consulted, or uses a non-literal
  `dayjs.tz` argument this tool can't safely confirm — concrete, repo-specific evidence that the
  Classifier, not the adapters, is this tool's real ceiling on rewrite rate (see below).
- **Milestone 16 — the Classifier itself, confirmed as the real ceiling, finally extended.**
  Added two new signals: a trailing `.isBefore(...)`/`.isAfter(...)`/`.isSame(...)` call (the
  same signal a bare `<`/`>` comparison already was) and a trailing `.format(...)`/`.toFormat(...)`
  call's own literal format-string tokens, tokenized per-dialect (Moment/Day.js's `YYYY`/`DD`
  vs. Luxon/date-fns's `yyyy`/`dd`) to distinguish `PlainDate` from `PlainDateTime`. Concretely
  verified: `examples/moment-rocketchat` went from 11.5% (10/87) to 31.0% (27/87) rewritten,
  `examples/dayjs-zenith-admin` from 9.1% (50/549) to 32.6% (179/549) — `examples/luxon-n8n` was
  unaffected (Luxon has no `.isBefore`/`.isAfter`, and n8n's `.toFormat()` calls rarely carry a
  bare literal). Building this surfaced three further real bugs, all fixed in the same pass:
  (1) date-fns's functional `format(date, fmt)` shape has no adapter-side safety net the
  chaining libraries get for free when `date` is itself a nested call expression (e.g.
  `format(addDays(parseISO(iso), 7), 'yyyy-MM-dd')`) — the receiver is a separate, independently
  scanned site whose rewrite status isn't checked, so classifying on the trailing tokens alone
  risked `addDays(...).year` against a plain JS `Date` (`.year` is `undefined`, not a throw) —
  fixed by declining to classify whenever the date-fns receiver contains any parentheses at all;
  (2) `.isBefore`/`.isAfter`/`.isSame` rewrites replace a tightly-binding `CallExpression` with a
  loosely-binding `BinaryExpression` (`compareFn(...) <op> 0`) — unparenthesized, a real
  `!parsed.isBefore(threshold)` in `examples/dayjs-zenith-admin` crashed the tool (`ts-morph`
  correctly refused the corrupt tree rather than mis-parenthesize it); confirmed **pre-existing
  in Moment and date-fns since Milestones 7/9**, just never triggered before this real-world run
  — fixed by wrapping all three adapters' comparison rewrites in defensive parentheses;
  (3) `dayjs.tz(date, format, zone)`'s three-argument static form (an explicit parse format
  between the date and zone) was silently mishandled by a naive two-element destructure that
  treated the middle `format` string as the zone — fixed with an explicit argument-count guard.
  See `examples/dayjs-zenith-admin/README.md` and `examples/moment-rocketchat/README.md` for the
  full real-world diffs.
- **Milestone 17 — the `.diff(...)` -> `Duration` gap, and a hidden correctness bug behind it.**
  `moment(x).diff(...)`/`dayjs(x).diff(...)` declined immediately at root construction:
  `classification.guess` is always `Duration` for any chain containing `.diff(`, but `Duration`
  has no Temporal "from" constructor to build the root from. `.diff(...)` is fundamentally
  epoch-based (confirmed: it depends only on each side's underlying instant, never
  timezone/display mode), so the root is now anchored as an `Instant` instead whenever
  `.diff(...)` is the very first call after the constructor — and `.diff(...)`'s own argument is
  resolved when it's a literal `Date.now()`/`new Date()` or an inline
  `moment(...)`/`dayjs(...)` call (no cross-site lookup; a bare identifier still declines).
  Making this dispatch path reachable for the first time exposed a second, more serious issue:
  the `.diff(...)` link handler unconditionally supplied its argument as Duration's `relativeTo`
  — confirmed to throw (`"Missing year"`) when that argument is an `Instant`, which `relativeTo`
  never accepts. Worse, several already-"working" `.diff(...)` rewrites in both real example
  repos turned out to call `.since()` on a receiver or operand that was itself never rewritten —
  still a real `moment`/`dayjs` object at runtime with no `.since()` method — code that would
  throw `TypeError` the instant it ran, previously caught only by an easy-to-miss coherence
  warning. Fixed by restricting the Instant-anchored path to exact-time units
  (hours/minutes/seconds/milliseconds, the only ones that never need `relativeTo`) and declining
  outright — rather than rewriting-with-a-warning — whenever the argument isn't one of the
  recognized, verifiably-safe shapes above. Concretely verified: `examples/moment-rocketchat`
  went from 31.0% (27/87) to 34.5% (30/87) — 7 new rewrites, 4 corrected to decline.
  `examples/dayjs-zenith-admin` went from 32.6% (179/549) to 32.4% (178/549) — 3 new rewrites, 4
  corrected to decline; the lower raw count is a deliberate correctness tradeoff, not a
  regression (every corrected site was the throwing-code bug above). `examples/luxon-n8n` was
  unaffected — n8n's sample has no real `.diff(...)` call. See `examples/README.md`'s own
  Finding #4 and each library's example `README.md` for the full real-world diffs.
- **Milestone 18 — Luxon's `fromISO`/`fromHTTP`/`fromRFC2822` inline options object, and
  Temporal's missing `.isValid`.** Two previously-flagged, real bugs from `examples/luxon-n8n`:
  (1) `DateTime.fromISO(str, { zone, setZone })` — an inline options object passed directly as
  `fromISO`'s own second argument, as opposed to the already-handled _chained_ `.setZone(...)`
  form — used to be joined verbatim into whatever constructor the overall guess picked (e.g.
  `Temporal.ZonedDateTime.from(str, { zone, setZone })`, where that second argument means
  overflow behavior, not a zone). Fixed for the unambiguous `{ zone }`/`{ zone, setZone: false }`
  shape (same `Temporal.Instant.from(str).toZonedDateTimeISO(zone)` pattern Milestone 11 already
  established); `{ zone, setZone: true }` is genuinely runtime-dependent (confirmed: Luxon
  ignores `zone` entirely whenever `str` itself carries an offset, using a fixed-offset zone
  derived from `str` instead — unresolvable statically) and now correctly declines instead of
  guessing. The identical risk was found (and fixed the same way) in `fromHTTP`/`fromRFC2822`,
  which can also carry their own offset (RFC2822 dates always have one; HTTP dates are always
  GMT) — `fromJSDate`/`fromMillis` don't need this check, since a JS `Date`/epoch-ms input never
  has an "own offset" for `setZone` to mean anything. (2) Temporal has no `.isValid` property at
  all (confirmed: `undefined`, not `false`) — Luxon's common `fromX(...); if (result.isValid) {
... }` lenient-parsing idiom silently becomes always-falsy after any constructor rewrite. Not
  fixable at the rewrite level (Temporal's design is throw-or-succeed, not "return a non-throwing
  invalid object"), so instead **detected**: the Coherence checker now flags any rewritten site
  whose `flowContext` already recorded a `chained-call:isValid` tag (the Scanner's existing
  per-property-read tagging, used unchanged) as a new `'isvalid-after-rewrite'` warning kind.
  Concretely verified against `examples/luxon-n8n`: the exact previously-buggy
  `DateTime.fromISO(dateString, { zone: defaultZone, setZone: true })` site now correctly
  declines, and all 5 real `.isValid`-after-rewrite sites in that repo are now flagged by name.
- **Milestone 19 — Luxon's `fromSQL(str, { zone })` ZonedDateTime rewrite silently computed the
  WRONG instant whenever `str` itself carried its own offset.** Found while auditing the exact
  same `setZone` risk class as Milestone 18's other fixes. Confirmed by direct probing: real
  Luxon's `fromSQL(str, { zone })` (no `setZone`) parses `str`'s own offset first and only then
  redisplays in `zone` (instant-preserving) — but this adapter's old rewrite,
  `Temporal.PlainDateTime.from(str).toZonedDateTime(zone)`, **silently discarded any trailing
  offset in `str`** (`Temporal.PlainDateTime.from('... +02')` parses as if the `+02` weren't
  there at all) and then wall-clock-reinterpreted the remaining fields as being in `zone` — a
  _different instant_ than Luxon's (confirmed: a 7-hour discrepancy for a `+02`-offset seed
  against `America/New_York`). Pre-existing since Milestone 15. Fixed: since this tool can't
  inspect a variable's runtime content, only a **literal** `str` can be checked for a trailing
  offset/`Z` (same `isQuotedStringLiteral` + offset-suffix pattern adapter-dayjs's `mapStaticTz`
  already established for an analogous risk) — a literal WITH an offset now routes through
  `Temporal.Instant.from(str).toZonedDateTimeISO(zone)` instead (confirmed: Temporal's parser
  accepts the SQL space separator here too); a literal with none keeps the original rewrite;
  anything else (a variable/expression — the common real-world shape) declines rather than guess
  which case applies. Covered by a new differential-battery case (zero mismatches against real
  Luxon for both a `+02`-offset and a `Z`-suffixed seed).

### Found, not yet fixed (real bugs, flagged rather than silently shipped)

Nothing currently open in this category — every real bug found so far (Milestones 14, 16, 18, 19) has either been fixed or, where a rewrite-level fix isn't possible (`.isValid`), detected
and flagged as a Coherence warning instead.

### Architectural, by design (not bugs — no fix planned)

- **Cross-site coherence is a heuristic, not real dataflow.** The Coherence checker
  (`packages/core/src/coherence.ts`) matches "nearest preceding same-name site per file," which
  can misattribute two unrelated variables that happen to share a name. Same tradeoff underlies
  Moment's mutation-aliasing check (`ParsedCallChain.resultUsage`): an unrewritten mutating call
  assigned to a different variable, returned, or chained further is always flagged for manual
  review rather than traced, because confirming it's actually safe would need a real dataflow
  graph this project has deliberately never built.
- **An ISO string with no offset/zone at all can't be safely converted.** Luxon's `setZone`/
  Day.js's `tz`/Moment's `.local()` on an offset-less string implicitly assume the _system_
  timezone; this tool never guesses that (same reasoning, three different libraries) — these
  stay manual-review rather than embedding an assumption nobody asked for.
- **Temporal validates more strictly than the source libraries.** `Temporal.PlainDate.from(...)`
  throws on a calendar-invalid date (e.g. Feb 29 in a non-leap year) where Luxon's `fromISO`
  returns a non-throwing value with `isValid: false` — a real behavior difference the Validation
  harness surfaces (`packages/adapter-luxon/src/battery.ts`), not something a rewrite can paper
  over without changing error-handling semantics.
- **The Classifier is pure text/regex** (Milestone 16 extended its rule set, but never gave it
  AST/ts-morph access) — this has real teeth for date-fns specifically: every Classifier rule is
  built around literal dot-chain text (`.diff(`,
  `.setZone(`, `.year`), and date-fns's functional style (`addDays(d, 7)`, never `d.addDays(7)`)
  has no dots to match at all. Of 10 usage sites across date-fns's 6 fixtures, exactly **1**
  reaches a confident classification, and even that one (`parsed < new Date()`) can't be
  rewritten — `new Date()` is never scanned, so the Milestone 10 fix correctly downgrades it to
  manual review. Net result: date-fns's fixture corpus rewrites **zero** of its 10 sites end to
  end, even though every date-fns function the adapter maps is independently verified sound
  (`index.test.ts` + a 0-mismatch differential battery). Same root cause explains why
  `.toFormat(...)`/`.format(...)` translation (Milestone 5, lives entirely in each adapter, not
  the Classifier) only fires when some _other_ signal in the same chain already classified it
  confidently — a chain whose only clue is the format string itself still falls through to
  `AMBIGUOUS`.

### Narrow mechanical gaps (fall through to manual review, not guessed)

Confirmed by running each real library against `temporal-polyfill` side by side — see each
adapter's own `index.ts` header comment and `battery.ts` for the full probing detail behind
every item below:

- **Luxon** — `Interval` has no direct Temporal equivalent. Serialization methods beyond
  `.toFormat(...)`/`.toISODate()` (`.toISO`, `.toISOTime`, `.toLocaleString`, `.toHTTP`,
  `.toRFC2822`, `.toSQL`, `.toString`) have no exact Temporal equivalent.
- **Day.js** — `quarter`/`quarters`/`Q` duration units (Temporal's `Duration` has no quarter
  unit). Bare `.utc()` (no mapping attempted — unlike `.tz(zone)`, it would need to pick between
  an `Instant`- or `ZonedDateTime`-shaped result depending on the classifier's guess).
  `.toISOString()`/`.toJSON()`/`.toString()`/`.toDate()`/`.calendar(...)`. `.startOf`/`.endOf` at
  `'hour'`/`'minute'`/`'second'` granularity (only `'day'`/`'month'`/`'year'` are mapped, matching
  Moment's exact scope) — a real gap `examples/dayjs-zenith-admin` surfaced, not yet implemented.
  `dayjs.tz(date, format, zone)` (the three-argument static form with an explicit parse format)
  isn't recognized at all — only the two-argument static form is.
- **Moment** — `.local()` (system timezone, never guessed — see above). `.endOf(...)` (computing
  the exact last instant of a period — month length, leap years, the `.999` ms boundary — is a
  harder, separately-riskier problem than this adapter's mutation-safety scope, not validated
  with enough confidence to ship). `.set('day'|'days', ...)` (ambiguous with weekday) and the
  object-literal multi-field `.set({...})` form. `.isSame(other, unit)`'s 2-arg granularity form.
- **date-fns** — `endOf*` (same reasoning as Moment's `.endOf`). `differenceInCalendarWeeks`.
  `setDay` (shifts the date within the week, not a simple field write). `parse` (custom format
  string, like Moment's/Day.js's multi-arg constructor). Anything chained directly onto a
  date-fns call (date-fns never chains in the first place).

Gaps found specifically by running the real published package against real open-source
repositories (`examples/`, not the fixture corpus) — see `examples/README.md` for the full
writeup, including what Milestones 15, 16, and 17 fixed from this same list: **Day.js**'s
adapter still has no `.startOf`/`.endOf` mapping at `'hour'`/`'minute'`/`'second'` granularity,
and doesn't recognize `dayjs.tz(date, format, zone)` (the three-argument static form with an
explicit parse format). Bare `.diff(...)` classified `Duration` (Milestone 17, Moment and Day.js
only — **date-fns** never chains, so this never applied there) now rewrites when its argument is
a literal `Date.now()`/`new Date()` or an inline `moment(...)`/`dayjs(...)` call and the unit is
exact-time; a bare identifier argument (e.g. `moment(x).diff(someVar, 'hour')`) still declines —
confirmed in both `examples/moment-rocketchat` and `examples/dayjs-zenith-admin` to be the
single largest remaining class of real `.diff(...)` manual-review sites, needing a real
cross-site dataflow resolution this project has deliberately never built (same limitation as the
Coherence checker's own "nearest preceding same-name site" heuristic). Milestone 16's Classifier
extension (not an adapter change) is what actually moved these two repos' rewrite rates the
furthest — **Rocket.Chat** 11.5%→31.0%→34.5%, **zenith-admin** 9.1%→32.6%→32.4% (Milestone 17's
own net effect here was slightly negative in raw count — 3 new rewrites traded for 4 corrected
to decline, a deliberate correctness tradeoff, not a regression) — confirming the Classifier,
not these remaining adapter gaps, was the dominant bottleneck; **n8n** (Luxon) stayed at 8.3%,
unaffected by either Milestone 16 or 17 (no real `.isBefore`/`.diff(...)` call shape in the
sample).

## Packages

```
temporal-migrate/
├── packages/
│   ├── core/              # scanner.ts, classifier.ts, rewriter.ts, shared types — the
│   │                       # library-agnostic engine
│   ├── adapter-luxon/     # Luxon -> Temporal mapping table (LibraryAdapter implementation)
│   ├── adapter-dayjs/     # Day.js -> Temporal mapping table (LibraryAdapter implementation)
│   ├── adapter-moment/    # Moment -> Temporal mapping table (LibraryAdapter implementation)
│   ├── adapter-date-fns/  # date-fns -> Temporal mapping table (LibraryAdapter implementation)
│   └── cli/               # commander-based CLI wrapping core + each adapter
├── fixtures/
│   ├── luxon/      # sample source files USING Luxon — input for the scanner/classifier/
│   │                # rewriter tests, not tests themselves (packages/*/src/*.test.ts are)
│   ├── dayjs/      # same idea, for Day.js
│   ├── moment/     # same idea, for Moment
│   └── date-fns/   # same idea, for date-fns
├── examples/       # the published package run against real open-source repos (one per
│                    # object-oriented source library) — see examples/README.md
└── .github/workflows/ci.yml
```

`core` is deliberately kept library-agnostic: adding a new source library means adding a new
`packages/adapter-*` package and a `fixtures/<library>/` set, plus one entry in the Scanner's
`LIBRARY_MATCHERS` and the CLI's adapter registry — not touching the classifier or rewriter
internals. Day.js (Milestone 6) was the first adapter built after Luxon, and it confirmed that
promise: the Rewriter needed exactly one fix (filtering `UsageSite`s by `site.library`, since
nothing had ever scanned two libraries' worth of sites in one run before), and the Classifier
needed none. Moment (Milestone 7) needed one more small, generic Rewriter addition —
`ParsedCallChain.resultUsage` — but still no Classifier changes at all. date-fns (Milestone 9)
pushed on that promise harder than any adapter before it — structurally the most different
source library yet (functional, not fluent) — and it held too: zero Scanner or Classifier
changes, even though the Classifier's text-pattern design means it can barely see date-fns at
all (see [Known Limitations](#known-limitations)).

## Getting started

Requires Node ≥20 and [pnpm](https://pnpm.io/) (`npm install -g pnpm` if you don't have it).

```bash
pnpm install
pnpm -r build
pnpm -r test
```

### CLI

```bash
# from the repo root, after building
node packages/cli/dist/index.js scan fixtures/luxon --json report.json
node packages/cli/dist/index.js plan fixtures/luxon --json plan.json
node packages/cli/dist/index.js validate fixtures/luxon --json validate.json

# plan/validate default to --library luxon; pass --library dayjs, moment, or date-fns instead
node packages/cli/dist/index.js plan fixtures/dayjs --library dayjs
node packages/cli/dist/index.js validate fixtures/moment --library moment
node packages/cli/dist/index.js validate fixtures/date-fns --library date-fns
```

`scan` prints a per-library/per-file usage summary and optionally writes the raw
`UsageSite[]` JSON — it scans for every library the Scanner knows about (Luxon, Day.js, Moment,
and date-fns) in one pass. `plan` and `validate` instead target exactly one library per invocation via
`--library` (default `luxon`): the full scan → classify → rewrite pipeline only ever runs one
adapter at a time, and `UsageSite`s belonging to a different library are silently excluded from
that run rather than fed into the wrong adapter. `plan` prints a unified diff per file plus the
manual-review list and the coherence warnings, as a dry run — it never writes to disk.
`validate` runs the same pipeline's coherence check plus the adapter's execution-based
edge-case battery (DST, leap years, boundaries — the battery is independent of the scanned
path, since it tests the adapter's mapping table itself, not anything found by the scan).
`apply` (actually writing the rewrite to disk, gated on validation) doesn't exist yet.

## Development

```bash
pnpm build          # tsc -b in every package
pnpm test           # vitest in every package
pnpm lint           # eslint .
pnpm lint:fix
pnpm format          # prettier --write .
pnpm format:check    # prettier --check . (what CI runs)
```

CI (`.github/workflows/ci.yml`) runs `install → format:check → lint → build → test → bundle
the CLI → smoke-test the bundle standalone` on every push and PR to `main`.

## Publishing

Only `packages/cli` is ever published, as the unscoped npm package **`temporal-migrate`**.
`packages/core` and all four `packages/adapter-*` packages are internal (`"private": true`) —
they're never published on their own; the only way code can be published from this monorepo is
bundled into the `temporal-migrate` CLI artifact.

That's a deliberate choice, not the only valid one: these 5 packages are already structured as
independently-importable libraries (each with its own `exports`), so publishing them separately
under an `@temporal-migrate/*` npm scope was a real option. It would need claiming that scope on
npm and keeping 6 package versions in sync on every release; bundling avoids both, at the cost
of the adapters not being independently reusable outside this CLI.

`npm install -g temporal-migrate`/`npx temporal-migrate` must work with **zero** dependency on
the internal workspace packages — a consumer installing from npm has no `node_modules` symlinks
back into this repo. `packages/cli/scripts/bundle.mjs` (esbuild) inlines `core` and all four
adapters into one `dist/index.js`; every third-party runtime dependency (`commander`,
`ts-morph`, `diff`, `temporal-polyfill`, `luxon`, `dayjs`, `moment`, `date-fns`) stays external
and installs normally via `temporal-migrate`'s own `dependencies`. The root `LICENSE` and a
separate, npm-facing `packages/cli/README.md` (not the full monorepo architecture doc you're
reading now) are copied/kept in `packages/cli/` so they ship in the published tarball.

```bash
pnpm --filter temporal-migrate run bundle   # rebuilds every package, then bundles the CLI
node packages/cli/dist/index.js --help      # sanity-check the standalone artifact
cd packages/cli
npm login                                   # one-time, interactive
npm publish                                 # prepublishOnly re-runs the bundle automatically
```

## Non-goals (v1)

- No `js-joda` or third-party Day.js plugin ecosystem support beyond relative-time/timezone/UTC.
- No automatic rewriting of relative-time strings ("2 hours ago") — flagged for
  `Intl.RelativeTimeFormat`, not auto-migrated.
- No automatic migration of locale-dependent formatting beyond best-effort token translation.
- No React Native / non-Node runtime support (polyfill injection assumes Node or a bundler).
- The tool never writes files without an explicit `--apply`.
