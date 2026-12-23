import { describe, expect, it } from 'vitest';
import { checkCoherence } from './coherence.js';
import type { RewriteResult, UsageSite } from './types.js';

function site(
  id: string,
  file: string,
  start: number,
  chainText: string,
  assignedTo?: string,
  flowContext: UsageSite['flowContext'] = [],
): UsageSite {
  return {
    id,
    library: 'luxon',
    file,
    range: { start, end: start + chainText.length },
    chainText,
    assignedTo,
    flowContext,
  };
}

function resultWithRewritten(ids: string[]): RewriteResult {
  return {
    fileDiffs: [{ file: 'irrelevant.ts', diff: '', rewrittenSiteIds: ids }],
    manualReviewFlags: [],
  };
}

describe('checkCoherence', () => {
  it('flags a rewritten site depending on an un-rewritten origin via the chain root identifier', () => {
    const origin = site('origin', 'a.ts', 0, 'DateTime.now()', 'dt');
    const dependent = site('dependent', 'a.ts', 20, "dt.setZone('utc')");
    const warnings = checkCoherence([origin, dependent], resultWithRewritten([dependent.id]));

    expect(warnings).toEqual([
      {
        type: 'coherence-warning',
        kind: 'unrewritten-dependency',
        usageSiteId: dependent.id,
        dependsOnUsageSiteId: origin.id,
        dependsOnVariable: 'dt',
        reason:
          'rewritten site reads "dt" (dt.setZone(\'utc\')), but its origin (DateTime.now()) ' +
          'was not rewritten and may still be a luxon value at runtime',
      },
    ]);
  });

  it('flags a dependency referenced only as an argument token, not the chain root (the start/end case)', () => {
    const start = site('start-site', 'a.ts', 0, 'DateTime.fromISO(a)', 'start');
    const end = site('end-site', 'a.ts', 20, 'DateTime.fromISO(b)', 'end');
    const dependent = site('dependent', 'a.ts', 40, "end.diff(start, 'days').days");
    const warnings = checkCoherence([start, end, dependent], resultWithRewritten([dependent.id]));

    expect(warnings).toHaveLength(2);
    expect(warnings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ dependsOnVariable: 'start', dependsOnUsageSiteId: start.id }),
        expect.objectContaining({ dependsOnVariable: 'end', dependsOnUsageSiteId: end.id }),
      ]),
    );
  });

  it("reports no warnings when a dependent site's origin was also rewritten", () => {
    const origin = site('origin', 'a.ts', 0, 'DateTime.fromISO(x)', 'dt');
    const dependent = site('dependent', 'a.ts', 20, 'dt.year');
    const warnings = checkCoherence(
      [origin, dependent],
      resultWithRewritten([origin.id, dependent.id]),
    );

    expect(warnings).toEqual([]);
  });

  it('ignores sites in a different file entirely', () => {
    const origin = site('origin', 'other.ts', 0, 'DateTime.now()', 'dt');
    const dependent = site('dependent', 'a.ts', 20, "dt.setZone('utc')");
    const warnings = checkCoherence([origin, dependent], resultWithRewritten([dependent.id]));

    expect(warnings).toEqual([]);
  });

  it(
    'documented limitation: an unrelated same-named variable from a different scope, sitting ' +
      'between a site and its real (rewritten) origin, produces a false-positive warning — ' +
      'this checker is a heuristic over text, not a real dataflow graph',
    () => {
      // f1 declares x (rewritten) ... f2 declares an unrelated x (NOT rewritten) ... f1 reads its own x.
      const f1Origin = site('f1-origin', 'a.ts', 0, 'DateTime.fromISO(seed1)', 'x');
      const f2Origin = site('f2-origin', 'a.ts', 20, 'DateTime.now()', 'x');
      const f1Usage = site('f1-usage', 'a.ts', 40, "x.setZone('utc')");

      const warnings = checkCoherence(
        [f1Origin, f2Origin, f1Usage],
        resultWithRewritten([f1Origin.id, f1Usage.id]),
      );

      // f1Usage's real origin (f1Origin) WAS rewritten, so a scope-aware checker would report
      // nothing here — but this heuristic picks the nearest *preceding* same-named assignment
      // regardless of scope, so it incorrectly flags f2Origin (unrewritten) as the dependency.
      expect(warnings).toEqual([
        expect.objectContaining({ dependsOnVariable: 'x', dependsOnUsageSiteId: f2Origin.id }),
      ]);
    },
  );

  describe('Milestone 18: .isValid read after rewrite', () => {
    it('flags a rewritten site whose flowContext records a downstream .isValid read', () => {
      const origin = site('origin', 'a.ts', 0, 'DateTime.fromJSDate(date)', 'parsed', [
        'chained-call:isValid',
      ]);
      const warnings = checkCoherence([origin], resultWithRewritten([origin.id]));

      expect(warnings).toEqual([
        {
          type: 'coherence-warning',
          kind: 'isvalid-after-rewrite',
          usageSiteId: origin.id,
          dependsOnUsageSiteId: origin.id,
          dependsOnVariable: 'parsed',
          reason:
            '"parsed" (DateTime.fromJSDate(date)) was rewritten to a Temporal value, but is ' +
            'read via ".isValid" elsewhere in this file — Temporal has no .isValid property at ' +
            "all (confirmed: it's undefined, not false), so that check will always evaluate " +
            'falsy after this rewrite, regardless of whether parsing actually succeeded',
        },
      ]);
    });

    it('does not flag an un-rewritten site even if it has a downstream .isValid read', () => {
      const origin = site('origin', 'a.ts', 0, 'DateTime.fromJSDate(date)', 'parsed', [
        'chained-call:isValid',
      ]);
      const warnings = checkCoherence([origin], resultWithRewritten([]));

      expect(warnings).toEqual([]);
    });

    it('does not flag a rewritten site with no .isValid read at all', () => {
      const origin = site('origin', 'a.ts', 0, 'DateTime.fromJSDate(date)', 'parsed', [
        'chained-call:year',
      ]);
      const warnings = checkCoherence([origin], resultWithRewritten([origin.id]));

      expect(warnings).toEqual([]);
    });
  });
});
