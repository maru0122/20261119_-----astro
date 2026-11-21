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

// ---------- 和暦 ----------
const ERAS: Array<{ initial: string; name: string; start: string; offset: number }> = [
  { initial: 'R', name: '令和', start: '2019-05-01', offset: 2018 },
  { initial: 'H', name: '平成', start: '1989-01-08', offset: 1988 },
  { initial: 'S', name: '昭和', start: '1926-12-25', offset: 1925 },
  { initial: 'T', name: '大正', start: '1912-07-30', offset: 1911 },
  { initial: 'M', name: '明治', start: '1868-01-25', offset: 1867 },
];
export interface EraDate { initial: string; name: string; year: number; month?: number; day?: number }

/** 'YYYY-MM-DD' / 'YYYY-MM' / 'YYYY' → 和暦。月や日が無い日付は、その月（年）の初日で元号を決める */
export function toEra(d: string | undefined | null): EraDate | null {
  if (!d || !/^\d{4}/.test(d)) return null;
  const [y, m, day] = d.split('-').map(Number);
  const key = `${y}-${String(m || 1).padStart(2, '0')}-${String(day || 1).padStart(2, '0')}`;
  const era = ERAS.find((e) => key >= e.start);
  if (!era) return null;
  return { initial: era.initial, name: era.name, year: y - era.offset, month: m || undefined, day: day || undefined };
}

const sp2 = (n: number | undefined) => (n === undefined ? '  ' : String(n).padStart(2, ' '));
/** 日付印の書式: 'S53. 7.20' / 'H6. 8.13' / 'R6. 3. 2'（並べたときに時代の差が見えるよう、元号の頭文字をつける） */
export function stampDate(d: string | undefined | null): string {
  const e = toEra(d);
  if (!e) return '- . - . -';
  return `${e.initial}${e.year}.${sp2(e.month)}${e.day !== undefined ? '.' + sp2(e.day) : ''}`;
}
/** ダッチングの書式: '6.-8.12'（和暦の年.月.日。1桁の月は「-」で詰める） */
export function datingDate(d: string | undefined | null): string {
  const e = toEra(d);
  if (!e) return '-.--.--';
  const mm = e.month === undefined ? '--' : String(e.month).padStart(2, '-');
  const dd = e.day === undefined ? '--' : String(e.day).padStart(2, '0');
  return `${e.year}.${mm}.${dd}`;
}

const KANJI = ['〇', '一', '二', '三', '四', '五', '六', '七', '八', '九', '十'];
/** 1〜99 を漢数字に（10 → 十、23 → 二十三） */
export function kanjiNum(n: number): string {
  if (n <= 10) return KANJI[n];
  if (n < 20) return '十' + KANJI[n - 10];
  if (n < 100) return KANJI[Math.floor(n / 10)] + '十' + (n % 10 ? KANJI[n % 10] : '');
  return String(n);
}
/** '平成六年 夏' のような書式 */
export function eraSeason(d: string | undefined | null): string {
  const e = toEra(d);
  if (!e) return '';
  const season = e.month === undefined ? '' : ['冬', '冬', '春', '春', '春', '夏', '夏', '夏', '秋', '秋', '秋', '冬'][e.month - 1];
  return `${e.name}${e.year === 1 ? '元' : kanjiNum(e.year)}年${season ? ' ' + season : ''}`;
}

/** 文字列から決まった値を出す（印の回転やかすれ方を、ページごとに変えずに固定するため） */
export function hashOf(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
