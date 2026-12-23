import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  checkCoherence,
  classifyUsageSites,
  runRewriter,
  scanProject,
} from '@temporal-migrate/core';
import { dateFnsAdapter } from './index.js';

const FIXTURES_DIR = path.resolve(
  fileURLToPath(new URL('.', import.meta.url)),
  '../../../fixtures/date-fns',
);

const sites = scanProject({ rootDir: FIXTURES_DIR });
const classifications = classifyUsageSites(sites);
const result = runRewriter({
  rootDir: FIXTURES_DIR,
  sites,
  classifications,
  adapter: dateFnsAdapter,
});

describe('end-to-end: scan -> classify -> dateFnsAdapter -> runRewriter on the fixtures', () => {
  it(
    "produces no FileDiff at all — date-fns's functional style is structurally invisible to the " +
      "Classifier's dot-chain text patterns (see index.ts), and the one site that DOES reach a " +
      "confident classification (02's relational-comparison path) still can't be safely rewritten " +
      'alone (see the next test)',
    () => {
      for (const f of [
        '01-basic-parse.ts',
        '02-parse-and-compare.ts',
        '03-chained-format.ts',
        '04-diff-duration.ts',
        '05-stored-on-object.ts',
        '06-ambiguous-passthrough.ts',
      ]) {
        expect(result.fileDiffs.find((fd) => fd.file.endsWith(f))).toBeUndefined();
      }
    },
  );

  it(
    'flags the confidently-classified Instant site in 02 for manual review, not a rewrite — ' +
      "it's compared via bare `<` against `new Date()`, which is never scanned (not a date-fns " +
      'import) and so can never be confirmed as a matching Temporal type; Temporal throws on ' +
      'implicit valueOf()-based comparison, so rewriting `parsed` alone would produce a ' +
      'runtime-throwing comparison (the Milestone 10 cross-cutting fix)',
    () => {
      const parsedSite = sites.find(
        (s) => s.file.endsWith('02-parse-and-compare.ts') && s.chainText === 'parseISO(dateStr)',
      );
      const flag = result.manualReviewFlags.find((f) => f.usageSiteId === parsedSite?.id);
      expect(flag).toBeDefined();
      expect(flag?.reason).toContain('compared with a bare relational operator');
    },
  );

  it(
    "flags all three sites in 03 (nested addDays/format) as AMBIGUOUS — date-fns's nesting " +
      "produces independent sites with no 'same chain' signal the way Luxon/Day.js/Moment's method chaining does",
    () => {
      const ambiguousChainTexts = sites
        .filter((s) => s.file.endsWith('03-chained-format.ts'))
        .map((s) => s.chainText);
      expect(ambiguousChainTexts.sort()).toEqual(
        [
          "format(addDays(parseISO(iso), 7), 'yyyy-MM-dd')",
          'addDays(parseISO(iso), 7)',
          'parseISO(iso)',
        ].sort(),
      );
      for (const site of sites.filter((s) => s.file.endsWith('03-chained-format.ts'))) {
        const c = classifications.find((cl) => cl.usageSiteId === site.id);
        expect(c?.guess).toBe('AMBIGUOUS');
      }
    },
  );

  it(
    "flags differenceInDays in 04 as AMBIGUOUS — unlike Luxon/Day.js/Moment's literal '.diff(' text match, " +
      "the Classifier's DURATION_PATTERN never matches date-fns's differenceInDays(...) by name",
    () => {
      const diffSite = sites.find(
        (s) =>
          s.file.endsWith('04-diff-duration.ts') && s.chainText === 'differenceInDays(end, start)',
      );
      const c = classifications.find((cl) => cl.usageSiteId === diffSite?.id);
      expect(c?.guess).toBe('AMBIGUOUS');
    },
  );

  it(
    'flags exactly the 9 AMBIGUOUS sites plus the 1 comparison-downgraded site for manual ' +
      "review, and rewrites none — the Classifier confidently guesses Instant for 10 sites' " +
      "worth of classification, but the comparison fix means none of this fixture set's sites " +
      'can be safely rewritten end to end',
    () => {
      const ambiguousCount = classifications.filter((c) => c.guess === 'AMBIGUOUS').length;
      expect(ambiguousCount).toBe(9);
      expect(result.manualReviewFlags).toHaveLength(10);

      const totalRewritten = result.fileDiffs.reduce((n, f) => n + f.rewrittenSiteIds.length, 0);
      expect(totalRewritten).toBe(0);
      expect(sites).toHaveLength(10);
    },
  );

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
  it('produces no warnings — only one site is ever rewritten, with no cross-site dependency to flag', () => {
    const warnings = checkCoherence(sites, result);
    expect(warnings).toHaveLength(0);
  });
});
