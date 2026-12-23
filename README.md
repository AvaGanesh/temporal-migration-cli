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

| Module                                 | Status                             | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| -------------------------------------- | ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Scanner                             | ✅ Luxon, Day.js, Moment, date-fns | Finds import bindings, climbs full call chains into one `UsageSite`, follows reassigned variables, tags `flowContext` signals. Adding a library is one entry in `LIBRARY_MATCHERS` — date-fns needed nothing beyond that: its named-function imports and bare function calls already fit the existing generic import/chain-root logic exactly, confirmed rather than assumed (see the date-fns known-gaps section).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| 2. Classifier                          | ✅ library-agnostic                | Heuristic rule set: `UsageSite[] → Classification[]`, everything not confidently matched is flagged `AMBIGUOUS`. Pure text/regex heuristics, untouched since Milestone 2 — every later adapter (Day.js, Moment, date-fns included) works within what it already detects rather than extending it. For date-fns this has real teeth: see the known-gaps section below.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| 3. Adapter system + Rewriter           | ✅ Luxon, Day.js, Moment, date-fns | `ParsedCallChain → RewriteRule \| ManualReviewFlag` lookup table + ts-morph rewrite, unified diff per file. Known gaps below. `runRewriter` filters `UsageSite`s to `site.library === adapter.libraryName` (Milestone 6) — needed the moment a second library existed to scan alongside the first. `ParsedCallChain.resultUsage` (Milestone 7) adds one more AST-derived fact — how a chain's own result is syntactically consumed — needed by Moment's mutation-safety gating below; Luxon/Day.js/date-fns ignore it. **Milestone 10** added a library-agnostic post-pass, `resolveComparisonRewrites`, that rewrites whole bare relational comparisons (`a < b` → `Temporal.X.compare(a, b) < 0`) wherever both sides trace to the same confidently-rewritten Temporal type, and downgrades to manual review otherwise — fixing the cross-cutting throwing-comparison gap previously documented below. |
| 4. Validation harness                  | ✅ Luxon, Day.js, Moment, date-fns | Two parts, both wired into the CLI's `validate --library <name>` command: a **coherence checker** (flags a rewritten site that reads a variable whose own origin was left un-rewritten) and an **execution-based battery** (runs real `luxon`/`dayjs`/`moment`/`date-fns` vs. real `Temporal` code over DST/leap-year/boundary seeds and reports disagreements). Findings below.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| 5. Polyfill & format-token translation | ✅ Luxon, Day.js, Moment, date-fns | Polyfill injection was already covered by Milestone 3's import management (swaps the source-library import for `temporal-polyfill`'s `Temporal`, reference-counted). `.toFormat(...)`/`.format(...)` (a safelisted set of numeric tokens per library's own token dialect) and `.toISODate()` translate to exact Temporal equivalents, confirmed byte-for-byte against the real library by the Validation harness. Everything else format/serialization-shaped stays manual-review — confirmed, not assumed, to have no exact equivalent. Scoped adapter-only throughout: the Classifier is untouched, so a chain with no _other_ confident signal still falls through to `AMBIGUOUS` before ever reaching the translator.                                                                                                                                                                                |
| 6. date-fns / Day.js / Moment adapters | ✅ Day.js, Moment, date-fns        | All three done. Day.js (Milestone 6) went first — closest to Luxon's API shape (fluent, immutable). Moment (Milestone 7) needed its own mutation-safety gating (known gaps below). date-fns (Milestone 9) is structurally the most different (functional, not fluent) — done too, but with a real limit on how much of it the real pipeline can ever reach (known gaps below).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |

Full milestone-by-milestone plan lives in project history/planning docs, not checked into
the repo.

### Known gaps, now caught systematically by the Milestone 4 Validation harness

Milestone 3's hand-checking surfaced two risks that were left as documented risk rather than
fixed, because catching this class of drift systematically is exactly what the Validation
harness is for. Both are now flagged automatically by `validate`, plus a third the battery
found on its own:

- **Cross-site coherence.** A usage site can be confidently classified and rewritten even
  when the variable it operates on was left un-rewritten (`AMBIGUOUS`) at its own origin.
  The **coherence checker** (`packages/core/src/coherence.ts`) flags this: running `validate`
  against the fixtures reports 3 warnings, all in `fixtures/luxon/05-diff-duration.ts` (both
  `start` and `end` feeding `end.diff(start, 'days').days` → `end.since(start).total('days')`)
  and `06-reassignment.ts` (`dt.setZone('utc')` depending on the un-rewritten
  `dt.plus({ days: 1 })`). It's a heuristic (identifier-token matching per file, not real
  dataflow/scope resolution), not a real dataflow graph — documented in the module itself.
