import { ageingBucket, financialYearStart, REPORT_CATEGORIES, REPORT_CODES, reportDef, reportFileName, REPORTS, trialSide } from './report-catalogue';
import { parseCsvLine } from './reports.service';

describe('report library (PRD §5.26)', () => {
  it('has the 15 reports of the four categories, each with a unique code', () => {
    expect(REPORTS).toHaveLength(15);
    expect(new Set(REPORT_CODES).size).toBe(15);
    expect(REPORT_CATEGORIES.map((c) => REPORTS.filter((r) => r.category === c).length)).toEqual([4, 4, 3, 4]); // Deposits & members lost the share capital register
    expect(reportDef('audit-log')).toMatchObject({ screen: '/audit-log', params: null });
    expect(reportDef('member-statement')?.params?.[0]).toMatchObject({ name: 'memberNo', required: true });
    expect(reportDef('nope')).toBeUndefined();
  });

  it('ages overdue loans 1–30, 31–90 and 90+ days', () => {
    expect([1, 30, 31, 90, 91, 400].map(ageingBucket)).toEqual(['1–30 days', '1–30 days', '31–90 days', '31–90 days', '90+ days', '90+ days']);
  });

  it('puts a head on the side of its balance', () => {
    expect(trialSide(500_00, 200_00)).toEqual({ debitPaise: 300_00, creditPaise: 0 });
    expect(trialSide(200_00, 500_00)).toEqual({ debitPaise: 0, creditPaise: 300_00 });
    expect(trialSide(0, 0)).toEqual({ debitPaise: 0, creditPaise: 0 });
  });

  it('names files after the report and what was asked for; financial years start on 1 April', () => {
    expect(reportFileName('trial-balance', { date: '2026-11-12' })).toBe('trial-balance-2026-11-12.csv');
    expect(reportFileName('profit-loss', { from: '2026-04-01', to: '2026-11-12' })).toBe('profit-loss-2026-04-01-to-2026-11-12.csv');
    expect(reportFileName('member-statement', { memberNo: '100412' })).toBe('member-statement-100412.csv');
    expect(reportFileName('fd-maturity', { days: 60 })).toBe('fd-maturity-60-days.csv');
    expect(reportFileName('guarantor-exposure', {})).toBe('guarantor-exposure.csv');
    expect(financialYearStart('2026-11-12')).toBe('2026-04-01');
    expect(financialYearStart('2027-03-31')).toBe('2026-04-01');
    expect(financialYearStart('2027-04-01')).toBe('2027-04-01');
  });

  it('reads our own CSV lines back, quotes included', () => {
    expect(parseCsvLine('a,"b, c","say ""hi""",,4')).toEqual(['a', 'b, c', 'say "hi"', '', '4']);
  });
});
