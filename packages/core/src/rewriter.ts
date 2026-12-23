/**
 * Module 4 — Rewriter.
 *
 * Consumes the Adapter's RewriteRule/ManualReviewFlag decisions (Module 3)
 * and actually mutates a ts-morph AST, emitting a unified diff per file.
 * Never writes to disk — callers decide whether/how to apply the result.
 *
 * Safety behaviors (per the plan):
 *  - AMBIGUOUS/low-confidence classifications never reach the adapter; they
 *    become manual-review flags directly, before any AST work happens.
 *  - A site whose library doesn't match the given adapter's libraryName is
 *    silently excluded (not even a manual-review flag) — it isn't this run's
 *    concern at all. This only became reachable once a second library
 *    (Day.js, Milestone 6) existed to scan alongside Luxon: scanProject
 *    returns every matched library's sites together, but each run targets
 *    exactly one adapter, so e.g. a dayjs site must never be fed into
 *    luxonAdapter.mapUsageSite (its chain shapes don't mean what the Luxon
 *    adapter assumes) or vice versa.
 *  - A file with zero applied rewrites gets no FileDiff entry at all.
 *  - Replacements within one file are applied right-to-left (by range start,
 *    descending), so earlier positions in the same file stay valid as later
 *    ones are rewritten — no stale-offset bugs from a forward pass.
 *  - Milestone 10: Temporal objects throw on implicit `<`/`>`/`<=`/`>=`
 *    (valueOf is disallowed by design — confirmed while building the Moment
 *    adapter). A confidently-classified site used as one side of a bare
 *    relational comparison is never rewritten in isolation: if BOTH sides
 *    trace back to a confidently-rewritten site of the SAME Temporal type,
 *    the whole comparison is rewritten into `Temporal.X.compare(...) <op> 0`
 *    instead; otherwise the site(s) involved are downgraded to manual
 *    review rather than shipping a comparison that throws. See
 *    `resolveComparisonRewrites` below.
 */
import { createTwoFilesPatch } from 'diff';
import { Identifier, Node, SourceFile, SyntaxKind } from 'ts-morph';
import { buildProject, type ScanProjectOptions } from './scanner.js';
import type {
  CallChainLink,
  Classification,
  FileDiff,
  LibraryAdapter,
  ManualReviewFlag,
  ParsedCallChain,
  Range,
  ResultUsage,
  RewriteResult,
  RewriteRule,
  SourceLibrary,
  TemporalType,
  UsageSite,
} from './types.js';

/** Re-locate the exact node a UsageSite's range points to, by climbing from the innermost match. */
function findNodeByRange(sourceFile: SourceFile, range: Range): Node | undefined {
  let node: Node | undefined = sourceFile.getDescendantAtPos(range.start);
  while (node && !(node.getStart() === range.start && node.getEnd() === range.end)) {
    node = node.getParent();
  }
  return node;
}

/** See `ResultUsage` in types.ts. Computed from the AST alone, around a chain's own root node. */
function computeResultUsage(node: Node, rootText: string): ResultUsage {
  const parent = node.getParent();
  if (!parent) return 'other';
  if (Node.isExpressionStatement(parent)) return 'discarded';
  if (
    Node.isBinaryExpression(parent) &&
    parent.getOperatorToken().getKind() === SyntaxKind.EqualsToken &&
    parent.getRight() === node
  ) {
    const left = parent.getLeft();
    if (Node.isIdentifier(left) && left.getText() === rootText) return 'reassigned-same-name';
  }
  return 'other';
}

/** Decompose a chain-root node (as produced by the Scanner) into a flat, ts-morph-free link list. */
export function parseCallChain(usageSiteId: string, node: Node): ParsedCallChain {
  const links: CallChainLink[] = [];
  let current: Node = node;

  for (;;) {
    if (Node.isCallExpression(current)) {
      const args = current.getArguments().map((a) => a.getText());
      const callee = current.getExpression();
      if (Node.isPropertyAccessExpression(callee)) {
        links.unshift({ method: callee.getName(), args });
        current = callee.getExpression();
        continue;
      }
      links.unshift({ method: '', args });
      current = callee;
      continue;
    }
    if (Node.isPropertyAccessExpression(current)) {
      links.unshift({ method: current.getName(), args: [] });
      current = current.getExpression();
      continue;
    }
    break;
  }

  const rootText = current.getText();
  return { usageSiteId, rootText, links, resultUsage: computeResultUsage(node, rootText) };
}

