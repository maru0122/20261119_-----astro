// 表示用の書式
/** '2025-03-01' → '2025年3月1日'、'2025-03' → '2025年3月'、'' → '' */
export function fmtDate(d: string | undefined | null): string {
  if (!d) return '';
  const [y, m, day] = d.split('-').map(Number);
  return `${y}年` + (m ? `${m}月` : '') + (day ? `${day}日` : '');
}
export function fmtPeriod(p: { start: string; end?: string } | null | undefined): string {
  if (!p) return '';
  return p.end ? `${fmtDate(p.start)}〜${fmtDate(p.end)}` : fmtDate(p.start);
}
export const fmtKm = (m: number) => (m / 1000).toLocaleString('ja-JP', { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + 'km';
