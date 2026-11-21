// Step 1: 駅・路線データの前処理と駅の名寄せ
//
// 入力 : public/data/*.js（元プロトタイプと同じファイル。ブラウザと同じ順に読み込んで統合する）
//        data/station-overrides.json（名寄せの例外）
//        data/abolition-overrides.json（2020年以降の廃止の補正）
// 出力 : src/data/stations.json   駅グループ（stationId、名前、座標、所属路線、廃止年、隣の駅）
//        src/data/lines.geojson   路線（簡略化、廃止年つき）
//        data/reports/station-groups.csv   名寄せ結果の一覧
//        data/reports/station-review.csv   要確認（同名で近いのに別グループ、範囲が広いグループ）
//
// 実行 : npm run build:data   （Node 24 の TypeScript 実行機能を使う）

import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const ROOT = path.resolve(import.meta.dirname, '..');
const p = (...s: string[]) => path.join(ROOT, ...s);

const MERGE_DISTANCE_M = 500; // 同名駅をまとめる距離
const SNAP_MAX_M = 1000; // 駅を線路に吸着させる最大距離
const ZONE_M = 150; // 隣の駅を探すとき、駅とみなす範囲
const SIMPLIFY_DEG = 0.00005; // 路線の簡略化（約5m）
const TOKYO: Pt = [139.7671, 35.6812]; // 隣の駅の「前」（東京に近い側）を決める基準点

// ---------- 型 ----------
type Pt = [number, number]; // [経度, 緯度]
interface RawProps {
  N02_001?: string; // 鉄道区分
  N02_002?: string; // 事業者種別（1:JR新幹線 2:JR在来線 3:公営 4:民営 5:第三セクター）
  N02_003?: string; // 路線名
  N02_004?: string; // 運営会社
  N02_005?: string; // 駅名
  EX_status?: string; // 廃止など（追加データのみ）
}
interface RawFeature {
  type: 'Feature';
  properties: RawProps;
  geometry: { type: 'Point' | 'LineString' | 'MultiLineString'; coordinates: any };
}
interface LineFeature {
  line: string;
  company: string;
  railType: string;
  operatorType: string;
  status: string;
  abolished: boolean;
  abolishedYear: number | null;
  coords: Pt[];
}
interface Member {
  name: string;
  norm: string;
  line: string;
  company: string;
  operatorType: string;
  pt: Pt;
  status: string;
  abolished: boolean;
  abolishedYear: number | null;
  groupIdx: number;
}
interface StationOverrides {
  aliases?: Record<string, string>;
  separate?: Array<{ name: string; line?: string; company?: string }>;
}
interface AbolitionOverride {
  line: string;
  company: string;
  from: string;
  to: string;
  keep?: string[];
  date: string;
  source?: string;
}

// ---------- 汎用 ----------
const R = 6371000;
const RAD = Math.PI / 180;
function hav(a: Pt, b: Pt): number {
  const dLat = (b[1] - a[1]) * RAD;
  const dLng = (b[0] - a[0]) * RAD;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * RAD) * Math.cos(b[1] * RAD) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
function bearing(a: Pt, b: Pt): number {
  const y = Math.sin((b[0] - a[0]) * RAD) * Math.cos(b[1] * RAD);
  const x = Math.cos(a[1] * RAD) * Math.sin(b[1] * RAD) - Math.sin(a[1] * RAD) * Math.cos(b[1] * RAD) * Math.cos((b[0] - a[0]) * RAD);
  return (Math.atan2(y, x) / RAD + 360) % 360;
}
const angleDiff = (a: number, b: number) => { const d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; };
const ptKey = (q: Pt) => q[0].toFixed(5) + ',' + q[1].toFixed(5);
const lineKey = (line: string, company: string) => line + '|' + company;
// routes.js の normStation と同じ
const normStation = (s: string) =>
  String(s || '').trim().replace(/駅$/, '').replace(/ヶ/g, 'ケ').replace(/ヵ/g, 'カ').replace(/\s+/g, '');

