// 旅人ごとのスプレッドシート（1人 = 1つ）の読み取り。
// 取り込み（scripts/sync-sheets.ts）とサイト（src/lib/trips.ts）の両方で使う。Astro に頼らない（node でそのまま読めるように）。
//
// スプレッドシートの形（docs/sheet-template/README.md）
//   タブ「プロフィール」: 2列（項目・値）。name / description / sources
//   タブ「旅の一覧」   : 1行 = 1つの旅。id / sheet / title / start / end / ticket / description / stays / draft / book / pages
//   旅のタブ           : 経路の CSV（src/lib/route-resolver.ts の列）
// 取得は gviz の CSV 出力（シート名で指定。gid は使わない）。共有は「リンクを知っている全員（閲覧者）」。
import fs from 'node:fs';
import path from 'node:path';

// ---------- 置き場所 ----------
export const SHEETS_DIR = path.resolve('src/data/sheets'); // 取り込み結果：プロフィール＋公開する旅の目次（コミットする）
export const DRAFTS_DIR = path.resolve('src/data/drafts'); // 下書きの旅の目次と経路（.gitignore）
export const CSV_DIR = path.resolve('src/data/csv'); // 経路の CSV（<旅人>/<旅>.csv。直下は md の旅・md なしの旅）

export const PROFILE_SHEETS = ['プロフィール', 'profile'];
export const TRIPS_SHEETS = ['旅の一覧', 'trips'];

// ---------- 型 ----------
export interface SheetProfile {
  name?: string;
  description?: string;
  sources?: string[];
}
export interface SheetTrip {
  id: string;
  sheet: string;
  title: string;
  /** <旅人>/<旅>.csv（公開なら src/data/csv/、下書きなら src/data/drafts/ からの相対パス） */
  csv: string;
  period?: { start: string; end?: string };
  ticket?: string;
  description?: string;
  stays?: string[];
  source?: { book: string; pages?: string };
}
/** src/data/sheets/<旅人>.json と src/data/drafts/<旅人>.json の中身 */
export interface SheetCache {
  traveler: string;
  spreadsheet: string;
  syncedAt: string;
  profile: SheetProfile;
  trips: SheetTrip[];
}

