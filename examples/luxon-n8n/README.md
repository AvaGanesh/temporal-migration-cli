# Luxon, against n8n-io/n8n

[n8n-io/n8n](https://github.com/n8n-io/n8n) is a large, popular workflow-automation platform.
Its `packages/workflow` package (the expression engine every workflow node runs through)
genuinely depends on `luxon` (confirmed via its own `package.json`), used for parsing and
formatting dates inside user-written workflow expressions. `reproduce.sh` narrows the clone to
just this package (~18MB) via `git sparse-checkout`, instead of the full ~1GB monorepo.

```bash
./reproduce.sh
```

## Results (after Milestone 18)

Run against `temporal-migrate` with the Milestone 18 fixes below, 2026-12-23:

```
Total usage sites: 87
By library: luxon  87
```

```
Rewritten: 6 usage site(s) across 2 file(s)
Needs manual review: 81 usage site(s)
```

Coherence warnings: 5 (all `.isValid`-after-rewrite — see below). Wall-clock time for the full
`plan`: ~1.8s. (Milestone 15's own results, right below, are left as originally written — they
document a distinct finding.)

**This went from 2 to 7 rewritten** after Milestone 15 added `fromJSDate`/`fromMillis`/
`fromHTTP`/`fromRFC2822`/`fromSQL`/`local` constructor mappings — n8n's expression engine calls
several of them directly (`fromJSDate`, a bare `DateTime.now()` reached through `.local()`
aliasing, and more), all independently confirmed against real Luxon via new differential-battery
cases before shipping.

## Why most sites still don't rewrite

A representative sample of what's still manual review, and why:

- `DateTime.isDateTime(value)` → _"no calendar/time-field access, no duration or timezone
  signal, and no timestamp-like comparison detected from usage alone"_ — a type-guard call,
  used repeatedly; correctly AMBIGUOUS, since it reveals nothing about what Temporal type the
  checked value should become.
- `DateTime.fromHTTP(dateString, { zone: defaultZone, setZone: true })` → now correctly mapped
  through the new `fromHTTP` constructor — **this specific call was actually one layer earlier
  than it looked**: see the two bugs below, both now fixed (Milestone 18).

### A second real bug this re-run surfaced — now fixed (Milestone 18)

One rewritten line was **wrong**, previously:

```diff
-	const isoDate = DateTime.fromISO(dateString, { zone: defaultZone, setZone: true });
+	const isoDate = Temporal.ZonedDateTime.from(dateString, { zone: defaultZone, setZone: true });
```

Luxon's `fromISO(str, opts)` accepts its **own** second-argument options object
(`{ zone, setZone, locale, ... }`) — a shape this adapter had never handled; it only
special-cased a _chained_ `.setZone(...)` _method call_ (Milestone 11), not an inline options
object passed directly to `fromISO` itself. The old `fromISO` dispatch blindly joined every
argument (`firstLink.args.join(', ')`) into the Temporal constructor call, so the whole options
object got forwarded verbatim to `Temporal.ZonedDateTime.from`, whose second parameter means
something completely different (overflow behavior, not a zone to attach). Confirmed
**pre-existing** — reproduced identically with Milestone 15's own changes reverted, so it
predated that milestone and was already present in the published `0.1.0` package.

**Fixed**: a bare `{ zone }` (or `{ zone, setZone: false }`) now correctly rewrites through the
same `Temporal.Instant.from(str).toZonedDateTimeISO(zone)` pattern Milestone 11 already
established for the chained form. `{ zone, setZone: true }` specifically is genuinely
runtime-dependent — confirmed by direct probing that Luxon ignores `zone` entirely whenever
`str` itself carries its own offset, using a fixed-offset zone derived from `str` instead, a
branch this tool cannot resolve statically — so it now correctly declines instead of guessing.
Re-running this exact example after the fix:

```diff
--const isoDate = DateTime.fromISO(dateString, { zone: defaultZone, setZone: true });
++// declines: "fromISO(str, { ... }) with an inline options object is only translated for a
++// { zone } (or { zone, setZone: false }) shape classified ZonedDateTime"
```

The identical risk was found — and fixed the same way — in `fromHTTP`/`fromRFC2822`, both of
which can also carry their own offset in the string itself (RFC2822 dates always have one; HTTP
dates are always GMT); confirmed via direct probing against real `fromRFC2822`.

### A third, more fundamental finding — now detected (Milestone 18)

Looking at the surrounding code for the bug above surfaced something bigger. The exact real
function above tries five Luxon constructors in sequence, checking `.isValid` after each:

```ts
const fromJSDate = DateTime.fromJSDate(value, { zone: defaultZone });
if (fromJSDate.isValid) {
  return fromJSDate;
}
// ...fromHTTP, fromRFC2822, fromSQL, fromMillis, each the same shape
```

Confirmed directly: `Temporal.ZonedDateTime`/`Instant`/etc. have **no `.isValid` property at
all** (`z.isValid` is `undefined`, not `false`) — Temporal's whole design is throw-or-succeed,
never Luxon's lenient "return a non-throwing invalid object" style (the same root cause already
documented in the root README's Known Limitations for `PlainDate.from` on a calendar-invalid
date). Rewriting any of these five constructors leaves `if (rewritten.isValid)` **always
falsy**, silently changing this function's control flow regardless of whether parsing actually
succeeded.