const COMPARE_FUNCTION_BY_TYPE: Partial<Record<TemporalType, string>> = {
  Instant: 'Temporal.Instant.compare',
  ZonedDateTime: 'Temporal.ZonedDateTime.compare',
  PlainDate: 'Temporal.PlainDate.compare',
  PlainDateTime: 'Temporal.PlainDateTime.compare',
  PlainTime: 'Temporal.PlainTime.compare',
  // Duration deliberately absent: Temporal.Duration has no .compare(), and
  // the Classifier's comparison-based rule never produces a Duration guess
  // anyway (DURATION_PATTERN, checked first, requires a literal .diff(/
  // Duration./duration( in the chain's own text).
};

const RELATIONAL_COMPARE_SUFFIX: Record<string, string> = {
  '<': '< 0',
  '>': '> 0',
  '<=': '<= 0',
  '>=': '>= 0',
};

type RuleEntry = { site: UsageSite; rule: RewriteRule };
interface ReplacementEntry {
  range: Range;
  text: string;
  requiresTemporalImport: boolean;
  siteIds: string[];
}

/**
 * Find the rewritten site an operand refers to, if any — either the operand
 * IS a rewritten site directly (e.g. an inline `DateTime.now() < other`), or
 * it's a bare identifier that traces back to one via `UsageSite.assignedTo`
 * (the common case: `const parsed = DateTime.fromISO(x); ... parsed < today`,
 * where `parsed` itself is never its own usage site). Like the Coherence
 * checker's identical "nearest preceding same-name site" heuristic, this is
 * text/position matching, not real scope-aware dataflow — two unrelated
 * variables sharing a name can cross-contaminate. `sortedEntries` must
 * already be ascending by `range.start` (the Scanner's own guarantee).
 */
interface OperandMatch {
  entry: RuleEntry;
  /**
   * 'direct': the operand IS the rewritten site (e.g. inline
   * `DateTime.now() < other`) — its range sits inside the comparison's own
   * range, so it must be excluded from the normal per-site replacement pass
   * (the comparison's replacement already subsumes it) and the compare()
   * call uses its full rewritten text.
   * 'identifier': the operand is a bare identifier tracing back to the
   * site's origin declaration (e.g. `parsed` after `const parsed = ...`) —
   * that declaration is untouched by this match and still gets its own
   * normal replacement, so the compare() call can just reference the
   * variable name directly; by the time the comparison runs, the
   * declaration has already produced the correctly-rewritten value.
   */
  kind: 'direct' | 'identifier';
  argText: string;
}

function findEntryForOperand(sortedEntries: RuleEntry[], operand: Node): OperandMatch | undefined {
  const start = operand.getStart();
  const end = operand.getEnd();
  const direct = sortedEntries.find(
    (e) => e.site.range.start === start && e.site.range.end === end,
  );
  if (direct) return { entry: direct, kind: 'direct', argText: direct.rule.newText };

  if (!Node.isIdentifier(operand)) return undefined;
  const name = operand.getText();
  let found: RuleEntry | undefined;
  for (const entry of sortedEntries) {
    if (entry.site.range.start >= start) break;
    if (entry.site.assignedTo === name) found = entry;
  }
  return found ? { entry: found, kind: 'identifier', argText: name } : undefined;
}

/**
 * Resolves every bare relational comparison (`<`/`>`/`<=`/`>=`) in the file
 * against the sites this run is about to rewrite. Returns the final list of
 * text replacements to apply (comparisons combined into one
 * `Temporal.X.compare(...) <op> 0` call where safe, individual sites
 * otherwise) plus any additional manual-review flags for sites that can't
 * be safely rewritten in isolation.
 */
