// 大廻りルート検索：stations.json と近郊区間の定義（data/omawari/kinko-tokyo.json）から、分岐駅のグラフを作る。
// OMAWARI_PLAN.md 3.5・4.2。ほかのモジュールを import しない（node scripts/omawari-check.ts からも直接読むため）。
//
// 1. 駅のグラフ：定義の区間にある駅を点、隣の駅どうしを辺にする（prev/next の向きは無視）。
//    同じ2駅を結ぶ辺が別の路線からも来たときは1本にまとめる（運転系統の重なりで辺が二重にならないように）。
// 2. 分岐駅のグラフに縮める：つながる辺が2本でない駅、または前後で路線が変わる駅を点として残し、
//    その間の駅の並びを1本の辺にまとめる。

// ---- 入力の形 ----

export interface StationLine {
  line: string;
  company: string;
  abolished: boolean;
  prev: string[];
  next: string[];
}
export interface StationRecord {
  id: string;
  name: string;
  lat: number;
  lng: number;
  abolished?: boolean;
  lines: StationLine[];
}

export interface KinkoSection {
  line: string;          // N02 の路線名
  company?: string;      // 省略時は東日本旅客鉄道（同名の路線が複数社にあるときの区別）
  from?: string;         // 省略時は路線の全区間
  to?: string;
  via?: string[];        // 分かれ道で通る側を決めるための途中駅
  note?: string;
}
export interface KinkoDef {
  asOf: string;
  source: string;
  sourceUrl?: string;
  checkedAt?: string;
  sections: KinkoSection[];
}

/** stations.json の隣の駅の補正（data/omawari/edge-fixes.json） */
export interface EdgeFix { line: string; company?: string; a: string; b: string; note?: string }
export interface EdgeFixes { remove?: EdgeFix[]; add?: EdgeFix[] }

// ---- 出力の形（/geo/omawari-graph.json） ----

export interface GraphStation { id: string; name: string; lat: number; lng: number; lines: string[] }
/** km は小数3桁まで持つ（表示で「約○km」の1桁に丸める）。viaKm は a から各途中駅までの距離（起点・終点で辺を切るため） */
export interface GraphEdge { a: string; b: string; line: string; km: number; via: string[]; viaKm: number[] }
export interface CsvFixes {
  splitAt: { line: string; from: string; to: string; via: string }[];
  blankLine: { line: string; station: string }[];
}

export interface OmawariGraph {
  version: 1;
  asOf: string;
  source?: string;
  sourceUrl?: string;
  checkedAt?: string;
  warnings: string[];
  stations: GraphStation[];
  nodes: string[];
  edges: GraphEdge[];
  lines: string[];
  outside?: string[];   // 近郊区間の外の JR東日本の駅名
  csvFixes?: CsvFixes;  // CSV をコピーするときの直し方（data/omawari/csv-fixes.json）
}

export const emptyGraph = (asOf: string, warnings: string[]): OmawariGraph => ({
  version: 1, asOf, warnings, stations: [], nodes: [], edges: [], lines: [], outside: [],
});

// route-resolver.ts の normStation と同じ規則（このファイルは import を持たないので書き写す）
export const normStation = (s: string) =>
  String(s || '').trim().replace(/駅$/, '').replace(/ヶ/g, 'ケ').replace(/ヵ/g, 'カ').replace(/\s+/g, '');

