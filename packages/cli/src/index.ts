#!/usr/bin/env node
import { writeFileSync } from 'node:fs';
import { Command } from 'commander';
import {
  checkCoherence,
  classifyUsageSites,
  runRewriter,
  runValidationBattery,
  scanProject,
  summarizeUsageSites,
  type CoherenceWarning,
  type LibraryAdapter,
  type RewriteResult,
  type ScanSummary,
  type UsageSite,
  type ValidationMismatch,
} from '@temporal-migrate/core';
import { dateFnsAdapter } from '@temporal-migrate/adapter-date-fns';
import { dayjsAdapter } from '@temporal-migrate/adapter-dayjs';
import { luxonAdapter } from '@temporal-migrate/adapter-luxon';
import { momentAdapter } from '@temporal-migrate/adapter-moment';

const ADAPTERS: Record<string, LibraryAdapter> = {
  luxon: luxonAdapter,
  dayjs: dayjsAdapter,
  moment: momentAdapter,
  'date-fns': dateFnsAdapter,
};

function resolveAdapter(library: string): LibraryAdapter {
  const adapter = ADAPTERS[library];
  if (!adapter) {
    console.error(`Unknown --library "${library}". Supported: ${Object.keys(ADAPTERS).join(', ')}`);
    process.exit(1);
  }
  return adapter;
}

const program = new Command();

program
  .name('temporal-migrate')
  .description('Migrate a JS/TS codebase from Moment/date-fns/Day.js/Luxon to Temporal')
  .version('0.1.0');

program
  .command('scan')
  .description(
    'Scan a codebase for library usage sites (Module 1 only, no classification or rewriting)',
  )
  .argument('[path]', 'path to scan', '.')
  .option('--json <file>', 'write the UsageSite[] JSON report to this file')
  .action((targetPath: string, opts: { json?: string }) => {
    const usageSites = scanProject({ rootDir: targetPath });
    const summary = summarizeUsageSites(usageSites);
    printSummary(summary);

    if (opts.json) {
      writeFileSync(opts.json, JSON.stringify(usageSites, null, 2), 'utf-8');
      console.log(`\nWrote ${usageSites.length} usage site(s) to ${opts.json}`);
    }
  });

program
  .command('plan')
  .description(
    `Scan, classify, and propose Temporal rewrites as diffs for one source library at a ` +
      `time (dry-run; nothing is written to disk). Supported --library values: ${Object.keys(ADAPTERS).join(', ')}`,
  )
  .argument('[path]', 'path to scan', '.')
  .option('--library <name>', 'source library to target', 'luxon')
  .option(
    '--json <file>',
    'write the full plan (diffs + manual-review reasons) as JSON to this file',
  )
  .action((targetPath: string, opts: { json?: string; library: string }) => {
    const adapter = resolveAdapter(opts.library);
    const usageSites = scanProject({ rootDir: targetPath });
    const classifications = classifyUsageSites(usageSites);
    const result = runRewriter({
      rootDir: targetPath,
      sites: usageSites,
      classifications,
      adapter,
    });
    const coherenceWarnings = checkCoherence(usageSites, result);

    printPlan(usageSites, result);
    console.log('\nCoherence warnings (rewritten sites depending on an un-rewritten origin):');
    printCoherenceWarnings(usageSites, coherenceWarnings);

    if (opts.json) {
      const byId = new Map(usageSites.map((s) => [s.id, s]));
      const payload = {
        fileDiffs: result.fileDiffs,
        manualReview: result.manualReviewFlags.map((f) => ({
          ...f,
          file: byId.get(f.usageSiteId)?.file,
          chainText: byId.get(f.usageSiteId)?.chainText,
        })),
        coherenceWarnings,
      };
      writeFileSync(opts.json, JSON.stringify(payload, null, 2), 'utf-8');
      console.log(`\nWrote plan to ${opts.json}`);
    }
  });

