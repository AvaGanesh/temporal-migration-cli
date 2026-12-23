# Day.js, against iwangbowen/zenith-admin

[iwangbowen/zenith-admin](https://github.com/iwangbowen/zenith-admin) is a real TypeScript/Vue
admin-dashboard application (web + server + shared packages), confirmed via its own
`package.json` files to genuinely depend on `dayjs` (`^1.11.23`) — not a transitive/unused
entry; grepping its source directly finds 121 real `from 'dayjs'` imports before the Scanner
even runs. `reproduce.sh` narrows the clone to just the three packages' `src/` directories
(~70MB) via `git sparse-checkout`, instead of the full repo (which also includes an Electron
package and build output).

```bash
./reproduce.sh
```

## This example found a real crash in the tool itself

The first run of this example, before this project's own Milestone 14, didn't produce a plan —
it crashed:

```
ManipulationError: Manipulation error: A syntax error was inserted.
error TS1005: ',' expected.
  const rightValue = typeof right === 'number' ? right
    : Temporal.Instant.from(String(right)).function valueOf() { [native code] };
```

Real code in this repo compares two dayjs values via `.valueOf()` (`dayjs(x).valueOf()`, an
extremely common pattern for turning a date into a comparable number). This adapter's
`FIELD_GETTER_RENAME`/`METHOD_MAP` lookup tables are plain object literals, and plain objects
inherit `Object.prototype` — so a lookup like `FIELD_GETTER_RENAME['valueOf']` silently returned
the _built-in_ `Object.prototype.valueOf` function (confirmed: `({}).valueOf` is
`[Function: valueOf]` in plain Node, not `undefined`) instead of correctly falling through to
"no mapping yet." That function got stringified straight into the rewritten output, producing
invalid syntax.

**Fixed** in all four adapters (`packages/adapter-*/src/index.ts`) via an `Object.hasOwn`-guarded
lookup helper, with regression tests added to every adapter's `index.test.ts` covering
`.valueOf()`, `.toString()`, `.constructor()`, and `.hasOwnProperty()`. Re-running this exact
example after the fix: no crash, and the `.valueOf()` site now correctly falls through to manual
review instead of producing broken code.

## Results (after the Milestone 14 crash fix)

Run against `temporal-migrate` with the Milestone 14 fix, 2026-12-23:

```
Total usage sites: 549
By library: dayjs  549
```

```
Rewritten: 50 usage site(s) across 26 file(s)
Needs manual review: 499 usage site(s)
```

Coherence warnings: 7. Wall-clock time for the full `plan`: ~45s (549 real sites, by far the
largest corpus of the three examples — still a one-shot planning run, not a hot path).

## Milestone 15 fixed two gaps this repo surfaced — with no visible change in the numbers

Milestone 15 added `.startOf('day'|'month'|'year')` and recognized `dayjs.tz(date, zone)` (the
static two-argument form), both confirmed against real Day.js via new differential-battery
cases. Re-running this exact example afterward: **still 50/549, unchanged.** That's not a sign
the fix didn't work — it's a sign of exactly _where_ this repo's remaining gap actually lives:

- Nearly every real `.startOf(...)` call here (`dayjs().startOf('day')`, `dayjs().startOf('hour')`,
  `nowLocal.startOf('day').subtract(...)`, 48 occurrences total) is flagged **`AMBIGUOUS` by the
  Classifier** before the now-fixed adapter mapping is ever consulted — `"no calendar/time-field
access, no duration or timezone signal, and no timestamp-like comparison detected from usage
alone"`. The adapter fix is real and verified; it simply never gets a turn here.
- Nearly every real `dayjs.tz(...)` call here passes a **variable**, not a literal
  (`dayjs.tz(sixDaysAgoDate, APP_TIME_ZONE)`, `dayjs.tz(value, DATE_FORMAT, APP_TIME_ZONE)`) —
  exactly the one case this tool deliberately won't guess at (confirmed:
  `dayjs.tz(date, zone)` reinterprets `date`'s wall-clock fields as local time in `zone`,
  discarding any offset/`Z` of its own — a variable's contents can't be inspected to confirm
  that's safe). Several real calls also use the **three-argument** form
  (`dayjs.tz(date, format, zone)`, an explicit parse format) — not yet recognized at all.

A representative sample of what's still manual review:

- `dayjs().tz(APP_TIME_ZONE).format(DATE_FORMAT)` → _"unsupported .format(...) token 'A'"_ (the
  AM/PM marker — not in the safelisted numeric token set).
- `dayjs(trendEnd).diff(trendStart, 'hour', true)` → _"no Temporal .from constructor mapped for
  Duration"_ — same root cause as the Rocket.Chat example: `.diff(...)` classified `Duration`
  directly has no Temporal constructor to anchor to.

See the root `examples/README.md` for the full list of gaps this exercise surfaced across all
three libraries, and `examples/luxon-n8n/README.md` for where Milestone 15's fixes _did_ move
the rewrite count (n8n calls the newly-mapped Luxon constructors directly, unconditionally — no
Classifier gate in the way).
