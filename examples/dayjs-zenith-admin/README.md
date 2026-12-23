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

## Milestone 15 fixed two adapter gaps — with no visible change in the numbers (yet)

Milestone 15 added `.startOf('day'|'month'|'year')` and recognized `dayjs.tz(date, zone)` (the
static two-argument form), both confirmed against real Day.js via new differential-battery
cases. Re-running this exact example right after: **still 50/549, unchanged.** Not a sign the
fix didn't work — a sign of exactly _where_ this repo's remaining gap actually lived:

- Nearly every real `.startOf(...)` call here was flagged **`AMBIGUOUS` by the Classifier**
  before the now-fixed adapter mapping was ever consulted. The adapter fix was real and
  verified; it simply never got a turn.
- Nearly every real `dayjs.tz(...)` call here passes a **variable**, not a literal — the one
  case this tool deliberately won't guess at.

While verifying this, a second real bug turned up in the new `dayjs.tz` mapping itself: a
real call here, `dayjs.tz('2026-07-05 12:00:00', 'YYYY-MM-DD HH:mm:ss', APP_TIME_ZONE)`, uses
the timezone plugin's **three-argument** static form (date, explicit parse format, zone) — the
naive two-element destructure (`const [dateArg, zoneArg] = args`) silently treated the middle
`format` string as if it were the zone. Fixed with an explicit `args.length !== 2` check before
mapping anything; the three-argument form now correctly stays manual review instead.

## Milestone 16 is where the rewrite rate actually moved

Milestone 16 taught the Classifier two new signals: a trailing `.isBefore(...)`/`.isAfter(...)`
call (same signal a bare `<`/`>` comparison already was) and a trailing `.format(...)` call's
own date-only tokens (`PlainDate` vs `PlainDateTime`). **Rewrite rate went from 9.1% (50/549)
to 32.6% (179/549)** — exactly the jump Milestone 15's "no visible change" result predicted:
once the Classifier itself could reach a confident guess, the already-fixed adapter mappings
(and the pre-existing ones) had real work to do.

This same re-run is also what found the session's most serious bug: a real
`parsed.isValid() && !parsed.isBefore(threshold)` line crashed the tool entirely.
`.isBefore`/`.isAfter`/`.isSame` rewrite a `CallExpression` (binds as tightly as any operand,
e.g. under a surrounding `!`) into a bare `compareFn(...) <op> 0` — a looser-binding
`BinaryExpression`. Unparenthesized, `!compareFn(...) < 0` parses as `(!compareFn(...)) < 0`,
not the intended `!(compareFn(...) < 0)` — ts-morph correctly refused to insert it rather than
silently corrupt the tree. This exact bug was **pre-existing in Moment and date-fns since
Milestones 7/9**, just never triggered by any fixture or prior real-world run until this one.
Fixed by wrapping the generated comparison in defensive parentheses in all three adapters that
have this pattern. The real, verified diff this unlocked (`parsed`'s own origin isn't rewritten
here — a different, AMBIGUOUS classification — so this is also a live example of the Coherence
checker's job: `plan`'s coherence warnings for this file flag exactly this, `parsed` read by a
rewritten site but left un-rewritten at its own origin):

```diff
       const parsed = dayjs(value as string | number | Date);
-      return parsed.isValid() && !parsed.isBefore(threshold);
+      return parsed.isValid() && !(Temporal.Instant.compare(parsed, threshold) < 0);
```

A representative sample of what's still manual review:

- `dayjs().tz(APP_TIME_ZONE).format(DATE_FORMAT)` → _"unsupported .format(...) token 'A'"_ (the
  AM/PM marker — not in the safelisted numeric token set).
- `dayjs(trendEnd).diff(trendStart, 'hour', true)` → _"no Temporal .from constructor mapped for
  Duration"_ — same root cause as the Rocket.Chat example: `.diff(...)` classified `Duration`
  directly has no Temporal constructor to anchor to.
- `dayjs.tz(sixDaysAgoDate, APP_TIME_ZONE)` → the static form's `date` argument is a variable,
  not a literal — still the one case this tool won't guess at.

See the root `examples/README.md` for the full list of gaps this exercise surfaced across all
three libraries.
