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
  user1: string;
  user2: string;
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
}

const PALETTE = ['#ff4d4d', '#4da6ff', '#ffd24d', '#b366ff', '#4dff88', '#ff80bf', '#ff9933', '#33dddd'];
const ALONG_M = 150; // 経路からこの距離以内の駅を「通った駅」とする
const r5 = (v: number) => Math.round(v * 1e5) / 1e5;
const roundPts = (pts: LatLng[]) => pts.map(([a, b]) => [r5(a), r5(b)] as LatLng);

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
  for (const { leg, route } of legs) {
    const base = { trip: entry.id, traveler: entry.traveler, route, date: normDate(leg.date), line: leg.line };
    const seq = leg.stations;
    if (leg.parts.length !== 1 || (!leg.from && !leg.to)) { // 路線全体: すべて通過
      for (const id of seq) out.push({ ...base, stationId: id, role: 'pass' });
      prevEnd = null;
      continue;
    }
    seq.forEach((id, j) => {
      const last = j === seq.length - 1;
      if (j === 0 && prevEnd && prevEnd.id === id) { // 前の区間の終点と同じ駅 → 乗換（泊の指定があれば泊）
        out[prevEnd.idx].role = isStay(id) ? 'stay' : 'transfer';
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
        rowNo: rec.rowNo, line: rec.line, company: rec.company, from: rec.from, to: rec.to, date: rec.date,
        user1: rec.user1, user2: rec.user2, comment: rec.comment, color: c,
        parts: parts.map(roundPts), length, labels, commentAt,
        stations: stationsAlong(ctx, rec, parts),
      });
    }
    if (legs.length) routes.push({ name, color: color || auto, total, legs });
  }
  const passes = computePasses(ctx, entry, routes);
  const dates = routes.flatMap((r) => r.legs.map((l) => normDate(l.date))).filter(Boolean).sort();
  const period = entry.period ?? (dates.length ? { start: dates[0], end: dates[dates.length - 1] !== dates[0] ? dates[dates.length - 1] : undefined } : null);
  return { entry, routes, warnings, period, passes };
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
    properties: { line: string; company: string; status: string; abolishedYear: number | null };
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

// ---------- 地図の背景（範囲内の路線と駅を切り出す） ----------
export interface BaseOptions {
  /** 旅の年。指定すると、その年より前に廃止された線・駅は出さず、その年より後に廃止されたものは現役として描く */
  year?: number | null;
  /** 駅ページがある stationId（地図の駅から駅ページへリンクする） */
  pages?: Set<string>;
}
function cutBase(inside: (lng: number, lat: number) => boolean, opt: BaseOptions) {
  const { lines: geo, stations } = loadBase();
  const year = opt.year ?? null;
  const gone = (y: number | null) => year !== null && y !== null && y < year;
  const lines = geo.features
    .filter((f) => !gone(f.properties.abolishedYear) && f.geometry.coordinates.some(([lng, lat]) => inside(lng, lat)))
    .map((f) => {
      const y = f.properties.abolishedYear;
      const aliveThen = year !== null && y !== null && y >= year;
      // s: 廃止線として点線で描くときの表示（空なら実線）、x: 補足（その年には現役だった線の廃止年など）
      return {
        n: f.properties.line, c: f.properties.company,
        s: aliveThen ? '' : f.properties.status, x: aliveThen ? f.properties.status : '',
        p: f.geometry.coordinates.map(([lng, lat]) => [lat, lng]),
      };
    });
  const rows = stations
    .filter((st) => !gone(st.abolishedYear) && inside(st.lng, st.lat))
    .map((st) => {
      const aliveThen = year !== null && st.abolishedYear !== null && st.abolishedYear >= year;
      return [st.lat, st.lng, st.name, st.abolished && !aliveThen ? 1 : 0, st.id,
        st.lines.map((l) => l.line).join('・'), opt.pages?.has(st.id) ? 1 : 0];
    });
  return { lines, stations: rows };
}

/** 経路の周り（約10km）の背景 */
export function routesBase(routes: ResolvedRoute[], opt: BaseOptions = {}) {
  // 経路が通るマス目（約10km四方）と、その周り1マスに入る路線・駅だけを含める
  const C = 0.1;
  const cells = new Set<string>();
  for (const r of routes) for (const l of r.legs) for (const p of l.parts) {
    for (let i = 0; i < p.length; i++) {
      // 頂点の間が長い区間でも途切れないよう、マス目より細かく補間する
      const [aLat, aLng] = p[i], [bLat, bLng] = p[Math.min(i + 1, p.length - 1)];
      const steps = Math.ceil(Math.max(Math.abs(bLat - aLat), Math.abs(bLng - aLng)) / (C / 2)) || 1;
      for (let k = 0; k <= steps; k++) {
        const cx = Math.floor((aLng + ((bLng - aLng) * k) / steps) / C), cy = Math.floor((aLat + ((bLat - aLat) * k) / steps) / C);
        for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) cells.add(cx + dx + ',' + (cy + dy));
      }
    }
  }
  if (!cells.size) return { lines: [], stations: [] };
  return cutBase((lng, lat) => cells.has(Math.floor(lng / C) + ',' + Math.floor(lat / C)), opt);
}

/** 駅ページの小さな地図: 駅の周り（約2km）の背景と、この駅を通った旅の線（周辺だけ） */
export async function stationMap(stationId: string, pages: Set<string>) {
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
    base: cutBase((lng, lat) => inBox(lat, lng), { pages }),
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
