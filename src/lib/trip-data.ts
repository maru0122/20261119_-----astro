// ビルド時に全部の旅の経路を解決し、旅の線・通った駅・駅との関わり方を出す。
// 結果はビルド中に1回だけ計算して使い回す（getResolvedTrips）。
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {
  RouteResolver, parseCSV, rowsToRecords, pathLength, hav, key, normStation,
  type LatLng, type RailFeature, type RouteRecord, type StationPoint,
} from './route-resolver';
import { getTripEntries, readCsv, type TripEntry } from './trips';
import { PHOTO_DIR, outputNames, parsePhotoCell, urlPhoto } from './photos';

// ---------- 型 ----------
export type Role = 'board' | 'alight' | 'transfer' | 'pass' | 'stay';
export const ROLE_LABEL: Record<Role, string> = { board: '乗車', alight: '下車', transfer: '乗換', pass: '通過', stay: '泊' };

export interface ResolvedLeg {
  rowNo: number;
  line: string;
  company: string;
  from: string;
  to: string;
  date: string; // CSV のまま
  /** 発車時刻・到着時刻（'HH:MM' にそろえたもの。無ければ空） */
  dep: string;
  arr: string;
  user1: string;
  user2: string;
  /** 直通：この区間は次の区間と1つながりの列車（旅ページの道のりで1つにまとめる）。地図・経路は行ごとのまま */
  via: boolean;
  comment: string;
  color: string;
  parts: LatLng[][];
  length: number; // m
  /** 起点・終点の駅名ラベル（同じ経路内で同じ地点は1回だけ） */
  labels: Array<{ name: string; at: LatLng }>;
  commentAt: LatLng | null;
  /** 通った駅（stationId、進行順）。路線全体の行では順不同 */
  stations: string[];
}
export interface ResolvedRoute {
  name: string;
  color: string;
  total: number; // m
  legs: ResolvedLeg[];
}
export interface StationPass {
  trip: string;
  traveler: string;
  route: string;
  date: string; // 'YYYY-MM-DD' / 'YYYY-MM' / ''
  role: Role;
  line: string;
}
export interface ResolvedTrip {
  entry: TripEntry;
  routes: ResolvedRoute[];
  warnings: string[];
  period: { start: string; end?: string } | null;
  passes: Array<StationPass & { stationId: string }>;
  /** 区間（CSV の行番号）ごとの写真。地図の JSON には入れない */
  photos: Record<number, TripPhoto[]>;
}
/** 写真。thumb / full は、手元の写真なら public/ からの相対パス（photos/<id>/...）、URL の写真なら http(s) の URL */
export interface TripPhoto {
  thumb: string;
  full: string;
  caption: string;
  external: boolean;
}

// 経路の色（色鉛筆）。CSV の color 列があればそちらを使う
const PALETTE = ['#C0392B', '#2E6DA4', '#D4A017', '#6C4A9E', '#3F8A4F', '#C25B8A', '#D9782D', '#2F8C88'];
const ALONG_M = 150; // 経路からこの距離以内の駅を「通った駅」とする
const r5 = (v: number) => Math.round(v * 1e5) / 1e5;
const roundPts = (pts: LatLng[]) => pts.map(([a, b]) => [r5(a), r5(b)] as LatLng);

