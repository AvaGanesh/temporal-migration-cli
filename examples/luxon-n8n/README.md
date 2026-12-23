# Luxon, against n8n-io/n8n

[n8n-io/n8n](https://github.com/n8n-io/n8n) is a large, popular workflow-automation platform.
Its `packages/workflow` package (the expression engine every workflow node runs through)
genuinely depends on `luxon` (confirmed via its own `package.json`), used for parsing and
formatting dates inside user-written workflow expressions. `reproduce.sh` narrows the clone to
just this package (~18MB) via `git sparse-checkout`, instead of the full ~1GB monorepo.

```bash
./reproduce.sh
```

## Results (after Milestone 15)

Run against `temporal-migrate` with the Milestone 15 adapter expansions, 2026-12-23:

```
Total usage sites: 84
By library: luxon  84
```

```
Rewritten: 7 usage site(s) across 2 file(s)
Needs manual review: 77 usage site(s)
```

Coherence warnings: 0. Wall-clock time for the full `plan`: ~1.7s.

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
  through the new `fromHTTP` constructor — **but this specific call is actually one layer
  earlier than it looks**: see the bug below.

### A second real bug this re-run surfaced (pre-existing, not introduced by Milestone 15)

One rewritten line is **wrong**:

```diff
-	const isoDate = DateTime.fromISO(dateString, { zone: defaultZone, setZone: true });
+	const isoDate = Temporal.ZonedDateTime.from(dateString, { zone: defaultZone, setZone: true });
```

Luxon's `fromISO(str, opts)` accepts its **own** second-argument options object
(`{ zone, setZone, locale, ... }`) — a shape this adapter has never handled; it only special-cases
a _chained_ `.setZone(...)` _method call_ (Milestone 11), not an inline options object passed
directly to `fromISO` itself. The existing `fromISO` dispatch blindly joins every argument
(`firstLink.args.join(', ')`) into the Temporal constructor call, so the whole options object
gets forwarded verbatim to `Temporal.ZonedDateTime.from`, whose second parameter means something
completely different (overflow behavior, not a zone to attach). Confirmed **pre-existing** —
reproduced identically with Milestone 15's own changes reverted, so it predates this session's
work and was already present in the published `0.1.0` package.

Not fixed in this pass — flagged here rather than silently shipped, pending a decision on
scope (same `fromISO(str, { zone, setZone })` risk likely also affects a `.setZone()`-less,
offset-less seed the same way Milestone 11 already fixed for the chained form).

### A third, more fundamental finding: Temporal has no `.isValid` at all

Looking at the surrounding code for the bug above surfaces something bigger. This exact real
function tries five Luxon constructors in sequence, checking `.isValid` after each:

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
succeeded — not a new bug in any one constructor mapping, but a gap in every one of them, and
likely in every other adapter's constructors too, whenever downstream code checks `.isValid`.

Not fixed in this pass. A real fix would need the Scanner/Coherence checker to recognize a
rewritten site's `.isValid` being read downstream as its own class of coherence warning — a
bigger, separate piece of work, flagged here rather than something this round's changes
attempted to solve.
