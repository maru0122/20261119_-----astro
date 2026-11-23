// 大廻りグラフの確認（OMAWARI_PLAN.md O-1 の確認項目）。
//   node scripts/omawari-check.ts [定義ファイル]   （省略時は data/omawari/kinko-tokyo.json）
// 結果を表で出す。ビルドには使わない。
import fs from 'node:fs';
import path from 'node:path';
import {
  buildGraph, indexStations, traceSection, straightDist, makeTrackDist, normStation,
  type KinkoDef, type StationRecord, type DistFn,
} from '../src/lib/omawari/build-graph.ts';

const defFile = path.resolve(process.argv[2] || 'data/omawari/kinko-tokyo.json');
const stations: StationRecord[] = JSON.parse(fs.readFileSync(path.resolve('src/data/stations.json'), 'utf8'));
const def: KinkoDef = JSON.parse(fs.readFileSync(defFile, 'utf8'));
const checkKm = JSON.parse(fs.readFileSync(path.resolve('data/omawari/check-km.json'), 'utf8'));

const track = makeTrackDist(JSON.parse(fs.readFileSync(path.resolve('src/data/lines.geojson'), 'utf8')).features);
const dist: DistFn = track.dist;
const fixes = JSON.parse(fs.readFileSync(path.resolve('data/omawari/edge-fixes.json'), 'utf8'));
const g = buildGraph(stations, def, dist, fixes);
const name = new Map(g.stations.map((s) => [s.id, s.name]));
const idsOf = (n: string) => g.stations.filter((s) => normStation(s.name) === normStation(n)).map((s) => s.id);

// 辺を駅の並びに戻す
const seqs = g.edges.map((e) => [e.a, ...e.via, e.b]);
const pairs = new Map<string, number>();
for (const s of seqs) for (let i = 1; i < s.length; i++) {
  const k = [s[i - 1], s[i]].sort().join('\t');
  pairs.set(k, (pairs.get(k) || 0) + 1);
}
const adjacent = (a: string, b: string) => idsOf(a).some((x) => idsOf(b).some((y) => pairs.has([x, y].sort().join('\t'))));
const neighbors = (id: string) => [...pairs.keys()].flatMap((k) => {
  const [p, q] = k.split('\t');
  return p === id ? [q] : q === id ? [p] : [];
});

const rows: [string, boolean, string][] = [];
const add = (item: string, ok: boolean, detail: string) => rows.push([item, ok, detail]);

console.log(`定義: ${path.relative(process.cwd(), defFile)}  asOf=${g.asOf || '（空）'}`);
console.log(`駅 ${g.stations.length}、分岐駅 ${g.nodes.length}、辺 ${g.edges.length}、路線 ${g.lines.length}、JSON ${(JSON.stringify(g).length / 1024).toFixed(0)}KB`);

add('警告が0件', g.warnings.length === 0, g.warnings.length ? g.warnings.join(' / ') : '0件');

// 東北線の尾久経由と王子経由が別の辺
{
  const oku = g.edges.filter((e) => [e.a, ...e.via, e.b].some((id) => name.get(id) === '尾久'));
  const oji = g.edges.filter((e) => [e.a, ...e.via, e.b].some((id) => name.get(id) === '王子'));
  const ok = oku.length > 0 && oji.length > 0 && !oku.some((e) => oji.includes(e));
  const fmt = (e: (typeof g.edges)[number]) => `${name.get(e.a)}〜${name.get(e.b)}（${e.line}、${e.via.length}駅経由、約${e.km}km）`;
  add('東北線 尾久経由と王子経由が別の辺', ok, `尾久: ${oku.map(fmt).join('、') || 'なし'} ／ 王子: ${oji.map(fmt).join('、') || 'なし'}`);
}
// 品鶴線
{
  const route = ['品川', '西大井', '武蔵小杉', '新川崎', '鶴見'];
  const missing = route.slice(1).filter((n, i) => !adjacent(route[i], n)).map((n, i) => `${route[route.indexOf(n) - 1]}〜${n}`);
  add('品鶴線（品川〜武蔵小杉〜鶴見）がある', !missing.length, missing.length ? `切れている: ${missing.join('、')}` : route.join('－'));
}
// 京葉線の東京
{
  const keiyoTokyo = g.edges.filter((e) => e.line === '京葉線').flatMap((e) => [e.a, e.b]).filter((id) => name.get(id) === '東京');
  const tokaidoTokyo = g.edges.filter((e) => e.line === '東海道線' || e.line === '東北線').flatMap((e) => [e.a, e.b]).filter((id) => name.get(id) === '東京');
  const ids = new Set([...keiyoTokyo, ...tokaidoTokyo]);
  add('京葉線の東京が東京駅と同じ stationId', keiyoTokyo.length > 0 && ids.size === 1, `京葉線: ${[...new Set(keiyoTokyo)].join(',') || 'なし'} ／ 東海道線・東北線: ${[...new Set(tokaidoTokyo)].join(',') || 'なし'}`);
}
// 二重の辺
{
  const dup = [...pairs].filter(([, c]) => c > 1).map(([k]) => k.split('\t').map((id) => name.get(id)).join('〜'));
  const shared = [['新宿', '代々木'], ['新宿', '新大久保'], ['池袋', '目白'], ['池袋', '板橋']]
    .map(([a, b]) => `${a}〜${b}: ${adjacent(a, b) ? '1本' : 'なし'}`);
  add('同じ線路の区間で辺が二重になっていない', !dup.length, dup.length ? `二重: ${dup.join('、')}` : `二重 0件（${shared.join('、')}）`);
}
// 塩尻
{
  const ids = idsOf('塩尻');
  const ns = ids.flatMap((id) => neighbors(id)).map((id) => name.get(id));
  add('塩尻でつながりが切れていない', ns.length >= 2, ids.length ? `塩尻の隣: ${ns.join('、') || 'なし'}` : '塩尻がグラフに無い');
}
// 新幹線
{
  const shin = g.edges.filter((e) => e.line.includes('新幹線'));
  add('新幹線が入っていない', !shin.length, shin.length ? shin.map((e) => e.line).join('、') : '0本');
}

