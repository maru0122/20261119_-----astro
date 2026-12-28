// 旅の一覧（経路計算はしない、軽い処理）
import fs from 'node:fs';
import path from 'node:path';
import { getCollection } from 'astro:content';
import { withBase } from './urls';
import { SHOW_DRAFTS } from './site';

export interface TripEntry {
  id: string;
  title: string;
  traveler: string;
  /** 公開 CSV の URL（http/https）または src/data/csv/ 内のファイル名 */
  csv: string;
  description?: string;
  period?: { start: string; end?: string };
  ticket?: string;
  source?: { book: string; pages?: string };
  stays?: string[];
}

/** リポジトリ内の CSV の置き場所。public/ の外なので、公開するビルド（dist/）には出ない */
export const CSV_DIR = path.resolve('src/data/csv');
export const isUrl = (s: string) => /^https?:\/\//i.test(s);

/** src/content/trips/*.md と、Markdown が無い src/data/csv/*.csv（traveler は me、公開）。
 *  下書きは Markdown の draft: true だけ（npm run dev のときだけ含める）。CSV のファイル名では決まらない */
export async function getTripEntries(): Promise<TripEntry[]> {
  const all: Array<TripEntry & { draft: boolean }> = (await getCollection('trips')).map((e) => ({
    ...e.data,
    id: e.id,
    traveler: e.data.traveler.id,
    draft: !!e.data.draft,
  }));
  const used = new Set(all.filter((t) => !isUrl(t.csv)).map((t) => t.csv));
  const files = fs.existsSync(CSV_DIR) ? fs.readdirSync(CSV_DIR).filter((f) => /\.csv$/i.test(f)).sort() : [];
  for (const f of files) {
    if (used.has(f)) continue;
    const name = f.replace(/\.csv$/i, '');
    if (name.startsWith('_')) console.warn(`[trips] ⚠ ${f}: ファイル名の先頭の「_」は、もう下書きの印ではありません（このまま公開されます）。下書きにするなら src/content/trips/ に md を作り、draft: true を書いてください`);
    all.push({ id: name, title: name, traveler: 'me', csv: f, draft: false });
  }
  // 順番は id の昇順に固定する（読み込み順に左右されない。旅ごとの色がビルドごとに入れ替わらないように）
  return all.filter((t) => SHOW_DRAFTS || !t.draft).sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0)).map(({ draft, ...t }) => t);
}

/** ブラウザから取得する CSV の URL（ライブ表示用） */
export function csvUrl(trip: TripEntry): string {
  return isUrl(trip.csv) ? trip.csv : withBase(`csv/${encodeURIComponent(trip.csv)}`);
}

/** ビルド時に CSV の中身を読む（公開 CSV はここで取得する） */
export async function readCsv(trip: TripEntry): Promise<string> {
  if (!isUrl(trip.csv)) return fs.readFileSync(path.join(CSV_DIR, trip.csv), 'utf8');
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
export async function getTravelers(): Promise<Map<string, Traveler>> {
  return new Map((await getCollection('travelers')).map((e) => [e.id, { id: e.id, ...e.data }]));
}