/** 時刻を 'HH:MM' にそろえる。'9:05' '0905' '9時5分' '9.05' '9:05:00'（スプレッドシートの gviz が付ける秒）を受け付ける。読めないものはそのまま */
export function normTime(s: string): string {
  const t = String(s || '').trim().replace(/[０-９：]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
  if (!t) return '';
  const m = t.match(/^(\d{1,2})[:：.時](\d{1,2})分?$/) || t.match(/^(\d{1,2}):(\d{2}):\d{2}$/) || t.match(/^(\d{1,2})(\d{2})$/);
  if (!m) return t;
  const h = Number(m[1]), mi = Number(m[2]);
  return h < 48 && mi < 60 ? `${h}:${String(mi).padStart(2, '0')}` : t;
}

/** '2026/11/20' '1997.8.24' '2025年3月' → '2026-11-20' '1997-08-24' '2025-03' */
export function normDate(s: string): string {
  const m = String(s || '').match(/(\d{4})\s*[\/\-.年]\s*(\d{1,2})(?:\s*[\/\-.月]\s*(\d{1,2}))?/);
  if (!m) return /^\d{4}$/.test(s.trim()) ? s.trim() : '';
  return [m[1], m[2].padStart(2, '0'), m[3] && m[3].padStart(2, '0')].filter(Boolean).join('-');
}

// ---------- データ読み込み ----------
interface Ctx {
  resolver: RouteResolver;
  members: StationPoint[];
  memberGrid: Map<string, StationPoint[]>;
  lineKeysAt: Map<string, Set<string>>; // 線路の頂点 → その頂点を通る路線（路線名|会社名）
  stationName: Map<string, string>; // stationId → 駅名
}
const GRID = 0.01;
const cellOf = (lng: number, lat: number) => Math.floor(lng / GRID) + ',' + Math.floor(lat / GRID);

function loadCtx(): Ctx {
  // 線路: ブラウザと同じ順に実行して統合（routes.js と同じデータにするため、簡略化前のものを使う）
  const vctx = vm.createContext({});
  for (const f of ['N02-20_RailroadSection.js', 'N02-20_Station.js', 'abandoned_railway.js', 'abandoned_station.js', 'extra-data.js']) {
    vm.runInContext(fs.readFileSync(path.resolve('public/data', f), 'utf8'), vctx, { filename: f });
  }
  const rail: RailFeature[] = vm.runInContext('railwayData', vctx).features;
  // 駅: Step 1 の対応表（並び順・座標はブラウザ版の stationList と同じ）
  const memFile = path.resolve('src/data/station-members.json');
  if (!fs.existsSync(memFile)) throw new Error('src/data/station-members.json がありません。npm run build:data を先に実行してください');
  const members: StationPoint[] = JSON.parse(fs.readFileSync(memFile, 'utf8')).map(
    ([name, line, company, lng, lat, id]: [string, string, string, number, number, string]) => ({ name, line, company, lng, lat, id }),
  );
  const memberGrid = new Map<string, StationPoint[]>();
  for (const m of members) {
    const c = cellOf(m.lng, m.lat);
    let l = memberGrid.get(c); if (!l) memberGrid.set(c, (l = [])); l.push(m);
  }
  const lineKeysAt = new Map<string, Set<string>>();
  for (const f of rail) {
    const lk = (f.properties.N02_003 || '') + '|' + (f.properties.N02_004 || '');
    const parts = f.geometry.type === 'MultiLineString' ? f.geometry.coordinates : [f.geometry.coordinates];
    for (const coords of parts) for (const c of coords) {
      const k = key(c);
      let s = lineKeysAt.get(k); if (!s) lineKeysAt.set(k, (s = new Set())); s.add(lk);
    }
  }
  const stationName = new Map(members.map((m) => [m.id, m.name] as [string, string]));
  const stationsFile = path.resolve('src/data/stations.json');
  for (const s of JSON.parse(fs.readFileSync(stationsFile, 'utf8')) as Array<{ id: string; name: string }>) stationName.set(s.id, s.name);
  return { resolver: new RouteResolver(rail, members), members, memberGrid, lineKeysAt, stationName };
}

// ---------- 経路上の駅 ----------
function stationsAlong(ctx: Ctx, rec: RouteRecord, parts: LatLng[][]): string[] {
  const allowed = (m: StationPoint, a: string, b: string) => {
    if (rec.line) return m.line === rec.line && (!rec.company || m.company.includes(rec.company));
    if (m.line.includes('新幹線')) return false;
    const lk = m.line + '|' + m.company;
    return !!(ctx.lineKeysAt.get(a)?.has(lk) || ctx.lineKeysAt.get(b)?.has(lk));
  };
  const best = new Map<string, number>(); // stationId → 進行位置
  parts.forEach((pts, pi) => {
    for (let i = 0; i + 1 < pts.length; i++) {
      const [aLat, aLng] = pts[i], [bLat, bLng] = pts[i + 1];
      const ka = key([aLng, aLat]), kb = key([bLng, bLat]);
      const kx = Math.cos(aLat * Math.PI / 180) * 111320, ky = 110540; // 度 → m
      const pad = 0.002;
      const x0 = Math.floor((Math.min(aLng, bLng) - pad) / GRID), x1 = Math.floor((Math.max(aLng, bLng) + pad) / GRID);
      const y0 = Math.floor((Math.min(aLat, bLat) - pad) / GRID), y1 = Math.floor((Math.max(aLat, bLat) + pad) / GRID);
      for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) {
        for (const m of ctx.memberGrid.get(x + ',' + y) || []) {
          if (!allowed(m, ka, kb)) continue;
          const ax = (aLng - m.lng) * kx, ay = (aLat - m.lat) * ky, bx = (bLng - m.lng) * kx, by = (bLat - m.lat) * ky;
          const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
          const t = len2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2)) : 0;
          if (Math.hypot(ax + t * dx, ay + t * dy) > ALONG_M) continue;
          const pos = pi * 1e7 + i + t;
          if (!best.has(m.id) || pos < best.get(m.id)!) best.set(m.id, pos);
        }
      }
    }
  });
  let seq = [...best.entries()].sort((a, b) => a[1] - b[1]).map(([id]) => id);
  // 起点・終点の駅を先頭・末尾にそろえる（駅の点が経路の端より外側にある場合など）
  if (parts.length === 1) {
    const pts = parts[0];
    const endId = (name: string, at: LatLng) => {
      const t = normStation(name);
      let id: string | null = null, bd = 1500;
      for (const m of ctx.members) {
        if (normStation(m.name) !== t) continue;
        if (rec.line && !(m.line === rec.line && (!rec.company || m.company.includes(rec.company)))) continue;
        const d = hav([m.lng, m.lat], [at[1], at[0]]);
        if (d < bd) { bd = d; id = m.id; }
      }
      return id;
    };
    const f = rec.from && endId(rec.from, pts[0]);
    const t = rec.to && endId(rec.to, pts[pts.length - 1]);
    if (f) seq = [f, ...seq.filter((x) => x !== f)];
    if (t && t !== f) seq = [...seq.filter((x) => x !== t), t];
  }
  return seq;
}

