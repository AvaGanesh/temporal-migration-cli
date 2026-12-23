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
| Luxon   | [n8n-io/n8n](https://github.com/n8n-io/n8n), `packages/workflow`                                          | 84                     | 2 (across 2 files)   | 82            |

Each example's own `README.md` has the full breakdown: timing, representative manual-review
reasons, and (for Day.js) the real bug this exercise found and fixed.

## Headline finding: a real crash, found and fixed

Running the real published package against zenith-admin's 549 Day.js usage sites crashed —
not a missed mapping, but a genuine correctness bug in this project's own code. Real source
calling `.valueOf()` on a dayjs value hit a classic JavaScript footgun: `FIELD_GETTER_RENAME`
and the other per-adapter lookup tables are plain object literals, which inherit
`Object.prototype` — so `FIELD_GETTER_RENAME['valueOf']` silently returned the _built-in_
`Object.prototype.valueOf` function instead of `undefined`, and its stringified source got
spliced directly into the rewritten output, producing invalid syntax ts-morph then rejected.

Fixed in all four adapters via an `Object.hasOwn`-guarded lookup helper, with regression tests
covering `.valueOf()`/`.toString()`/`.constructor()`/`.hasOwnProperty()` in every adapter. See
`dayjs-zenith-admin/README.md` for the full story, and each adapter's `index.test.ts` for the
regression coverage.

## Other gaps this surfaced (not yet fixed, honestly documented)

Real code exercises constructor and call shapes no hand-written fixture ever happened to need:

- **Luxon's adapter only maps `DateTime.fromISO`/`DateTime.now`.** n8n's workflow engine also
  calls `DateTime.fromJSDate`, `DateTime.fromHTTP`, `DateTime.fromRFC2822`, `DateTime.fromSQL`,
  `DateTime.fromMillis`, and `DateTime.local(...)` — all real, all currently falling through to
  manual review as "no seed mapping yet," not a bare rename problem but simply not implemented.
- **Day.js's adapter has no `.startOf(...)`/`.endOf(...)` mapping at all** (Moment's and
  date-fns's adapters have one; Day.js's never did) — falls through to the generic "no mapping
  yet" message.
- **`dayjs.tz(date, zone)`** (the timezone plugin's _static_ two-argument form) isn't recognized
  — only the chained instance form `dayjs(date).tz(zone)` is. Flagged as "referenced with no
  constructor call" rather than mapped.

None of these are silently wrong — they all correctly fall through to manual review — but
they're real, concrete next milestones a hand-written fixture would never have surfaced.