function parseStatus(raw: string | undefined): { status: string; abolished: boolean; abolishedYear: number | null } {
  let status = (raw || '').trim();
  if (/^999年/.test(status)) status = '廃止(年不明)';
  if (!status) return { status: '', abolished: false, abolishedYear: null };
  const m = status.match(/(\d{4})年/);
  return { status, abolished: true, abolishedYear: m ? Number(m[1]) : null };
}

const B32 = '0123456789bcdefghjkmnpqrstuvwxyz';
function geohash(lat: number, lng: number, precision = 6): string {
  let latR = [-90, 90], lngR = [-180, 180], bit = 0, ch = 0, even = true, out = '';
  while (out.length < precision) {
    const r = even ? lngR : latR;
    const v = even ? lng : lat;
    const mid = (r[0] + r[1]) / 2;
    if (v >= mid) { ch = (ch << 1) | 1; r[0] = mid; } else { ch = ch << 1; r[1] = mid; }
    even = !even;
    if (++bit === 5) { out += B32[ch]; bit = 0; ch = 0; }
  }
  return out;
}

class Heap {
  a: Array<[number, string]> = [];
  get size() { return this.a.length; }
  push(x: [number, string]) {
    const a = this.a; a.push(x);
    let i = a.length - 1;
    while (i > 0) { const q = (i - 1) >> 1; if (a[q][0] <= a[i][0]) break; [a[q], a[i]] = [a[i], a[q]]; i = q; }
  }
  pop(): [number, string] {
    const a = this.a, top = a[0], last = a.pop()!;
    if (a.length) {
      a[0] = last; let i = 0;
      for (;;) {
        const l = 2 * i + 1, r = l + 1; let m = i;
        if (l < a.length && a[l][0] < a[m][0]) m = l;
        if (r < a.length && a[r][0] < a[m][0]) m = r;
        if (m === i) break;
        [a[m], a[i]] = [a[i], a[m]]; i = m;
      }
    }
    return top;
  }
}

function simplify(pts: Pt[], tol: number): Pt[] {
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
      let t = len2 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
      t = Math.max(0, Math.min(1, t));
      const d = Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
      if (d > bd) { bd = d; best = i; }
    }
    if (best >= 0) { keep[best] = 1; stack.push([s, best], [best, e]); }
  }
  return pts.filter((_, i) => keep[i]);
}

// ---------- 1. 読み込み（ブラウザと同じ順で実行して統合） ----------
function loadRaw(): { rails: RawFeature[]; stations: RawFeature[] } {
  const files = [
    'N02-20_RailroadSection.js',
    'N02-20_Station.js',
    'abandoned_railway.js',
    'abandoned_station.js',
    'extra-data.js', // railwayData / stationData に abandoned_* と EXTRA_* を統合する
  ];
  const ctx = vm.createContext({});
  for (const f of files) vm.runInContext(fs.readFileSync(p('public/data', f), 'utf8'), ctx, { filename: f });
  const { railwayData, stationData } = vm.runInContext('({ railwayData, stationData })', ctx);
  return { rails: railwayData.features, stations: stationData.features };
}

function toLineFeatures(rails: RawFeature[]): LineFeature[] {
  const out: LineFeature[] = [];
  for (const f of rails) {
    const pr = f.properties || {};
    if (!pr.N02_003) continue;
    const st = parseStatus(pr.EX_status);
    const parts: Pt[][] = f.geometry.type === 'MultiLineString' ? f.geometry.coordinates : [f.geometry.coordinates];
    for (const coords of parts) {
      if (coords.length < 2) continue;
      out.push({
        line: pr.N02_003, company: pr.N02_004 || '', railType: pr.N02_001 || '', operatorType: pr.N02_002 || '',
        ...st, coords: coords.map((c) => [c[0], c[1]] as Pt),
      });
    }
  }
  return out;
}

