import { describe, expect, it } from 'vitest';
import { runValidationBattery } from './validator.js';
import type {
  Classification,
  LibraryAdapter,
  MappingResult,
  ParsedCallChain,
  ValidationCase,
} from './types.js';

/** Mirrors rewriter.test.ts's inline fakeAdapter convention: a plain object, no mocking lib. */
function makeFakeAdapter(validationCases: ValidationCase[], withGlobals = true): LibraryAdapter {
  return {
    libraryName: 'luxon',
    mutatesInPlace: false,
    formatTokenDialect: 'none',
    mapUsageSite(chain: ParsedCallChain, classification: Classification): MappingResult {
      if (classification.guess === 'AMBIGUOUS' || chain.rootText === 'TRIGGER_MANUAL_REVIEW') {
        return { type: 'manual-review', usageSiteId: chain.usageSiteId, reason: 'test' };
      }
      // Trivial pass-through: the "new" expression is always exactly the chain's rootText.
      return {
        type: 'rewrite',
        usageSiteId: chain.usageSiteId,
        newText: chain.rootText,
        requiresTemporalImport: false,
      };
    },
    ...(withGlobals && { getValidationGlobals: () => ({ old: { Math }, new: { Math } }) }),
    validationCases,
  };
}

function cls(): Classification {
  return { usageSiteId: 't', guess: 'Instant', confidence: 'high', reason: 'test' };
}

/** A single-origin case where buildOldExpression/buildChain independently control each side's text. */
function singleOriginCase(
  id: string,
  oldExpr: string,
  newExpr: string,
  seedDescription = 'seed',
): ValidationCase {
  return {
    id,
    description: id,
    origins: [
      {
        classification: cls(),
        buildChain: () => ({ usageSiteId: 't', rootText: newExpr, links: [] }),
        buildOldExpression: () => oldExpr,
      },
    ],
    buildCombinedChain: (newTexts) => ({ usageSiteId: 't', rootText: newTexts[0]!, links: [] }),
    classification: cls(),
    combineOld: (oldTexts) => oldTexts[0]!,
    observe: { old: '', new: '' },
    seedCases: [{ description: seedDescription, seeds: [''] }],
  };
}

describe('runValidationBattery', () => {
  it('returns an empty array when the adapter declares no validationCases', () => {
    const adapter = makeFakeAdapter([]);
    expect(runValidationBattery(adapter)).toEqual([]);
  });

  it('reports no mismatch when old and new expressions agree', () => {
    const adapter = makeFakeAdapter([singleOriginCase('agree', 'Math.abs(-5)', 'Math.abs(-5)')]);
    expect(runValidationBattery(adapter)).toEqual([]);
  });

  it('reports a mismatch when old and new disagree in value', () => {
    const adapter = makeFakeAdapter([
      singleOriginCase('disagree-value', 'Math.abs(-5)', 'Math.abs(-6)'),
    ]);
    const findings = runValidationBattery(adapter);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      type: 'validation-mismatch',
      caseId: 'disagree-value',
      old: { threw: false, value: 5 },
      new: { threw: false, value: 6 },
    });
  });

  it('reports a mismatch when one side throws and the other does not', () => {
    const adapter = makeFakeAdapter([
      singleOriginCase('disagree-throw', '5', "(() => { throw new Error('boom'); })()"),
    ]);
    const findings = runValidationBattery(adapter);
    expect(findings).toHaveLength(1);
    expect(findings[0].old).toEqual({ threw: false, value: 5 });
    expect(findings[0].new).toMatchObject({ threw: true, errorName: 'Error' });
  });

  it('treats two throws as agreement, even with different error messages', () => {
    const adapter = makeFakeAdapter([
      singleOriginCase(
        'both-throw',
        "(() => { throw new Error('x'); })()",
        "(() => { throw new Error('y'); })()",
      ),
    ]);
    expect(runValidationBattery(adapter)).toEqual([]);
  });

  it('treats NaN as equal to NaN even when produced by different expressions', () => {
    const adapter = makeFakeAdapter([singleOriginCase('nan-agree', '0 / 0', 'NaN')]);
    expect(runValidationBattery(adapter)).toEqual([]);
  });

  it('skips a case entirely when an origin maps to manual-review, even if it would otherwise mismatch', () => {
    const adapter = makeFakeAdapter([singleOriginCase('skipped', '1', 'TRIGGER_MANUAL_REVIEW')]);
    expect(runValidationBattery(adapter)).toEqual([]);
  });

  it('falls back to empty globals when the adapter has no getValidationGlobals', () => {
    const adapter = makeFakeAdapter([singleOriginCase('no-globals-needed', '1 + 1', '2')], false);
    expect(runValidationBattery(adapter)).toEqual([]);
  });
});
