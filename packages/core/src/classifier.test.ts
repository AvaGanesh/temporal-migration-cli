import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { scanProject } from './scanner.js';
import { classifyUsageSites } from './classifier.js';
import type { Classification, UsageSite } from './types.js';

const FIXTURES_DIR = path.resolve(
  fileURLToPath(new URL('.', import.meta.url)),
  '../../../fixtures/luxon',
);

const sites = scanProject({ rootDir: FIXTURES_DIR });
const classifications = classifyUsageSites(sites);
const byId = new Map<string, Classification>(classifications.map((c) => [c.usageSiteId, c]));

function resultsForFile(fileName: string) {
  return sites
    .filter((s) => s.file.endsWith(fileName))
    .map((s) => {
      const c = byId.get(s.id)!;
      return { chainText: s.chainText, guess: c.guess, confidence: c.confidence };
    });
}

describe('classifyUsageSites (hand-labeled fixture expectations)', () => {
  it('flags an unadorned chain with no modeled signal as AMBIGUOUS (01)', () => {
    expect(resultsForFile('01-basic-now.ts')).toEqual([
      { chainText: 'DateTime.now().toISODate()', guess: 'AMBIGUOUS', confidence: 'low' },
    ]);
  });

  it(
    'Milestone 16: classifies a trailing .toFormat(...) call with only date tokens as ' +
      'PlainDate (03) — previously AMBIGUOUS, deliberately deferred since Milestone 5',
    () => {
      expect(resultsForFile('03-chained-format.ts')).toEqual([
        {
          chainText: "DateTime.now().plus({ days: 7 }).toFormat('yyyy-MM-dd')",
          guess: 'PlainDate',
          confidence: 'medium',
        },
      ]);
    },
  );

  it('classifies a relational (</>) comparison with no calendar/time access as Instant (02)', () => {
    expect(resultsForFile('02-parse-and-compare.ts')).toEqual([
      { chainText: 'DateTime.fromISO(dateStr)', guess: 'Instant', confidence: 'medium' },
      { chainText: 'DateTime.now()', guess: 'Instant', confidence: 'medium' },
    ]);
  });

  it('classifies a setZone chain as ZonedDateTime, but does not propagate that to a downstream unrelated call (04)', () => {
    expect(resultsForFile('04-timezone.ts')).toEqual([
      {
        chainText: "DateTime.fromISO(isoDate).setZone('Asia/Tokyo')",
        guess: 'ZonedDateTime',
        confidence: 'high',
      },
      { chainText: 'zoned.toISO()', guess: 'AMBIGUOUS', confidence: 'low' },
    ]);
  });

  it('classifies a .diff(...) chain as Duration, and does not misclassify the operands (05)', () => {
    expect(resultsForFile('05-diff-duration.ts')).toEqual([
      { chainText: 'DateTime.fromISO(a)', guess: 'AMBIGUOUS', confidence: 'low' },
      { chainText: 'DateTime.fromISO(b)', guess: 'AMBIGUOUS', confidence: 'low' },
      { chainText: "end.diff(start, 'days').days", guess: 'Duration', confidence: 'high' },
    ]);
  });

  it('classifies only the setZone call as ZonedDateTime across a reassignment chain (06)', () => {
    expect(resultsForFile('06-reassignment.ts')).toEqual([
      { chainText: 'DateTime.now()', guess: 'AMBIGUOUS', confidence: 'low' },
      { chainText: 'dt.plus({ days: 1 })', guess: 'AMBIGUOUS', confidence: 'low' },
      { chainText: "dt.setZone('utc')", guess: 'ZonedDateTime', confidence: 'high' },
      { chainText: 'dt.toISO()', guess: 'AMBIGUOUS', confidence: 'low' },
    ]);
  });

  it('flags a value merely stored on an object as AMBIGUOUS (07)', () => {
    expect(resultsForFile('07-stored-on-object.ts')).toEqual([
      { chainText: 'DateTime.now()', guess: 'AMBIGUOUS', confidence: 'low' },
    ]);
  });

  it('looks through a variable assignment to a later .year access and classifies as PlainDate (08)', () => {
    expect(resultsForFile('08-plain-date-fields.ts')).toEqual([
      { chainText: 'DateTime.fromISO(a)', guess: 'PlainDate', confidence: 'medium' },
      { chainText: 'DateTime.fromISO(b)', guess: 'PlainDate', confidence: 'medium' },
      { chainText: 'first.year', guess: 'PlainDate', confidence: 'medium' },
      { chainText: 'second.year', guess: 'PlainDate', confidence: 'medium' },
    ]);
  });

  it('does not let an equality comparison of calendar fields get misclassified as Instant (08)', () => {
    // first.year === second.year uses '===', not '<'/'>', so the Instant rule
    // must not fire even though there's a compared-to flow tag present.
    const results = resultsForFile('08-plain-date-fields.ts');
    expect(results.every((r) => r.guess !== 'Instant')).toBe(true);
  });

  it('looks through a variable assignment to a later .hour access and classifies as PlainDateTime (09)', () => {
    expect(resultsForFile('09-plain-date-time-fields.ts')).toEqual([
      { chainText: 'DateTime.fromISO(iso)', guess: 'PlainDateTime', confidence: 'medium' },
      { chainText: 'meeting.hour', guess: 'PlainDateTime', confidence: 'medium' },
    ]);
  });

  it('flags a value passed to a function with an unknown parameter type as AMBIGUOUS, not guessed (10)', () => {
    expect(resultsForFile('10-ambiguous-passthrough.ts')).toEqual([
      { chainText: 'DateTime.fromISO(iso)', guess: 'AMBIGUOUS', confidence: 'low' },
    ]);
  });

  it('never produces AMBIGUOUS at anything other than low confidence, and every AMBIGUOUS has a reason', () => {
    for (const c of classifications) {
      if (c.guess === 'AMBIGUOUS') {
        expect(c.confidence).toBe('low');
      } else {
        expect(['high', 'medium']).toContain(c.confidence);
      }
      expect(c.reason.length).toBeGreaterThan(0);
    }
  });

  it('classifies every usage site exactly once', () => {
    expect(classifications).toHaveLength(sites.length);
    const ids = new Set(classifications.map((c) => c.usageSiteId));
    expect(ids.size).toBe(sites.length);
  });
});