// ---------- 関わり方 ----------
// 旅全体を CSV の行の順に通して判定する（「1日目」「2日目」のように経路名が分かれていても、続いていれば乗換）
function computePasses(ctx: Ctx, entry: TripEntry, routes: ResolvedRoute[]): Array<StationPass & { stationId: string }> {
  const out: Array<StationPass & { stationId: string }> = [];
  const stays = new Set((entry.stays || []).map(normStation));
  const isStay = (id: string) => stays.has(normStation(ctx.stationName.get(id) || ''));
  const legs = routes.flatMap((r) => r.legs.map((leg) => ({ leg, route: r.name }))).sort((a, b) => a.leg.rowNo - b.leg.rowNo);
  let prevEnd: { id: string; idx: number } | null = null;
  let prevVia = false; // 前の区間が直通（次の区間と1つながり）か
  for (const { leg, route } of legs) {
    const joined = prevVia;
    prevVia = leg.via;
    // 区間に日付が無ければ、旅の期間の年だけを入れる（駅ページで年代順に並べるため。月日は出さない）
    const base = { trip: entry.id, traveler: entry.traveler, route, date: normDate(leg.date) || (entry.period?.start ?? '').slice(0, 4), line: leg.line };
    const seq = leg.stations;
    if (leg.parts.length !== 1 || (!leg.from && !leg.to)) { // 路線全体: すべて通過
      for (const id of seq) out.push({ ...base, stationId: id, role: 'pass' });
      prevEnd = null;
      continue;
    }
    seq.forEach((id, j) => {
      const last = j === seq.length - 1;
      if (j === 0 && prevEnd && prevEnd.id === id) { // 前の区間の終点と同じ駅 → 乗換（直通なら通過。泊の指定があれば泊）
        out[prevEnd.idx].role = isStay(id) ? 'stay' : joined ? 'pass' : 'transfer';
        return;
      }
      const role: Role = j === 0 ? 'board' : last ? (isStay(id) ? 'stay' : 'alight') : 'pass';
      out.push({ ...base, stationId: id, role });
    });
    prevEnd = seq.length ? { id: seq[seq.length - 1], idx: out.length - 1 } : null;
  }
  return out;
}

