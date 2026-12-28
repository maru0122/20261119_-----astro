// 経路計算（public/js/routes.js からブラウザ依存部分を外して移植したもの）。
// ロジックは routes.js と同じに保つ。結果（経路・距離）が変わる修正をするときは、両方を直すか、routes.js を廃止してから行う。

// ---------- 型 ----------
export type LatLng = [number, number]; // [緯度, 経度]（Leaflet と同じ順）
type LngLat = [number, number]; // [経度, 緯度]（GeoJSON と同じ順）

export interface RailFeature {
  properties: { N02_002?: string; N02_003?: string; N02_004?: string; EX_status?: string };
  geometry: { type: string; coordinates: any };
}
export interface StationPoint {
  lat: number;
  lng: number;
  name: string;
  line: string;
  company: string;
  id: string; // stationId（Step 1 の名寄せ結果）
}
export interface RouteRecord {
  rowNo: number;
  route: string;
  line: string;
  company: string;
  from: string;
  to: string;
  color: string;
  comment: string;
  user1: string;
  user2: string;
  date: string;
  /** 発車時刻・到着時刻（CSV のまま。無ければ空） */
  dep: string;
  arr: string;
  invalid: string;
  /** 直通フラグ（via 列が 1 / true / via）。この行は次の行と1つながりの列車で、旅ページの道のりでは1つの区間にまとめる。経路の計算には使わない */
  via: boolean;
  /** 写真（photo1〜photo5 列のファイル名か URL と、caption1〜caption5 列の説明。写真が空の組は除く）。経路の計算には使わない */
  photos: Array<{ src: string; caption: string }>;
}

// ---------- CSV ----------
const HEADER_ALIAS: Record<string, string[]> = {
  route: ['route', '経路', '経路名'],
  line: ['line', '路線', '路線名'],
  company: ['company', '事業者', '会社', '事業者名'],
  from: ['from', '起点', '起点駅', '出発'],
  to: ['to', '終点', '終点駅', '到着'],
  color: ['color', 'colour', '色'],
  comment: ['comment', 'コメント', '備考', 'メモ'],
  user1: ['user1', 'ユーザ名1', 'ユーザー名1', 'ユーザ1'],
  user2: ['user2', 'ユーザ名2', 'ユーザー名2', 'ユーザ2'],
  invalid: ['invalid', '無効判定', '無効', 'skip'], // 1 の行は読み込まない
  // 直通（routes.js では連結して1本に描く。経路・距離には関係しない）
  via: ['via', '経由', '直通', '継続'],
  date: ['date', '年月日', '日付'],
  // 「出発」「到着」は from/to の別名なので、時刻は「発車時刻」「到着時刻」などで書く
  dep: ['dep', 'depart', 'departure', '発車時刻', '発時刻', '出発時刻', '発車'],
  arr: ['arr', 'arrive', 'arrival', '到着時刻', '着時刻'],
  // 写真（routes.js では読まない。経路・距離には関係しない）
  photo1: ['photo1', '写真1'],
  photo2: ['photo2', '写真2'],
  photo3: ['photo3', '写真3'],
  photo4: ['photo4', '写真4'],
  photo5: ['photo5', '写真5'],
  caption1: ['caption1', '説明1', '写真1の説明'],
  caption2: ['caption2', '説明2', '写真2の説明'],
  caption3: ['caption3', '説明3', '写真3の説明'],
  caption4: ['caption4', '説明4', '写真4の説明'],
  caption5: ['caption5', '説明5', '写真5の説明'],
};

export const normStation = (s: string) =>
  String(s || '').trim().replace(/駅$/, '').replace(/ヶ/g, 'ケ').replace(/ヵ/g, 'カ').replace(/\s+/g, '');

export function parseCSV(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cur = '', q = false;
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; }
      else cur += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(cur); cur = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cur); cur = ''; rows.push(row); row = [];
    } else cur += c;
  }
  if (cur !== '' || row.length) { row.push(cur); rows.push(row); }
  return rows.filter((r) => r.some((v) => v.trim() !== ''));
}

