import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  checkCoherence,
  classifyUsageSites,
  runRewriter,
  scanProject,
} from '@temporal-migrate/core';
import { dayjsAdapter } from './index.js';

const FIXTURES_DIR = path.resolve(
  fileURLToPath(new URL('.', import.meta.url)),
  '../../../fixtures/dayjs',
);

const sites = scanProject({ rootDir: FIXTURES_DIR });
const classifications = classifyUsageSites(sites);
const result = runRewriter({
  rootDir: FIXTURES_DIR,
  sites,
  classifications,
  adapter: dayjsAdapter,
});

function diffFor(fileName: string) {
  const fileDiff = result.fileDiffs.find((f) => f.file.endsWith(fileName));
  if (!fileDiff)
    throw new Error(`no FileDiff for ${fileName} — was it expected to have zero rewrites?`);
  return fileDiff.diff;
}

describe('end-to-end: scan -> classify -> dayjsAdapter -> runRewriter on the fixtures', () => {
  it('produces no FileDiff for files where every site is AMBIGUOUS (01, 07, 10)', () => {
    for (const f of ['01-basic-now.ts', '07-stored-on-object.ts', '10-ambiguous-passthrough.ts']) {
      expect(result.fileDiffs.find((fd) => fd.file.endsWith(f))).toBeUndefined();
    }
  });

  it(
    "Milestone 16: rewrites 03 — the trailing .format(...) call's own date-only tokens " +
      'now classify it PlainDate, where it used to stay AMBIGUOUS (deliberately deferred ' +
      'since Milestone 5)',
    () => {
      const diff = diffFor('03-chained-format.ts');
      expect(diff).toContain(
        "`${String(Temporal.Now.plainDateISO().add({ days: 7 }).year).padStart(4, '0')}" +
          "-${String(Temporal.Now.plainDateISO().add({ days: 7 }).month).padStart(2, '0')}" +
          "-${String(Temporal.Now.plainDateISO().add({ days: 7 }).day).padStart(2, '0')}`",
      );
    },
  );

  it(
    'rewrites both confidently-classified Instant sites in 02, and rewrites the bare `<` ' +
      'comparison itself into Temporal.Instant.compare(...) — Temporal throws on implicit ' +
      '`<`/`>` (Milestone 10), so leaving the original operator in place would throw at runtime',
    () => {
      const diff = diffFor('02-parse-and-compare.ts');
      expect(diff).toContain('Temporal.Instant.from(dateStr)');
      expect(diff).toContain('Temporal.Now.instant()');
      expect(diff).toContain('Temporal.Instant.compare(parsed, today) < 0');
      expect(diff).not.toMatch(/^\+.*parsed < today/m);
    },
  );

  it(
    'rewrites the ZonedDateTime site in 04 via Instant.from(...).toZonedDateTimeISO(...) ' +
      '(Milestone 11), leaving the AMBIGUOUS toISOString() site alone',
    () => {
      const diff = diffFor('04-timezone.ts');
      expect(diff).toContain("Temporal.Instant.from(isoDate).toZonedDateTimeISO('Asia/Tokyo')");
      const manualReview = result.manualReviewFlags.find((f) => {
        const site = sites.find((s) => s.id === f.usageSiteId);
        return site?.file.endsWith('04-timezone.ts') && site.chainText === 'zoned.toISOString()';
      });
      expect(manualReview).toBeDefined();
    },
  );

  it(
    "Milestone 17: 05's end.diff(start, 'day') still declines, but now for a narrower, " +
      "more honest reason — 'day' needs a calendar anchor this tool can't safely supply " +
      '(the .diff(...) Instant-anchoring fix only covers exact-time units), not merely ' +
      "because 'start'/'end' are themselves un-rewritten — producing no FileDiff at all, " +
      'rather than the old since/total(...) rewrite that would have called .since() on ' +
      'real, un-rewritten dayjs objects and thrown at runtime',
    () => {
      expect(
        result.fileDiffs.find((fd) => fd.file.endsWith('05-diff-duration.ts')),
      ).toBeUndefined();
      const site = sites.find(
        (s) => s.file.endsWith('05-diff-duration.ts') && s.chainText === "end.diff(start, 'day')",
      );
      const flag = result.manualReviewFlags.find((f) => f.usageSiteId === site?.id);
      expect(flag?.reason).toContain('calendar anchor');
    },
  );

  it('rewrites only the .tz(...) call in the 06 reassignment chain', () => {
    const diff = diffFor('06-reassignment.ts');
    expect(diff).toContain("dt.withTimeZone('utc')");
  });

  it('rewrites both origins in 08 to PlainDate.from, translating .year() to a bare .year', () => {
    const diff = diffFor('08-plain-date-fields.ts');
    expect(diff).toContain('Temporal.PlainDate.from(a)');
    expect(diff).toContain('Temporal.PlainDate.from(b)');
    expect(diff).toContain('first.year === second.year');
  });

  it('rewrites the origin in 09 to PlainDateTime.from, translating .hour() to a bare .hour', () => {
    const diff = diffFor('09-plain-date-time-fields.ts');
    expect(diff).toContain('Temporal.PlainDateTime.from(iso)');
    expect(diff).toContain('meeting.hour');
    expect(diff).not.toMatch(/^\+.*\.hour\(\)/m);
  });

  it('translates .format(...) into a template literal in 11, on a ZonedDateTime-classified chain', () => {
    const diff = diffFor('11-format-token.ts');
    expect(diff).toContain(
      "`${String(Temporal.Instant.from(isoDate).toZonedDateTimeISO('Asia/Tokyo').year).padStart(4, '0')}" +
        "-${String(Temporal.Instant.from(isoDate).toZonedDateTimeISO('Asia/Tokyo').month).padStart(2, '0')}" +
        "-${String(Temporal.Instant.from(isoDate).toZonedDateTimeISO('Asia/Tokyo').day).padStart(2, '0')}`",
    );
  });

  it('translates .day() (weekday) into (x.dayOfWeek % 7) in 12', () => {
    const diff = diffFor('12-weekday.ts');
    expect(diff).toContain(
      "(Temporal.Instant.from(isoDate).toZonedDateTimeISO('UTC').dayOfWeek % 7)",
    );
  });

  it('translates .date() (day of month) into a bare .day rename in 13', () => {
    const diff = diffFor('13-day-of-month.ts');
    expect(diff).toContain("Temporal.Instant.from(isoDate).toZonedDateTimeISO('UTC').day;");
  });

  it('translates .month() (zero-indexed) into (x.month - 1) in 14', () => {
    const diff = diffFor('14-month-offset.ts');
    expect(diff).toContain("(Temporal.Instant.from(isoDate).toZonedDateTimeISO('UTC').month - 1)");
  });

  it('flags exactly the 9 AMBIGUOUS sites plus 1 calendar-anchor-gated site for manual review, and rewrites the other 15', () => {
    const ambiguousCount = classifications.filter((c) => c.guess === 'AMBIGUOUS').length;
    expect(ambiguousCount).toBe(9);
    expect(result.manualReviewFlags).toHaveLength(10);

    const totalRewritten = result.fileDiffs.reduce((n, f) => n + f.rewrittenSiteIds.length, 0);
    expect(totalRewritten).toBe(15);
    expect(sites).toHaveLength(25);
  });

  it('never lets a manual-review site slip into a rewrite, or vice versa', () => {
    const rewrittenIds = new Set(result.fileDiffs.flatMap((f) => f.rewrittenSiteIds));
    const manualIds = new Set(result.manualReviewFlags.map((f) => f.usageSiteId));
    for (const site of sites) {
      expect(rewrittenIds.has(site.id) && manualIds.has(site.id)).toBe(false);
      expect(rewrittenIds.has(site.id) || manualIds.has(site.id)).toBe(true);
    }
  });
});

