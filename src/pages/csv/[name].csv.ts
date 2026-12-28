// /csv/<名前>.csv : リポジトリ内の CSV を配る。ライブ表示（/legacy/?csv=…）がブラウザで読むため。
// 開発中（npm run dev）だけ配る。公開するビルドでは何も出さない（下書きの CSV を公開しない）。
import fs from 'node:fs';
import path from 'node:path';
import type { APIRoute } from 'astro';
import { CSV_DIR } from '../../lib/trips';

export function getStaticPaths() {
  if (!import.meta.env.DEV || !fs.existsSync(CSV_DIR)) return [];
  return fs.readdirSync(CSV_DIR)
    .filter((f) => /\.csv$/i.test(f))
    .map((f) => ({ params: { name: f.replace(/\.csv$/i, '') } }));
}

export const GET: APIRoute = ({ params }) => {
  const body = fs.readFileSync(path.join(CSV_DIR, `${params.name}.csv`), 'utf8');
  return new Response(body, { headers: { 'Content-Type': 'text/csv; charset=utf-8' } });
};