export function rowsToRecords(rows: string[][]): RouteRecord[] {
  if (!rows.length) return [];
  const head = rows[0].map((h) => h.trim().toLowerCase());
  const idx: Record<string, number> = {};
  for (const key in HEADER_ALIAS) idx[key] = head.findIndex((h) => HEADER_ALIAS[key].includes(h));
  if (idx.line < 0 && (idx.from < 0 || idx.to < 0)) throw new Error('見出し行に「line(路線)」列、または from/to 列がありません');
  return rows.slice(1).map((r, i) => {
    const g = (k: string) => (idx[k] >= 0 ? (r[idx[k]] || '').trim() : '');
    return {
      rowNo: i + 2, route: g('route'), line: g('line'), company: g('company'), from: g('from'), to: g('to'),
      color: g('color'), comment: g('comment'), user1: g('user1'), user2: g('user2'), date: g('date'), dep: g('dep'), arr: g('arr'), invalid: g('invalid'), via: /^(1|true|via)$/i.test(g('via')),
      photos: [1, 2, 3, 4, 5].map((n) => ({ src: g(`photo${n}`), caption: g(`caption${n}`) })).filter((p) => p.src),
    };
  }).filter((r) => r.invalid !== '1' && (r.line || (r.from && r.to)));
}

// ---------- 汎用 ----------
export const hav = (a: LngLat, b: LngLat) => {
  const R = 6371000, t = Math.PI / 180;
  const dLat = (b[1] - a[1]) * t, dLng = (b[0] - a[0]) * t;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * t) * Math.cos(b[1] * t) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
};
export const key = (p: LngLat) => p[0].toFixed(5) + ',' + p[1].toFixed(5);

/** 点列（[緯度,経度]の並び）の長さ[m] */
export const pathLength = (pts: LatLng[]) => {
  let d = 0;
  for (let i = 1; i < pts.length; i++) d += hav([pts[i - 1][1], pts[i - 1][0]], [pts[i][1], pts[i][0]]);
  return d;
};

interface GNode { k: string; p: LngLat; adj: Map<string, number> }

class Heap {
  a: Array<[number, string]> = [];
  push(x: [number, string]) {
    const a = this.a; a.push(x); let i = a.length - 1;
    while (i > 0) { const p = (i - 1) >> 1; if (a[p][0] <= a[i][0]) break; [a[p], a[i]] = [a[i], a[p]]; i = p; }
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
  get size() { return this.a.length; }
}

const partsOf = (f: RailFeature): LngLat[][] =>
  f.geometry.type === 'MultiLineString' ? f.geometry.coordinates : [f.geometry.coordinates];

// ---------- 経路計算 ----------
export class RouteResolver {
  private rail: RailFeature[];
  private stationList: StationPoint[];
  private featuresByLine: Map<string, RailFeature[]> | null = null;
  private graphCache = new Map<string, { nodes: Map<string, GNode>; nodeArr: GNode[]; feats: RailFeature[] } | null>();
  private globalG: { nodes: Map<string, GNode>; near: (p: LngLat, r: number) => GNode[] } | null = null;

  constructor(rail: RailFeature[], stations: StationPoint[]) {
    this.rail = rail;
    this.stationList = stations;
  }

  private indexLines() {
    if (this.featuresByLine) return this.featuresByLine;
    const m = new Map<string, RailFeature[]>();
    for (const f of this.rail) {
      const n = f.properties && f.properties.N02_003;
      if (!n) continue;
      if (!m.has(n)) m.set(n, []);
      m.get(n)!.push(f);
    }
    return (this.featuresByLine = m);
  }

  private getGraph(line: string, company: string) {
    const ck = line + '|' + company;
    if (this.graphCache.has(ck)) return this.graphCache.get(ck)!;
    const feats = (this.indexLines().get(line) || []).filter((f) => !company || (f.properties.N02_004 || '').includes(company));
    if (!feats.length) { this.graphCache.set(ck, null); return null; }
    const nodes = new Map<string, GNode>();
    const addNode = (p: LngLat) => {
      const k = key(p);
      if (!nodes.has(k)) nodes.set(k, { k, p, adj: new Map() });
      return nodes.get(k)!;
    };
    const link = (a: GNode, b: GNode) => {
      if (a === b) return;
      const d = hav(a.p, b.p); a.adj.set(b.k, d); b.adj.set(a.k, d);
    };
    for (const f of feats) for (const coords of partsOf(f)) {
      for (let i = 0; i < coords.length; i++) {
        const n = addNode(coords[i]);
        if (i > 0) link(addNode(coords[i - 1]), n);
      }
    }
    // 分断対策: 次数1の端点同士が約50m以内なら接続
    const ends = [...nodes.values()].filter((n) => n.adj.size === 1);
    for (let i = 0; i < ends.length; i++) for (let j = i + 1; j < ends.length; j++) {
      if (hav(ends[i].p, ends[j].p) <= 50) link(ends[i], ends[j]);
    }
    const g = { nodes, nodeArr: [...nodes.values()], feats };
    this.graphCache.set(ck, g);
    return g;
  }