// ---------- 1件の旅 ----------
async function resolveTrip(ctx: Ctx, entry: TripEntry): Promise<ResolvedTrip> {
  const warnings: string[] = [];
  let recs: RouteRecord[] = [];
  try {
    recs = rowsToRecords(parseCSV(await readCsv(entry)));
  } catch (e) {
    warnings.push('経路データの取得に失敗: ' + (e as Error).message);
  }
  const groups = new Map<string, RouteRecord[]>();
  for (const rec of recs) {
    const name = rec.route || `${rec.line || ''} ${rec.from}〜${rec.to}`.trim();
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name)!.push(rec);
  }
  // 直通（via）は CSV の次の行とつなぐ。最後の行の via は無視する
  const nextRow = new Map<number, number>();
  recs.forEach((r, i) => { if (i + 1 < recs.length) nextRow.set(r.rowNo, recs[i + 1].rowNo); else if (r.via) console.warn(`[trips] ${entry.id}: ⚠ 行${r.rowNo}: 最後の行に via があります（次の行が無いので無視します）`); });
  const resolvedRows = new Set<number>();
  const routes: ResolvedRoute[] = [];
  let ci = 0;
  for (const [name, rows] of groups) {
    const auto = PALETTE[ci++ % PALETTE.length];
    let color: string | null = null, total = 0;
    const legs: ResolvedLeg[] = [];
    const labeled = new Set<string>();
    for (const rec of rows) {
      const c = rec.color || auto;
      color = color || c;
      let parts: LatLng[][];
      try {
        parts = ctx.resolver.resolve(rec);
      } catch (e) {
        warnings.push(`行${rec.rowNo}: ${(e as Error).message}`);
        continue;
      }
      resolvedRows.add(rec.rowNo);
      const length = parts.reduce((s, p) => s + pathLength(p), 0);
      total += length;
      const labels: ResolvedLeg['labels'] = [];
      if (rec.from && rec.to && parts.length === 1) {
        const pts = parts[0];
        for (const [label, ll] of [[rec.from, pts[0]], [rec.to, pts[pts.length - 1]]] as Array<[string, LatLng]>) {
          const lk = label + '|' + ll[0].toFixed(3) + ',' + ll[1].toFixed(3);
          if (labeled.has(lk)) continue;
          labeled.add(lk);
          labels.push({ name: label, at: [r5(ll[0]), r5(ll[1])] });
        }
      }
      let commentAt: LatLng | null = null;
      if (rec.comment) {
        const main = parts.reduce((a, b) => (b.length > a.length ? b : a), parts[0]);
        const mid = main[Math.floor(main.length / 2)];
        commentAt = [r5(mid[0]), r5(mid[1])];
      }
      legs.push({
        rowNo: rec.rowNo, line: rec.line, company: rec.company, from: rec.from, to: rec.to, date: rec.date, dep: normTime(rec.dep), arr: normTime(rec.arr),
        user1: rec.user1, user2: rec.user2, via: rec.via, comment: rec.comment, color: c,
        parts: parts.map(roundPts), length, labels, commentAt,
        stations: stationsAlong(ctx, rec, parts),
      });
    }
    if (legs.length) routes.push({ name, color: color || auto, total, legs });
  }
  // 次の行が読めなかった（経路が解けなかった）直通は、つなぐ相手が無いので外す
  for (const leg of routes.flatMap((r) => r.legs)) {
    if (leg.via && !(nextRow.has(leg.rowNo) && resolvedRows.has(nextRow.get(leg.rowNo)!))) leg.via = false;
  }
  const passes = computePasses(ctx, entry, routes);
  const dates = routes.flatMap((r) => r.legs.map((l) => normDate(l.date))).filter(Boolean).sort();
  const period = entry.period ?? (dates.length ? { start: dates[0], end: dates[dates.length - 1] !== dates[0] ? dates[dates.length - 1] : undefined } : null);
  // 写真（道のりに出る区間だけ）。手元の写真が無いときはビルドのログにだけ出す（ページの警告欄には出さない）
  const photos: Record<number, TripPhoto[]> = {};
  const recByRow = new Map(recs.map((r) => [r.rowNo, r]));
  for (const leg of routes.flatMap((r) => r.legs)) {
    const list: TripPhoto[] = [];
    for (const cell of recByRow.get(leg.rowNo)?.photos ?? []) {
      const p = parsePhotoCell(cell.src, cell.caption);
      if (!p) continue;
      if (p.kind === 'url') {
        list.push({ ...urlPhoto(p.url), caption: p.caption, external: true });
        continue;
      }
      const n = outputNames(p.file);
      const rel = (f: string) => `${PHOTO_DIR}/${entry.id}/${f}`;
      if (!fs.existsSync(path.resolve('public', rel(n.full))) || !fs.existsSync(path.resolve('public', rel(n.thumb)))) {
        console.warn(`[trips] ${entry.id}: ⚠ 行${leg.rowNo}: 写真「${p.file}」がありません（node scripts/photos.ts ${entry.id} で作る）`);
        continue;
      }
      list.push({ thumb: rel(n.thumb), full: rel(n.full), caption: p.caption, external: false });
    }
    if (list.length) photos[leg.rowNo] = list;
  }
  return { entry, routes, warnings, period, passes, photos };
}