- **`Temporal.Instant.from(...)` / `Temporal.ZonedDateTime.from(...)` assume an offset the
  source string may not have.** Both throw at runtime if the ISO string lacks a UTC
  offset/bracketed zone; Luxon's `fromISO`/`setZone` don't require one. The **execution-based
  battery** (`packages/adapter-luxon/src/battery.ts`) confirms this by actually running both
  sides: offset-less seeds for `Instant` and `ZonedDateTime` disagree (the new side throws,
  the old side doesn't), and separately every realistic `ZonedDateTime` seed disagrees
  regardless of offset, because `withTimeZone` never embeds the bracketed IANA zone
  `Temporal.ZonedDateTime.from` requires.
- **New: `Temporal.PlainDate.from(...)` throws on a calendar-invalid date** (e.g. Feb 29 in a
  non-leap year), where Luxon's `fromISO` instead returns a non-throwing value with
  `isValid: false`. Not previously documented — the battery found this on its own.

See `fixtures/luxon/05-diff-duration.ts`, `06-reassignment.ts`, `02-parse-and-compare.ts`, and
`04-timezone.ts` for the coherence examples, and `packages/adapter-luxon/src/battery.ts` for
the full seed list backing the execution-based findings.

### Known gaps in the Milestone 6 Day.js adapter

All confirmed by running real `dayjs` (plus `temporal-polyfill`) side by side, not assumed —
see `packages/adapter-dayjs/src/index.ts`'s header comment and `battery.ts` for the full detail:

- **`.month()` is zero-indexed** (0 = January); Temporal's `.month` is one-indexed. Reading it
  translates to `(x.month - 1)`, not a bare rename — confirmed, not a guess.
- **`.date()` vs `.day()` is a trap, but a smaller one than it first looks.** `.date()` (day of
  month) renames cleanly to Temporal's `.day`. `.day()` is the _weekday_ (0=Sun..6=Sat) — a
  different field, which first looks like a different numbering scheme from Temporal's
  `.dayOfWeek` (1=Mon..7=Sun) too. It isn't: Mon–Sat are numerically identical both ways: only
  Sunday differs (0 vs 7), so `(x.dayOfWeek % 7)` is an exact translation, confirmed across a
  full week in the battery — not a manual-review punt.
- **`.diff(other, unit)` truncates toward zero by default** (confirmed via `Math.trunc`, not
  `Math.floor` — matters for negative differences), unlike Luxon's `.diff(...).unit`, which is
  a float. The rewrite wraps `.since(other).total(...)` in `Math.trunc(...)` to match. A unit
  isn't required by dayjs (`.diff(other)` alone defaults to milliseconds) — the adapter
  reproduces that default rather than treating a missing unit as an error.
- **`.total(...)` needs an explicit `relativeTo`** for calendar units (months/years/weeks are
  variable-length) — the Duration from two `PlainDate`s' `.since()` doesn't carry one on its
  own. Luxon's adapter never hit this because it only ever collapses an exact-matching-unit
  `.diff(x,'days').days` shape (always `'days'`, never a calendar unit); this adapter supports
  `.diff(other, ANY unit)`, so it always supplies `relativeTo: other` — a real bug this
  milestone's own battery caught before it shipped, not a hand-checked claim.
- **`.tz(zone)` inherits the already-documented `ZonedDateTime.from` bracketed-zone gap** (same
  one Luxon's `.setZone` has) — not new, confirmed to reproduce identically. Bare `.utc()` has
  no mapping attempted at all (falls to manual-review): unlike `.tz(zone)`, a correct mapping
  would need to pick between an `Instant`- or `ZonedDateTime`-shaped result depending on the
  classifier's guess, which isn't a single rename.
- **`.add`/`.subtract`/`.diff` unit strings are normalized through a safelist** (full
  word/plural/single-letter shorthand, case-sensitive — lowercase `m` is minute, uppercase `M`
  is month). `quarter`/`quarters`/`Q` is deliberately excluded: Temporal's `Duration` has no
  quarter unit, and "3 months" isn't a safe mechanical rename to attempt here.
- **Same adapter-only scoping as Milestone 5**: the Classifier is untouched, so e.g.
  `fixtures/dayjs/03-chained-format.ts`'s `dayjs().add(7, 'day').format('YYYY-MM-DD')` (no
  other classifying signal) still falls through to `AMBIGUOUS`.

### Known gaps in the Milestone 7 Moment adapter

Moment's defining characteristic is what Luxon and Day.js never had to deal with: almost every
date-manipulation method **mutates the receiver in place** and returns the same object
(confirmed: `a.add(1, 'day') === a`). Temporal has no mutating equivalent at all, so a new,
purely AST-derived fact — `ParsedCallChain.resultUsage` (`'discarded' | 'reassigned-same-name'
| 'other'`, computed in `packages/core/src/rewriter.ts`'s `parseCallChain`) — gates every
mutating method (`.add`/`.subtract`/`.set`/`.startOf`/`.utc`, the setter-overloaded field
methods):

- **`x = x.method(...)`** (Moment's own idiom for "I know this mutates") → `resultUsage:
'reassigned-same-name'` → translated confidently onto Temporal's immutable style.
- **A bare statement, result discarded** (`x.method(...);`) → translating and dropping the
  result would silently lose the mutation → manual review.
- **Assigned to a different variable, returned, or chained further** → the original receiver
  could still be read elsewhere expecting the mutation's effect (Moment's real aliasing
  semantics) → manual review. Detecting whether that's actually true would need real dataflow
  analysis, which this project has deliberately never built — the Coherence checker makes the
  same call for the same reason, and in practice the two mechanisms catch the same risk from
  different angles: see `fixtures/moment/07-unsafe-new-variable.ts`, where the Coherence
  checker _independently_ flags `advanced.year()` depending on the un-rewritten `dt.add(...)`.

Other things confirmed by running real `moment` + `temporal-polyfill` (not assumed) — see
`packages/adapter-moment/src/index.ts`'s header comment for the full list:

- `.year()`/`.month()`/`.date()`/`.day()`/etc. are the exact same overloaded
  getter-when-no-args / setter-when-one-arg methods as Day.js (Day.js's API was explicitly
  modeled on Moment's) — same zero-indexed `.month()`, same `.date()` (day of month) vs
  `.day()` (weekday) distinction and `(x.dayOfWeek % 7)` translation, same `.diff(...)`
  truncation-toward-zero and `relativeTo` requirement.
- `.clone()` (Moment's own workaround for its mutation) is simply dropped — Temporal values are
  already immutable, so cloning one is a no-op.
- `.utc()`/`.local()` **mutate** (unlike Day.js's immutable `.tz()`) — confirmed, not assumed.
  `.utc()` is gated like `.add`; `.local()` has no mapping attempted (the dynamic "system
  timezone" is a different, unscoped risk).
- `.startOf('day'|'month'|'year')` is gated and translated via `.with({...})`; `.endOf(...)` is
  never translated — computing the exact last instant of a period (month length, leap years,
  the `.999` millisecond boundary) is a harder, separately-riskier translation problem than the
  mutation question this milestone is about, and wasn't validated with enough confidence to
  ship here.
- `.isBefore`/`.isAfter`/`.isSame` (non-mutating comparisons) translate through the relevant
  Temporal type's static `.compare(...)` method, never a bare operator — because, as it turns
  out, **Temporal objects throw on implicit `<`/`>`** (see the Milestone 10 fix below, which
  this discovery led to). `.isSame(other, unit)` (the 2-arg granularity form) has different
  semantics than equality and isn't translated.
- `.set(unit, value)` single-field form is gated and translated via `.with({...})`; the unit
  `'day'`/`'days'` (ambiguous with weekday) and the object-literal multi-field form are both
  left as manual review.

### Known gaps in the Milestone 9 date-fns adapter — and a real limit on what it can reach

date-fns is structurally different from every other adapter here: it's **functional, not
fluent** — `addDays(date, 7)`, never `date.addDays(7)`. Confirmed by tracing `parseCallChain`'s
actual behavior (not assumed): a bare call like `addDays(d, 7)` decomposes to
`rootText: 'addDays'` with a single link `{ method: '', args: [d, 7] }` — the exact same
"bare call" shape already used for `dayjs()`/`moment()`'s own constructor calls. That meant
dispatching on the function name itself needed **zero Scanner or core changes** — the existing
convention already fit, confirmed by running the real pipeline, not assumed.

The real consequence of the functional style isn't in this adapter, though — it's in the
Classifier (deliberately left untouched, same policy as every adapter since Milestone 5). Every
Classifier rule is a text pattern built around dot-chains: a literal `.diff(`, `.setZone(`, a
literal `.year` substring, `variable.propertyName` for the "chained-call" flow signal. **None
of those can ever match date-fns**: `differenceInDays(a, b)`, `getYear(d)`, and every other
date-fns call have no dot before the name at all. Confirmed by running the full fixture corpus
through the real pipeline: of 10 usage sites across 6 fixtures, exactly **1** reaches a
confident classification — `fixtures/date-fns/02-parse-and-compare.ts`'s `parsed < new Date()`,
via the same relational-comparison path every other adapter's fixture 02 already uses — but
even that one site still can't be rewritten: since `new Date()` is never scanned, the Milestone
10 comparison fix (below) correctly downgrades it to manual review rather than shipping a
comparison that throws, so this fixture set rewrites **zero** of its 10 sites end to end. Every
other fixture — including `03-chained-format.ts`'s nested `addDays`/`format` calls and
`04-diff-duration.ts`'s `differenceInDays(end, start)` (which, unlike Luxon/Day.js/Moment's
literal `.diff(` match, the Classifier's `DURATION_PATTERN` never matches by name) — stays
`AMBIGUOUS`, not because the adapter can't map them, but because the Classifier never gets the
chance to hand them over. `fixtures/date-fns/03-chained-format.ts` surfaces one more structural
fact: date-fns's nesting (`format(addDays(parseISO(iso), 7), ...)`) produces three _independent_
usage sites (one per function, since `parseCallChain` never walks into a call's arguments) —
there's no "same chain, multiple signals" trick available the way Luxon's/Day.js's method
chaining allowed for format-token translation.

Every function this adapter maps is still fully verified — direct unit tests (`index.test.ts`,
forced classifications covering the whole table) and the differential-execution battery
(0 mismatches across 14 cases, including the point below) — it's the end-to-end _fixture_
coverage that's thin, through no fault of the mapping table itself.

Things confirmed by probing real `date-fns` + `temporal-polyfill`, not assumed:

- **date-fns is fully immutable** — every function returns a new `Date`
  (`addDays(d, 1) !== d`, and `d` itself is untouched). Unlike Moment, there's no
  mutation-safety question here at all.
- **`getMonth(d)` is zero-indexed**; `setMonth(d, n)` writes it the same way — both need the
  same `± 1` adjustment Day.js's/Moment's `.month()` need. `getDate(d)` (day of month) renames
  to `.day`; `getDay(d)` (weekday) translates via `(x.dayOfWeek % 7)`, the same exact
  relationship already established for Day.js/Moment.
- **`differenceInX` (exact) truncates toward zero** — same `Math.trunc(...)` + explicit
  `relativeTo` treatment Day.js/Moment needed. **`differenceInCalendarX` is a different
  function with different semantics** (ignores time-of-day, counts calendar units directly):
  `differenceInCalendarMonths` is plain `(a.year - b.year) * 12 + (a.month - b.month)`
  arithmetic, not a `.since()` call at all — confirmed by a case where the two genuinely
  disagree (Jan 20 → Mar 10 is 1 _exact_ month but 2 _calendar_ months).
- **`isBefore`/`isAfter`/`isEqual` translate through `Temporal.<Type>.compare(...)`**, never a
  bare operator — the same reason Moment's adapter needed it (Temporal throws on implicit
  `<`/`>`; see the Milestone 10 fix below, which date-fns's own fixture 02 inherits too, not a
  new instance of it).
  `isSameDay` compares calendar dates only, via `.equals(...)` on each side's `.toPlainDate()`.
- **`startOfDay`/`startOfMonth`/`startOfYear` translate via `.with({...})`**, always safe
  (immutable, no gating needed). `endOf*` is never translated — same reasoning as Moment's
  adapter: computing the exact last instant of a period is a harder, separately-riskier problem
  than anything else here, and wasn't validated with enough confidence to ship.
- `differenceInCalendarWeeks`, `setDay` (shifts the date within the week, not a simple field
  write), `parse` (custom format string, like Moment's/Day.js's multi-arg constructor), and
  anything chained directly onto a date-fns call (date-fns never chains) all fall through to
  the generic "no mapping yet" manual-review message.

### FIXED (Milestone 10) — cross-cutting gap found while building Moment: bare `<`/`>` threw on Temporal values

While building Moment's `.isBefore`/`.isAfter` translation, probing real `temporal-polyfill`
surfaced something that affected **already-shipped Luxon and Day.js code too**, not just
Moment: `Temporal.Instant.from(a) < Temporal.Instant.from(b)` throws `TypeError: Cannot use
valueOf` — confirmed the same for `PlainDate` and `ZonedDateTime`. Temporal deliberately
disallows implicit `valueOf()`-based comparison.

`fixtures/luxon/02-parse-and-compare.ts`, `fixtures/dayjs/02-parse-and-compare.ts`, and
`fixtures/moment/02-parse-and-compare.ts` (all classified `Instant` via the Classifier's
relational-comparison heuristic) were, before this fix, rewritten with the bare `<` operator
left untouched around the rewritten operands, and would have thrown at runtime as a result.
`fixtures/date-fns/02-parse-and-compare.ts` has the identical shape but compares against a bare
`new Date()`, which is never scanned. The Validation harness never caught this because its own
`Instant` battery cases compare via `.epochMilliseconds`/`.valueOf()`-safe observation methods,
never the raw `<` operator the fixtures actually use — a real gap in what had been validated,
not just in what had been built.

**Fix:** `packages/core/src/rewriter.ts`'s `resolveComparisonRewrites` runs as a library-agnostic
post-pass over every file's rewrite rules, before text replacement is applied. For every bare
relational comparison (`<`/`>`/`<=`/`>=`) in the file, it traces each operand back to a rewritten
site — either directly (the operand IS the usage site, e.g. inline `DateTime.now() < other`) or
through a bare identifier to its origin declaration (`findEntryForOperand`, the same "nearest
preceding same-name site" heuristic the Coherence checker already used). If both sides trace to
confidently-rewritten sites of the **same** Temporal type, the whole comparison is rewritten into
one `Temporal.X.compare(a, b) <op> 0` call; otherwise, whichever side(s) matched are downgraded to
manual review instead of shipping a comparison that throws at runtime. Verified end to end: Luxon,
Day.js, and Moment's fixture 02 now produce `Temporal.Instant.compare(parsed, today) < 0` with
both origin declarations correctly rewritten alongside it; date-fns's fixture 02 — where the other
operand (`new Date()`) can never be confirmed as a matching Temporal type — now correctly
downgrades to manual review instead of rewriting `parsed` alone. Covered by dedicated unit tests
in `packages/core/src/rewriter.test.ts` (direct-operand combine, identifier-traced combine,
incompatible-type downgrade, untracked-operand downgrade) plus the existing e2e fixture suites.

### Scope note on Milestone 5 (format-token translation)

`.toFormat(...)`/`.toISODate()` translation lives entirely in `adapter-luxon`
(`packages/adapter-luxon/src/formatTokens.ts`) — the Classifier was deliberately left untouched.
That means translation only fires when a chain is confidently classified by some _other_ signal
already in that same chain (a timezone call, `.diff(...)`, a calendar/time-field access) — see
`fixtures/luxon/11-format-token.ts` and `12-isodate.ts`, both classified `ZonedDateTime` via
`.setZone(...)`. A chain whose _only_ clue is the format string itself, like
`fixtures/luxon/03-chained-format.ts`'s `DateTime.now().plus({ days: 7 }).toFormat('yyyy-MM-dd')`,
still falls through to `AMBIGUOUS` — teaching the Classifier to read tokens out of a format-string
literal was explicitly deferred rather than folded in here.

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
all (see the date-fns known-gaps section).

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

CI (`.github/workflows/ci.yml`) runs `install → format:check → lint → build → test` on every
push and PR to `main`.

## Non-goals (v1)

- No `js-joda` or third-party Day.js plugin ecosystem support beyond relative-time/timezone/UTC.
- No automatic rewriting of relative-time strings ("2 hours ago") — flagged for
  `Intl.RelativeTimeFormat`, not auto-migrated.
- No automatic migration of locale-dependent formatting beyond best-effort token translation.
- No React Native / non-Node runtime support (polyfill injection assumes Node or a bundler).
- The tool never writes files without an explicit `--apply`.
