/** Money and change-tracking helpers shared by every module. Money is always integer paise. */

const inr = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2, minimumFractionDigits: 0 });

/** 2_00_000_00 paise → "₹2,00,000" (Indian grouping; paise shown only when there are some). */
export function rupees(paise: number): string {
  const r = Math.abs(paise) / 100;
  const text = Number.isInteger(r) ? inr.format(r) : r.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${paise < 0 ? '-' : ''}₹${text}`;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v) && !(v instanceof Date);

/**
 * What changed, for the audit log: only the keys present in `after` whose values differ from
 * `before` (nested objects are compared key by key). Missing values count as null.
 */
export function deepDiff(before: Obj, after: Obj): { before: Obj; after: Obj } {
  const b: Obj = {};
  const a: Obj = {};
  for (const key of Object.keys(after)) {
    const x = before[key] ?? null;
    const y = after[key] ?? null;
    if (isObj(x) && isObj(y)) {
      const d = deepDiff(x, y);
      if (Object.keys(d.after).length) {
        b[key] = d.before;
        a[key] = d.after;
      }
    } else if (JSON.stringify(x) !== JSON.stringify(y)) {
      b[key] = x;
      a[key] = y;
    }
  }
  return { before: b, after: a };
}