// ---------- 直通（via）の連結（旅ページの道のり用。地図・駅ページは行ごとのまま） ----------
/** CSV の行の順に並べた区間を、直通（via）でつながった連続する行ごとにまとめる。via が無ければ、1行ずつの組になる */
export function chainLegs<T extends { leg: ResolvedLeg }>(items: T[]): T[][] {
  const out: T[][] = [];
  let joined = false;
  for (const it of items) {
    if (joined && out.length) out[out.length - 1].push(it);
    else out.push([it]);
    joined = it.leg.via;
  }
  return out;
}

/** 連結した区間の表示用のまとめ。1行だけの組は、その行そのまま */
export interface ChainSummary {
  line: string; // 路線名（重複を除いて「・」でつなぐ）
  dep: string; // 先頭の発車時刻
  arr: string; // 最後の到着時刻
  length: number; // m（合計）
  comments: string[]; // 行ごとのコメント（空は除く）
  rowNos: number[]; // 写真の取り出しに使う行番号
  /** 起点 → 境目の駅 → 終点（駅の id が分かるときは id、分からなければ駅名の文字） */
  nodes: Array<{ id: string | null; text: string }>;
  /** 途中の駅（起点・終点・境目の駅を除く。連続する同じ駅は1回） */
  mid: string[];
}
export function summarizeChain(group: ResolvedLeg[]): ChainSummary {
  const isEnds = (l: ResolvedLeg) => l.parts.length === 1 && !!(l.from || l.to) && l.stations.length > 0;
  const nodes: ChainSummary[nodes] = [];
  const mid: string[] = [];
  group.forEach((l, i) => {
    const ends = isEnds(l);
    if (i === 0) nodes.push({ id: ends ? l.stations[0] : null, text: l.from });
    nodes.push({ id: ends ? l.stations[l.stations.length - 1] : null, text: l.to });
    for (const id of ends ? l.stations.slice(1, -1) : l.stations) if (mid[mid.length - 1] !== id) mid.push(id);
  });
  const lines = [...new Set(group.map((l) => l.line).filter(Boolean))];
  return {
    line: lines.join("・"),
    dep: group[0].dep,
    arr: group[group.length - 1].arr,
    length: group.reduce((s, l) => s + l.length, 0),
    comments: group.map((l) => l.comment).filter(Boolean),
    rowNos: group.map((l) => l.rowNo),
    nodes,
    mid,
  };
}