Temporal has no `.isValid` to add, so this can't be fixed at the rewrite level — instead, the
Coherence checker now **detects** it: any rewritten site whose `flowContext` already recorded a
`chained-call:isValid` tag (the Scanner's own existing per-property-read tagging, unchanged)
is flagged as a new `'isvalid-after-rewrite'` coherence warning. Re-running this exact example:

```
"fromJSDate" (DateTime.fromJSDate(value, { zone: defaultZone })) was rewritten to a Temporal
value, but is read via ".isValid" elsewhere in this file — Temporal has no .isValid property at
all (confirmed: it's undefined, not false), so that check will always evaluate falsy after this
rewrite, regardless of whether parsing actually succeeded
```

All 5 real sites in this function (`fromJSDate`, `httpDate`, `rfc2822Date`, `sqlDate`,
`parsedDateTime`) are now flagged by name — every one of this run's 5 coherence warnings.

### A fourth finding, from auditing the same risk class — now fixed too (Milestone 19)

Checking whether `fromSQL` (the `sqlDate` site above) had the same `setZone` risk as
`fromISO`/`fromHTTP`/`fromRFC2822` surfaced something worse: its old rewrite,
`Temporal.PlainDateTime.from(str).toZonedDateTime(zone)`, **silently discarded any offset `str`
itself carried** (confirmed: `Temporal.PlainDateTime.from('2024-01-01 10:00:00+02')` parses as
if the `+02` weren't there), then wall-clock-reinterpreted the remaining fields as being in
`zone` — a genuinely different instant than real Luxon computes for the same offset-bearing
input (confirmed: a 7-hour discrepancy against `America/New_York`).

**Fixed**: since this tool can't inspect a variable's runtime content, only a **literal** `str`
can be checked for its own trailing offset/`Z` (same pattern adapter-dayjs's `mapStaticTz`
already established for an analogous risk). A literal with an offset now routes through
`Temporal.Instant.from(str).toZonedDateTimeISO(zone)` instead (confirmed: Temporal's parser
accepts the SQL space separator here too); a literal with none keeps the original, already
-correct rewrite; a variable/expression (n8n's own `sqlDate` call, which passes a variable) still
declines — though for this specific site it already declined earlier anyway, since it also uses
`setZone: true`. Covered by a new differential-battery case: zero mismatches against real Luxon
for both a `+02`-offset and a `Z`-suffixed literal seed.
