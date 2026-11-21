import fs from 'node:fs';
import path from 'node:path';
import config from '../data/trips.json';

export interface Trip {
  slug: string;
  title: string;
  /** 公開CSVのURL（http/https）または public/csv/ 内のファイル名 */
  csv: string;
  description?: string;
}

const CSV_DIR = path.resolve('public/csv');
const isUrl = (s: string) => /^https?:\/\//i.test(s);

/** trips.json の登録分 + public/csv/ にある未登録CSV（ファイル名がslug・タイトルになる） */
export function getTrips(): Trip[] {
  const trips: Trip[] = (config as Trip[]).map((t) => ({
    ...t,
    slug: t.slug || t.csv.replace(/\.csv$/i, ''),
    title: t.title || t.slug,
  }));
  const used = new Set(trips.filter((t) => !isUrl(t.csv)).map((t) => t.csv));
  const files = fs.existsSync(CSV_DIR) ? fs.readdirSync(CSV_DIR).filter((f) => /\.csv$/i.test(f)).sort() : [];
  for (const f of files) {
    if (used.has(f)) continue;
    const name = f.replace(/\.csv$/i, '');
    trips.push({ slug: name, title: name, csv: f });
  }
  return trips;
}

/** ブラウザから fetch するCSVのURL */
export function csvUrl(trip: Trip): string {
  if (isUrl(trip.csv)) return trip.csv;
  return `${import.meta.env.BASE_URL.replace(/\/?$/, '/')}csv/${encodeURIComponent(trip.csv)}`;
}
