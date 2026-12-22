# temporal-migrate

A CLI that scans a JS/TS codebase for usages of **Moment**, **date-fns**, **Day.js**, and
**Luxon**, classifies each usage by the `Temporal` type it should become, and (eventually)
rewrites the call sites, injects a polyfill, and validates the result against a battery of
date edge cases before anything is applied. Every run produces a diff + report — the tool
never auto-commits a rewrite.

> **Status: early build.** Scanner, Classifier, Adapter+Rewriter, the Validation harness, and
> format-token translation exist so far, and only for Luxon. See [Build status](#build-status)
> below for what's implemented vs. planned, including known correctness gaps the Validation
> harness surfaces.

## Why

`Temporal` is landing as the modern date/time API, and most JS/TS codebases have years of
accumulated Moment/date-fns/Day.js/Luxon call sites. Migrating by hand is tedious and
risky — this tool automates the mechanical parts (finding usages, guessing intent, rewriting)
while treating anything ambiguous as a hard stop for manual review rather than a silent guess.

## Build status

| Module                                 | Status         | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| -------------------------------------- | -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Scanner                             | ✅ Luxon only  | Finds import bindings, climbs full call chains into one `UsageSite`, follows reassigned variables, tags `flowContext` signals                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| 2. Classifier                          | ✅ Luxon only  | Heuristic rule set: `UsageSite[] → Classification[]`, everything not confidently matched is flagged `AMBIGUOUS`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| 3. Adapter system + Rewriter           | ✅ Luxon only  | `ParsedCallChain → RewriteRule \| ManualReviewFlag` lookup table + ts-morph rewrite, unified diff per file. Known gaps below — Milestone 4 catches them systematically.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| 4. Validation harness                  | ✅ Luxon only  | Two parts, both wired into the CLI's new `validate` command: a **coherence checker** (flags a rewritten site that reads a variable whose own origin was left un-rewritten) and an **execution-based battery** (runs real `luxon` vs. real `Temporal` code over DST/leap-year/boundary seeds and reports disagreements). Findings below.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| 5. Polyfill & format-token translation | ✅ Luxon only  | Polyfill injection was already covered by Milestone 3's import management (swaps the source-library import for `temporal-polyfill`'s `Temporal`, reference-counted). New here: `.toFormat(...)` (a safelisted set of numeric tokens) and `.toISODate()` translate to exact Temporal equivalents, confirmed byte-for-byte against real Luxon by the Validation harness. Everything else format/serialization-shaped (`.toISO`, `.toISOTime`, `.toLocaleString`, `.toHTTP`, `.toRFC2822`, `.toSQL`, `.toString`, locale-dependent/2-digit-year/12-hour-clock tokens) stays manual-review — confirmed, not assumed, to have no exact equivalent. Scoped adapter-only: the Classifier is untouched, so a chain with no _other_ confident signal (e.g. `DateTime.now().plus({days:7}).toFormat(...)`, `fixtures/luxon/03-chained-format.ts`) still falls through to `AMBIGUOUS` before ever reaching this translator. |
| 6. date-fns / Day.js / Moment adapters | ⏳ not started | Luxon first because its API surface is simplest; Moment last because of in-place mutation                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |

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
│   ├── core/           # scanner.ts, classifier.ts, rewriter.ts, shared types — the
│   │                    # library-agnostic engine
│   ├── adapter-luxon/  # Luxon -> Temporal mapping table (LibraryAdapter implementation)
│   └── cli/            # commander-based CLI wrapping core + adapter-luxon
├── fixtures/
│   └── luxon/   # sample source files USING Luxon — input for the scanner/classifier/
│                # rewriter tests, not tests themselves (packages/*/src/*.test.ts are)
└── .github/workflows/ci.yml
```

`core` is deliberately kept library-agnostic: adding a 5th source library later means adding
a new `packages/adapter-*` package and a `fixtures/<library>/` set, not touching the scanner,
classifier, or rewriter internals.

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
```

`scan` prints a per-library/per-file usage summary and optionally writes the raw
`UsageSite[]` JSON. `plan` runs the full scan → classify → rewrite pipeline, prints a unified
diff per file plus the manual-review list and the coherence warnings, as a dry run — it never
writes to disk. `validate` runs the same pipeline's coherence check plus the adapter's
execution-based edge-case battery (DST, leap years, boundaries — the battery is independent of
the scanned path, since it tests the adapter's mapping table itself, not anything found by the
scan). `apply` (actually writing the rewrite to disk, gated on validation) doesn't exist yet.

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
