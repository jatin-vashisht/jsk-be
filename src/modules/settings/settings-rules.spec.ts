import { limitRuleErrors, type RoleLimitRow } from './settings-rules';

const row = (role: RoleLimitRow['role'], daily: number, maxSingle: number, index: number | null = null): RoleLimitRow => ({ role, name: role.replace('_', ' '), handlesCash: role !== 'DATA_ENTRY', dailyLimitPaise: daily, maxSinglePaise: maxSingle, index });

describe('limitRuleErrors (Daily limit rules form)', () => {
  it('accepts the PRD defaults', () => {
    expect(limitRuleErrors(300_000_00, [row('BRANCH_MANAGER', 200_000_00, 100_000_00), row('CASHIER', 100_000_00, 50_000_00), row('DATA_ENTRY', 0, 0)])).toEqual({});
  });

  it('flags the edited role row', () => {
    expect(limitRuleErrors(300_000_00, [row('BRANCH_MANAGER', 350_000_00, 0, 0), row('CASHIER', 100_000_00, 150_000_00, 1), row('ACCOUNTANT', 0, 0, 2), row('DATA_ENTRY', 1_00, 0, 3)])).toEqual({
      'roleDefaults.0.dailyLimitPaise': 'Above the daily maximum',
      'roleDefaults.1.maxSinglePaise': 'More than the daily limit',
      'roleDefaults.2.dailyLimitPaise': 'Set a daily limit above ₹0',
      'roleDefaults.3.dailyLimitPaise': "Data Entry staff don't handle cash",
    });
  });

  it('blames the maximum when an unchanged role default would exceed it', () => {
    expect(limitRuleErrors(150_000_00, [row('BRANCH_MANAGER', 200_000_00, 100_000_00), row('ACCOUNTANT', 125_000_00, 50_000_00)])).toEqual({
      maxTopUpPaise: 'Lower than the BRANCH MANAGER default (₹2,00,000)',
    });
  });

  it('a largest-single-entry above the daily limit is wrong; equal is fine', () => {
    expect(limitRuleErrors(300_000_00, [row('LOAN_OFFICER', 50_000_00, 50_000_00, 0)])).toEqual({});
    expect(limitRuleErrors(300_000_00, [row('LOAN_OFFICER', 50_000_00, 50_000_01, 0)])).toEqual({ 'roleDefaults.0.maxSinglePaise': 'More than the daily limit' });
  });
});

describe('limitRuleErrors: Data Entry', () => {
  it('any amount for Data Entry is refused, even only a largest-single-entry', () => {
    expect(limitRuleErrors(300_000_00, [row('DATA_ENTRY', 0, 5_000_00, 0)])).toEqual({ 'roleDefaults.0.dailyLimitPaise': "Data Entry staff don't handle cash" });
    expect(limitRuleErrors(300_000_00, [row('DATA_ENTRY', 0, 0, 0)])).toEqual({});
  });
});
