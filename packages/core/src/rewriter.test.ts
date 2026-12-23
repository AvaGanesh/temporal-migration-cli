import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Project, SyntaxKind } from 'ts-morph';
import { describe, expect, it } from 'vitest';
import { parseCallChain, runRewriter } from './rewriter.js';
import { scanProject } from './scanner.js';
import type { Classification, LibraryAdapter } from './types.js';

describe('parseCallChain', () => {
  function chainRootFor(source: string) {
    const project = new Project({ useInMemoryFileSystem: true });
    const file = project.createSourceFile('test.ts', source);
    // The scanned chain root is always the top-level expression of the return statement here.
    const returnStatement = file.getDescendantsOfKind(SyntaxKind.ReturnStatement)[0]!;
    return returnStatement.getExpressionOrThrow();
  }

  it('decomposes a multi-link chain into an ordered flat link list', () => {
    const node = chainRootFor(
      "function f() { return DateTime.fromISO(isoDate).setZone('Asia/Tokyo'); }",
    );
    const chain = parseCallChain('site-1', node);
    expect(chain.rootText).toBe('DateTime');
    expect(chain.links).toEqual([
      { method: 'fromISO', args: ['isoDate'] },
      { method: 'setZone', args: ["'Asia/Tokyo'"] },
    ]);
  });

  it('captures a trailing bare property access as a no-args link', () => {
    const node = chainRootFor("function f() { return end.diff(start, 'days').days; }");
    const chain = parseCallChain('site-1', node);
    expect(chain.rootText).toBe('end');
    expect(chain.links).toEqual([
      { method: 'diff', args: ['start', "'days'"] },
      { method: 'days', args: [] },
    ]);
  });

  it('handles a bare root with no chain at all', () => {
    const node = chainRootFor('function f() { return dt; }');
    const chain = parseCallChain('site-1', node);
    expect(chain.rootText).toBe('dt');
    expect(chain.links).toEqual([]);
  });
});

describe('parseCallChain resultUsage', () => {
  function firstCallExpressionIn(source: string) {
    const project = new Project({ useInMemoryFileSystem: true });
    const file = project.createSourceFile('test.ts', source);
    return file.getDescendantsOfKind(SyntaxKind.CallExpression)[0]!;
  }

  it("flags a bare-statement call (result thrown away) as 'discarded'", () => {
    const node = firstCallExpressionIn("function f(a) { a.add(1, 'day'); }");
    expect(parseCallChain('site-1', node).resultUsage).toBe('discarded');
  });

  it("flags x = x.method(...) (Moment's own mutation idiom) as 'reassigned-same-name'", () => {
    const node = firstCallExpressionIn("function f(a) { a = a.add(1, 'day'); }");
    expect(parseCallChain('site-1', node).resultUsage).toBe('reassigned-same-name');
  });

  it("flags assignment to a DIFFERENT variable as 'other' — the original receiver could still be read elsewhere", () => {
    const node = firstCallExpressionIn("function f(a) { const b = a.add(1, 'day'); }");
    expect(parseCallChain('site-1', node).resultUsage).toBe('other');
  });

  it("flags a returned result as 'other'", () => {
    const node = firstCallExpressionIn("function f(a) { return a.add(1, 'day'); }");
    expect(parseCallChain('site-1', node).resultUsage).toBe('other');
  });

  it('does not mistake x = y.method(...) (a different receiver) for the same-name idiom', () => {
    const node = firstCallExpressionIn("function f(a, b) { a = b.add(1, 'day'); }");
    expect(parseCallChain('site-1', node).resultUsage).toBe('other');
  });
});