function resolveComparisonRewrites(
  sourceFile: SourceFile,
  entries: RuleEntry[],
  classificationById: Map<string, Classification>,
): { replacements: ReplacementEntry[]; extraManualReviewFlags: ManualReviewFlag[] } {
  const sortedEntries = [...entries].sort((a, b) => a.site.range.start - b.site.range.start);
  // Already resolved by some comparison (combined or downgraded) — guards
  // against the same site appearing in two different comparisons.
  const handledSiteIds = new Set<string>();
  // Sites whose OWN origin declaration must NOT get its normal, separate
  // replacement: either a 'direct' match (its range sits inside the
  // comparison's own range, so the comparison's replacement already
  // subsumes it) or a site downgraded to manual review (must stay as
  // original source text, like every other manual-review site). An
  // 'identifier' match that combines safely is deliberately NOT added here
  // — its declaration still needs its own normal rewrite; the comparison
  // just references the variable name, relying on that rewrite having run.
  const excludeFromNormalReplacement = new Set<string>();
  const replacements: ReplacementEntry[] = [];
  const extraManualReviewFlags: ManualReviewFlag[] = [];

  const relationalExprs = sourceFile
    .getDescendantsOfKind(SyntaxKind.BinaryExpression)
    .filter((expr) => expr.getOperatorToken().getText() in RELATIONAL_COMPARE_SUFFIX);

  for (const expr of relationalExprs) {
    const leftMatch = findEntryForOperand(sortedEntries, expr.getLeft());
    const rightMatch = findEntryForOperand(sortedEntries, expr.getRight());
    if (!leftMatch && !rightMatch) continue;
    if (
      (leftMatch && handledSiteIds.has(leftMatch.entry.site.id)) ||
      (rightMatch && handledSiteIds.has(rightMatch.entry.site.id))
    ) {
      continue; // already resolved via an earlier comparison involving this same site
    }

    if (leftMatch && rightMatch) {
      const leftGuess = classificationById.get(leftMatch.entry.site.id)?.guess;
      const rightGuess = classificationById.get(rightMatch.entry.site.id)?.guess;
      const compareFn =
        leftGuess && leftGuess !== 'AMBIGUOUS' && leftGuess === rightGuess
          ? COMPARE_FUNCTION_BY_TYPE[leftGuess]
          : undefined;
      const suffix = RELATIONAL_COMPARE_SUFFIX[expr.getOperatorToken().getText()];
      if (compareFn && suffix) {
        handledSiteIds.add(leftMatch.entry.site.id);
        handledSiteIds.add(rightMatch.entry.site.id);
        // Only 'direct' matches need their site ID counted here — they have
        // no separate normal-replacement entry of their own. 'identifier'
        // matches already get counted once via their own declaration's
        // entry below; including them here too would double-count them in
        // the final rewrittenSiteIds list.
        const directSiteIds = [leftMatch, rightMatch]
          .filter((m) => m.kind === 'direct')
          .map((m) => m.entry.site.id);
        if (leftMatch.kind === 'direct') excludeFromNormalReplacement.add(leftMatch.entry.site.id);
        if (rightMatch.kind === 'direct')
          excludeFromNormalReplacement.add(rightMatch.entry.site.id);
        replacements.push({
          range: { start: expr.getStart(), end: expr.getEnd() },
          text: `${compareFn}(${leftMatch.argText}, ${rightMatch.argText}) ${suffix}`,
          requiresTemporalImport: true,
          siteIds: directSiteIds,
        });
        continue;
      }
    }

    // Can't safely combine (one side doesn't trace to a rewritten site at
    // all, or both do but at incompatible/unmapped Temporal types):
    // whichever matched site(s) can't be rewritten alone without producing
    // a throwing comparison. Downgrade to manual review instead of guessing.
    for (const match of [leftMatch, rightMatch]) {
      if (match && !handledSiteIds.has(match.entry.site.id)) {
        handledSiteIds.add(match.entry.site.id);
        excludeFromNormalReplacement.add(match.entry.site.id);
        extraManualReviewFlags.push({
          type: 'manual-review',
          usageSiteId: match.entry.site.id,
          reason:
            'this value is compared with a bare relational operator (</>/<=/>=) against an expression this tool cannot also confirm as a matching Temporal type — Temporal throws on implicit valueOf()-based comparison, so rewriting this site alone would produce a runtime-throwing comparison',
        });
      }
    }
  }

  for (const entry of sortedEntries) {
    if (excludeFromNormalReplacement.has(entry.site.id)) continue;
    replacements.push({
      range: entry.site.range,
      text: entry.rule.newText,
      requiresTemporalImport: entry.rule.requiresTemporalImport,
      siteIds: [entry.site.id],
    });
  }

  return { replacements, extraManualReviewFlags };
}

function identifierStillReferenced(sourceFile: SourceFile, id: Identifier | undefined): boolean {
  if (!id) return false;
  return id.findReferencesAsNodes().some((r) => r.getSourceFile() === sourceFile && r !== id);
}