export function hav(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371.0088, r = Math.PI / 180;
  const dLat = (lat2 - lat1) * r, dLng = (lng2 - lng1) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

const DEFAULT_COMPANY = '東日本旅客鉄道';
const pairKey = (a: string, b: string) => (a < b ? `${a}\t${b}` : `${b}\t${a}`);

/** 隣の駅どうしの距離（km）。line / company はその2駅を結ぶ路線（OMAWARI_PLAN.md 3.4） */
export type DistFn = (a: StationRecord, b: StationRecord, line?: string, company?: string) => number;
export const straightDist: DistFn = (a, b) => hav(a.lat, a.lng, b.lat, b.lng);

// ---- 線路に沿った長さ（lines.geojson に駅を投影して、線の上の最短の道のりを測る） ----

export interface LineFeature {
  properties: { line: string; company: string; abolished?: boolean };
  geometry: { type: string; coordinates: number[][] | number[][][] };
}

interface TrackNet {
  pts: [number, number][];                 // [lng, lat]
  adj: Map<number, [number, number][]>;    // 点 → [隣の点, km]
  segs: [number, number][];                // 線分（点の番号の組）
}

/**
 * 線路に沿った距離。路線の線（lines.geojson）が無い、駅が線から離れすぎている（maxOffKm）、
 * 道のりが直線の maxRatio 倍を超える、のどれかのときは直線距離にする（fallbacks に数える）。
 */
export function makeTrackDist(features: LineFeature[], opts: { maxOffKm?: number; maxRatio?: number } = {}) {
  // 隣の駅の間で直線の1.6倍を超える道のりは、別の線路（並行線・貨物線）に投影された遠回りとみなす
  const maxOffKm = opts.maxOffKm ?? 0.5, maxRatio = opts.maxRatio ?? 1.6;
  const byLine = new Map<string, LineFeature[]>();
  for (const f of features) {
    if (f.properties.abolished) continue;
    const k = `${f.properties.line}\t${f.properties.company}`;
    if (!byLine.has(k)) byLine.set(k, []);
    byLine.get(k)!.push(f);
  }
  const nets = new Map<string, TrackNet | null>();
  const netFor = (k: string): TrackNet | null => {
    if (nets.has(k)) return nets.get(k)!;
    const fs = byLine.get(k);
    if (!fs) { nets.set(k, null); return null; }
    const pts: [number, number][] = [], ix = new Map<string, number>();
    const adj = new Map<number, [number, number][]>(), segs: [number, number][] = [];
    const pid = (c: number[]) => {
      const key = `${c[0].toFixed(5)},${c[1].toFixed(5)}`;
      let i = ix.get(key);
      if (i === undefined) { i = pts.length; pts.push([c[0], c[1]]); ix.set(key, i); adj.set(i, []); }
      return i;
    };
    for (const f of fs) {
      const parts = f.geometry.type === 'MultiLineString' ? (f.geometry.coordinates as number[][][]) : [f.geometry.coordinates as number[][]];
      for (const part of parts) for (let i = 1; i < part.length; i++) {
        const a = pid(part[i - 1]), b = pid(part[i]);
        if (a === b) continue;
        const d = hav(pts[a][1], pts[a][0], pts[b][1], pts[b][0]);
        adj.get(a)!.push([b, d]);
        adj.get(b)!.push([a, d]);
        segs.push([a, b]);
      }
    }
    const net = { pts, adj, segs };
    nets.set(k, net);
    return net;
  };
  // 駅を線分に投影する（平面近似）
  const proj = (net: TrackNet, s: StationRecord) => {
    const kx = Math.cos(s.lat * Math.PI / 180);
    let best: { seg: number; t: number; off: number } | null = null;
    net.segs.forEach(([a, b], i) => {
      const [ax, ay] = net.pts[a], [bx, by] = net.pts[b];
      const dx = (bx - ax) * kx, dy = by - ay;
      const L2 = dx * dx + dy * dy;
      let t = L2 ? (((s.lng - ax) * kx) * dx + (s.lat - ay) * dy) / L2 : 0;
      t = Math.max(0, Math.min(1, t));
      const px = ax + (bx - ax) * t, py = ay + (by - ay) * t;
      const off = hav(s.lat, s.lng, py, px);
      if (!best || off < best.off) best = { seg: i, t, off };
    });
    return best as { seg: number; t: number; off: number } | null;
  };
  const projCache = new Map<string, ReturnType<typeof proj>>();
  const stats = { track: 0, fallbacks: 0 };

  const trackKm = (net: TrackNet, pa: { seg: number; t: number }, pb: { seg: number; t: number }, limit: number) => {
    const segLen = (i: number) => { const [a, b] = net.segs[i]; return hav(net.pts[a][1], net.pts[a][0], net.pts[b][1], net.pts[b][0]); };
    if (pa.seg === pb.seg) return Math.abs(pa.t - pb.t) * segLen(pa.seg);
    // 起点：投影点から線分の両端へ。終点：線分の両端から投影点まで
    const [a0, a1] = net.segs[pa.seg], la = segLen(pa.seg);
    const [b0, b1] = net.segs[pb.seg], lb = segLen(pb.seg);
    const goal = new Map<number, number>([[b0, pb.t * lb], [b1, (1 - pb.t) * lb]]);
    const d = new Map<number, number>([[a0, pa.t * la], [a1, (1 - pa.t) * la]]);
    // 小さな二分ヒープ
    const heap: [number, number][] = [];
    const push = (x: [number, number]) => {
      heap.push(x);
      let i = heap.length - 1;
      while (i > 0) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; }
    };
    const pop = () => {
      const top = heap[0], last = heap.pop()!;
      if (heap.length) {
        heap[0] = last;
        let i = 0;
        while (true) {
          const l = 2 * i + 1, r = l + 1;
          let m = i;
          if (l < heap.length && heap[l][0] < heap[m][0]) m = l;
          if (r < heap.length && heap[r][0] < heap[m][0]) m = r;
          if (m === i) break;
          [heap[m], heap[i]] = [heap[i], heap[m]];
          i = m;
        }
      }
      return top;
    };
    for (const [n, v] of d) push([v, n]);
    let best = Infinity;
    const done = new Set<number>();
    while (heap.length) {
      const [dv, n] = pop();
      if (done.has(n)) continue;
      done.add(n);
      if (dv >= best || dv > limit) break;
      const g = goal.get(n);
      if (g !== undefined) best = Math.min(best, dv + g);
      for (const [m, w] of net.adj.get(n)!) {
        const nd = dv + w;
        if (nd < (d.get(m) ?? Infinity)) { d.set(m, nd); push([nd, m]); }
      }
    }
    return best;
  };

  const dist: DistFn = (a, b, line, company) => {
    const straight = hav(a.lat, a.lng, b.lat, b.lng);
    const k = `${line}\t${company || DEFAULT_COMPANY}`;
    const net = line ? netFor(k) : null;
    if (!net || !net.segs.length) { stats.fallbacks++; return straight; }
    const pp = (s: StationRecord) => {
      const ck = `${k}\t${s.id}`;
      if (!projCache.has(ck)) projCache.set(ck, proj(net, s));
      return projCache.get(ck)!;
    };
    const pa = pp(a), pb = pp(b);
    if (!pa || !pb || pa.off > maxOffKm || pb.off > maxOffKm) { stats.fallbacks++; return straight; }
    const km = trackKm(net, pa, pb, straight * maxRatio);
    if (!isFinite(km) || km > straight * maxRatio) { stats.fallbacks++; return straight; }
    stats.track++;
    return Math.max(km, straight);
  };
  return { dist, stats };
}

