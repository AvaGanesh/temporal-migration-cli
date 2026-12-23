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

## Results

Run against the real published `temporal-migrate@0.1.0` package, 2026-12-23:

```
Total usage sites: 87
By library: moment  87
```

```
Rewritten: 10 usage site(s) across 2 file(s)
Needs manual review: 77 usage site(s)
```

Coherence warnings (rewritten sites depending on an un-rewritten origin): 8. Wall-clock time for
the full `plan`: ~4.5s.

The low rewrite rate (10/87, ~11%) is the honest, expected result, not a shortfall — real
production code chains and compares moment values in ways a hand-written fixture never
anticipates, and this tool's whole design is to flag what it can't confirm rather than guess.
A representative sample of _why_ each site needed manual review:

- `moment(lastPing.value).diff(Date.now())` → _"no Temporal .from constructor mapped for
  Duration"_ — the adapter's `.diff(...)` mapping only fires when immediately followed by a
  bare unit accessor matching the fixture shape (`.diff(x, 'days').days`); a bare `.diff(x)`
  classified `Duration` directly has no Temporal constructor to anchor it to.
- `moment().diff(moment(operation._updatedAt), 'days')` → _"no Temporal.Now constructor mapped
  for Duration"_ — same root cause, the other direction.
- `endOfConversation.clone().startOf('day').diff(startOfInactivity, ...)` → _".startOf(...)
  mutates in place, and its result isn't reassigned back to the same variable"_ — the
  mutation-safety gating (Milestone 7) correctly refusing to guess at real aliasing risk in
  genuinely complex call chains.
- `localTimeStart.diff(currentTime, 'days')` as one side of a bare `<`/`>` comparison → _"this
  value is compared with a bare relational operator … against an expression this tool cannot
  also confirm as a matching Temporal type"_ — the Milestone 10 comparison fix correctly
  declining to guess, exactly as designed.

Every one of these is the tool behaving exactly as documented in the root README's Known
Limitations — confirmed against real code, not just the fixture corpus.
