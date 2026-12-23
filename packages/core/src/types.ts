/**
 * Shared types produced by the Scanner (Module 1) and consumed by every
 * later phase (Classifier, Adapters, Rewriter).
 */

export type SourceLibrary = 'moment' | 'date-fns' | 'dayjs' | 'luxon';

export interface Range {
  start: number;
  end: number;
}

/**
 * A tagged, human-readable signal describing how the value produced by a
 * UsageSite is used elsewhere in the file. These are heuristic hints for
 * the Classifier (Module 2), not a precise dataflow graph.
 *
 * Known tag shapes:
 *   'compared-to:<text>'   - value is one side of a relational/equality comparison
 *   'passed-to:<callee>'   - value is passed as an argument to <callee>(...)
 *   'chained-call:<name>'  - a further library method is later called on the value
 *   'stored-on-object'     - value is placed into an object literal property
 *   'returned'             - value is directly returned (or is an arrow fn's concise body)
 *   'serialized-to-json'   - value is passed to JSON.stringify
 *   'timezone-arg:present' - the call chain itself includes a timezone-setting call/option
 */
export type FlowUse = string;

export interface UsageSite {
  /** Stable hash of file + range, used to correlate this site across phases. */
  id: string;
  library: SourceLibrary;
  file: string;
  range: Range;
  /** Full source text of the call chain, e.g. "DateTime.now().plus({days:7})". */
  chainText: string;
  /** Variable name this usage site's result is assigned/reassigned to, if any. */
  assignedTo?: string;
  flowContext: FlowUse[];
}

export interface ScanSummary {
  totalUsageSites: number;
  byLibrary: Record<string, number>;
  byFile: Record<string, number>;
}

/**
 * Module 2 — Classifier output types.
 */
export type TemporalType =
  'PlainDate' | 'PlainDateTime' | 'PlainTime' | 'ZonedDateTime' | 'Instant' | 'Duration';

export type Confidence = 'high' | 'medium' | 'low';

export interface Classification {
  usageSiteId: string;
  guess: TemporalType | 'AMBIGUOUS';
  confidence: Confidence;
  /** Human-readable, shown in the report for AMBIGUOUS cases. */
  reason: string;
}

/**
 * Module 3 — Adapter System output types, and Module 4 — Rewriter output types.
 */

export interface RewriteRule {
  type: 'rewrite';
  usageSiteId: string;
  newText: string;
  /** Whether newText references the global `Temporal` object. */
  requiresTemporalImport: boolean;
}

export interface ManualReviewFlag {
  type: 'manual-review';
  usageSiteId: string;
  reason: string;
}

export type MappingResult = RewriteRule | ManualReviewFlag;

/** One `.method(args)` or bare `.property` link in a call chain, in source order. */
export interface CallChainLink {
  method: string;
  /** Raw source text of each call argument; empty for a bare property access. */
  args: string[];
}

/**
 * How a parsed call chain's own result is syntactically consumed, computed
 * purely from the AST (no behavior/dataflow analysis) — relevant only to a
 * `mutatesInPlace` adapter (Moment), where discarding or re-aliasing a
 * mutating call's result is a real correctness risk Temporal's immutable
 * API can't reproduce by accident. Optional because every chain predating
 * this (Luxon, Day.js — both `mutatesInPlace: false`) never needed it; a
 * missing value must be treated as the safe default, 'other'.
 *
 *  - 'discarded': the chain is a bare `ExpressionStatement`
 *    (e.g. `a.add(1, 'day');`) — its result is thrown away entirely.
 *  - 'reassigned-same-name': the chain is the right-hand side of
 *    `x = x.method(...)`, where `x` is also the chain's own root — Moment's
 *    own idiom for "I know this mutates." Maps cleanly onto Temporal's
 *    immutable style.
 *  - 'other': assigned to a different variable, returned, passed as an
 *    argument, or chained further. The original receiver could still be
 *    read elsewhere expecting the mutation's effect — a real aliasing
 *    question that would need actual dataflow analysis to resolve, which
 *    this project has deliberately never built (the Coherence checker is
 *    documented as heuristic, not real dataflow, for the same reason).
 */
export type ResultUsage = 'discarded' | 'reassigned-same-name' | 'other';

/** A library-agnostic, ts-morph-free view of a UsageSite's call chain. */
export interface ParsedCallChain {
  usageSiteId: string;
  /** Text of the chain's root expression, e.g. 'DateTime', 'Interval', or a variable name. */
  rootText: string;
  links: CallChainLink[];
  /** See `ResultUsage`. Absent means 'other' (the safe default) — treat it that way, never as 'discarded' or 'reassigned-same-name'. */
  resultUsage?: ResultUsage;
}

