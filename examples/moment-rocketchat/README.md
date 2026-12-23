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

## Results (after Milestone 16)

Run against `temporal-migrate` with the Milestone 16 Classifier improvements, 2026-12-23:

```
Total usage sites: 87
By library: moment  87
```

```
Rewritten: 27 usage site(s) across 7 files
Needs manual review: 60 usage site(s)
```

Coherence warnings: scale with the rewrite rate itself (more real rewrites, more real cross-site
dependencies to review). Wall-clock time for the full `plan`: ~5s.

**Rewrite rate went from 11.5% (10/87) to 31.0% (27/87)** after Milestone 16 taught the
Classifier to recognize a trailing `.isBefore(...)`/`.isAfter(...)`/`.isSame(...)` call as the
same signal a bare `<`/`>` comparison already was, and a trailing `.format(...)` call's own
date-only tokens as a `PlainDate` signal. A real rewrite this unlocked:

```diff
-		if (startOfInactivity < todayStartOfficeHours && endOfConversation < todayEndOfficeHours) {
+		if ((Temporal.Instant.compare(startOfInactivity, todayStartOfficeHours) < 0) && (Temporal.Instant.compare(endOfConversation, todayEndOfficeHours) < 0)) {
```

This same real file is also where Milestone 16 found and fixed a second bug: a real
`!parsed.isBefore(threshold)`-shaped expression elsewhere in this repo (surfaced by the Day.js
example, not this one, but the exact same unparenthesized-rewrite bug was pre-existing here too
— see `examples/dayjs-zenith-admin/README.md` for the full story) would have crashed or silently
mis-parenthesized without the defensive-parens fix now in place.

A representative sample of what's still manual review:

- `moment(lastPing.value).diff(Date.now())` → _"no Temporal .from constructor mapped for
  Duration"_ — a bare `.diff(x)` classified `Duration` directly has no Temporal constructor to
  anchor to (see the root `examples/README.md`'s still-open gaps).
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