// 駅の座標: 線なら（最初の線の）中点、点ならそのまま（basemap.js と同じ）
function stationPoint(g: RawFeature['geometry']): Pt | null {
  if (g.type === 'MultiLineString' && g.coordinates.length) {
    const l = g.coordinates[0]; const c = l[Math.floor(l.length / 2)]; return [c[0], c[1]];
  }
  if (g.type === 'LineString' && g.coordinates.length) {
    const c = g.coordinates[Math.floor(g.coordinates.length / 2)]; return [c[0], c[1]];
  }
  if (g.type === 'Point') return [g.coordinates[0], g.coordinates[1]];
  return null;
}

function toMembers(stations: RawFeature[], ov: StationOverrides): Member[] {
  const out: Member[] = [];
  for (const f of stations) {
    const pr = f.properties || {};
    const pt = f.geometry && stationPoint(f.geometry);
    if (!pt || !pr.N02_005) continue;
    const name = pr.N02_005.trim();
    let norm = normStation(name);
    const alias = ov.aliases?.[name] ?? ov.aliases?.[norm];
    if (alias) norm = normStation(alias);
    out.push({
      name, norm, line: pr.N02_003 || '', company: pr.N02_004 || '', operatorType: pr.N02_002 || '',
      pt, ...parseStatus(pr.EX_status), groupIdx: -1,
    });
  }
  return out;
}

// ---------- 路線グラフ（routes.js の getGraph と同じ作り） ----------
interface GNode { k: string; p: Pt; adj: Map<string, number> }
interface Graph { nodes: Map<string, GNode>; arr: GNode[] }

function buildGraph(feats: LineFeature[]): Graph {
  const nodes = new Map<string, GNode>();
  const add = (q: Pt) => {
    const k = ptKey(q);
    let n = nodes.get(k);
    if (!n) { n = { k, p: q, adj: new Map() }; nodes.set(k, n); }
    return n;
  };
  const link = (a: GNode, b: GNode) => {
    if (a === b) return;
    const d = hav(a.p, b.p); a.adj.set(b.k, d); b.adj.set(a.k, d);
  };
  for (const f of feats) for (let i = 0; i < f.coords.length; i++) {
    const n = add(f.coords[i]);
    if (i > 0) link(add(f.coords[i - 1]), n);
  }
  // 分断対策: 次数1の端点同士が約50m以内なら接続
  const ends = [...nodes.values()].filter((n) => n.adj.size === 1);
  for (let i = 0; i < ends.length; i++) for (let j = i + 1; j < ends.length; j++) {
    if (hav(ends[i].p, ends[j].p) <= 50) link(ends[i], ends[j]);
  }
  return { nodes, arr: [...nodes.values()] };
}

function nearestNode(g: Graph, q: Pt): GNode | null {
  let best: GNode | null = null, bd = Infinity;
  for (const n of g.arr) { const d = hav(n.p, q); if (d < bd) { bd = d; best = n; } }
  return bd <= SNAP_MAX_M ? best : null;
}

// 駅を最寄りの線分上に投影し、そこに節点を挿入する（頂点がまばらな廃線データでも駅の順序を保つため）
function snapOnEdge(g: Graph, q: Pt): GNode | null {
  const kx = Math.cos(q[1] * RAD) * R * RAD, ky = R * RAD; // 度 → m（局所近似）
  let best: { a: GNode; b: GNode; t: number; d: number } | null = null;
  for (const a of g.arr) for (const bk of a.adj.keys()) {
    if (a.k > bk) continue;
    const b = g.nodes.get(bk)!;
    const ax = (a.p[0] - q[0]) * kx, ay = (a.p[1] - q[1]) * ky;
    const bx = (b.p[0] - q[0]) * kx, by = (b.p[1] - q[1]) * ky;
    const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
    const t = len2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2)) : 0;
    const d = Math.hypot(ax + t * dx, ay + t * dy);
    if (!best || d < best.d) best = { a, b, t, d };
  }
  if (!best) return nearestNode(g, q);
  if (best.d > SNAP_MAX_M) return null;
  const { a, b, t } = best;
  if (t < 1e-6) return a;
  if (t > 1 - 1e-6) return b;
  const np: Pt = [a.p[0] + t * (b.p[0] - a.p[0]), a.p[1] + t * (b.p[1] - a.p[1])];
  const k = ptKey(np);
  const exist = g.nodes.get(k);
  if (exist) return exist;
  const n: GNode = { k, p: np, adj: new Map() };
  g.nodes.set(k, n); g.arr.push(n);
  a.adj.delete(b.k); b.adj.delete(a.k);
  for (const m of [a, b]) { const d = hav(m.p, np); m.adj.set(k, d); n.adj.set(m.k, d); }
  return n;
}

