/**
 * Module 4a — Coherence checker.
 *
 * Pure function of UsageSite[] + RewriteResult -> CoherenceWarning[]. Two
 * checks, both heuristic (not a real dataflow graph):
 *
 *  1. Flags a rewritten site that reads a variable whose own origin site
 *     was left unrewritten (AMBIGUOUS/manual-review) — the rewritten line
 *     would call a Temporal method on a value that's still the source
 *     library's type at runtime (see fixtures/luxon/05-diff-duration.ts and
 *     06-reassignment.ts). Matching only a chain's root identifier against
 *     `assignedTo` under-covers this: in `end.diff(start, 'days').days`,
 *     `end` is the root but `start` is only an argument. Instead every
 *     identifier token in `chainText` is checked.
 *  2. (Milestone 18) Flags a rewritten site whose own `flowContext` already
 *     recorded a `chained-call:isValid` tag — i.e. some OTHER reference to
 *     the same variable elsewhere in the file reads `.isValid` on it. Every
 *     Temporal type has no `.isValid` property at all (confirmed directly:
 *     `undefined`, not `false`), so Luxon's common `if (result.isValid) {
 *     ... }` lenient-parsing idiom silently becomes always-falsy after this
 *     rewrite — a real, previously undetected risk (see
 *     examples/luxon-n8n/README.md, where this was first found and left
 *     unfixed pending exactly this check).
 *
 * Like the Scanner's own FlowUse tagging, neither check is scope-aware —
 * two unrelated variables sharing a name in the same file can
 * cross-contaminate. Accepted as a documented limitation rather than
 * building real scope resolution.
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
        kind: 'unrewritten-dependency',
        usageSiteId: site.id,
        dependsOnUsageSiteId: origin.id,
        dependsOnVariable: varName,
        reason:
          `rewritten site reads "${varName}" (${site.chainText}), but its origin ` +
          `(${origin.chainText}) was not rewritten and may still be a ${origin.library} value at runtime`,
      });
    }

    if (site.assignedTo && site.flowContext.includes('chained-call:isValid')) {
      warnings.push({
        type: 'coherence-warning',
        kind: 'isvalid-after-rewrite',
        usageSiteId: site.id,
        dependsOnUsageSiteId: site.id,
        dependsOnVariable: site.assignedTo,
        reason:
          `"${site.assignedTo}" (${site.chainText}) was rewritten to a Temporal value, but is ` +
          `read via ".isValid" elsewhere in this file — Temporal has no .isValid property at ` +
          `all (confirmed: it's undefined, not false), so that check will always evaluate ` +
          `falsy after this rewrite, regardless of whether parsing actually succeeded`,
      });
    }
  }
  return warnings;
}