/**
 * Milestone 16: both new rules found by auditing real AMBIGUOUS sites in
 * `examples/dayjs-zenith-admin`/`examples/luxon-n8n`, neither of which uses
 * Luxon fixtures (Luxon has neither `.isBefore`/`.isAfter`/`.isSame` methods
 * nor a reason to need them — it compares via a bare operator instead), so
 * these build `UsageSite`s directly rather than going through the fixture
 * corpus — the Classifier is a pure function of `UsageSite[]`, same as the
 * fake-adapter pattern in rewriter.test.ts.
 */
function site(
  library: UsageSite['library'],
  chainText: string,
  flowContext: UsageSite['flowContext'] = [],
): UsageSite {
  return {
    id: 'test-site',
    library,
    file: 'test.ts',
    range: { start: 0, end: chainText.length },
    chainText,
    flowContext,
  };
}

describe('Milestone 16: .isBefore/.isAfter/.isSame comparison-method signal', () => {
  it('classifies a trailing .isBefore(...)/.isAfter(...) call as Instant, same as a bare </> comparison', () => {
    for (const method of ['isBefore', 'isAfter']) {
      const [c] = classifyUsageSites([site('moment', `dt.${method}(other)`)]);
      expect(c, `.${method}`).toMatchObject({ guess: 'Instant', confidence: 'medium' });
    }
  });

  it('classifies a trailing .isSame(...) call as Instant, regardless of a 2-arg granularity form', () => {
    const [bare] = classifyUsageSites([site('dayjs', 'dt.isSame(other)')]);
    expect(bare).toMatchObject({ guess: 'Instant', confidence: 'medium' });

    const [withUnit] = classifyUsageSites([site('dayjs', "dt.isSame(other, 'day')")]);
    expect(withUnit).toMatchObject({ guess: 'Instant', confidence: 'medium' });
  });

  it('does not let a comparison method override a real calendar/time field access elsewhere in the chain', () => {
    const [c] = classifyUsageSites([site('moment', 'dt.isBefore(other)', ['chained-call:year'])]);
    expect(c.guess).not.toBe('Instant');
  });

  it('ignores an unrelated method that merely contains the substring (e.g. a hypothetical .isBeforeNoon)', () => {
    const [c] = classifyUsageSites([site('moment', 'dt.isBeforeNoon()')]);
    expect(c.guess).toBe('AMBIGUOUS');
  });
});

