# Real-world validation

The fixture corpus under `fixtures/` is deliberately small and hand-written — one file per
scenario, built to exercise a specific classifier/adapter path in isolation. It's good for
regression testing, but it can't tell you how the tool behaves against code nobody wrote for
this project. This folder is that check: the **published `temporal-migrate` npm package**, run
against real, unmodified source from a real open-source repository for each of the three
object-oriented source libraries.

None of the third-party source is vendored into this repo (it's someone else's codebase, under
its own license) — each example instead documents exactly which repo/subdirectory/commit was
used and ships a `reproduce.sh` that re-fetches it (via a narrow `git sparse-checkout`, to avoid
pulling an entire multi-hundred-MB monorepo) and re-runs the real published CLI against it.

| Library | Repo                                                                                                      | Real usage sites found | Rewritten            | Manual review |
| ------- | --------------------------------------------------------------------------------------------------------- | ---------------------- | -------------------- | ------------- |
| Moment  | [RocketChat/Rocket.Chat](https://github.com/RocketChat/Rocket.Chat), `apps/meteor/server`                 | 87                     | 10 (across 2 files)  | 77            |
| Day.js  | [iwangbowen/zenith-admin](https://github.com/iwangbowen/zenith-admin), `packages/{web,server,shared}/src` | 549                    | 50 (across 26 files) | 499           |
| Luxon   | [n8n-io/n8n](https://github.com/n8n-io/n8n), `packages/workflow`                                          | 84                     | 7 (across 2 files)   | 77            |

Each example's own `README.md` has the full breakdown: timing, representative manual-review
reasons, and (for Day.js) the real bug this exercise found and fixed.

## Finding #1: a real crash, found and fixed (Milestone 14)

Running the real published package against zenith-admin's 549 Day.js usage sites crashed —
not a missed mapping, but a genuine correctness bug in this project's own code. Real source
calling `.valueOf()` on a dayjs value hit a classic JavaScript footgun: `FIELD_GETTER_RENAME`
and the other per-adapter lookup tables are plain object literals, which inherit
`Object.prototype` — so `FIELD_GETTER_RENAME['valueOf']` silently returned the _built-in_
`Object.prototype.valueOf` function instead of `undefined`, and its stringified source got
spliced directly into the rewritten output, producing invalid syntax ts-morph then rejected.

Fixed in all four adapters via an `Object.hasOwn`-guarded lookup helper, with regression tests
covering `.valueOf()`/`.toString()`/`.constructor()`/`.hasOwnProperty()` in every adapter. See
`dayjs-zenith-admin/README.md` for the full story.

## Finding #2: real constructor/method coverage gaps, fixed where safe (Milestone 15)

The first pass of these examples also surfaced genuine adapter-mapping gaps — real API surface
no hand-written fixture ever happened to exercise. Fixed, each confirmed against real
Luxon/Day.js via a new differential-battery case before shipping, not assumed:

- **Luxon's adapter now maps `fromJSDate`, `fromMillis`, `fromHTTP`, and `fromRFC2822`**
  (confirmed **instant-preserving** — an explicit `{ zone }` only changes how the same instant
  displays) **and `fromSQL`** (confirmed **wall-clock-reinterpreting** instead — a `{ zone }`
  changes the resulting instant), plus `DateTime.local()` as an alias for `.now()`.
- **Day.js's adapter now maps `.startOf('day'|'month'|'year')`**, the same `.with({...})`
  pattern already validated for Moment.
- **`dayjs.tz(date, zone)`** (the timezone plugin's _static_ two-argument form) is now
  recognized as its own shape — confirmed to have **different**, wall-clock-reinterpreting
  semantics from the chained `dayjs(date).tz(zone)` form, and only mapped when `date` is an
  offset-less string literal (the one case this tool can statically confirm is safe;
  `Temporal.PlainDateTime.from` throws on a bare `Z` suffix, and a variable's contents can't be
  inspected).

**Concrete, honest result of re-running these examples after the fix:**

- `examples/luxon-n8n`: rewrites went from **2 to 7** of 84 real sites (n8n's workflow engine
  calls several of the newly-mapped Luxon constructors directly).
- `examples/dayjs-zenith-admin`: **no visible change** (still 50/549), despite every new mapping
  being independently verified correct. Nearly every real `.startOf(...)` call in that repo is
  flagged `AMBIGUOUS` by the Classifier before the adapter is ever consulted, and nearly every
  real `dayjs.tz(...)` call passes a variable, not a literal, for its date argument — exactly the
  one case this tool deliberately won't guess at.

That asymmetry is itself the most useful finding here: **the Classifier, not the adapters, is
this tool's real ceiling on rewrite rate.** Expanding adapter mappings is low-risk and worth
doing (n8n proves it), but it only helps sites that already reach a confident classification —
most of zenith-admin's never do.

## Still-open gaps (not yet fixed, honestly documented)

- **Day.js**: `.startOf`/`.endOf` at `'hour'`/`'minute'`/`'second'` granularity (only
  `'day'`/`'month'`/`'year'` are mapped, matching Moment's exact scope) — real code in
  zenith-admin uses `'hour'` granularity. `dayjs.tz(date, format, zone)` (the three-argument
  static form with an explicit parse format) isn't recognized at all.
- **Moment and date-fns** share a cross-library gap: a bare `.diff(...)` classified `Duration`
  with no paired origin to anchor to (e.g. `moment(x).diff(Date.now())`) has no Temporal
  constructor to rewrite against — seen in both `moment-rocketchat` and `dayjs-zenith-admin`.

None of these are silently wrong — they all correctly fall through to manual review — but
they're real, concrete next milestones a hand-written fixture would never have surfaced.
