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
  /** 公開 CSV の URL（http/https）または public/csv/ 内のファイル名 */
  csv: string;
  description?: string;
  period?: { start: string; end?: string };
  ticket?: string;
  source?: { book: string; pages?: string };
  stays?: string[];
}

const CSV_DIR = path.resolve('public/csv');
export const isUrl = (s: string) => /^https?:\/\//i.test(s);

/** src/content/trips/*.md と、Markdown が無い public/csv/*.csv（traveler は me）。
 *  下書き（Markdown の draft: true、ファイル名が「_」で始まる CSV）は、npm run dev のときだけ含める */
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
    all.push({ id: name, title: name, traveler: 'me', csv: f, draft: name.startsWith('_') });
  }
  return all.filter((t) => SHOW_DRAFTS || !t.draft).map(({ draft, ...t }) => t);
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
