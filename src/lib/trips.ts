// 旅の一覧（経路計算はしない、軽い処理）
import fs from 'node:fs';
import path from 'node:path';
import { getCollection } from 'astro:content';
import { withBase } from './urls';
import { SHOW_DRAFTS } from './site';
import { CSV_DIR, DRAFTS_DIR, SHEETS_DIR, readCaches, type SheetCache } from './sheets';

export { CSV_DIR };

export interface TripEntry {
  id: string;
  title: string;
  traveler: string;
  /** 公開 CSV の URL（http/https）、または src/data/csv/ からの相対パス（下書きのシートの旅は src/data/drafts/ から） */
  csv: string;
  /** どこから来た旅か。md = src/content/trips/*.md、sheet = 旅人のスプレッドシート（npm run sync のキャッシュ）、csv = md の無い CSV */
  origin: 'md' | 'sheet' | 'csv';
  /** シートの下書きの旅（CSV は src/data/drafts/ にある） */
  inDrafts?: boolean;
  description?: string;
  period?: { start: string; end?: string };
  ticket?: string;
  source?: { book: string; pages?: string };
  stays?: string[];
}

export const isUrl = (s: string) => /^https?:\/\//i.test(s);

const byId = <T extends { id: string }>(x: T, y: T) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0);

/** 旅人のスプレッドシートのキャッシュ（公開分。開発中は下書きも）。登録簿（旅人の md）が無い旅人の分は使わない */
function sheetCaches(travelerIds: Set<string>): Array<SheetCache & { drafts: boolean }> {
  const list = [
    ...readCaches(SHEETS_DIR).map((c) => ({ ...c, drafts: false })),
    ...(SHOW_DRAFTS ? readCaches(DRAFTS_DIR).map((c) => ({ ...c, drafts: true })) : []),
  ];
  return list.filter((c) => {
    if (travelerIds.has(c.traveler)) return true;
    console.warn(`[trips] ⚠ 旅人「${c.traveler}」の md が無いので、そのスプレッドシートの旅は出しません`);
    return false;
  });
}

/** 旅の一覧：src/content/trips/*.md ＋ 旅人のスプレッドシートの旅 ＋ md の無い src/data/csv/*.csv（traveler は me、公開）。
 *  下書きは md の draft: true、シートの旅の一覧の draft 列（npm run dev のときだけ含める）。CSV のファイル名では決まらない。
 *  同じ id の md とシートの旅があれば、md を使う */
export async function getTripEntries(): Promise<TripEntry[]> {
  const all: Array<TripEntry & { draft: boolean }> = (await getCollection('trips')).map((e) => ({
    ...e.data,
    id: e.id,
    traveler: e.data.traveler.id,
    origin: 'md' as const,
    draft: !!e.data.draft,
  }));
  const ids = new Set(all.map((t) => t.id));
  const travelerIds = new Set((await getCollection('travelers')).map((e) => e.id));
  for (const c of sheetCaches(travelerIds)) {
    for (const t of c.trips) {
      if (ids.has(t.id)) continue; // md が優先（移行中など）
      ids.add(t.id);
      const { sheet, ...rest } = t;
      all.push({ ...rest, traveler: c.traveler, origin: 'sheet', inDrafts: c.drafts || undefined, draft: c.drafts });
    }
  }
  const used = new Set(all.filter((t) => t.origin === 'md' && !isUrl(t.csv)).map((t) => t.csv));
  const files = fs.existsSync(CSV_DIR) ? fs.readdirSync(CSV_DIR).filter((f) => /\.csv$/i.test(f)).sort() : [];
  for (const f of files) {
    if (used.has(f)) continue;
    const name = f.replace(/\.csv$/i, '');
    if (ids.has(name)) continue;
    if (name.startsWith('_')) console.warn(`[trips] ⚠ ${f}: ファイル名の先頭の「_」は、もう下書きの印ではありません（このまま公開されます）。下書きにするなら src/content/trips/ に md を作り、draft: true を書いてください`);
    all.push({ id: name, title: name, traveler: 'me', csv: f, origin: 'csv', draft: false });
  }
  // 順番は id の昇順に固定する（読み込み順に左右されない。旅ごとの色がビルドごとに入れ替わらないように）
  return all.filter((t) => SHOW_DRAFTS || !t.draft).sort(byId).map(({ draft, ...t }) => t);
}

/** ブラウザから取得する CSV の URL（ライブ表示用。リポジトリ内の CSV は開発中だけ src/pages/csv/[...file].ts が配る） */
export function csvUrl(trip: TripEntry): string {
  if (isUrl(trip.csv)) return trip.csv;
  const rel = (trip.inDrafts ? '_drafts/' : '') + trip.csv;
  return withBase(`csv/${rel.split('/').map(encodeURIComponent).join('/')}`);
}

/** ビルド時に CSV の中身を読む（公開 CSV の URL の旅だけ、ここで取得する） */
export async function readCsv(trip: TripEntry): Promise<string> {
  if (!isUrl(trip.csv)) return fs.readFileSync(path.join(trip.inDrafts ? DRAFTS_DIR : CSV_DIR, trip.csv), 'utf8');
  const res = await fetch(trip.csv, { signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  return res.text();
}

/** ライブ表示（ブラウザで全国データから計算する元の方式） */
export const liveUrl = (trip: TripEntry) => withBase(`legacy/?csv=${encodeURIComponent(csvUrl(trip))}`);

export interface Traveler {
  id: string;
  name: string;
  kind: 'author' | 'me' | 'user';
  description?: string;
  sources?: string[];
}
/** 旅人：登録簿（src/content/travelers/*.md）に、スプレッドシートのプロフィールを重ねる（シートの値を優先。kind は md だけ） */
export async function getTravelers(): Promise<Map<string, Traveler>> {
  const profiles = new Map(readCaches(SHEETS_DIR).map((c) => [c.traveler, c.profile]));
  // id の昇順に固定する（読み込み順に左右されないように）
  return new Map((await getCollection('travelers')).sort(byId).map((e) => {
    const p = profiles.get(e.id) ?? {};
    const { spreadsheet, ...d } = e.data;
    const t: Traveler = { id: e.id, ...d, name: p.name || d.name || e.id };
    if (p.description) t.description = p.description;
    if (p.sources?.length) t.sources = p.sources;
    return [e.id, t];
  }));
}
