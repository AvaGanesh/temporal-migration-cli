/**
 * Module 4a — Coherence checker.
 *
 * Pure function of UsageSite[] + RewriteResult -> CoherenceWarning[]. Flags
 * a rewritten site that reads a variable whose own origin site was left
 * unrewritten (AMBIGUOUS/manual-review) — the rewritten line would call a
 * Temporal method on a value that's still the source library's type at
 * runtime (see fixtures/luxon/05-diff-duration.ts and 06-reassignment.ts).
 *
 * Matching only a chain's root identifier against `assignedTo` under-covers
 * this: in `end.diff(start, 'days').days`, `end` is the root but `start` is
 * only an argument. Instead every identifier token in `chainText` is
 * checked. Like the Scanner's own FlowUse tagging, this is a heuristic, not
 * a real dataflow graph — it isn't scope-aware, so two unrelated variables
 * sharing a name in the same file can cross-contaminate. Accepted as a
 * documented limitation rather than building real scope resolution.
 */
import type { CoherenceWarning, RewriteResult, UsageSite } from './types.js';

const IDENTIFIER_PATTERN = /[A-Za-z_$][\w$]*/g;

function extractIdentifierTokens(text: string): Set<string> {
  return new Set(text.match(IDENTIFIER_PATTERN) ?? []);
}

export function checkCoherence(sites: UsageSite[], result: RewriteResult): CoherenceWarning[] {
  const rewrittenIds = new Set(result.fileDiffs.flatMap((fd) => fd.rewrittenSiteIds));

  const byFile = new Map<string, UsageSite[]>();
  for (const site of sites) {
    const list = byFile.get(site.file) ?? [];
    list.push(site);
    byFile.set(site.file, list);
  }

  const warnings: CoherenceWarning[] = [];
  for (const site of sites) {
    if (!rewrittenIds.has(site.id)) continue;
    const tokens = extractIdentifierTokens(site.chainText);

    // Nearest preceding same-file site per referenced variable name — sites
    // within a file are already ascending by range.start (scanProject's
    // final sort), so the last match seen as we walk forward is the closest.
    const originsByVar = new Map<string, UsageSite>();
    for (const other of byFile.get(site.file) ?? []) {
      if (other.range.start >= site.range.start) break;
      if (other.assignedTo && tokens.has(other.assignedTo)) {
        originsByVar.set(other.assignedTo, other);
      }
    }

    for (const [varName, origin] of originsByVar) {
      if (rewrittenIds.has(origin.id)) continue;
      warnings.push({
        type: 'coherence-warning',
        usageSiteId: site.id,
        dependsOnUsageSiteId: origin.id,
        dependsOnVariable: varName,
        reason:
          `rewritten site reads "${varName}" (${site.chainText}), but its origin ` +
          `(${origin.chainText}) was not rewritten and may still be a ${origin.library} value at runtime`,
      });
    }
  }
  return warnings;
}