function dijkstra(g: Graph, src: string[], stopAt?: (k: string) => boolean) {
  const dist = new Map<string, number>(), prev = new Map<string, string>(), h = new Heap();
  for (const s of src) { dist.set(s, 0); h.push([0, s]); }
  while (h.size) {
    const [d, k] = h.pop();
    if (d > dist.get(k)!) continue;
    if (stopAt && d > 0 && stopAt(k)) continue; // ここで止まる（先へは広げない）
    for (const [nk, w] of g.nodes.get(k)!.adj) {
      const nd = d + w;
      if (nd < (dist.get(nk) ?? Infinity)) { dist.set(nk, nd); prev.set(nk, k); h.push([nd, nk]); }
    }
  }
  return { dist, prev };
}

function groupBy<T>(arr: T[], key: (x: T) => string): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const x of arr) { const k = key(x); let l = m.get(k); if (!l) m.set(k, (l = [])); l.push(x); }
  return m;
}

// ---------- 4. 2020年以降の廃止を補正 ----------
function applyAbolitions(lines: LineFeature[], members: Member[], list: AbolitionOverride[]): LineFeature[] {
  for (const ab of list) {
    const year = Number(ab.date.slice(0, 4));
    const status = `${year}年廃止`;
    const lk = lineKey(ab.line, ab.company);
    const feats = lines.filter((f) => lineKey(f.line, f.company) === lk);
    const sts = members.filter((m) => lineKey(m.line, m.company) === lk);
    if (!feats.length) throw new Error(`abolition-overrides: 路線「${lk}」がありません`);
    const g = buildGraph(feats);
    const snap = (name: string) => {
      const m = sts.find((s) => s.norm === normStation(name));
      const n = m && nearestNode(g, m.pt);
      if (!n) throw new Error(`abolition-overrides: 駅「${name}」が「${lk}」にありません`);
      return n;
    };
    const a = snap(ab.from), b = snap(ab.to);
    const { prev } = dijkstra(g, [a.k]);
    const pathNodes = new Set<string>(), pathEdges = new Set<string>();
    for (let k: string | undefined = b.k; k; k = prev.get(k)) {
      pathNodes.add(k);
      const pk = prev.get(k);
      if (pk) pathEdges.add(k < pk ? k + '|' + pk : pk + '|' + k);
      if (k === a.k) break;
    }
    if (!pathNodes.has(a.k)) throw new Error(`abolition-overrides: ${ab.from}〜${ab.to} がつながっていません`);

    // 区間の線を、廃止区間とそれ以外に切り分ける
    const next: LineFeature[] = [];
    for (const f of lines) {
      if (lineKey(f.line, f.company) !== lk) { next.push(f); continue; }
      let run: Pt[] = [f.coords[0]], runOn: boolean | null = null;
      const flush = () => {
        if (run.length > 1) {
          const keepOld = f.abolished && f.abolishedYear !== null && f.abolishedYear <= year;
          next.push(runOn && !keepOld ? { ...f, status, abolished: true, abolishedYear: year, coords: run } : { ...f, coords: run });
        }
      };
      for (let i = 1; i < f.coords.length; i++) {
        const x = ptKey(f.coords[i - 1]), y = ptKey(f.coords[i]);
        const on = pathEdges.has(x < y ? x + '|' + y : y + '|' + x);
        if (runOn !== null && on !== runOn) { flush(); run = [f.coords[i - 1]]; }
        runOn = on; run.push(f.coords[i]);
      }
      flush();
    }
    lines = next;

    const keep = new Set((ab.keep || []).map(normStation));
    for (const m of sts) {
      if (keep.has(m.norm)) continue;
      const n = nearestNode(g, m.pt);
      if (!n || !pathNodes.has(n.k)) continue;
      if (m.abolished && m.abolishedYear !== null && m.abolishedYear <= year) continue;
      Object.assign(m, { status, abolished: true, abolishedYear: year });
    }
    console.log(`  補正: ${ab.line} ${ab.from}〜${ab.to} を ${ab.date} 廃止に`);
  }
  return lines;
}

