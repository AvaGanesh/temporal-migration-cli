# temporal-migrate

Scan a JS/TS codebase for **Moment**, **date-fns**, **Day.js**, or **Luxon** usage, classify
each usage by the `Temporal` type it should become, and rewrite the call sites to the modern
`Temporal` API (via the [`temporal-polyfill`](https://www.npmjs.com/package/temporal-polyfill)
until `Temporal` ships natively). Every run produces a diff + report — nothing is written to
disk, and nothing ambiguous is silently guessed at; it's flagged for manual review instead.

## Install

```bash
npm install -g temporal-migrate
# or run it once-off without installing:
npx temporal-migrate --help
```

## Usage

```bash
# Module 1 only: list every usage site found, no classification or rewriting.
temporal-migrate scan ./src

# Scan, classify, and propose rewrites as a unified diff (dry-run; nothing is written).
temporal-migrate plan ./src --library luxon

# Run the validation harness for one library: cross-site coherence check on a plan, plus
# an execution-based edge-case battery (DST, leap years, boundaries) for that adapter.
temporal-migrate validate ./src --library luxon
```

`--library` accepts `luxon`, `dayjs`, `moment`, or `date-fns`. Each `plan`/`validate` run
targets exactly one source library at a time.

## What it does and doesn't do

- Never writes to disk or auto-applies a rewrite — `plan` only ever prints/exports a diff.
- Anything the tool can't confidently resolve (ambiguous intent, a comparison that would throw
  on `Temporal` values, a method with no safe mechanical translation) is flagged for manual
  review rather than guessed at.
- Full architecture, the four adapters' mapping tables, and a detailed list of known
  limitations (what's fixed, what's a deliberate scope boundary, what falls through to manual
  review) live in the project README:
  [github.com/AvaGanesh/temporal-migration-cli](https://github.com/AvaGanesh/temporal-migration-cli#readme).

## License

MIT