/** Remove the source-library import if unused post-rewrite; add the Temporal import if needed. */
function manageImports(
  sourceFile: SourceFile,
  library: SourceLibrary,
  needsTemporalImport: boolean,
): void {
  for (const importDecl of sourceFile.getImportDeclarations()) {
    if (importDecl.getModuleSpecifierValue() !== library) continue;

    const bindings: Array<Identifier | undefined> = [
      importDecl.getDefaultImport(),
      importDecl.getNamespaceImport(),
      ...importDecl.getNamedImports().map((named) => {
        const local = named.getAliasNode() ?? named.getNameNode();
        return Node.isIdentifier(local) ? local : undefined;
      }),
    ];

    const stillUsed = bindings.some((b) => identifierStillReferenced(sourceFile, b));
    if (!stillUsed) importDecl.remove();
  }

  if (needsTemporalImport) {
    const hasTemporalImport = sourceFile
      .getImportDeclarations()
      .some((d) => d.getModuleSpecifierValue() === 'temporal-polyfill');
    if (!hasTemporalImport) {
      sourceFile.insertImportDeclaration(0, {
        moduleSpecifier: 'temporal-polyfill',
        namedImports: ['Temporal'],
      });
    }
  }
}

export interface RunRewriterOptions extends ScanProjectOptions {
  sites: UsageSite[];
  classifications: Classification[];
  adapter: LibraryAdapter;
}

export function runRewriter(options: RunRewriterOptions): RewriteResult {
  const { sites, classifications, adapter, ...scanOptions } = options;
  const project = buildProject(scanOptions);
  const classificationById = new Map(classifications.map((c) => [c.usageSiteId, c]));

  const manualReviewFlags: ManualReviewFlag[] = [];
  const rulesByFile = new Map<string, Array<{ site: UsageSite; rule: RewriteRule }>>();

  for (const site of sites) {
    if (site.library !== adapter.libraryName) continue;

    const classification = classificationById.get(site.id);
    if (!classification || classification.guess === 'AMBIGUOUS') {
      manualReviewFlags.push({
        type: 'manual-review',
        usageSiteId: site.id,
        reason: classification?.reason ?? 'no classification available for this usage site',
      });
      continue;
    }

    const sourceFile = project.getSourceFileOrThrow(site.file);
    const node = findNodeByRange(sourceFile, site.range);
    if (!node) {
      manualReviewFlags.push({
        type: 'manual-review',
        usageSiteId: site.id,
        reason: 'could not re-locate this usage site in the AST for rewriting',
      });
      continue;
    }

    const chain = parseCallChain(site.id, node);
    const mapped = adapter.mapUsageSite(chain, classification);
    if (mapped.type === 'manual-review') {
      manualReviewFlags.push(mapped);
      continue;
    }

    const list = rulesByFile.get(site.file) ?? [];
    list.push({ site, rule: mapped });
    rulesByFile.set(site.file, list);
  }

  const fileDiffs: FileDiff[] = [];
  for (const [file, entries] of rulesByFile) {
    const sourceFile = project.getSourceFileOrThrow(file);
    const originalText = sourceFile.getFullText();

    const { replacements, extraManualReviewFlags } = resolveComparisonRewrites(
      sourceFile,
      entries,
      classificationById,
    );
    manualReviewFlags.push(...extraManualReviewFlags);
    if (replacements.length === 0) continue;

    // Right-to-left: replacing a node never shifts the positions of nodes
    // that start earlier in the same file, so stored ranges stay valid.
    const sorted = [...replacements].sort((a, b) => b.range.start - a.range.start);
    for (const replacement of sorted) {
      const node = findNodeByRange(sourceFile, replacement.range);
      if (!node) continue;
      node.replaceWithText(replacement.text);
    }

    const needsTemporalImport = replacements.some((r) => r.requiresTemporalImport);
    manageImports(sourceFile, adapter.libraryName, needsTemporalImport);

    const newText = sourceFile.getFullText();
    const diff = createTwoFilesPatch(file, file, originalText, newText, '', '');
    fileDiffs.push({
      file,
      diff,
      rewrittenSiteIds: replacements.flatMap((r) => r.siteIds),
    });
  }

  return { fileDiffs, manualReviewFlags };
}