// ---------- スプレッドシートの ID と URL ----------
/** URL（…/spreadsheets/d/<ID>/edit…）か ID から ID を取り出す。読めなければ null */
export function spreadsheetId(s: string): string | null {
  const t = String(s || '').trim();
  const m = t.match(/\/spreadsheets\/d\/([A-Za-z0-9_-]{20,})/);
  if (m && m[1] !== 'e') return m[1];
  if (/\/spreadsheets\/d\/e\//.test(t)) return null; // 「ウェブに公開」の URL（2PACX）では gviz が使えない
  return /^[A-Za-z0-9_-]{20,}$/.test(t) ? t : null;
}
// 取得先（テスト用に環境変数 GVIZ_BASE で差し替えられる）
const GVIZ_BASE = (typeof process !== 'undefined' && process.env.GVIZ_BASE) || 'https://docs.google.com/spreadsheets/d/';
export const gvizUrl = (id: string, sheet: string) =>
  `${GVIZ_BASE}${id}/gviz/tq?tqx=out:csv&headers=1&sheet=${encodeURIComponent(sheet)}`;

// ---------- 読み取り ----------
const norm = (s: string) => String(s || '').trim().toLowerCase();

const PROFILE_KEYS: Record<keyof SheetProfile, string[]> = {
  name: ['name', '名前', '旅人名'],
  description: ['description', '説明', '紹介'],
  sources: ['sources', 'source', '出典'],
};
/** プロフィールのタブ（2列：項目・値）。見出しの行があってもなくてもよい。sources は行を重ねるか、改行で区切る */
export function parseProfile(rows: string[][]): SheetProfile {
  const p: SheetProfile = {};
  for (const r of rows) {
    const k = norm(r[0]);
    const v = String(r[1] ?? '').trim();
    if (!v) continue;
    const key = (Object.keys(PROFILE_KEYS) as Array<keyof SheetProfile>).find((x) => PROFILE_KEYS[x].includes(k));
    if (!key) continue;
    if (key === 'sources') p.sources = [...(p.sources ?? []), ...v.split(/\r?\n/).map((x) => x.trim()).filter(Boolean)];
    else p[key] = v;
  }
  return p;
}

const TRIP_ALIAS: Record<string, string[]> = {
  id: ['id'],
  sheet: ['sheet', 'シート名', 'シート', 'タブ', 'タブ名'],
  title: ['title', '旅のタイトル', 'タイトル', '題'],
  start: ['start', '開始', '開始日', '期間の始め'],
  end: ['end', '終了', '終了日', '期間の終わり'],
  ticket: ['ticket', '切符'],
  description: ['description', '説明'],
  stays: ['stays', '泊', '泊まった駅'],
  draft: ['draft', '下書き'],
  book: ['book', '出典', '本'],
  pages: ['pages', 'ページ'],
};
export const isTruthy = (s: string) => /^(1|true|yes|下書き|○)$/i.test(String(s || '').trim());
export const validTripId = (s: string) => /^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(s);

/** '2026/11/20' '1997.8.24' '2025年3月' '1994/08/25 0:00:00' → '2026-11-20' '1997-08-24' '2025-03' '1994-08-25' */
function normDate(s: string): string {
  const m = String(s || '').match(/(\d{4})\s*[\/\-.年]\s*(\d{1,2})(?:\s*[\/\-.月]\s*(\d{1,2}))?/);
  if (!m) return /^\d{4}$/.test(String(s || '').trim()) ? String(s).trim() : '';
  return [m[1], m[2].padStart(2, '0'), m[3] && m[3].padStart(2, '0')].filter(Boolean).join('-');
}

export interface TripListRow {
  rowNo: number;
  id: string;
  sheet: string;
  title: string;
  draft: boolean;
  meta: Omit<SheetTrip, 'id' | 'sheet' | 'title' | 'csv'>;
}
/** 旅の一覧のタブ。見出しの行が必要。id・sheet・title の列が無ければ例外 */
export function parseTripList(rows: string[][]): TripListRow[] {
  if (!rows.length) return [];
  const head = rows[0].map(norm);
  const idx: Record<string, number> = {};
  for (const k in TRIP_ALIAS) idx[k] = head.findIndex((h) => TRIP_ALIAS[k].includes(h));
  const missing = ['id', 'sheet', 'title'].filter((k) => idx[k] < 0);
  if (missing.length) throw new Error(`旅の一覧の見出しに ${missing.join('・')} の列がありません`);
  const out: TripListRow[] = [];
  rows.slice(1).forEach((r, i) => {
    const g = (k: string) => (idx[k] >= 0 ? String(r[idx[k]] ?? '').trim() : '');
    if (!g('id') && !g('sheet') && !g('title')) return; // 空行
    const start = normDate(g('start')), end = normDate(g('end'));
    const stays = g('stays').split(/[、,，\n]/).map((x) => x.trim()).filter(Boolean);
    const meta: TripListRow['meta'] = {};
    if (start) meta.period = end && end !== start ? { start, end } : { start };
    if (g('ticket')) meta.ticket = g('ticket');
    if (g('description')) meta.description = g('description');
    if (stays.length) meta.stays = stays;
    if (g('book')) meta.source = g('pages') ? { book: g('book'), pages: g('pages') } : { book: g('book') };
    out.push({ rowNo: i + 2, id: g('id'), sheet: g('sheet'), title: g('title'), draft: isTruthy(g('draft')), meta });
  });
  return out;
}

// ---------- キャッシュ ----------
/** src/data/sheets/ または src/data/drafts/ の <旅人>.json を全部読む */
export function readCaches(dir: string): SheetCache[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')) as SheetCache);
}

/** 旅の id から、キャッシュした経路の CSV のファイルを探す（公開 → 下書きの順）。無ければ null */
export function findCachedCsv(tripId: string): string | null {
  for (const dir of [SHEETS_DIR, DRAFTS_DIR]) {
    for (const c of readCaches(dir)) {
      const t = c.trips.find((x) => x.id === tripId);
      if (t) return path.join(dir === SHEETS_DIR ? CSV_DIR : DRAFTS_DIR, t.csv);
    }
  }
  return null;
}