/** 1つの路線（路線名＋会社）の駅とつながり */
interface LineNet { line: string; company: string; stations: Set<string>; adj: Map<string, Set<string>> }

export interface StationIndex {
  byId: Map<string, StationRecord>;
  nets: Map<string, LineNet>;            // key: line \t company
  companiesOf: Map<string, string[]>;    // line → 会社の一覧
}

/** 廃止されていない旅客鉄道の在来線だけで、路線ごとのつながりを作る。fixes で隣を外す・足す */
export function indexStations(stations: StationRecord[], fixes: EdgeFixes = {}, warn: (m: string) => void = () => {}): StationIndex {
  const idx = indexRaw(stations);
  const apply = (f: EdgeFix, add: boolean) => {
    const net = lineNetFor(f, idx, warn);
    if (!net) return;
    const as = findOnLine(net, f.a, idx), bs = findOnLine(net, f.b, idx);
    if (!as.length || !bs.length) { warn(`補正の駅が ${f.line} に見つかりません: ${!as.length ? f.a : f.b}`); return; }
    const [a, b] = [as[0], bs[0]];
    if (add) {
      if (!net.adj.has(a)) net.adj.set(a, new Set());
      if (!net.adj.has(b)) net.adj.set(b, new Set());
      net.adj.get(a)!.add(b);
      net.adj.get(b)!.add(a);
    } else {
      if (!net.adj.get(a)?.has(b)) { warn(`補正で外す隣がもうありません: ${f.line} ${f.a}〜${f.b}`); return; }
      net.adj.get(a)!.delete(b);
      net.adj.get(b)!.delete(a);
    }
  };
  for (const f of fixes.remove || []) apply(f, false);
  for (const f of fixes.add || []) apply(f, true);
  return idx;
}

