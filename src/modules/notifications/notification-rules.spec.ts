import { clockTime } from './jobs.service';
import { audienceOf, dayGroup, emailFor, messageFor, shortDay, type NotifyEvent } from './notification-rules';

describe('notification wording and audience (PRD §7, §5.36)', () => {
  const all: NotifyEvent[] = [
    { type: 'limit.requested', requestId: 'r1', staffId: 's1', staffName: 'Meena Kumari', amountPaise: 50_000_00, message: 'RD collection day' },
    { type: 'limit.decided', requestId: 'r1', staffId: 's1', approved: true, amountPaise: 50_000_00, byName: 'Krishna Verma' },
    { type: 'limit.decided', requestId: 'r1', staffId: 's1', approved: false, amountPaise: 50_000_00, byName: 'Krishna Verma' },
    { type: 'limit.topped_up', staffId: 's1', amountPaise: 1_00_000_00, byName: 'Krishna Verma', reason: 'Morning top-up' },
    { type: 'limit.topped_up', staffId: 's1', amountPaise: 1_00_000_00, byName: 'Krishna Verma', reason: null },
    { type: 'limit.warning', staffId: 's1', staffName: 'Meena Kumari', usedPaise: 90_000_00, limitPaise: 1_00_000_00, percent: 90 },
    { type: 'limit.warning', staffId: 's1', staffName: 'Meena Kumari', usedPaise: 1_00_000_00, limitPaise: 1_00_000_00, percent: 100 },
    { type: 'member.registered', memberNo: 'JSV-M-1249', memberName: 'Sunita Devi', byName: 'Pooja Rani' },
    { type: 'loan.awaiting_approval', loanNo: 'LN-2026-0149', memberName: 'Ramesh Chand', amountPaise: 1_20_000_00, byName: 'Sunita Bansal' },
    { type: 'loan.decided', loanNo: 'LN-2026-0149', memberName: 'Ramesh Chand', approved: true, reason: null, toStaffId: 'lo', byName: 'Priya Sharma' },
    { type: 'loan.decided', loanNo: 'LN-2026-0149', memberName: 'Ramesh Chand', approved: false, reason: 'Income proof missing', toStaffId: null, byName: 'Priya Sharma' },
    { type: 'withdrawal.held', txnNo: 'TXN-200010', accountNo: 'SB-0412', memberName: 'Ramesh Kumar Gupta', amountPaise: 75_000_00, posterId: 'c1', posterName: 'Meena Kumari' },
    { type: 'daybook.counted', date: '2026-11-11', countedPaise: 3_08_150_00, differenceText: 'matched', byName: 'Meena Kumari' },
    { type: 'daybook.approved', date: '2026-11-11', countedById: 'c1', closingPaise: 3_08_150_00, byName: 'Krishna Verma' },
    { type: 'daybook.approved', date: '2026-11-11', countedById: null, closingPaise: 3_08_150_00, byName: 'Krishna Verma' },
    { type: 'loans.overdue', date: '2026-11-12', days: 30, loans: [{ loanNo: 'LN-1', memberName: 'A', daysOverdue: 31 }], guarantorLetters: 2 },
    {
      type: 'loans.overdue',
      date: '2026-11-12',
      days: 30,
      loans: [1, 2, 3, 4].map((i) => ({ loanNo: `LN-${i}`, memberName: `M${i}`, daysOverdue: 30 + i })),
      guarantorLetters: 0,
    },
    { type: 'ticket.raised', ticketNo: 'TKT-1043', subject: 'Wrong entry', category: 'Wrong entry / reversal', byName: 'Meena Kumari' },
    { type: 'ticket.updated', ticketNo: 'TKT-1043', subject: 'Wrong entry', status: 'Resolved', toStaffId: 'c1', byName: 'Krishna Verma', comment: 'Reversed it' },
    { type: 'ticket.updated', ticketNo: 'TKT-1043', subject: 'Wrong entry', status: 'In progress', toStaffId: 'c1', byName: 'Krishna Verma', comment: null },
  ];

  it('says what happened in the words of the PRD bell', () => {
    const t = all.map((e) => messageFor(e).title);
    expect(t).toEqual([
      'Meena Kumari asked for ₹50,000 more limit',
      'Extra limit approved: ₹50,000',
      'Your extra limit request was declined',
      'Your limit was topped up by ₹1,00,000',
      'Your limit was topped up by ₹1,00,000',
      "Meena Kumari has used 90% of today's limit",
      "Meena Kumari has used all of today's limit",
      'New member waiting for approval',
      'Loan LN-2026-0149 is waiting for approval',
      'LN-2026-0149 approved: ready to issue',
      'LN-2026-0149 was rejected',
      'Large withdrawal needs your countersign: ₹75,000',
      'Day book for Wed, 11 Nov is ready — closing cash matched',
      'Day book for Wed, 11 Nov approved — the day is closed',
      'Day book for Wed, 11 Nov approved — the day is closed',
      '1 more loan is now 30+ days overdue — guarantors to be notified',
      '4 more loans are now 30+ days overdue — guarantors to be notified',
      'New ticket TKT-1043: Wrong entry',
      'Ticket TKT-1043 · Resolved',
      'Ticket TKT-1043 · In progress',
    ]);
    expect(messageFor(all[0])).toMatchObject({ category: 'limits', pref: 'limit', link: '/top-up?approve=r1', actions: { kind: 'limit_request', requestId: 'r1' } });
    expect(messageFor(all[3]).body).toBe('Krishna Verma · Morning top-up');
    expect(messageFor(all[4]).body).toBe('By Krishna Verma');
    expect(messageFor(all[10]).body).toBe('Ramesh Chand · Priya Sharma: Income proof missing');
    expect(messageFor(all[11])).toMatchObject({ category: 'approvals', pref: 'withdrawal', body: 'Ramesh Kumar Gupta · SB-0412 · entered by Meena Kumari' });
    expect(messageFor(all[15]).body).toBe('LN-1 (A). 2 guarantor letters recorded for printing.');
    expect(messageFor(all[16]).body).toBe('LN-1 (M1), LN-2 (M2), LN-3 (M3) and 1 more.');
    expect(messageFor(all[18]).body).toBe('Krishna Verma: Reversed it');
    expect(messageFor(all[19]).body).toBe('Wrong entry · updated by Krishna Verma');
  });

  it('sends each event to the people who act on it, never back to the person who caused it', () => {
    expect(audienceOf(all[0])).toEqual({ permission: 'limits.topup', except: ['s1'] });
    expect(audienceOf(all[1])).toEqual({ staffIds: ['s1'] });
    expect(audienceOf(all[5])).toEqual({ permission: 'limits.topup', except: ['s1'] });
    expect(audienceOf(all[7])).toEqual({ permission: 'members.approve' });
    expect(audienceOf(all[8])).toEqual({ permission: 'loans.approve' });
    expect(audienceOf(all[9])).toEqual({ staffIds: ['lo'] });
    expect(audienceOf(all[10])).toEqual({ staffIds: [] });
    expect(audienceOf(all[11])).toEqual({ permission: 'withdrawals.approve', except: ['c1'] });
    expect(audienceOf(all[12])).toEqual({ permission: 'superadmin' });
    expect(audienceOf(all[13])).toEqual({ staffIds: ['c1'] });
    expect(audienceOf(all[14])).toEqual({ staffIds: [] });
    expect(audienceOf(all[15])).toEqual({ permission: 'loans.approve', also: { role: 'RECOVERY_AGENT' } });
    expect(audienceOf(all[17])).toEqual({ permission: 'superadmin' });
    expect(audienceOf(all[18])).toEqual({ staffIds: ['c1'] });
  });

  it('writes a plain-text email with a link into the staff app', () => {
    expect(emailFor({ title: 'New member waiting for approval', body: 'Sunita Devi (JSV-M-1249)', link: '/members/JSV-M-1249' }, 'https://crm.example.org/')).toEqual({
      subject: 'New member waiting for approval',
      text: 'New member waiting for approval\n\nSunita Devi (JSV-M-1249)\n\nOpen: https://crm.example.org/members/JSV-M-1249\n\n—\nJSK Society CRM · change which emails you get in Settings → Notification preferences.',
    });
    expect(emailFor({ title: 'T', body: '', link: null }, 'http://localhost:3000').text).toBe('T\n\n—\nJSK Society CRM · change which emails you get in Settings → Notification preferences.');
  });

  it('groups the bell by day and reads the clock in India', () => {
    expect(dayGroup('2026-11-12', '2026-11-12', '2026-11-11')).toBe('Today');
    expect(dayGroup('2026-11-11', '2026-11-12', '2026-11-11')).toBe('Yesterday');
    expect(dayGroup('2026-11-09', '2026-11-12', '2026-11-11')).toBe('Mon, 9 Nov 2026');
    expect(shortDay('2026-11-11')).toBe('Wed, 11 Nov');
    expect(clockTime(new Date('2026-11-12T13:30:00Z'), 'Asia/Kolkata')).toBe('19:00');
    expect(clockTime(new Date('2026-11-12T05:29:00Z'), 'Asia/Kolkata')).toBe('10:59');
  });
});
