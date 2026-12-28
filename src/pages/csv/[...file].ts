// /csv/<パス> : リポジトリ内の CSV を配る。ライブ表示（/legacy/?csv=…）がブラウザで読むため。
//   /csv/<名前>.csv            … src/data/csv/<名前>.csv
//   /csv/<旅人>/<旅>.csv       … src/data/csv/<旅人>/<旅>.csv（スプレッドシートの旅）
//   /csv/_drafts/<旅人>/<旅>.csv … src/data/drafts/<旅人>/<旅>.csv（下書き）
// 開発中（npm run dev）だけ配る。公開するビルドでは何も出さない（下書きの CSV を公開しない）。
import fs from 'node:fs';
import path from 'node:path';
import type { APIRoute } from 'astro';
import { CSV_DIR, DRAFTS_DIR } from '../../lib/sheets';

/** dir の下の .csv を、dir からの相対パス（/ 区切り）で列挙する */
function listCsv(dir: string, prefix = ''): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? listCsv(path.join(dir, e.name), `${prefix}${e.name}/`) : /\.csv$/i.test(e.name) ? [`${prefix}${e.name}`] : []);
}

export function getStaticPaths() {
  if (!import.meta.env.DEV) return [];
  return [...listCsv(CSV_DIR), ...listCsv(DRAFTS_DIR, '_drafts/')].map((file) => ({ params: { file } }));
}

export const GET: APIRoute = ({ params }) => {
  const file = String(params.file);
  const full = file.startsWith('_drafts/') ? path.join(DRAFTS_DIR, file.slice('_drafts/'.length)) : path.join(CSV_DIR, file);
  return new Response(fs.readFileSync(full, 'utf8'), { headers: { 'Content-Type': 'text/csv; charset=utf-8' } });
};