function indexRaw(stations: StationRecord[]): StationIndex {
  const byId = new Map<string, StationRecord>();
  for (const s of stations) byId.set(s.id, s);
  const nets = new Map<string, LineNet>();
  const companiesOf = new Map<string, string[]>();
  const usable = (l: StationLine) => !l.abolished && l.company.includes('旅客鉄道') && !l.line.includes('新幹線');
  const hasLine = (id: string, line: string, company: string) =>
    !!byId.get(id)?.lines.some((l) => usable(l) && l.line === line && l.company === company);
  for (const s of stations) {
    for (const l of s.lines) {
      if (!usable(l)) continue;
      const k = `${l.line}\t${l.company}`;
      let net = nets.get(k);
      if (!net) {
        net = { line: l.line, company: l.company, stations: new Set(), adj: new Map() };
        nets.set(k, net);
        const cs = companiesOf.get(l.line) || [];
        cs.push(l.company);
        companiesOf.set(l.line, cs);
      }
      net.stations.add(s.id);
      for (const n of [...l.prev, ...l.next]) {
        if (n === s.id || !hasLine(n, l.line, l.company)) continue;
        if (!net.adj.has(s.id)) net.adj.set(s.id, new Set());
        if (!net.adj.has(n)) net.adj.set(n, new Set());
        net.adj.get(s.id)!.add(n);
        net.adj.get(n)!.add(s.id);   // 向きは無視（片側にしか書かれていなくてもつなぐ）
      }
    }
  }
  return { byId, nets, companiesOf };
}

/** 路線の上で a から b への最短の駅の並び（距離で比べる）。見つからなければ null */
function pathOnLine(net: LineNet, a: string, b: string, idx: StationIndex, dist: DistFn): string[] | null {
  const d = new Map<string, number>([[a, 0]]);
  const back = new Map<string, string>();
  const done = new Set<string>();
  while (true) {
    let cur: string | null = null, best = Infinity;
    for (const [k, v] of d) if (!done.has(k) && v < best) { best = v; cur = k; }
    if (cur === null) return null;
    if (cur === b) break;
    done.add(cur);
    for (const n of net.adj.get(cur) || []) {
      const nd = best + straightDist(idx.byId.get(cur)!, idx.byId.get(n)!);  // 道を選ぶだけなので直線で足りる
      if (nd < (d.get(n) ?? Infinity)) { d.set(n, nd); back.set(n, cur); }
    }
  }
  const path = [b];
  while (path[path.length - 1] !== a) path.push(back.get(path[path.length - 1])!);
  return path.reverse();
}

function findOnLine(net: LineNet, name: string, idx: StationIndex): string[] {
  const t = normStation(name);
  return [...net.stations].filter((id) => normStation(idx.byId.get(id)!.name) === t);
}

