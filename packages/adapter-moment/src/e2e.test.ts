import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  checkCoherence,
  classifyUsageSites,
  runRewriter,
  scanProject,
} from '@temporal-migrate/core';
import { momentAdapter } from './index.js';

const FIXTURES_DIR = path.resolve(
  fileURLToPath(new URL('.', import.meta.url)),
  '../../../fixtures/moment',
);

const sites = scanProject({ rootDir: FIXTURES_DIR });
const classifications = classifyUsageSites(sites);
const result = runRewriter({
  rootDir: FIXTURES_DIR,
  sites,
  classifications,
  adapter: momentAdapter,
});

function diffFor(fileName: string) {
  const fileDiff = result.fileDiffs.find((f) => f.file.endsWith(fileName));
  if (!fileDiff)
    throw new Error(`no FileDiff for ${fileName} — was it expected to have zero rewrites?`);
  return fileDiff.diff;
}

function manualReviewReasonFor(fileName: string, chainText: string) {
  const site = sites.find((s) => s.file.endsWith(fileName) && s.chainText === chainText);
  const flag = result.manualReviewFlags.find((f) => f.usageSiteId === site?.id);
  return flag?.reason;
}

describe('end-to-end: scan -> classify -> momentAdapter -> runRewriter on the fixtures', () => {
  it('produces no FileDiff for files where every site is AMBIGUOUS (01, 10)', () => {
    for (const f of ['01-basic-now.ts', '10-ambiguous-passthrough.ts']) {
      expect(result.fileDiffs.find((fd) => fd.file.endsWith(f))).toBeUndefined();
    }
  });

  it(
    "Milestone 17: 04's end.diff(start, 'day') still declines, but now for a narrower, " +
      "more honest reason — 'day' needs a calendar anchor this tool can't safely supply " +
      '(the .diff(...) Instant-anchoring fix only covers exact-time units), not merely ' +
      "because 'start'/'end' are themselves un-rewritten — producing no FileDiff at all, " +
      'rather than the old since/total(...) rewrite that would have called .since() on ' +
      'real, un-rewritten moment objects and thrown at runtime (see the removed coherence ' +
      'test below for how that was only ever caught by a warning, not prevented)',
    () => {
      expect(
        result.fileDiffs.find((fd) => fd.file.endsWith('04-diff-duration.ts')),
      ).toBeUndefined();
      const reason = manualReviewReasonFor('04-diff-duration.ts', "end.diff(start, 'day')");
      expect(reason).toContain('calendar anchor');
    },
  );

  it(
    'Milestone 16: 03 now classifies confidently (PlainDate, via its own trailing ' +
      ".format('YYYY-MM-DD') call's date-only tokens) but still produces no FileDiff — " +
      "mutation-safety gating (Milestone 7) correctly declines the chain's .add(...) call, " +
      "since its result here isn't reassigned back to 'moment' the same way",
    () => {
      expect(
        result.fileDiffs.find((fd) => fd.file.endsWith('03-chained-format.ts')),
      ).toBeUndefined();
      const reason = manualReviewReasonFor(
        '03-chained-format.ts',
        "moment().add(7, 'day').format('YYYY-MM-DD')",
      );
      expect(reason).toContain('mutates in place');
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

  it('translates a mutating .add(...) reassigned to the same name in 05, including the getter read', () => {
    const diff = diffFor('05-safe-reassignment.ts');
    expect(diff).toContain('dt = dt.add({ years: 1 })');
    expect(diff).toContain('dt.year');
  });

  it('flags the discarded .add(...).diff(...) in 06 for manual review, as a single combined site, while its siblings still rewrite', () => {
    const reason = manualReviewReasonFor(
      '06-discarded-mutation.ts',
      "dt.add(1, 'year').diff(dt, 'day')",
    );
    expect(reason).toContain('discarded');
    // The origin and the final getter read are independently confident and DO get rewritten.
    const diff = diffFor('06-discarded-mutation.ts');
    expect(diff).toContain('Temporal.PlainDate.from(iso)');
    expect(diff).toContain('dt.year');
    expect(diff).not.toMatch(/^\+.*\.add\(/m);
  });

  it('flags .add(...) assigned to a new variable in 07, while both sibling getter reads still translate', () => {
    const diff = diffFor('07-unsafe-new-variable.ts');
    expect(diff).toContain('dt.year');
    expect(diff).toContain('advanced.year');
    expect(diff).not.toMatch(/^\+.*\.add\(/m);
    const reason = manualReviewReasonFor('07-unsafe-new-variable.ts', "dt.add(1, 'year')");
    expect(reason).toContain("isn't reassigned back to the same variable");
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

  it('flags exactly the 4 AMBIGUOUS sites plus 4 mutation/calendar-anchor-gated sites for manual review, and rewrites the other 16', () => {
    const ambiguousCount = classifications.filter((c) => c.guess === 'AMBIGUOUS').length;
    expect(ambiguousCount).toBe(4);
    expect(result.manualReviewFlags).toHaveLength(8);

    const totalRewritten = result.fileDiffs.reduce((n, f) => n + f.rewrittenSiteIds.length, 0);
    expect(totalRewritten).toBe(16);
    expect(sites).toHaveLength(24);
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

  it(
    "no longer has anything to flag for 04-diff-duration.ts's end.diff(start, 'day') — " +
      'Milestone 17 declines that site outright (see e2e.test.ts) rather than generating ' +
      'a rewrite and relying on a coherence warning as the only safety net',
    () => {
      const start = sites.find(
        (s) => s.file.endsWith('04-diff-duration.ts') && s.chainText === "end.diff(start, 'day')",
      );
      const matches = warnings.filter((w) => w.usageSiteId === start?.id);
      expect(matches).toHaveLength(0);
    },
  );

  it("independently catches 07's aliasing risk from a different angle: advanced.year() depends on the un-rewritten .add(...)", () => {
    const advancedRead = sites.find(
      (s) => s.file.endsWith('07-unsafe-new-variable.ts') && s.chainText === 'advanced.year()',
    );
    const warning = warnings.find((w) => w.usageSiteId === advancedRead?.id);
    expect(warning).toBeDefined();
    expect(warning?.dependsOnVariable).toBe('advanced');
    expect(warning?.reason).toContain("dt.add(1, 'year')");
  });

  it('produces exactly this 1 warning across the whole fixture corpus', () => {
    expect(warnings).toHaveLength(1);
  });
});