// ---------- 全部の旅（ビルド中に1回だけ） ----------
let cache: Promise<ResolvedTrip[]> | null = null;
export function getResolvedTrips(): Promise<ResolvedTrip[]> {
  if (!cache) {
    cache = (async () => {
      const t0 = Date.now();
      const ctx = loadCtx();
      const entries = await getTripEntries();
      const out: ResolvedTrip[] = [];
      for (const e of entries) {
        const r = await resolveTrip(ctx, e);
        out.push(r);
        const km = (r.routes.reduce((s, x) => s + x.total, 0) / 1000).toFixed(1);
        console.log(`[trips] ${e.id}: ${r.routes.length}経路 ${km}km 駅${new Set(r.passes.map((p) => p.stationId)).size}`);
        for (const w of r.warnings) console.warn(`[trips] ${e.id}: ⚠ ${w}`);
      }
      console.log(`[trips] 経路計算 ${((Date.now() - t0) / 1000).toFixed(1)}秒`);
      return out;
    })();
  }
  return cache;
}

/** stationId ごとの、通った旅の一覧（日付順） */
export async function getStationPasses(): Promise<Record<string, StationPass[]>> {
  const map: Record<string, StationPass[]> = {};
  for (const t of await getResolvedTrips()) {
    for (const { stationId, ...p } of t.passes) (map[stationId] ||= []).push(p);
  }
  for (const list of Object.values(map)) list.sort((a, b) => (a.date || '9999').localeCompare(b.date || '9999'));
  return map;
}

// ---------- 駅（Step 1 の出力） ----------
export interface StationLine {
  line: string; company: string; abolished: boolean; abolishedYear: number | null; prev: string[]; next: string[];
}
export interface StationRecord {
  id: string; name: string; kana: string | null; lat: number; lng: number;
  abolished: boolean; abolishedYear: number | null; lines: StationLine[];
}
interface LinesGeo {
  features: Array<{
    properties: { line: string; company: string; operatorType: string; status: string; abolishedYear: number | null };
    geometry: { coordinates: Array<[number, number]> };
  }>;
}
let baseCache: { lines: LinesGeo; stations: StationRecord[]; byId: Map<string, StationRecord> } | null = null;
function loadBase() {
  if (!baseCache) {
    const stations: StationRecord[] = JSON.parse(fs.readFileSync(path.resolve('src/data/stations.json'), 'utf8'));
    baseCache = {
      lines: JSON.parse(fs.readFileSync(path.resolve('src/data/lines.geojson'), 'utf8')),
      stations,
      byId: new Map(stations.map((s) => [s.id, s])),
    };
  }
  return baseCache;
}
export const getStations = () => loadBase().byId;

/** 旅の年（period.start の先頭4桁）。日付が無ければ null */
export const tripYear = (t: ResolvedTrip): number | null => {
  const y = Number((t.period?.start || '').slice(0, 4));
  return y > 0 ? y : null;
};

// ---------- 地図の背景（全国を区画に分けて配信する） ----------
// 地図は画面に入った区画（TILE 度四方）だけを読み込む（public/js/trip-map.js）。
// 引いた表示（ズーム9未満）では、強く簡略化した全国の概略図（overview）を使う。
// 旅の年に合わせた絞り込み（年代表示）は、読み込んだ後にブラウザで行う（廃止年 y を渡す）。
export const TILE = 0.5;
const OVERVIEW_DEG = 0.004; // 概略図の簡略化（約400m）
const tileKey = (lng: number, lat: number) => Math.floor(lng / TILE) + "_" + Math.floor(lat / TILE);

let tileIndex: Map<string, { lines: number[]; stations: number[] }> | null = null;
function getTileIndex() {
  if (tileIndex) return tileIndex;
  const { lines, stations } = loadBase();
  const idx = new Map<string, { lines: number[]; stations: number[] }>();
  const at = (k: string) => { let v = idx.get(k); if (!v) idx.set(k, (v = { lines: [], stations: [] })); return v; };
  lines.features.forEach((f, i) => { // 線の外接矩形にかかる区画すべてに入れる（区画をまたぐ長い線でも途切れない）
    let w = 180, e = -180, s = 90, n = -90;
    for (const [x, y] of f.geometry.coordinates) { w = Math.min(w, x); e = Math.max(e, x); s = Math.min(s, y); n = Math.max(n, y); }
    for (let x = Math.floor(w / TILE); x <= Math.floor(e / TILE); x++)
      for (let y = Math.floor(s / TILE); y <= Math.floor(n / TILE); y++) at(x + "_" + y).lines.push(i);
  });
  stations.forEach((st, i) => at(tileKey(st.lng, st.lat)).stations.push(i));
  return (tileIndex = idx);
}
export const baseTileKeys = () => [...getTileIndex().keys()].sort();

