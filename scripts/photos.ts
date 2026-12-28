// 旅の写真を、サイトに載せる大きさに縮める（位置情報などのメタデータは消す）。
// 使い方: node scripts/photos.ts [旅のid ...]   （省略すると全部の旅）
//
// 旅の CSV（シート）の photo1〜photo5 列に書かれた「ファイル名」を photos-inbox/<旅のid>/ から探し、
// public/photos/<旅のid>/ に 2つのサイズを作る（<名前>.jpg 長辺640px、<名前>.t.jpg 長辺320px）。
// URL で書かれた写真は対象外（そのまま読み込む）。photos-inbox/ はコミットしない（.gitignore）。
// 縮小には sharp を使う（Astro が画像処理に使っていて node_modules に入っている）。
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { parseCSV, rowsToRecords } from '../src/lib/route-resolver.ts';
import { FULL_SIZE, INBOX_DIR, PHOTO_DIR, THUMB_SIZE, outputNames, parsePhotoCell } from '../src/lib/photos.ts';
import { DRAFTS_DIR, SHEETS_DIR, findCachedCsv, readCaches } from '../src/lib/sheets.ts';

const TRIPS_DIR = path.resolve('src/content/trips');
const ids = process.argv.slice(2).length
  ? process.argv.slice(2)
  : [...new Set([
      ...fs.readdirSync(TRIPS_DIR).filter((f) => f.endsWith('.md')).map((f) => f.replace(/\.md$/, '')),
      ...[SHEETS_DIR, DRAFTS_DIR].flatMap((d) => readCaches(d).flatMap((c) => c.trips.map((t) => t.id))),
    ])];

// 旅の md の csv（URL か src/data/csv/ のファイル名）を読む。md が無ければ、スプレッドシートの旅のキャッシュ（npm run sync）を読む
async function readTripCsv(id: string): Promise<string | null> {
  const mdFile = path.join(TRIPS_DIR, `${id}.md`);
  if (!fs.existsSync(mdFile)) {
    const cached = findCachedCsv(id);
    if (cached && fs.existsSync(cached)) return fs.readFileSync(cached, 'utf8');
    console.error(`✗ ${id}: ${mdFile} も、スプレッドシートの旅のキャッシュもありません（npm run sync）`); return null;
  }
  const m = fs.readFileSync(mdFile, 'utf8').match(/^csv:\s*['"]?([^'"\r\n]+?)['"]?\s*$/m);
  if (!m) { console.error(`✗ ${id}: md に csv がありません`); return null; }
  const csv = m[1];
  if (!/^https?:\/\//.test(csv)) return fs.readFileSync(path.resolve('src/data/csv', csv), 'utf8');
  const res = await fetch(csv, { signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw new Error(`CSV の取得に失敗: HTTP ${res.status}`);
  return res.text();
}

const newer = (a: string, b: string) => fs.existsSync(a) && fs.statSync(a).mtimeMs >= fs.statSync(b).mtimeMs;

async function shrink(src: string, out: string, size: number, quality: number) {
  // rotate(): 向き（EXIF Orientation）を画素に反映してから、メタデータを付けずに書き出す
  await sharp(src).rotate().resize({ width: size, height: size, fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality, mozjpeg: true }).toFile(out);
  const meta = await sharp(out).metadata();
  if (meta.exif || meta.xmp || meta.iptc) throw new Error(`${out} にメタデータが残っています`);
}

let made = 0, skipped = 0, failed = 0;
for (const id of ids) {
  let text: string | null;
  try { text = await readTripCsv(id); } catch (e) { console.error(`✗ ${id}: ${(e as Error).message}`); failed++; continue; }
  if (text === null) { failed++; continue; }
  const files = new Map<string, number>(); // ファイル名 → 行番号
  for (const rec of rowsToRecords(parseCSV(text))) {
    for (const cell of rec.photos) {
      const p = parsePhotoCell(cell.src);
      if (p?.kind === 'file' && !files.has(p.file)) files.set(p.file, rec.rowNo);
    }
  }
  const inbox = path.resolve(INBOX_DIR, id);
  const outDir = path.resolve('public', PHOTO_DIR, id);
  const inboxFiles = fs.existsSync(inbox) ? fs.readdirSync(inbox).filter((f) => fs.statSync(path.join(inbox, f)).isFile()) : [];
  if (!files.size && !inboxFiles.length) continue;
  console.log(`■ ${id}: シートに書かれた写真 ${files.size}枚`);

  const used = new Set<string>();
  for (const [file, rowNo] of files) {
    // 大文字・小文字の違いは許す（IMG_0012.JPG と IMG_0012.jpg）
    const found = inboxFiles.find((f) => f === file) ?? inboxFiles.find((f) => f.toLowerCase() === file.toLowerCase());
    if (!found) { console.log(`  ✗ 行${rowNo}: ${file} が ${path.relative('.', inbox)} にありません`); failed++; continue; }
    used.add(found);
    const src = path.join(inbox, found);
    const n = outputNames(file);
    const full = path.join(outDir, n.full), thumb = path.join(outDir, n.thumb);
    if (newer(full, src) && newer(thumb, src)) { skipped++; continue; }
    fs.mkdirSync(outDir, { recursive: true });
    try {
      await shrink(src, full, FULL_SIZE, 80);
      await shrink(src, thumb, THUMB_SIZE, 75);
      const kb = (f: string) => Math.round(fs.statSync(f).size / 1024);
      console.log(`  ✓ ${file} → ${n.full}（${kb(full)}KB）、${n.thumb}（${kb(thumb)}KB）`);
      made++;
    } catch (e) {
      console.log(`  ✗ 行${rowNo}: ${file}: ${(e as Error).message}`);
      failed++;
    }
  }
  const unused = inboxFiles.filter((f) => !used.has(f) && !f.startsWith('.') && f.toLowerCase() !== 'desktop.ini');
  if (unused.length) console.log(`  （シートに書かれていない写真: ${unused.join('、')}）`);
  // シートから消した写真の出力
  if (fs.existsSync(outDir)) {
    const want = new Set([...files.keys()].flatMap((f) => Object.values(outputNames(f))));
    const orphan = fs.readdirSync(outDir).filter((f) => !want.has(f));
    if (orphan.length) console.log(`  （シートに無くなった写真。要らなければ public/${PHOTO_DIR}/${id}/ から消す: ${orphan.join('、')}）`);
  }
}
console.log(`作った ${made}枚、そのまま ${skipped}枚、失敗 ${failed}件`);
if (failed) process.exitCode = 1;
