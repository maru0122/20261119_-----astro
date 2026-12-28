// 旅人ごとのスプレッドシートを取り込み、src/data/ にキャッシュする。
// 使い方: npm run sync            （spreadsheet のある旅人すべて）
//         node scripts/sync-sheets.ts me   （指定した旅人だけ）
//
// 旅人の登録簿 src/content/travelers/<id>.md の front matter の spreadsheet（URL か ID）を読み、
//   タブ「プロフィール」「旅の一覧」と、目次に書かれた旅のタブを gviz の CSV で取得して、
//   公開する旅  → src/data/sheets/<旅人>.json ＋ src/data/csv/<旅人>/<旅>.csv（コミットする）
//   下書きの旅 → src/data/drafts/<旅人>.json ＋ src/data/drafts/<旅人>/<旅>.csv（.gitignore）
// に書く。ビルド（npm run build）はネットに出ず、このキャッシュだけを読む。
//
// 取得に失敗しても、前のキャッシュは消さない（旅人ごと・旅ごとに古いものを残して警告する）。
// 目次から消えた旅は、キャッシュからも消す（シートで旅を消せば、次の取り込みでサイトからも消える）。
import fs from 'node:fs';
import path from 'node:path';
import { parseCSV, rowsToRecords } from '../src/lib/route-resolver.ts';
import {
  CSV_DIR, DRAFTS_DIR, PROFILE_SHEETS, SHEETS_DIR, TRIPS_SHEETS,
  gvizUrl, parseProfile, parseTripList, readCaches, spreadsheetId, validTripId,
  type SheetCache, type SheetProfile, type SheetTrip,
} from '../src/lib/sheets.ts';

const TRAVELERS_DIR = path.resolve('src/content/travelers');
const TRIPS_MD_DIR = path.resolve('src/content/trips');

let warnCount = 0;
const warn = (msg: string) => { warnCount++; console.warn(`  ⚠ ${msg}`); };

