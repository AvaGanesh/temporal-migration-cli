/**
 * Module 4b — Validation harness (execution-based differential battery).
 *
 * Generic engine, library-agnostic: an adapter supplies its own
 * `validationCases`/`getValidationGlobals`, and this module evaluates the
 * old-library vs. Temporal expression for each case/seed and reports
 * disagreements. It always calls the adapter's real `mapUsageSite` to
 * produce the "new" side, so it can never drift out of sync with the
 * adapter's actual lookup table.
 *
 * `temporal-polyfill` is a real dependency of this package: Temporal is the
 * single universal rewrite *target* across every adapter, not one of the
 * "source libraries" the rest of core stays agnostic to (core already
 * hardcodes the 'temporal-polyfill' module specifier textually, in
 * rewriter.ts's manageImports — this is the same fact, now also a runtime
 * dependency). Core must never depend on a source library (luxon/moment/
 * etc.) — only each adapter package does, for its own old-library globals.
 *
 * Every expression evaluated here is built from literals an adapter defines
 * itself (seed strings + its own mapping output) — never from text scanned
 * out of a real project. `new Function` is isolated evaluation of a fixed,
 * trusted battery, not of scanned code.
 */
import { Temporal } from 'temporal-polyfill';
import type { LibraryAdapter, ValidationMismatch, ValidationOutcome } from './types.js';

export function getTemporalValidationGlobal(): { Temporal: typeof Temporal } {
  return { Temporal };
}

function evaluate(expr: string, globals: Record<string, unknown>): ValidationOutcome {
  const names = Object.keys(globals);
  try {
    const fn = new Function(...names, `return (${expr});`);
    return { threw: false, value: fn(...names.map((n) => globals[n])) as unknown };
  } catch (e) {
    const err = e as Error;
    return { threw: true, errorName: err.constructor.name, message: err.message };
  }
}

function outcomesMatch(a: ValidationOutcome, b: ValidationOutcome): boolean {
  if (a.threw !== b.threw) return false;
  if (a.threw && b.threw) return true;
  if (a.threw || b.threw) return false;
  if (typeof a.value === 'number' && typeof b.value === 'number') {
    return a.value === b.value || (Number.isNaN(a.value) && Number.isNaN(b.value));
  }
  return a.value === b.value;
}

export function runValidationBattery(adapter: LibraryAdapter): ValidationMismatch[] {
  const cases = adapter.validationCases ?? [];
  if (cases.length === 0) return [];
  const globals = adapter.getValidationGlobals?.() ?? { old: {}, new: {} };

  const findings: ValidationMismatch[] = [];
  for (const kase of cases) {
    for (const seedCase of kase.seedCases) {
      const originOldTexts: string[] = [];
      const originNewTexts: string[] = [];
      let skip = false;

      for (let i = 0; i < kase.origins.length; i++) {
        const origin = kase.origins[i]!;
        const seed = seedCase.seeds[i]!;
        originOldTexts.push(origin.buildOldExpression(seed));
        const mapped = adapter.mapUsageSite(origin.buildChain(seed), origin.classification);
        if (mapped.type === 'manual-review') {
          skip = true;
          break;
        }
        originNewTexts.push(mapped.newText);
      }
      if (skip) continue;

      const mapped = adapter.mapUsageSite(
        kase.buildCombinedChain(originNewTexts),
        kase.classification,
      );
      if (mapped.type === 'manual-review') continue;

      const oldExpr = `${kase.combineOld(originOldTexts)}${kase.observe.old}`;
      const newExpr = `${mapped.newText}${kase.observe.new}`;
      const oldOutcome = evaluate(oldExpr, globals.old);
      const newOutcome = evaluate(newExpr, globals.new);

      if (!outcomesMatch(oldOutcome, newOutcome)) {
        findings.push({
          type: 'validation-mismatch',
          caseId: kase.id,
          seedDescription: seedCase.description,
          seeds: seedCase.seeds,
          old: oldOutcome,
          new: newOutcome,
          reason: `old "${oldExpr}" and new "${newExpr}" disagree for "${seedCase.description}"`,
        });
      }
    }
  }
  return findings;
}