// 線: { i: 通し番号（区画をまたぐ線の重複を除くため）, n: 路線名, c: 会社名, o: 事業者種別（1 は新幹線）, s: 廃止の表示, y: 廃止年, p: [[緯度,経度],…] }
const lineRow = (i: number, coords: Array<[number, number]>) => {
  const pr = loadBase().lines.features[i].properties;
  return { i, n: pr.line, c: pr.company, o: pr.operatorType, s: pr.status, y: pr.abolishedYear, p: coords.map(([lng, lat]) => [lat, lng]) };
};

/** 1区画分: 線と駅（駅: [緯度, 経度, 駅名, 廃止?, stationId, 路線名, 駅ページあり?, 廃止年]） */
export function baseTile(key: string, pages: Set<string>) {
  const { lines, stations } = loadBase();
  const t = getTileIndex().get(key)!;
  return {
    lines: t.lines.map((i) => lineRow(i, lines.features[i].geometry.coordinates)),
    stations: t.stations.map((j) => {
      const st = stations[j];
      return [st.lat, st.lng, st.name, st.abolished ? 1 : 0, st.id, st.lines.map((l) => l.line).join("・"), pages.has(st.id) ? 1 : 0, st.abolishedYear];
    }),
  };
}

/** 全国の概略図（引いた表示用）と、区画の一覧。
 *  同じ路線（路線名・会社・廃止状態）の短い区間を端点でつなげて長い線にしてから簡略化する（データを小さくするため）。
 *  線: { n, c, s, y, p: [[[緯度,経度],…], …] }（複数の線） */
export function baseOverview() {
  const { lines } = loadBase();
  const groups = new Map<string, Array<Array<[number, number]>>>();
  const props = new Map<string, LinesGeo['features'][number]['properties']>();
  for (const f of lines.features) {
    const pr = f.properties;
    const k = [pr.line, pr.company, pr.operatorType, pr.status, pr.abolishedYear].join('|');
    if (!groups.has(k)) { groups.set(k, []); props.set(k, pr); }
    groups.get(k)!.push(f.geometry.coordinates);
  }
  const r3 = (v: number) => Math.round(v * 1e3) / 1e3;
  const out = [];
  for (const [k, parts] of groups) {
    const pr = props.get(k)!;
    const p = chainParts(parts)
      .map((c) => simplifyDeg(c, OVERVIEW_DEG).map(([x, y]) => [r3(y), r3(x)] as [number, number]))
      .filter((c) => c.length >= 2 && !(c.length === 2 && c[0][0] === c[1][0] && c[0][1] === c[1][1]));
    if (p.length) out.push({ n: pr.line, c: pr.company, o: pr.operatorType, s: pr.status, y: pr.abolishedYear, p });
  }
  return { tile: TILE, tiles: baseTileKeys(), lines: out };
}