describe('checkCoherence over the fixture corpus', () => {
  const warnings = checkCoherence(sites, result);

  function reasonFor(fileName: string, chainText: string, dependsOnVariable: string) {
    const site = sites.find((s) => s.file.endsWith(fileName) && s.chainText === chainText);
    return warnings.find(
      (w) => w.usageSiteId === site?.id && w.dependsOnVariable === dependsOnVariable,
    );
  }

  it(
    "no longer has anything to flag for 05-diff-duration.ts's end.diff(start, 'day') — " +
      'Milestone 17 declines that site outright rather than generating a rewrite and ' +
      'relying on a coherence warning as the only safety net',
    () => {
      const start = reasonFor('05-diff-duration.ts', "end.diff(start, 'day')", 'start');
      const end = reasonFor('05-diff-duration.ts', "end.diff(start, 'day')", 'end');
      expect(start).toBeUndefined();
      expect(end).toBeUndefined();
    },
  );

  it('flags the 06-reassignment.ts .tz(...) rewrite depending on its un-rewritten .add(...) origin', () => {
    const warning = reasonFor('06-reassignment.ts', "dt.tz('utc')", 'dt');
    expect(warning).toBeDefined();
    expect(warning?.reason).toContain("dt.add(1, 'day')");
  });

  it('produces exactly this 1 warning across the whole fixture corpus', () => {
    expect(warnings).toHaveLength(1);
  });
});