function lineNetFor(sec: { line: string; company?: string }, idx: StationIndex, warn: (m: string) => void) {
  const cs = idx.companiesOf.get(sec.line);
  if (!cs) { warn(`路線が見つかりません: ${sec.line}`); return null; }
  const company = sec.company || (cs.includes(DEFAULT_COMPANY) ? DEFAULT_COMPANY : cs.length === 1 ? cs[0] : null);
  if (!company || !cs.includes(company)) {
    warn(`路線 ${sec.line} の会社を決められません（候補: ${cs.join('、')}）`);
    return null;
  }
  return idx.nets.get(`${sec.line}\t${company}`)!;
}

/** 区間（路線名・駅名）を駅 id の並びに直す。全区間のときは null（路線の辺をすべて使う） */
export function traceSection(
  sec: { line: string; company?: string; from?: string; to?: string; via?: string[] },
  idx: StationIndex, dist: DistFn, warn: (m: string) => void,
): { net: LineNet; path: string[] | null } | undefined {
  const net = lineNetFor(sec, idx, warn);
  if (!net) return undefined;
  if (!sec.from && !sec.to) return { net, path: null };
  if (!sec.from || !sec.to) { warn(`${sec.line}: from と to は両方書いてください`); return undefined; }
  const names = [sec.from, ...(sec.via || []), sec.to];
  const ids: string[] = [];
  for (const n of names) {
    const found = findOnLine(net, n, idx);
    if (!found.length) { warn(`${sec.line} に駅が見つかりません: ${n}`); return undefined; }
    if (found.length > 1) warn(`${sec.line} に同じ名前の駅が複数あります: ${n}（最初のものを使います）`);
    ids.push(found[0]);
  }
  const path: string[] = [ids[0]];
  for (let i = 1; i < ids.length; i++) {
    const p = pathOnLine(net, ids[i - 1], ids[i], idx, dist);
    if (!p) { warn(`${sec.line} の上で ${names[i - 1]}〜${names[i]} がつながっていません`); return undefined; }
    path.push(...p.slice(1));
  }
  return { net, path };
}