/** 端点を共有する線をつなげる（貪欲法） */
function chainParts(parts: Array<Array<[number, number]>>): Array<Array<[number, number]>> {
  const ek = (q: [number, number]) => q[0].toFixed(4) + ',' + q[1].toFixed(4);
  const at = new Map<string, number[]>();
  parts.forEach((c, i) => {
    for (const q of [c[0], c[c.length - 1]]) { const k = ek(q); if (!at.has(k)) at.set(k, []); at.get(k)!.push(i); }
  });
  const used = new Uint8Array(parts.length);
  const take = (k: string) => {
    const i = (at.get(k) || []).find((j) => !used[j]);
    if (i === undefined) return null;
    used[i] = 1;
    return parts[i];
  };
  const out: Array<Array<[number, number]>> = [];
  for (let i = 0; i < parts.length; i++) {
    if (used[i]) continue;
    used[i] = 1;
    let chain = parts[i].slice();
    for (let nx = take(ek(chain[chain.length - 1])); nx; nx = take(ek(chain[chain.length - 1]))) { // 後ろへ伸ばす
      chain = chain.concat(ek(nx[0]) === ek(chain[chain.length - 1]) ? nx.slice(1) : nx.slice().reverse().slice(1));
    }
    for (let nx = take(ek(chain[0])); nx; nx = take(ek(chain[0]))) { // 前へ伸ばす
      chain = (ek(nx[nx.length - 1]) === ek(chain[0]) ? nx.slice(0, -1) : nx.slice().reverse().slice(0, -1)).concat(chain);
    }
    out.push(chain);
  }
  return out;
}

function simplifyDeg(pts: Array<[number, number]>, tol: number): Array<[number, number]> {
  if (pts.length <= 2) return pts;
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack: Array<[number, number]> = [[0, pts.length - 1]];
  while (stack.length) {
    const [s, e] = stack.pop()!;
    const [ax, ay] = pts[s], [bx, by] = pts[e];
    const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
    let best = -1, bd = tol;
    for (let i = s + 1; i < e; i++) {
      const [px, py] = pts[i];
      const t = len2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2)) : 0;
      const d = Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
      if (d > bd) { bd = d; best = i; }
    }
    if (best >= 0) { keep[best] = 1; stack.push([s, best], [best, e]); }
  }
  return pts.filter((_, i) => keep[i]);
}

/** 駅ページの小さな地図: この駅を通った旅の線（駅の周り約2kmだけ）。背景は区画から読み込む */
export async function stationMap(stationId: string) {
  const st = getStations().get(stationId)!;
  const dLat = 0.02, dLng = 0.025;
  const box = { s: st.lat - dLat, n: st.lat + dLat, w: st.lng - dLng, e: st.lng + dLng };
  const inBox = (lat: number, lng: number) => lat >= box.s && lat <= box.n && lng >= box.w && lng <= box.e;
  const clip = (pts: LatLng[]) => { // 範囲内の部分だけ（範囲の外へ1点はみ出して切る）
    const out: LatLng[][] = [];
    let run: LatLng[] = [];
    pts.forEach((p, i) => {
      const keep = inBox(p[0], p[1]) || (i > 0 && inBox(...pts[i - 1])) || (i + 1 < pts.length && inBox(...pts[i + 1]));
      if (keep) run.push(p); else if (run.length) { if (run.length > 1) out.push(run); run = []; }
    });
    if (run.length > 1) out.push(run);
    return out;
  };
  const routes: ResolvedRoute[] = [];
  for (const t of await getResolvedTrips()) {
    const legs = t.routes.flatMap((r) => r.legs)
      .filter((l) => l.stations.includes(stationId))
      .map((l) => ({ ...l, parts: l.parts.flatMap(clip), labels: [], commentAt: null }))
      .filter((l) => l.parts.length);
    if (legs.length) routes.push({ name: t.entry.title, color: legs[0].color, total: 0, legs });
  }
  return {
    center: [st.lat, st.lng] as LatLng,
    routes,
    warnings: [] as string[],
  };
}

/** 駅ページを作る駅（誰かが通った駅） */
export async function stationPageIds(): Promise<Set<string>> {
  return new Set(Object.keys(await getStationPasses()));
}

/** 旅ごとに1本の経路にまとめる（旅人・トップの重ね地図用。色は旅ごと） */
export function tripsAsRoutes(trips: ResolvedTrip[]): ResolvedRoute[] {
  return trips.filter((t) => t.routes.length).map((t, i) => {
    const color = PALETTE[i % PALETTE.length];
    const legs = t.routes.flatMap((r) => r.legs).map((l) => ({ ...l, color, labels: [], commentAt: null }));
    return { name: t.entry.title, color, total: legs.reduce((s, l) => s + l.length, 0), legs };
  });
}