  private nearestNode(g: { nodeArr: GNode[] }, lat: number, lng: number) {
    let best: GNode | null = null, bd = Infinity;
    for (const n of g.nodeArr) { const d = hav(n.p, [lng, lat]); if (d < bd) { bd = d; best = n; } }
    return best!;
  }

  private dijkstra(g: { nodes: Map<string, GNode> }, src: GNode) {
    const dist = new Map<string, number>([[src.k, 0]]), prev = new Map<string, string>(), h = new Heap();
    h.push([0, src.k]);
    while (h.size) {
      const [d, k] = h.pop();
      if (d > dist.get(k)!) continue;
      for (const [nk, w] of g.nodes.get(k)!.adj) {
        const nd = d + w;
        if (nd < (dist.has(nk) ? dist.get(nk)! : Infinity)) { dist.set(nk, nd); prev.set(nk, k); h.push([nd, nk]); }
      }
    }
    return { dist, prev };
  }

  private pathTo(g: { nodes: Map<string, GNode> }, prev: Map<string, string>, srcK: string, dstK: string): LatLng[] | null {
    const pts: LatLng[] = []; let k: string | undefined = dstK;
    for (;;) {
      const n = g.nodes.get(k!)!; pts.push([n.p[1], n.p[0]]);
      if (k === srcK) break;
      k = prev.get(k!);
      if (k === undefined) return null;
    }
    return pts.reverse();
  }

  /** 駅名と路線から駅を探す（routes.js の findStation と同じ） */
  findStation(name: string, line: string, company: string): StationPoint | null {
    const t = normStation(name);
    return this.stationList.find((s) => s.line === line && (!company || s.company.includes(company)) && normStation(s.name) === t) || null;
  }

  // ---------- 路線指定なし: 全国グラフで駅間の最短経路 ----------
  private getGlobalGraph() {
    if (this.globalG) return this.globalG;
    const GRID = 0.01; // 約1km
    const nodes = new Map<string, GNode>();
    const addNode = (p: LngLat) => {
      const k = key(p);
      let n = nodes.get(k);
      if (!n) { n = { k, p, adj: new Map() }; nodes.set(k, n); }
      return n;
    };
    const link = (a: GNode, b: GNode) => {
      if (a === b) return;
      const d = hav(a.p, b.p); a.adj.set(b.k, d); b.adj.set(a.k, d);
    };
    for (const f of this.rail) {
      if (f.properties.N02_002 === '1') continue; // 新幹線は除外
      for (const coords of partsOf(f)) for (let i = 0; i < coords.length; i++) {
        const n = addNode(coords[i]);
        if (i > 0) link(addNode(coords[i - 1]), n);
      }
    }
    const grid = new Map<string, GNode[]>();
    const cell = (p: LngLat) => Math.floor(p[0] / GRID) + ',' + Math.floor(p[1] / GRID);
    for (const n of nodes.values()) {
      const c = cell(n.p);
      if (!grid.has(c)) grid.set(c, []);
      grid.get(c)!.push(n);
    }
    const near = (p: LngLat, r: number) => {
      const cx = Math.floor(p[0] / GRID), cy = Math.floor(p[1] / GRID), out: GNode[] = [];
      for (let dx = -r; dx <= r; dx++) for (let dy = -r; dy <= r; dy++) {
        const l = grid.get(cx + dx + ',' + (cy + dy));
        if (l) out.push(...l);
      }
      return out;
    };
    // 路線の端点が別路線の線路に約50m以内で接していれば接続（乗換・分岐）
    for (const n of [...nodes.values()]) {
      if (n.adj.size !== 1) continue;
      for (const m of near(n.p, 1)) if (m !== n && hav(n.p, m.p) <= 50) link(n, m);
    }
    return (this.globalG = { nodes, near });
  }