// ---------- 2. 駅の名寄せ ----------
function groupStations(members: Member[], ov: StationOverrides): Member[][] {
  const isSeparate = (m: Member) =>
    (ov.separate || []).some((s) => normStation(s.name) === m.norm && (!s.line || s.line === m.line) && (!s.company || s.company === m.company));
  const parent = members.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const idx = new Map(members.map((m, i) => [m, i]));
  for (const list of groupBy(members, (m) => m.norm).values()) {
    const cand = list.filter((m) => !isSeparate(m));
    for (let i = 0; i < cand.length; i++) for (let j = i + 1; j < cand.length; j++) {
      if (hav(cand[i].pt, cand[j].pt) <= MERGE_DISTANCE_M) parent[find(idx.get(cand[i])!)] = find(idx.get(cand[j])!);
    }
  }
  return [...groupBy(members, (m) => String(find(idx.get(m)!))).values()];
}

interface StationLine {
  line: string;
  company: string;
  abolished: boolean;
  abolishedYear: number | null;
  prev: string[]; // 隣の駅のうち東京に近い側（上り方向の近似）。近い順
  next: string[]; // 反対側
}
interface Station {
  id: string;
  name: string;
  kana: string | null;
  lat: number;
  lng: number;
  abolished: boolean;
  abolishedYear: number | null;
  lines: StationLine[];
}

function representative(group: Member[]): string {
  const pool = group.some((m) => !m.abolished) ? group.filter((m) => !m.abolished) : group;
  const jr = pool.filter((m) => m.operatorType === '1' || m.operatorType === '2');
  const counts = groupBy(jr.length ? jr : pool, (m) => m.name);
  return [...counts.entries()].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))[0][0];
}

function makeStations(groups: Member[][]): Station[] {
  const stations = groups.map((g) => {
    const pool = g.some((m) => !m.abolished) ? g.filter((m) => !m.abolished) : g;
    const lng = pool.reduce((s, m) => s + m.pt[0], 0) / pool.length;
    const lat = pool.reduce((s, m) => s + m.pt[1], 0) / pool.length;
    const allAbolished = g.every((m) => m.abolished);
    const years = g.map((m) => m.abolishedYear);
    return {
      st: {
        id: '', name: representative(g), kana: null,
        lat: +lat.toFixed(6), lng: +lng.toFixed(6),
        abolished: allAbolished,
        abolishedYear: allAbolished && years.every((y) => y !== null) ? Math.max(...(years as number[])) : null,
        lines: [] as StationLine[],
      } as Station,
      g,
    };
  });
  // stationId = 駅名-geohash6（重複したら -2, -3 …）
  stations.sort((a, b) => a.st.name.localeCompare(b.st.name) || a.st.lng - b.st.lng || a.st.lat - b.st.lat);
  const used = new Map<string, number>();
  stations.forEach(({ st, g }, i) => {
    const base = `${st.name}-${geohash(st.lat, st.lng)}`;
    const n = (used.get(base) || 0) + 1;
    used.set(base, n);
    st.id = n === 1 ? base : `${base}-${n}`;
    for (const m of g) m.groupIdx = i;
  });
  return stations.map((s) => s.st);
}