program
  .command('validate')
  .description(
    `Run the Milestone 4 validation harness for one source library: coherence check on a ` +
      `plan, plus that adapter's execution-based edge-case battery (DST, leap years, ` +
      `boundaries). Supported --library values: ${Object.keys(ADAPTERS).join(', ')}`,
  )
  .argument('[path]', 'path to scan', '.')
  .option('--library <name>', 'source library to target', 'luxon')
  .option('--json <file>', 'write the coherence warnings + battery findings as JSON to this file')
  .action((targetPath: string, opts: { json?: string; library: string }) => {
    const adapter = resolveAdapter(opts.library);
    const usageSites = scanProject({ rootDir: targetPath });
    const classifications = classifyUsageSites(usageSites);
    const result = runRewriter({
      rootDir: targetPath,
      sites: usageSites,
      classifications,
      adapter,
    });
    const coherenceWarnings = checkCoherence(usageSites, result);
    const batteryFindings = runValidationBattery(adapter);

    console.log(`Coherence warnings for ${targetPath}:`);
    printCoherenceWarnings(usageSites, coherenceWarnings);

    console.log(`\nAdapter mapping health (${opts.library}) — independent of the scanned path:`);
    printBatteryFindings(batteryFindings);

    if (opts.json) {
      writeFileSync(
        opts.json,
        JSON.stringify({ coherenceWarnings, batteryFindings }, null, 2),
        'utf-8',
      );
      console.log(`\nWrote validation results to ${opts.json}`);
    }
  });

function printCoherenceWarnings(sites: UsageSite[], warnings: CoherenceWarning[]): void {
  if (warnings.length === 0) {
    console.log('No coherence warnings.');
    return;
  }
  const byId = new Map(sites.map((s) => [s.id, s]));
  for (const warning of warnings) {
    const site = byId.get(warning.usageSiteId);
    console.log(`  ${site?.file ?? '(unknown file)'} :: ${site?.chainText ?? warning.usageSiteId}`);
    console.log(`    ${warning.reason}`);
  }
}

function printBatteryFindings(findings: ValidationMismatch[]): void {
  if (findings.length === 0) {
    console.log('No mismatches.');
    return;
  }
  for (const finding of findings) {
    console.log(`  [${finding.caseId}] ${finding.seedDescription}`);
    console.log(`    ${finding.reason}`);
  }
}

function printPlan(sites: UsageSite[], result: RewriteResult): void {
  const rewrittenCount = result.fileDiffs.reduce((n, f) => n + f.rewrittenSiteIds.length, 0);
  console.log(
    `Rewritten: ${rewrittenCount} usage site(s) across ${result.fileDiffs.length} file(s)`,
  );
  console.log(`Needs manual review: ${result.manualReviewFlags.length} usage site(s)`);

  for (const fileDiff of result.fileDiffs) {
    console.log(`\n--- ${fileDiff.file} ---`);
    console.log(fileDiff.diff);
  }

  if (result.manualReviewFlags.length > 0) {
    const byId = new Map(sites.map((s) => [s.id, s]));
    console.log('\nManual review needed:');
    for (const flag of result.manualReviewFlags) {
      const site = byId.get(flag.usageSiteId);
      console.log(`  ${site?.file ?? '(unknown file)'} :: ${site?.chainText ?? flag.usageSiteId}`);
      console.log(`    ${flag.reason}`);
    }
  }
}

function printSummary(summary: ScanSummary): void {
  console.log(`Total usage sites: ${summary.totalUsageSites}`);

  console.log('\nBy library:');
  for (const [library, count] of Object.entries(summary.byLibrary)) {
    console.log(`  ${library.padEnd(10)} ${count}`);
  }

  console.log('\nBy file:');
  for (const [file, count] of Object.entries(summary.byFile)) {
    console.log(`  ${count.toString().padStart(3)}  ${file}`);
  }
}

program.parse();
