# Luxon, against n8n-io/n8n

[n8n-io/n8n](https://github.com/n8n-io/n8n) is a large, popular workflow-automation platform.
Its `packages/workflow` package (the expression engine every workflow node runs through)
genuinely depends on `luxon` (confirmed via its own `package.json`), used for parsing and
formatting dates inside user-written workflow expressions. `reproduce.sh` narrows the clone to
just this package (~18MB) via `git sparse-checkout`, instead of the full ~1GB monorepo.

```bash
./reproduce.sh
```

## Results

Run against the real published `temporal-migrate@0.1.0` package, 2026-12-23:

```
Total usage sites: 84
By library: luxon  84
```

```
Rewritten: 2 usage site(s) across 2 file(s)
Needs manual review: 82 usage site(s)
```

Coherence warnings: 0. Wall-clock time for the full `plan`: ~1.7s.

## Why the rewrite rate is this low — and what it actually found

Only 2 of 84 sites rewrite, and the reason is genuinely useful: n8n's expression engine uses
far more of Luxon's API surface than this adapter currently maps. A representative sample:

- `DateTime.isDateTime(value)` → _"no calendar/time-field access, no duration or timezone
  signal, and no timestamp-like comparison detected from usage alone"_ — a type-guard call,
  used repeatedly; correctly AMBIGUOUS, since it reveals nothing about what Temporal type the
  checked value should become.
- `DateTime.fromJSDate(value, { zone: this.timezone })` → _".toISO(...) has no exact Temporal
  equivalent"_ (the chain's trailing method) — but more fundamentally, `fromJSDate` itself isn't
  in this adapter's constructor table at all.
- `DateTime.fromHTTP(dateString, { zone: defaultZone, setZone: true })`,
  `DateTime.fromRFC2822(...)`, `DateTime.fromSQL(...)`, `DateTime.fromMillis(...)`,
  `DateTime.local(2023, 1, 16, { zone: defaultTimezone })` → every one of these: _"has no seed
  mapping yet"_.

**This is the real, concrete finding from this example**: `packages/adapter-luxon/src/index.ts`
only recognizes `DateTime.fromISO(...)` and `DateTime.now()` as constructor calls — real code
exercises at least five more of Luxon's constructors (`fromJSDate`, `fromHTTP`, `fromRFC2822`,
`fromSQL`, `fromMillis`, `local`) that this project's hand-written fixtures never happened to
need. None of it is silently wrong (every one correctly falls through to manual review), but
it's a genuine gap a fixture-only test suite could never have surfaced — a solid candidate for
a future milestone.