export interface LibraryAdapter {
  libraryName: SourceLibrary;
  /** True if the source library's methods mutate the receiver in place (e.g. Moment). */
  mutatesInPlace: boolean;
  formatTokenDialect: 'moment' | 'date-fns' | 'luxon' | 'none';
  /**
   * Maps one parsed call chain to its Temporal equivalent, given the
   * Classifier's confident guess for it. The Rewriter never calls this for
   * an AMBIGUOUS classification — those are filtered out first.
   */
  mapUsageSite(chain: ParsedCallChain, classification: Classification): MappingResult;
  /**
   * Module 4b (Validation harness) — optional so existing/test adapters that
   * predate this feature (e.g. the inline fakeAdapter in rewriter.test.ts)
   * remain valid without changes.
   */
  validationCases?: ValidationCase[];
  getValidationGlobals?: () => ValidationGlobals;
}

/**
 * Module 4a — Coherence checker output type.
 *
 * Two distinct risks, both surfaced the same way (a warning attached to a
 * rewritten site, printed/exported alongside the diff) because both stem
 * from the same root cause: this project's heuristics, not a real dataflow
 * graph, can't fully verify what a variable actually holds by the time a
 * line runs. See packages/core/src/coherence.ts for the detection logic.
 *
 *  - `'unrewritten-dependency'`: a rewritten site reads a variable whose own
 *    origin site was left unrewritten (AMBIGUOUS/manual-review) — the
 *    rewritten line would call a Temporal method on a value that's still
 *    the source library's type at runtime.
 *  - `'isvalid-after-rewrite'` (Milestone 18): a rewritten site is read via
 *    `.isValid` elsewhere in the same file — Temporal has no `.isValid`
 *    property at all (confirmed: `undefined`, not `false`), so that check
 *    silently becomes always-falsy after the rewrite, regardless of whether
 *    parsing actually succeeded. For this kind, `dependsOnUsageSiteId`
 *    equals `usageSiteId` itself (there's no separate "other" site to
 *    blame — the rewritten site is both the cause and the one flagged).
 */
export interface CoherenceWarning {
  type: 'coherence-warning';
  kind: 'unrewritten-dependency' | 'isvalid-after-rewrite';
  /** The site that WAS rewritten. */
  usageSiteId: string;
  /** The origin site that was NOT rewritten (or, for 'isvalid-after-rewrite', the same as usageSiteId). */
  dependsOnUsageSiteId: string;
  dependsOnVariable: string;
  reason: string;
}

/**
 * Module 4b — Validation harness (execution-based differential battery).
 *
 * Runs a canned battery of edge-case seeds through an adapter's own
 * mapUsageSite to compare old-library vs. Temporal runtime behavior. Every
 * expression executed here is built from literals the adapter itself
 * defines (seeds + mapping output) — never from text scanned out of a real
 * project — so this is isolated evaluation of a fixed, trusted battery.
 */
export interface ValidationGlobals {
  /** Globals needed to evaluate the old-library expression, e.g. `{ DateTime }`. */
  old: Record<string, unknown>;
  /** Globals needed to evaluate the Temporal expression, e.g. `{ Temporal }`. */
  new: Record<string, unknown>;
}

/** One seed-parameterized "old library" source of a value under test. */
export interface ValidationOrigin {
  classification: Classification;
  buildChain: (seed: string) => ParsedCallChain;
  buildOldExpression: (seed: string) => string;
}

export interface ValidationSeedCase {
  description: string;
  /** seeds[i] is forwarded to origins[i]; one seed per origin, in order. */
  seeds: string[];
}

/**
 * A single mapping shape to battery-test, expressed generically over N
 * origins so e.g. Duration's two-operand (start/end) shape needs no special
 * casing in the runner — just two entries in `origins`.
 */
export interface ValidationCase {
  id: string;
  description: string;
  origins: ValidationOrigin[];
  /** Combine each origin's already-mapped newText (in origins order) into the final chain to map once more. */
  buildCombinedChain: (originNewTexts: string[]) => ParsedCallChain;
  /** Classification used for the combined mapUsageSite call. */
  classification: Classification;
  combineOld: (originOldTexts: string[]) => string;
  /** Text appended to each side's combined expression to read out a comparable value. */
  observe: { old: string; new: string };
  seedCases: ValidationSeedCase[];
}

export type ValidationOutcome =
  { threw: true; errorName: string; message: string } | { threw: false; value: unknown };

export interface ValidationMismatch {
  type: 'validation-mismatch';
  caseId: string;
  seedDescription: string;
  seeds: string[];
  old: ValidationOutcome;
  new: ValidationOutcome;
  reason: string;
}

export interface FileDiff {
  file: string;
  /** Unified diff text. */
  diff: string;
  rewrittenSiteIds: string[];
}

export interface RewriteResult {
  /** One entry per file that received at least one rewrite; files with zero rewrites are omitted. */
  fileDiffs: FileDiff[];
  manualReviewFlags: ManualReviewFlag[];
}