// ---------- 取得 ----------
async function fetchSheet(id: string, sheet: string): Promise<string> {
  const res = await fetch(gvizUrl(id, sheet), { signal: AbortSignal.timeout(30000), redirect: 'follow' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const type = res.headers.get('content-type') || '';
  // 共有されていないと、ログインのページ（HTML）が返る
  if (!/csv/i.test(type)) throw new Error('CSV が返ってきません（共有を「リンクを知っている全員（閲覧者）」にしてください）');
  return res.text();
}

/** 別名のどれかで取れて、check を通るものを返す。gviz は無いタブ名を指定すると先頭のタブを返すので、中身で確かめる */
async function fetchFirstValid<T>(id: string, names: string[], read: (rows: string[][]) => T, ok: (v: T) => boolean): Promise<{ name: string; value: T } | null> {
  let lastErr: Error | null = null;
  for (const name of names) {
    try {
      const value = read(parseCSV(await fetchSheet(id, name)));
      if (ok(value)) return { name, value };
    } catch (e) {
      lastErr = e as Error;
      if (/CSV が返って|HTTP|fetch failed|timeout|aborted/i.test(lastErr.message)) throw lastErr; // 通信・共有の問題は別名を試しても同じ
    }
  }
  if (lastErr) throw lastErr;
  return null;
}

// ---------- 旅人の登録簿 ----------
interface Registered { id: string; spreadsheet: string }
function readRegistry(): Registered[] {
  return fs.readdirSync(TRAVELERS_DIR)
    .filter((f) => f.endsWith('.md'))
    .sort()
    .map((f) => {
      const text = fs.readFileSync(path.join(TRAVELERS_DIR, f), 'utf8');
      const fm = text.match(/^---\r?\n([\s\S]*?)\r?\n---/)?.[1] ?? '';
      const m = fm.match(/^spreadsheet:\s*['"]?([^'"\r\n]+?)['"]?\s*$/m);
      return { id: f.replace(/\.md$/, ''), spreadsheet: m ? m[1] : '' };
    })
    .filter((t) => t.spreadsheet);
}

// ---------- 書き出し ----------
function readOld(dir: string, traveler: string): SheetCache | null {
  const f = path.join(dir, `${traveler}.json`);
  return fs.existsSync(f) ? (JSON.parse(fs.readFileSync(f, 'utf8')) as SheetCache) : null;
}
/** <dir>/<旅人>/ の CSV を files の中身にそろえる（無いものは消す） */
function writeCsvDir(dir: string, files: Map<string, string>) {
  fs.mkdirSync(dir, { recursive: true });
  for (const f of fs.readdirSync(dir)) if (f.endsWith('.csv') && !files.has(f)) fs.rmSync(path.join(dir, f));
  for (const [f, text] of files) {
    const p = path.join(dir, f);
    if (!fs.existsSync(p) || fs.readFileSync(p, 'utf8') !== text) fs.writeFileSync(p, text);
  }
  if (!fs.readdirSync(dir).length) fs.rmdirSync(dir);
}
function writeJson(file: string, data: SheetCache) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const text = JSON.stringify(data, null, 2) + '\n';
  const old = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  // 中身が同じなら syncedAt だけの差分を作らない
  const strip = (s: string) => s.replace(/"syncedAt": "[^"]*",?/, '');
  if (strip(old) !== strip(text)) fs.writeFileSync(file, text);
}

// ---------- 1人分 ----------
async function syncTraveler(t: Registered, takenIds: Map<string, string>): Promise<boolean> {
  console.log(`● ${t.id}`);
  const id = spreadsheetId(t.spreadsheet);
  if (!id) { warn(`spreadsheet「${t.spreadsheet}」からスプレッドシートの ID が読めません（「ウェブに公開」の URL ではなく、ブラウザで開いたときの URL を書いてください）`); return false; }

  let profile: SheetProfile = {};
  let list: ReturnType<typeof parseTripList>;
  try {
    const p = await fetchFirstValid(id, PROFILE_SHEETS, parseProfile, (v) => Object.keys(v).length > 0);
    if (p) profile = p.value;
    else warn(`タブ「${PROFILE_SHEETS[0]}」が見つからないか、name などの項目がありません（旅人の md の値を使います）`);
    const l = await fetchFirstValid(id, TRIPS_SHEETS, parseTripList, () => true);
    if (!l) throw new Error(`タブ「${TRIPS_SHEETS[0]}」が見つかりません`);
    list = l.value;
  } catch (e) {
    warn(`取得に失敗：${(e as Error).message}。前のキャッシュをそのまま使います`);
    return false;
  }

  const oldPub = readOld(SHEETS_DIR, t.id), oldDraft = readOld(DRAFTS_DIR, t.id);
  const oldCsv = (tripId: string): string | null => {
    for (const [c, dir] of [[oldPub, CSV_DIR], [oldDraft, DRAFTS_DIR]] as const) {
      const tr = c?.trips.find((x) => x.id === tripId);
      const f = tr && path.join(dir, tr.csv);
      if (f && fs.existsSync(f)) return fs.readFileSync(f, 'utf8');
    }
    return null;
  };
  const mdIds = new Set(fs.readdirSync(TRIPS_MD_DIR).filter((f) => f.endsWith('.md')).map((f) => f.replace(/\.md$/, '')));

  const pub: SheetTrip[] = [], drafts: SheetTrip[] = [];
  const pubFiles = new Map<string, string>(), draftFiles = new Map<string, string>();
  const seen = new Set<string>();
  for (const row of list) {
    const at = `旅の一覧 行${row.rowNo}`;
    if (!row.id || !row.sheet || !row.title) { warn(`${at}：id・sheet・title のどれかが空です。取り込みません`); continue; }
    if (!validTripId(row.id)) { warn(`${at}：id「${row.id}」は使えません（英数字・-・_ だけ）。取り込みません`); continue; }
    if (seen.has(row.id)) { warn(`${at}：id「${row.id}」が一覧の中で重なっています。取り込みません`); continue; }
    const owner = takenIds.get(row.id);
    if (owner && owner !== t.id) { warn(`${at}：id「${row.id}」は ${owner} の旅で使われています。取り込みません`); continue; }
    if (mdIds.has(row.id)) warn(`${at}：id「${row.id}」の md（src/content/trips/${row.id}.md）があります。md がある間は md の旅が使われます`);
    seen.add(row.id);

    let text: string | null = null;
    try {
      text = await fetchSheet(id, row.sheet);
      const recs = rowsToRecords(parseCSV(text)); // 見出しが経路の CSV でなければ例外（無いタブ名だと先頭のタブが返るので、それもここで分かる）
      if (!recs.length) throw new Error('経路の行がありません');
      console.log(`  ✓ ${row.id}（${row.sheet}）${recs.length}行${row.draft ? '　下書き' : ''}`);
    } catch (e) {
      const old = oldCsv(row.id);
      warn(`${at}：タブ「${row.sheet}」を読めません（${(e as Error).message}。タブ名の違いも疑ってください：無いタブ名だと先頭のタブが返ります）。${old ? '前のキャッシュを使います' : '取り込みません'}`);
      text = old;
    }
    if (text == null) continue;
    const file = `${row.id}.csv`;
    const trip: SheetTrip = { id: row.id, sheet: row.sheet, title: row.title, csv: `${t.id}/${file}`, ...row.meta };
    (row.draft ? drafts : pub).push(trip);
    (row.draft ? draftFiles : pubFiles).set(file, text);
  }

  // ここまで取れてから、まとめて書く
  const now = new Date().toISOString();
  const base = { traveler: t.id, spreadsheet: t.spreadsheet, syncedAt: now, profile };
  writeJson(path.join(SHEETS_DIR, `${t.id}.json`), { ...base, trips: pub });
  writeCsvDir(path.join(CSV_DIR, t.id), pubFiles);
  writeJson(path.join(DRAFTS_DIR, `${t.id}.json`), { ...base, trips: drafts });
  writeCsvDir(path.join(DRAFTS_DIR, t.id), draftFiles);
  for (const tr of [...pub, ...drafts]) takenIds.set(tr.id, t.id);
  console.log(`  → 公開 ${pub.length}件、下書き ${drafts.length}件`);
  return true;
}

// ---------- 全体 ----------
const want = process.argv.slice(2);
const registry = readRegistry().filter((t) => !want.length || want.includes(t.id));
if (want.length) for (const w of want) if (!registry.some((t) => t.id === w)) console.warn(`⚠ 旅人「${w}」の md が無いか、spreadsheet が書かれていません`);
if (!registry.length) { console.log('取り込む旅人がいません（src/content/travelers/<id>.md に spreadsheet を書いてください）'); process.exit(0); }

// 他の旅人の旅の id（重複を防ぐ）。md の無い直下の CSV の名前も使えない
const takenIds = new Map<string, string>();
for (const dir of [SHEETS_DIR, DRAFTS_DIR]) for (const c of readCaches(dir)) for (const tr of c.trips) takenIds.set(tr.id, c.traveler);
const mdCsv = new Set(fs.readdirSync(TRIPS_MD_DIR).filter((f) => f.endsWith('.md'))
  .map((f) => fs.readFileSync(path.join(TRIPS_MD_DIR, f), 'utf8').match(/^csv:\s*['"]?([^'"\r\n]+?)['"]?\s*$/m)?.[1] ?? ''));
if (fs.existsSync(CSV_DIR)) for (const f of fs.readdirSync(CSV_DIR)) {
  if (f.endsWith('.csv') && !mdCsv.has(f)) takenIds.set(f.replace(/\.csv$/, ''), '（src/data/csv/ の直下の md の無い CSV）');
}

let failed = 0;
for (const t of registry) if (!(await syncTraveler(t, takenIds))) failed++;
console.log(`\n取り込み終わり：${registry.length}人（失敗 ${failed}人）、警告 ${warnCount}件。差分を確かめてコミットしてください（下書きはコミットされません）`);
