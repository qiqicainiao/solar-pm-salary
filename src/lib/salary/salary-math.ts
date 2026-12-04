// F3-4 solar-pm-salary: 纯函数模块（offer 对比 / 百分比变化 / 货币格式化 / query 可读标签）。
// 无副作用、无 DOM、无 fetch，可在 node 下验算。组件经 import 复用，保证口径单一。

export interface OfferInput {
  base: number;
  signing: number;
  annualBonus: number;
  annualEquity: number;
}

export interface OfferComparison {
  aTotal: number;
  bTotal: number;
  diff: number; // aTotal - bTotal
  diffPct: number; // 相对 b 的百分比（b=0 时返回 0，避免除零）
  winner: 'a' | 'b' | 'tie';
}

export interface QuerySnapshot {
  state?: string | null;
  metro?: string | null;
  experience_bucket?: string | null;
  certification?: string | null;
  cert_stack?: string[] | null;
  segment?: string | null;
}

const num = (n: unknown): number => (typeof n === 'number' && isFinite(n) ? n : 0);

/** (to - from) / from * 100；from=0 或非法时返回 0。 */
export function pctChange(from: number, to: number): number {
  const f = num(from);
  const t = num(to);
  if (f === 0) return 0;
  return ((t - f) / f) * 100;
}

/** 首年总薪酬 = base + signing + annualBonus + annualEquity。 */
export function offerTotal(o: OfferInput): number {
  return num(o.base) + num(o.signing) + num(o.annualBonus) + num(o.annualEquity);
}

export function compareOffers(a: OfferInput, b: OfferInput): OfferComparison {
  const aTotal = offerTotal(a);
  const bTotal = offerTotal(b);
  const diff = aTotal - bTotal;
  const diffPct = pctChange(bTotal, aTotal);
  let winner: 'a' | 'b' | 'tie' = 'tie';
  if (aTotal > bTotal) winner = 'a';
  else if (bTotal > aTotal) winner = 'b';
  return { aTotal, bTotal, diff, diffPct, winner };
}

const USD_FMT = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  maximumFractionDigits: 0,
});

export function formatUSD(n: number): string {
  const v = num(n);
  try {
    return USD_FMT.format(v);
  } catch {
    return '$' + Math.round(v).toLocaleString('en-US');
  }
}

const EXP_LABELS: Record<string, string> = {
  '0-2': '0-2 yrs',
  '3-5': '3-5 yrs',
  '6plus': '6+ yrs',
};
const CERT_LABELS: Record<string, string> = {
  none: 'no cert',
  pmp: 'PMP',
  osha30: 'OSHA 30',
  electrical: 'Electrical',
  nabcep: 'NABCEP',
};
const SEGMENT_LABELS: Record<string, string> = {
  all: 'all segments',
  utility: 'utility',
  commercial: 'commercial',
  residential: 'residential',
  storage: 'storage',
  wind: 'wind',
};

/** 把 query 快照拼成可读标签，给 HistoryList / UpdateNotice 用。空字段自动跳过。 */
export function queryLabel(q: QuerySnapshot | null | undefined): string {
  if (!q) return 'this benchmark';
  const parts: string[] = [];
  if (q.state) parts.push(String(q.state));
  if (q.metro) parts.push(String(q.metro));
  if (q.experience_bucket) parts.push(EXP_LABELS[q.experience_bucket] || String(q.experience_bucket));
  if (q.certification && q.certification !== 'none') {
    parts.push(CERT_LABELS[q.certification] || String(q.certification));
  }
  const stack = Array.isArray(q.cert_stack) ? q.cert_stack.filter((c) => !!c) : [];
  if (stack.length) parts.push('stack:' + stack.join('+'));
  if (q.segment && q.segment !== 'all') {
    parts.push(SEGMENT_LABELS[q.segment] || String(q.segment));
  }
  return parts.length ? parts.join(' \u00b7 ') : 'this benchmark';
}