  private resolveByStations(rec: RouteRecord): LatLng[][] {
    const g = this.getGlobalGraph();
    const cands = (name: string) => {
      const t = normStation(name);
      return this.stationList.filter((s) => !s.line.includes('新幹線') && normStation(s.name) === t);
    };
    const snap = (list: StationPoint[]) => {
      const set = new Set<string>();
      for (const s of list) {
        let best: GNode | null = null, bd = Infinity;
        for (let r = 1; r <= 4 && !best; r++) {
          for (const n of g.near([s.lng, s.lat], r)) {
            const d = hav(n.p, [s.lng, s.lat]);
            if (d < bd) { bd = d; best = n; }
          }
        }
        if (best) set.add(best.k);
      }
      return set;
    };
    const fs = cands(rec.from), ts = cands(rec.to);
    if (!fs.length) throw new Error(`駅「${rec.from}」が見つかりません`);
    if (!ts.length) throw new Error(`駅「${rec.to}」が見つかりません`);
    const src = snap(fs), dst = snap(ts);

    // 多始点ダイクストラ（駅名が複数事業者にまたがる場合に最短の組を採用）
    const dist = new Map<string, number>(), prev = new Map<string, string>(), h = new Heap();
    src.forEach((k) => { dist.set(k, 0); h.push([0, k]); });
    let goal: string | null = null;
    while (h.size) {
      const [d, k] = h.pop();
      if (d > dist.get(k)!) continue;
      if (dst.has(k)) { goal = k; break; }
      for (const [nk, w] of g.nodes.get(k)!.adj) {
        const nd = d + w;
        if (nd < (dist.has(nk) ? dist.get(nk)! : Infinity)) { dist.set(nk, nd); prev.set(nk, k); h.push([nd, nk]); }
      }
    }
    if (goal === null) throw new Error(`「${rec.from}」〜「${rec.to}」がつながっていません（路線を指定してください）`);
    const pts: LatLng[] = []; let k = goal;
    for (;;) {
      const n = g.nodes.get(k)!; pts.push([n.p[1], n.p[0]]);
      if (!prev.has(k)) break;
      k = prev.get(k)!;
    }
    return [pts.reverse()];
  }

  /** 1行 → 描画用の点列群（routes.js の resolveRecord と同じ）。解決できなければ例外 */
  resolve(rec: RouteRecord): LatLng[][] {
    if (!rec.line) return this.resolveByStations(rec);
    const g = this.getGraph(rec.line, rec.company);
    if (!g) throw new Error(`路線「${rec.line}${rec.company ? '/' + rec.company : ''}」が見つかりません`);

    if (!rec.from && !rec.to) { // 路線全体
      const segs: LatLng[][] = [];
      for (const f of g.feats) for (const c of partsOf(f)) segs.push(c.map((p) => [p[1], p[0]] as LatLng));
      return segs;
    }

    const stOf = (name: string) => {
      const s = this.findStation(name, rec.line, rec.company);
      if (!s) throw new Error(`駅「${name}」が路線「${rec.line}」に見つかりません`);
      const n = this.nearestNode(g, s.lat, s.lng);
      // 線路データが駅の近くまで無い（途中までしか収録されていない等）と、遠くの端に吸着して誤った経路になる
      const d = hav(n.p, [s.lng, s.lat]);
      if (d > 1000) throw new Error(`駅「${name}」の近くに「${rec.line}」の線路データがありません（最寄りの線路まで${(d / 1000).toFixed(1)}km）`);
      return n;
    };
    let a: GNode, b: GNode;
    if (rec.from && rec.to) { a = stOf(rec.from); b = stOf(rec.to); }
    else { // 片側だけ指定: もう一方は路線の最遠端
      const known = stOf(rec.from || rec.to);
      const { dist } = this.dijkstra(g, known);
      let far = known, fd = -1;
      for (const [k, d] of dist) if (d > fd) { fd = d; far = g.nodes.get(k)!; }
      if (rec.from) { a = known; b = far; } else { a = far; b = known; }
    }
    const { prev } = this.dijkstra(g, a);
    const pts = this.pathTo(g, prev, a.k, b.k);
    if (!pts) throw new Error(`「${rec.line}」の ${rec.from || '端'}〜${rec.to || '端'} がつながっていません`);
    return [pts];
  }
}