describe('runRewriter (mechanics, via a fake adapter)', () => {
  const fakeAdapter: LibraryAdapter = {
    libraryName: 'luxon',
    mutatesInPlace: false,
    formatTokenDialect: 'none',
    mapUsageSite(chain, classification) {
      if (classification.guess === 'AMBIGUOUS') {
        return { type: 'manual-review', usageSiteId: chain.usageSiteId, reason: 'test: ambiguous' };
      }
      return {
        type: 'rewrite',
        usageSiteId: chain.usageSiteId,
        newText: 'FAKE_NOW()',
        requiresTemporalImport: true,
      };
    },
  };

  function withTempDir(files: Record<string, string>, run: (dir: string) => void): void {
    const dir = mkdtempSync(path.join(tmpdir(), 'temporal-migrate-rewriter-test-'));
    try {
      for (const [name, content] of Object.entries(files)) {
        writeFileSync(path.join(dir, name), content, 'utf-8');
      }
      run(dir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it('rewrites every reference, swaps the import, and applies right-to-left without corrupting offsets', () => {
    withTempDir(
      {
        'sampleA.ts': [
          "import { DateTime } from 'luxon';",
          '',
          'export function first(): number {',
          '  const a = DateTime.now();',
          '  const b = DateTime.now();',
          '  return 1;',
          '}',
          '',
        ].join('\n'),
      },
      (dir) => {
        const sites = scanProject({ rootDir: dir });
        expect(sites).toHaveLength(2);

        const classifications: Classification[] = sites.map((s) => ({
          usageSiteId: s.id,
          guess: 'Instant',
          confidence: 'high',
          reason: 'test',
        }));

        const result = runRewriter({ rootDir: dir, sites, classifications, adapter: fakeAdapter });

        expect(result.manualReviewFlags).toHaveLength(0);
        expect(result.fileDiffs).toHaveLength(1);
        const [fileDiff] = result.fileDiffs;
        expect(fileDiff.rewrittenSiteIds).toHaveLength(2);
        expect(fileDiff.diff).toContain('FAKE_NOW()');
        // The luxon import is removed (shows up only as a deleted "-" line) and never re-added.
        expect(fileDiff.diff).toContain("-import { DateTime } from 'luxon';");
        expect(fileDiff.diff).not.toMatch(/^\+.*from 'luxon'/m);
        expect(fileDiff.diff).toMatch(/^\+.*from "temporal-polyfill"/m);
      },
    );
  });

  it('produces no FileDiff for a file whose only site is AMBIGUOUS, and reports it as manual review', () => {
    withTempDir(
      {
        'sampleB.ts': [
          "import { DateTime } from 'luxon';",
          '',
          'export function second(): number {',
          '  const c = DateTime.now();',
          '  return 2;',
          '}',
          '',
        ].join('\n'),
      },
      (dir) => {
        const sites = scanProject({ rootDir: dir });
        expect(sites).toHaveLength(1);

        const classifications: Classification[] = sites.map((s) => ({
          usageSiteId: s.id,
          guess: 'AMBIGUOUS',
          confidence: 'low',
          reason: 'test: no signal',
        }));

        const result = runRewriter({ rootDir: dir, sites, classifications, adapter: fakeAdapter });

        expect(result.fileDiffs).toHaveLength(0);
        expect(result.manualReviewFlags).toHaveLength(1);
        expect(result.manualReviewFlags[0].usageSiteId).toBe(sites[0].id);
      },
    );
  });

  it('keeps the source-library import when some references in the file remain unrewritten', () => {
    withTempDir(
      {
        'sampleC.ts': [
          "import { DateTime } from 'luxon';",
          '',
          'export function third(): number {',
          '  const a = DateTime.now();',
          '  const b = DateTime.now();',
          '  return 1;',
          '}',
          '',
        ].join('\n'),
      },
      (dir) => {
        const sites = scanProject({ rootDir: dir });
        expect(sites).toHaveLength(2);

        // Only rewrite the first site; leave the second AMBIGUOUS.
        const classifications: Classification[] = sites.map((s, i) => ({
          usageSiteId: s.id,
          guess: i === 0 ? 'Instant' : 'AMBIGUOUS',
          confidence: i === 0 ? 'high' : 'low',
          reason: 'test',
        }));

        const result = runRewriter({ rootDir: dir, sites, classifications, adapter: fakeAdapter });

        expect(result.fileDiffs).toHaveLength(1);
        expect(result.manualReviewFlags).toHaveLength(1);
        // DateTime is still referenced by the un-rewritten second site, so the import must stay.
        expect(result.fileDiffs[0].diff).toContain("from 'luxon'");
      },
    );
  });

  it("never feeds a different library's sites into this adapter, even if scanned alongside it", () => {
    withTempDir(
      {
        'mixed.ts': [
          "import { DateTime } from 'luxon';",
          "import dayjs from 'dayjs';",
          '',
          'export function luxonSite(): number {',
          '  const a = DateTime.now();',
          '  return 1;',
          '}',
          '',
          'export function dayjsSite(): number {',
          '  const b = dayjs();',
          '  return 2;',
          '}',
          '',
        ].join('\n'),
      },
      (dir) => {
        const sites = scanProject({ rootDir: dir });
        expect(sites.map((s) => s.library).sort()).toEqual(['dayjs', 'luxon']);

        const classifications: Classification[] = sites.map((s) => ({
          usageSiteId: s.id,
          guess: 'Instant',
          confidence: 'high',
          reason: 'test',
        }));

        const result = runRewriter({ rootDir: dir, sites, classifications, adapter: fakeAdapter });

        // Only the luxon site is this adapter's concern: rewritten. The dayjs
        // site is excluded entirely — not rewritten, and not manual-review either.
        expect(result.manualReviewFlags).toHaveLength(0);
        expect(result.fileDiffs).toHaveLength(1);
        expect(result.fileDiffs[0].rewrittenSiteIds).toHaveLength(1);
        expect(result.fileDiffs[0].diff).toContain('FAKE_NOW()');
        expect(result.fileDiffs[0].diff).not.toMatch(/^\+.*dayjs\(\)/m);
      },
    );
  });
});

describe('resolveComparisonRewrites (Milestone 10 — bare relational comparisons), via runRewriter', () => {
  // Distinguishes the compare()-function chosen (which keys off classification.guess)
  // from the rewritten text itself (which keys off this adapter's own naming) — so a
  // test asserting `Temporal.Instant.compare(...)` is checking the real decision logic,
  // not just echoing back a hardcoded 'FAKE_NOW()' string.
  const fakeComparisonAdapter: LibraryAdapter = {
    libraryName: 'luxon',
    mutatesInPlace: false,
    formatTokenDialect: 'none',
    mapUsageSite(chain, classification) {
      if (classification.guess === 'AMBIGUOUS') {
        return { type: 'manual-review', usageSiteId: chain.usageSiteId, reason: 'test: ambiguous' };
      }
      return {
        type: 'rewrite',
        usageSiteId: chain.usageSiteId,
        newText: `FAKE_${classification.guess.toUpperCase()}()`,
        requiresTemporalImport: true,
      };
    },
  };

  function withTempDir(files: Record<string, string>, run: (dir: string) => void): void {
    const dir = mkdtempSync(path.join(tmpdir(), 'temporal-migrate-comparison-test-'));
    try {
      for (const [name, content] of Object.entries(files)) {
        writeFileSync(path.join(dir, name), content, 'utf-8');
      }
      run(dir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  function classify(sites: { id: string }[], guesses: Record<number, Classification['guess']>) {
    return sites.map((s, i) => ({
      usageSiteId: s.id,
      guess: guesses[i] ?? 'AMBIGUOUS',
      confidence: guesses[i] && guesses[i] !== 'AMBIGUOUS' ? ('high' as const) : ('low' as const),
      reason: 'test',
    }));
  }

  it('combines two identifier-traced operands of the SAME type into one Temporal.X.compare(...) call, and still rewrites both origin declarations', () => {
    withTempDir(
      {
        'cmp.ts': [
          "import { DateTime } from 'luxon';",
          '',
          'export function cmp(dateStr: string): boolean {',
          '  const parsed = DateTime.fromISO(dateStr);',
          '  const today = DateTime.now();',
          '  return parsed < today;',
          '}',
          '',
        ].join('\n'),
      },
      (dir) => {
        const sites = scanProject({ rootDir: dir });
        expect(sites).toHaveLength(2);
        const classifications = classify(sites, { 0: 'Instant', 1: 'Instant' });

        const result = runRewriter({
          rootDir: dir,
          sites,
          classifications,
          adapter: fakeComparisonAdapter,
        });

        expect(result.manualReviewFlags).toHaveLength(0);
        expect(result.fileDiffs).toHaveLength(1);
        const [fileDiff] = result.fileDiffs;
        // Both origins rewritten AND counted — never double-counted.
        expect(fileDiff.rewrittenSiteIds).toHaveLength(2);
        expect(new Set(fileDiff.rewrittenSiteIds).size).toBe(2);
        expect(fileDiff.diff).toContain('const parsed = FAKE_INSTANT();');
        expect(fileDiff.diff).toContain('const today = FAKE_INSTANT();');
        expect(fileDiff.diff).toContain('Temporal.Instant.compare(parsed, today) < 0');
        expect(fileDiff.diff).not.toMatch(/^\+.*parsed < today/m);
      },
    );
  });

  it('combines two DIRECT (inline, un-assigned) operands of the same type, subsuming both into the compare() call', () => {
    withTempDir(
      {
        'cmp.ts': [
          "import { DateTime } from 'luxon';",
          '',
          'export function cmp(): boolean {',
          '  return DateTime.now() < DateTime.now();',
          '}',
          '',
        ].join('\n'),
      },
      (dir) => {
        const sites = scanProject({ rootDir: dir });
        expect(sites).toHaveLength(2);
        const classifications = classify(sites, { 0: 'Instant', 1: 'Instant' });

        const result = runRewriter({
          rootDir: dir,
          sites,
          classifications,
          adapter: fakeComparisonAdapter,
        });

        expect(result.manualReviewFlags).toHaveLength(0);
        expect(result.fileDiffs).toHaveLength(1);
        const [fileDiff] = result.fileDiffs;
        expect(fileDiff.rewrittenSiteIds).toHaveLength(2);
        expect(new Set(fileDiff.rewrittenSiteIds).size).toBe(2);
        expect(fileDiff.diff).toContain(
          'Temporal.Instant.compare(FAKE_INSTANT(), FAKE_INSTANT()) < 0',
        );
        // No leftover un-subsumed DateTime.now() call — both were folded into compare().
        expect(fileDiff.diff).not.toMatch(/^\+.*DateTime\.now\(\)/m);
      },
    );
  });

  it('downgrades BOTH sides to manual review when they trace to confidently-classified but DIFFERENT Temporal types — never guesses a compare() function', () => {
    withTempDir(
      {
        'cmp.ts': [
          "import { DateTime } from 'luxon';",
          '',
          'export function cmp(dateStr: string): boolean {',
          '  const parsed = DateTime.fromISO(dateStr);',
          "  const zoned = DateTime.now().setZone('utc');",
          '  return parsed < zoned;',
          '}',
          '',
        ].join('\n'),
      },
      (dir) => {
        const sites = scanProject({ rootDir: dir });
        expect(sites).toHaveLength(2);
        const classifications = classify(sites, { 0: 'Instant', 1: 'ZonedDateTime' });

        const result = runRewriter({
          rootDir: dir,
          sites,
          classifications,
          adapter: fakeComparisonAdapter,
        });

        // Neither origin is safe to rewrite in isolation, so the file ends up with
        // zero applied replacements — no FileDiff at all.
        expect(result.fileDiffs).toHaveLength(0);
        expect(result.manualReviewFlags).toHaveLength(2);
        expect(new Set(result.manualReviewFlags.map((f) => f.usageSiteId)).size).toBe(2);
        for (const flag of result.manualReviewFlags) {
          expect(flag.reason).toContain('bare relational operator');
        }
      },
    );
  });

  it('downgrades the one side that DOES trace to a rewritten site when the other side is never scanned at all (e.g. compared against a bare `new Date()`)', () => {
    withTempDir(
      {
        'cmp.ts': [
          "import { DateTime } from 'luxon';",
          '',
          'export function cmp(dateStr: string): boolean {',
          '  const parsed = DateTime.fromISO(dateStr);',
          '  return parsed < new Date();',
          '}',
          '',
        ].join('\n'),
      },
      (dir) => {
        const sites = scanProject({ rootDir: dir });
        expect(sites).toHaveLength(1);
        const classifications = classify(sites, { 0: 'Instant' });

        const result = runRewriter({
          rootDir: dir,
          sites,
          classifications,
          adapter: fakeComparisonAdapter,
        });

        expect(result.fileDiffs).toHaveLength(0);
        expect(result.manualReviewFlags).toHaveLength(1);
        expect(result.manualReviewFlags[0].usageSiteId).toBe(sites[0].id);
        expect(result.manualReviewFlags[0].reason).toContain('bare relational operator');
      },
    );
  });
});