// ---------- 3. 駅の並び（隣の駅） ----------
function computeNeighbors(lines: LineFeature[], members: Member[], stations: Station[]) {
  const featsByLine = groupBy(lines, (f) => lineKey(f.line, f.company));
  const lineEntry = new Map<string, StationLine>(); // groupIdx|lineKey → 出力
  for (const m of members) {
    const k = m.groupIdx + '|' + lineKey(m.line, m.company);
    let e = lineEntry.get(k);
    if (!e) {
      e = { line: m.line, company: m.company, abolished: m.abolished, abolishedYear: m.abolishedYear, prev: [], next: [] };
      lineEntry.set(k, e);
      stations[m.groupIdx].lines.push(e);
    } else if (!m.abolished) {
      e.abolished = false; e.abolishedYear = null;
    }
  }
  let noTrack = 0;
  for (const [lk, sts] of groupBy(members, (m) => lineKey(m.line, m.company))) {
    const feats = featsByLine.get(lk);
    if (!feats) { noTrack += sts.length; continue; }
    const g = buildGraph(feats);
    const snapped = new Map<Member, GNode>();
    for (const m of sts) {
      const n = snapOnEdge(g, m.pt);
      if (n) snapped.set(m, n); else noTrack++;
    }
    // 駅の範囲: 駅から ZONE_M 以内の節点は、いちばん近い駅に属する。
    // 並行する線（貨物線など）で隣の駅を飛ばさないよう、探索はこの範囲で止める。
    const zone = new Map<string, Member>();
    const zd = new Map<string, number>();
    for (const n of g.arr) for (const [m] of snapped) {
      const d = hav(n.p, m.pt);
      if (d <= ZONE_M && d < (zd.get(n.k) ?? Infinity)) { zone.set(n.k, m); zd.set(n.k, d); }
    }
    for (const [m, n] of snapped) { zone.set(n.k, m); zd.set(n.k, -1); }
    const stIdx = new Map(sts.map((m, i) => [m, i]));
    const zoneNodes = groupBy([...zone.keys()], (k) => String(stIdx.get(zone.get(k)!)));
    // 隣の駅を探す。各隣について「線路に沿って駅を出ていく方向」（方位角）と線路上の距離を記録する
    const found = new Map<number, Map<number, { bearing: number; d: number }>>();
    for (const [m, node] of snapped) {
      const own = zoneNodes.get(String(stIdx.get(m))) || [node.k];
      // 同じ駅グループの範囲（京王線の新宿と新線新宿など）は通り抜ける
      const { dist, prev } = dijkstra(g, own, (k) => zone.has(k) && zone.get(k)!.groupIdx !== m.groupIdx);
      let nb = found.get(m.groupIdx); if (!nb) found.set(m.groupIdx, (nb = new Map()));
      for (const [k, d] of dist) {
        const other = zone.get(k);
        if (!other || other.groupIdx === m.groupIdx) continue;
        if (nb.has(other.groupIdx) && nb.get(other.groupIdx)!.d <= d) continue;
        // 方向は、経路上で駅から直線で300m以上離れた最初の点で測る（頂点がまばらな直線区間でも安定させるため）
        const path: string[] = [];
        for (let x: string | undefined = k; x !== undefined; x = prev.get(x)) path.push(x);
        let at = g.nodes.get(k)!.p;
        for (let i = path.length - 1; i >= 0; i--) {
          const q = g.nodes.get(path[i])!.p;
          if (hav(m.pt, q) >= 300) { at = q; break; }
        }
        nb.set(other.groupIdx, { bearing: bearing(m.pt, at), d });
      }
    }
    // (a) 線路を出ていく方向で、隣の駅を左右（A側・B側）に振り分ける
    const sides = new Map<number, [Set<number>, Set<number>]>();
    for (const [gi, nb] of found) {
      const ids = [...nb.keys()];
      let sideA = ids, sideB: number[] = [];
      if (ids.length >= 2) {
        let best: [number, number] = [ids[0], ids[1]], bs = -1;
        for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) {
          const s = angleDiff(nb.get(ids[i])!.bearing, nb.get(ids[j])!.bearing);
          if (s > bs) { bs = s; best = [ids[i], ids[j]]; }
        }
        if (bs >= 90) {
          const [a, b] = best.map((o) => nb.get(o)!.bearing);
          sideA = ids.filter((o) => angleDiff(nb.get(o)!.bearing, a) <= angleDiff(nb.get(o)!.bearing, b));
          sideB = ids.filter((o) => !sideA.includes(o));
        }
      }
      sides.set(gi, [new Set(sideA), new Set(sideB)]);
    }
    // (b) 向きを隣から隣へ伝えて揃える（AのnextがBなら、BのprevがA）。aIsPrev: A側を「前」にするか
    const aIsPrev = new Map<number, boolean>();
    const dTokyo = (gi: number) => hav([stations[gi].lng, stations[gi].lat], TOKYO);
    for (const seed of sides.keys()) {
      if (aIsPrev.has(seed)) continue;
      const comp: number[] = [seed];
      aIsPrev.set(seed, true);
      for (let qi = 0; qi < comp.length; qi++) {
        const gi = comp[qi];
        const [A, B] = sides.get(gi)!;
        for (const o of [...A, ...B]) {
          if (aIsPrev.has(o) || !sides.has(o)) continue;
          const [oA, oB] = sides.get(o)!;
          if (!oA.has(gi) && !oB.has(gi)) continue; // 片方向のみの関係では伝えない
          const oIsPrevOfGi = A.has(o) === aIsPrev.get(gi)!; // gi から見て o は「前」か
          // o から見た gi は反対にする（o が gi の「前」なら、gi は o の「次」）
          aIsPrev.set(o, oA.has(gi) ? !oIsPrevOfGi : oIsPrevOfGi);
          comp.push(o);
        }
      }
      // (c) 路線（連結成分）全体の向き: 「前」が東京に近い側になる駅が多い方を採る
      let vote = 0;
      for (const gi of comp) {
        const [A, B] = sides.get(gi)!;
        const mean = (s: Set<number>) => [...s].reduce((t, o) => t + dTokyo(o), 0) / s.size;
        const prevSide = aIsPrev.get(gi) ? A : B, nextSide = aIsPrev.get(gi) ? B : A;
        const pd = prevSide.size ? mean(prevSide) : dTokyo(gi), nd = nextSide.size ? mean(nextSide) : dTokyo(gi);
        vote += pd < nd ? 1 : pd > nd ? -1 : 0;
      }
      if (vote < 0) for (const gi of comp) aIsPrev.set(gi, !aIsPrev.get(gi));
    }
    for (const [gi, [A, B]] of sides) {
      const nb = found.get(gi)!;
      const byD = (a: number, b: number) => nb.get(a)!.d - nb.get(b)!.d;
      const [prevSide, nextSide] = aIsPrev.get(gi) ? [A, B] : [B, A];
      const e = lineEntry.get(gi + '|' + lk)!;
      e.prev = [...prevSide].sort(byD).map((o) => stations[o].id);
      e.next = [...nextSide].sort(byD).map((o) => stations[o].id);
    }
  }
  return noTrack;
}