// 片側にしか書かれていない隣（stations.json の prev/next の食い違い）。怪しい辺の候補
{
  const byId = new Map(stations.map((s) => [s.id, s]));
  const lists = (a: string, b: string, line: string) =>
    !!byId.get(a)?.lines.some((l) => l.line === line && !l.abolished && [...l.prev, ...l.next].includes(b));
  const oneWay: string[] = [];
  g.edges.forEach((e, i) => {
    const s = seqs[i];
    for (let j = 1; j < s.length; j++) {
      const ab = lists(s[j - 1], s[j], e.line), ba = lists(s[j], s[j - 1], e.line);
      if (ab !== ba) oneWay.push(`${name.get(s[j - 1])}〜${name.get(s[j])}（${e.line}）`);
    }
  });
  console.log(`\n片側にしか書かれていない隣 ${oneWay.length}件: ${oneWay.join('、') || 'なし'}`);
}

// 路線ごとの端の駅（その路線の辺が1本だけの駅）。近郊区間の図の端と見比べる
{
  const deg = new Map<string, Map<string, number>>();
  g.edges.forEach((e, i) => {
    const s = seqs[i];
    if (!deg.has(e.line)) deg.set(e.line, new Map());
    const m = deg.get(e.line)!;
    s.forEach((id, j) => m.set(id, (m.get(id) || 0) + (j === 0 || j === s.length - 1 ? 1 : 2)));
  });
  console.log('\n## 路線ごとの端の駅');
  for (const [line, m] of [...deg].sort()) {
    console.log(`- ${line}: ${[...m].filter(([, c]) => c === 1).map(([id]) => name.get(id)).join('、')}`);
  }
  // 三角形（3駅がたがいに隣）＝隣の誤りの疑い
  const nb = new Map<string, Set<string>>();
  for (const k of pairs.keys()) {
    const [p, q] = k.split('\t');
    if (!nb.has(p)) nb.set(p, new Set());
    if (!nb.has(q)) nb.set(q, new Set());
    nb.get(p)!.add(q);
    nb.get(q)!.add(p);
  }
  const tri: string[] = [];
  for (const [a, ns] of nb) for (const b of ns) for (const c of ns) {
    if (a < b && b < c && nb.get(b)!.has(c)) tri.push([a, b, c].map((id) => name.get(id)).join('・'));
  }
  console.log(`\n三角形 ${tri.length}件: ${tri.join('、') || 'なし'}`);
}

// 距離
console.log(`線路沿いで測れた隣 ${track.stats.track}、直線にした隣 ${track.stats.fallbacks}`);
console.log('\n## 距離（営業キロとの比較）');
const idx = indexStations(stations, fixes);
const kmRows: string[] = [];
let kmOk = true;
const pct = (km: number, ref: number) => { const d = (km - ref) / ref * 100; return `${d >= 0 ? '+' : ''}${d.toFixed(1)}%`; };
for (const it of checkKm.items) {
  let km = 0, st = 0, bad = '';
  for (const seg of it.segments) {
    const r = traceSection(seg, idx, dist, (m) => { bad = m; });
    if (!r || !r.path) { bad ||= '全区間の指定は使えません'; break; }
    for (let i = 1; i < r.path.length; i++) {
      const a = idx.byId.get(r.path[i - 1])!, b = idx.byId.get(r.path[i])!;
      km += dist(a, b, r.net.line, r.net.company);
      st += straightDist(a, b);
    }
  }
  const ok = !bad && Math.abs((km - it.km) / it.km) <= 0.03;
  if (!ok) kmOk = false;
  kmRows.push(bad ? `| ${it.name} | ${it.km} | - | - | ${bad} | × |`
    : `| ${it.name} | ${it.km} | ${st.toFixed(1)}（${pct(st, it.km)}） | ${km.toFixed(1)}（${pct(km, it.km)}） | | ${ok ? '○' : '×'} |`);
}
console.log('| 区間 | 営業キロ | 直線の和 | 線路沿い | 備考 | 線路沿いで3%以内 |\n|---|---|---|---|---|---|\n' + kmRows.join('\n'));
add('確認用区間の距離のずれが3%以内（線路沿い）', kmOk, '距離の表');

console.log('\n## 確認項目\n| 項目 | 結果 | 内容 |\n|---|---|---|');
for (const [item, ok, detail] of rows) console.log(`| ${item} | ${ok ? '○' : '×'} | ${detail} |`);
