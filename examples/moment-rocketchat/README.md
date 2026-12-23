# Moment, against RocketChat/Rocket.Chat

[RocketChat/Rocket.Chat](https://github.com/RocketChat/Rocket.Chat) is a large, actively
maintained, real-world open-source chat server — and, confirmed by checking its own
`apps/meteor/package.json`, still genuinely depends on `moment` (`^2.31.0`), not just a stale
lockfile entry. Scanned subdirectory: `apps/meteor/server` (the backend; `reproduce.sh` narrows
the clone to just this directory via `git sparse-checkout`, ~26MB instead of the full ~2.2GB
monorepo).

```bash
./reproduce.sh
```

## Results (after Milestone 17)

Run against `temporal-migrate` with the Milestone 17 `.diff(...)` -> Duration anchoring fix,
2026-12-23:

```
Total usage sites: 87
By library: moment  87
```

```
Rewritten: 30 usage site(s) across 13 files
Needs manual review: 57 usage site(s)
```

Wall-clock time for the full `plan`: ~5s.

**Rewrite rate went from 11.5% (10/87, pre-Milestone-16) to 31.0% (27/87, Milestone 16) to 34.5%
(30/87, Milestone 17).** Milestone 16's Classifier work is covered above; Milestone 17 fixed the
`.diff(...)` -> `Duration` gap: `moment(x).diff(...)` was declining immediately at root
construction (`Duration` has no Temporal "from" constructor of its own), even though `.diff(...)`
is fundamentally epoch-based and doesn't need one — the root is now anchored as an `Instant`
instead, and the `other` argument is resolved when it's a literal `Date.now()`/`new Date()` or an
inline `moment(...)` call (no cross-site lookup attempted). A real rewrite this unlocked:

```diff
-			if (Math.abs(moment(lastPing.value).diff(Date.now())) < 1000 * 30) {
+			if (Math.abs(Math.trunc(Temporal.Instant.from(lastPing.value).since(Temporal.Now.instant()).total({ unit: 'milliseconds' }))) < 1000 * 30) {
```

This same pass also **removed** 4 previously-"rewritten" lines in this exact file
(`processRoomAbandonment.ts`) — not a regression. `todayEndOfficeHours.diff(todayStartOfficeHours,
'seconds')` used to rewrite to `todayEndOfficeHours.since(todayStartOfficeHours).total({ unit:
'seconds', relativeTo: todayStartOfficeHours })`, even though `todayStartOfficeHours`/
`todayEndOfficeHours` are themselves never rewritten (confirmed: this repo's own coherence
warnings already flagged both as reading an un-rewritten origin) — code that would throw
`TypeError: todayEndOfficeHours.since is not a function` the moment it ran, since they're still
real `moment` objects at runtime. Declining these outright now (instead of rewriting-with-a
-coherence-warning, the old safety net) is a deliberate, conservative tradeoff this tool makes
everywhere `.diff(...)`'s own argument isn't a recognized literal or inline constructor call —
see the root README's Known Limitations, and `examples/dayjs-zenith-admin/README.md` for the
identical bug class caught there too.

A representative sample of what's still manual review:

- `endOfConversation.diff(todayStartOfficeHours, 'seconds')` → _"argument 'todayStartOfficeHours'
  isn't a recognized literal... or an inline moment(...) call"_ — a bare identifier `other`,
  needing the cross-site resolution this tool deliberately doesn't attempt.
- `moment().diff(operation._updatedAt, 'days')` → _"needs a calendar anchor this tool can't
  safely supply"_ — `'days'` isn't an exact-time unit; an `Instant`-anchored root has no calendar
  to compute it against.
- `moment.utc().format('YYYY-MM')` → _"moment referenced with no constructor call"_ — the
  static `moment.utc()` form (distinct from the chained `moment().utc()`) isn't recognized.
- `moment().format('dddd:HH:mm:ss')` → _"unsupported .format(...) token 'dddd'"_ — the
  locale-dependent weekday-name token has no safe mechanical Temporal equivalent, same as every
  other adapter's documented format-token scope.
- `endOfConversation.clone().startOf('day').diff(startOfInactivity, ...)` → _".startOf(...)
  mutates in place, and its result isn't reassigned back to the same variable"_ — the
  mutation-safety gating (Milestone 7) correctly refusing to guess at real aliasing risk.

Every one of these is the tool behaving exactly as documented in the root README's Known
Limitations — confirmed against real code, not just the fixture corpus.