// ---------- 出力 ----------
const csvCell = (v: unknown) => {
  const s = String(v ?? '');
  return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
};
const writeCsv = (file: string, rows: unknown[][]) =>
  fs.writeFileSync(file, '﻿' + rows.map((r) => r.map(csvCell).join(',')).join('\n') + '\n');

function writeReports(groups: Member[][], stations: Station[]) {
  fs.mkdirSync(p('data/reports'), { recursive: true });
  const spread = (g: Member[]) => {
    let mx = 0;
    for (let i = 0; i < g.length; i++) for (let j = i + 1; j < g.length; j++) mx = Math.max(mx, hav(g[i].pt, g[j].pt));
    return Math.round(mx);
  };
  const byIdx = new Map(groups.map((g) => [g[0].groupIdx, g]));
  const rows: unknown[][] = [['stationId', 'name', 'members', 'spread_m', 'abolished', 'abolishedYear', 'lat', 'lng', 'lines']];
  stations.forEach((s, i) => {
    const g = byIdx.get(i)!;
    rows.push([s.id, s.name, g.length, spread(g), s.abolished ? 1 : 0, s.abolishedYear ?? '', s.lat, s.lng,
      g.map((m) => `${m.name}:${m.line}/${m.company}${m.abolished ? `(${m.status})` : ''}`).join(' ; ')]);
  });
  writeCsv(p('data/reports/station-groups.csv'), rows);

  // 要確認: 同じ名前で3km以内なのに別グループ／グループ内の範囲が400m超
  const review: unknown[][] = [['kind', 'stationId', 'otherId', 'distance_m', 'note']];
  const byName = groupBy(stations.map((s, i) => ({ s, i })), (x) => normStation(x.s.name));
  for (const list of byName.values()) for (let a = 0; a < list.length; a++) for (let b = a + 1; b < list.length; b++) {
    const d = hav([list[a].s.lng, list[a].s.lat], [list[b].s.lng, list[b].s.lat]);
    if (d <= 3000) review.push(['near-same-name', list[a].s.id, list[b].s.id, Math.round(d), '同名で近いが別グループ（同じ駅なら aliases、別の駅ならそのまま）']);
  }
  stations.forEach((s, i) => {
    const sp = spread(byIdx.get(i)!);
    if (sp > 400) review.push(['wide-group', s.id, '', sp, 'グループ内の駅が離れている（別の駅なら separate）']);
  });
  writeCsv(p('data/reports/station-review.csv'), review);
  return review.length - 1;
}