describe('Milestone 16: trailing .format(...)/.toFormat(...) literal reveals PlainDate vs PlainDateTime', () => {
  it('classifies a date-only format string as PlainDate, for every library dialect', () => {
    const cases: Array<[UsageSite['library'], string]> = [
      ['dayjs', "dt.format('YYYY-MM-DD')"],
      ['moment', "dt.format('YYYY-MM-DD')"],
      ['luxon', "dt.toFormat('yyyy-MM-dd')"],
      ['date-fns', "format(dt, 'yyyy-MM-dd')"],
    ];
    for (const [library, chainText] of cases) {
      const [c] = classifyUsageSites([site(library, chainText)]);
      expect(c, chainText).toMatchObject({ guess: 'PlainDate', confidence: 'medium' });
    }
  });

  it('classifies a format string with a time token as PlainDateTime, for every library dialect', () => {
    const cases: Array<[UsageSite['library'], string]> = [
      ['dayjs', "dt.format('YYYY-MM-DD HH:mm:ss')"],
      ['moment', "dt.format('YYYY-MM-DD HH:mm:ss')"],
      ['luxon', "dt.toFormat('yyyy-MM-dd HH:mm:ss')"],
      ['date-fns', "format(dt, 'yyyy-MM-dd HH:mm:ss')"],
    ];
    for (const [library, chainText] of cases) {
      const [c] = classifyUsageSites([site(library, chainText)]);
      expect(c, chainText).toMatchObject({ guess: 'PlainDateTime', confidence: 'medium' });
    }
  });

  it("does not misread Moment/Day.js's lowercase 'd' (weekday) as a day-of-month date token on its own", () => {
    // A lone weekday token with no other recognized token categorizes as
    // neither date nor time, so this must stay AMBIGUOUS, not guess PlainDate.
    const [c] = classifyUsageSites([site('dayjs', "dt.format('dddd')")]);
    expect(c.guess).toBe('AMBIGUOUS');
  });

  it("treats Luxon/date-fns's lowercase 'd' as day-of-month (no weekday ambiguity in this dialect)", () => {
    const [c] = classifyUsageSites([site('luxon', "dt.toFormat('yyyy-MM-dd')")]);
    expect(c).toMatchObject({ guess: 'PlainDate' });
  });

  it('declines (stays AMBIGUOUS) rather than guess when the format argument is not a plain string literal', () => {
    const [c] = classifyUsageSites([site('dayjs', 'dt.format(someVariable)')]);
    expect(c.guess).toBe('AMBIGUOUS');
  });

  it('declines when every token in the format string is unrecognized (bracket-escaped literal only)', () => {
    const [c] = classifyUsageSites([site('dayjs', "dt.format('[Updated at]')")]);
    expect(c.guess).toBe('AMBIGUOUS');
  });

  it(
    "recognizes date-fns's bare functional format(date, fmt) call shape, not just a " +
      '.format(...) method — but only when `date` is a bare identifier/property access, ' +
      'never a nested call',
    () => {
      const [simple] = classifyUsageSites([site('date-fns', "format(myDate, 'yyyy-MM-dd')")]);
      expect(simple).toMatchObject({ guess: 'PlainDate', confidence: 'medium' });

      const [propertyAccess] = classifyUsageSites([
        site('date-fns', "format(row.updatedAt, 'yyyy-MM-dd')"),
      ]);
      expect(propertyAccess).toMatchObject({ guess: 'PlainDate', confidence: 'medium' });
    },
  );

  it(
    "declines (stays AMBIGUOUS) when date-fns's `date` argument is itself a call expression — " +
      "date-fns's nesting produces a SEPARATE, independently-scanned usage site " +
      'parseCallChain never walks into; confirmed this exact shape ' +
      "(`format(addDays(parseISO(iso), 7), 'yyyy-MM-dd')`) would otherwise rewrite to " +
      '`addDays(parseISO(iso), 7).year`, reading .year off whatever addDays(...) actually ' +
      'returns at runtime (a plain Date, if its own origin is never independently rewritten too — ' +
      "and Date's .year is undefined, not a throw) — a real silently-wrong-rewrite bug found " +
      'and fixed while building this rule, not assumed safe',
    () => {
      const [nested] = classifyUsageSites([
        site('date-fns', "format(addDays(parseISO(iso), 7), 'yyyy-MM-dd')"),
      ]);
      expect(nested.guess).toBe('AMBIGUOUS');

      const [singleNested] = classifyUsageSites([
        site('date-fns', "format(parseISO(iso), 'yyyy-MM-dd')"),
      ]);
      expect(singleNested.guess).toBe('AMBIGUOUS');
    },
  );

  it('never fires this rule ahead of an earlier, higher-priority rule (timezone/Duration/field-access still win)', () => {
    const [timezoneWins] = classifyUsageSites([site('dayjs', "dt.tz('utc').format('YYYY-MM-DD')")]);
    expect(timezoneWins.guess).toBe('ZonedDateTime');
  });
});