export function buildGraph(stations: StationRecord[], def: KinkoDef, dist: DistFn = straightDist, fixes: EdgeFixes = {}): OmawariGraph {
  const warnings: string[] = [];
  const warn = (m: string) => { if (!warnings.includes(m)) warnings.push(m); };
  if (!Array.isArray(stations) || !stations.length) return emptyGraph(def?.asOf || '', ['stations.json が空か、形が想定と違います']);
  if (!def || !Array.isArray(def.sections)) return emptyGraph('', ['近郊区間の定義（sections）がありません']);
  if (!def.sections.length) warn('近郊区間の定義（sections）が空です');
  if (stations[0] && (!Array.isArray(stations[0].lines) || typeof stations[0].lat !== 'number')) {
    return emptyGraph(def.asOf, ['stations.json の形が想定と違います（lines / lat が無い）']);
  }

  const idx = indexStations(stations, fixes, warn);

  // 1. 駅のグラフ（同じ2駅を結ぶ辺は最初の路線の1本だけ）
  const edgeLine = new Map<string, string>();
  const edgeCompany = new Map<string, string>();
  const addEdge = (a: string, b: string, net: LineNet) => {
    if (a === b) return;
    const k = pairKey(a, b);
    if (!edgeLine.has(k)) { edgeLine.set(k, net.line); edgeCompany.set(k, net.company); }
  };
  for (const sec of def.sections) {
    const r = traceSection(sec, idx, dist, warn);
    if (!r) continue;
    if (r.path) {
      for (let i = 1; i < r.path.length; i++) addEdge(r.path[i - 1], r.path[i], r.net);
    } else {
      for (const [a, ns] of r.net.adj) for (const b of ns) addEdge(a, b, r.net);
    }
  }
  // 駅ごとの隣
  const adj = new Map<string, Map<string, string>>();  // id → (隣の id → 路線名)
  for (const [k, line] of edgeLine) {
    const [a, b] = k.split('\t');
    if (!adj.has(a)) adj.set(a, new Map());
    if (!adj.has(b)) adj.set(b, new Map());
    adj.get(a)!.set(b, line);
    adj.get(b)!.set(a, line);
  }

  // 2. 分岐駅のグラフに縮める
  const isNode = (id: string) => {
    const m = adj.get(id)!;
    if (m.size !== 2) return true;
    const [l1, l2] = [...m.values()];
    return l1 !== l2;   // 前後で路線が変わる駅も点にする（1本の辺は1つの路線）
  };
  const nodeSet = new Set([...adj.keys()].filter(isNode));
  const edges: GraphEdge[] = [];
  const used = new Set<string>();
  const walk = (start: string, first: string) => {
    const line = adj.get(start)!.get(first)!;
    const seq = [start, first];
    used.add(pairKey(start, first));
    let prev = start, cur = first;
    while (!nodeSet.has(cur)) {
      const nxt = [...adj.get(cur)!.keys()].find((n) => n !== prev)!;
      used.add(pairKey(cur, nxt));
      seq.push(nxt);
      prev = cur;
      cur = nxt;
    }
    let km = 0;
    const viaKm: number[] = [];
    for (let i = 1; i < seq.length; i++) {
      const k = pairKey(seq[i - 1], seq[i]);
      km += dist(idx.byId.get(seq[i - 1])!, idx.byId.get(seq[i])!, edgeLine.get(k), edgeCompany.get(k));
      if (i < seq.length - 1) viaKm.push(Math.round(km * 1000) / 1000);
    }
    edges.push({ a: start, b: cur, line, km: Math.round(km * 1000) / 1000, via: seq.slice(1, -1), viaKm });
  };
  for (const n of [...nodeSet].sort()) {
    for (const m of [...adj.get(n)!.keys()].sort()) if (!used.has(pairKey(n, m))) walk(n, m);
  }
  // 分岐の無い輪（点が1つも無い）が残っていたら、1駅を点にして切る
  for (const id of [...adj.keys()].sort()) {
    for (const m of adj.get(id)!.keys()) {
      if (used.has(pairKey(id, m))) continue;
      nodeSet.add(id);
      warn(`分岐の無い輪があります（${idx.byId.get(id)!.name} で切りました）`);
      walk(id, m);
    }
  }
  for (const e of edges) if (e.a === e.b) warn(`同じ分岐駅に戻る辺があります: ${idx.byId.get(e.a)!.name}（${e.line}）。大廻りでは使えません`);

  const stationLines = new Map<string, Set<string>>();
  for (const [id, m] of adj) stationLines.set(id, new Set(m.values()));
  const graphStations: GraphStation[] = [...adj.keys()].sort().map((id) => {
    const s = idx.byId.get(id)!;
    return { id, name: s.name, lat: s.lat, lng: s.lng, lines: [...stationLines.get(id)!].sort() };
  });

  // 近郊区間の外の JR東日本の駅名（ページで「区間の外の駅」と「見つからない駅」を見分けるため）
  const insideNames = new Set(graphStations.map((s) => normStation(s.name)));
  const outside = new Set<string>();
  for (const s of stations) {
    if (!s.lines.some((l) => !l.abolished && l.company === DEFAULT_COMPANY && !l.line.includes('新幹線'))) continue;
    if (!insideNames.has(normStation(s.name))) outside.add(s.name);
  }

  return {
    version: 1,
    asOf: def.asOf,
    source: def.source,
    sourceUrl: def.sourceUrl || '',
    checkedAt: def.checkedAt || '',
    warnings,
    stations: graphStations,
    nodes: [...nodeSet].sort(),
    edges,
    lines: [...new Set(edges.map((e) => e.line))].sort(),
    outside: [...outside].sort(),
  };
}