function main() {
  const t0 = Date.now();
  const stationOv: StationOverrides = JSON.parse(fs.readFileSync(p('data/station-overrides.json'), 'utf8'));
  const abolitionOv: AbolitionOverride[] = JSON.parse(fs.readFileSync(p('data/abolition-overrides.json'), 'utf8')).overrides;

  console.log('読み込み中…');
  const raw = loadRaw();
  let lines = toLineFeatures(raw.rails);
  const members = toMembers(raw.stations, stationOv);
  console.log(`  路線 ${lines.length} 本、駅 ${members.length} 件`);

  lines = applyAbolitions(lines, members, abolitionOv);

  const groups = groupStations(members, stationOv);
  const stations = makeStations(groups);
  const noTrack = computeNeighbors(lines, members, stations);
  stations.forEach((s) => s.lines.sort((a, b) => Number(a.abolished) - Number(b.abolished) || a.line.localeCompare(b.line)));

  fs.writeFileSync(p('src/data/stations.json'), JSON.stringify(stations));
  // 元の駅（路線ごと）→ stationId の対応。経路計算（src/lib/route-resolver.ts）の駅一覧として使う。
  // 並び順と座標はブラウザ版（basemap.js の stationList）と同じ。[駅名, 路線名, 会社名, 経度, 緯度, stationId]
  fs.writeFileSync(p('src/data/station-members.json'),
    JSON.stringify(members.map((m) => [m.name, m.line, m.company, m.pt[0], m.pt[1], stations[m.groupIdx].id])));
  const geo = {
    type: 'FeatureCollection',
    features: lines.map((f) => ({
      type: 'Feature',
      properties: {
        line: f.line, company: f.company, railType: f.railType, operatorType: f.operatorType,
        status: f.status, abolished: f.abolished, abolishedYear: f.abolishedYear,
      },
      geometry: { type: 'LineString', coordinates: simplify(f.coords, SIMPLIFY_DEG).map((c) => [+c[0].toFixed(5), +c[1].toFixed(5)]) },
    })),
  };
  fs.writeFileSync(p('src/data/lines.geojson'), JSON.stringify(geo));
  const reviewCount = writeReports(groups, stations);

  const kb = (f: string) => Math.round(fs.statSync(p(f)).size / 1024).toLocaleString() + 'KB';
  console.log(`駅グループ ${stations.length} 件（元の駅 ${members.length} 件）、線路に載らない駅 ${noTrack} 件`);
  console.log(`出力: src/data/stations.json ${kb('src/data/stations.json')}, src/data/lines.geojson ${kb('src/data/lines.geojson')}`);
  console.log(`レポート: data/reports/station-groups.csv, data/reports/station-review.csv（要確認 ${reviewCount} 件）`);
  console.log(`完了 ${((Date.now() - t0) / 1000).toFixed(1)}秒`);
}

main();
