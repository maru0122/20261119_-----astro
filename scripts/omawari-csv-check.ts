// 大廻りツールの「CSV をコピー」の行を、本体の経路計算（src/lib/route-resolver.ts。読むだけ）で解けるか確かめる。
// 使い方: npm run build のあと  node scripts/omawari-csv-check.ts [dist/geo/omawari-graph.json]
// グラフのすべての辺（分岐駅〜分岐駅）と、隣どうしの駅（起点・終点が途中の駅のときの行）を、
// public/js/omawari.js の toCsv と同じ規則（csvBlankLine の駅は路線を空にする）で書いて解く。
// 本体の距離がツールの距離から大きく外れる行（別の道を選んだおそれ）も出す。
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { RouteResolver, rowsToRecords, pathLength, normStation, type RailFeature, type StationPoint } from '../src/lib/route-resolver.ts';

const graphFile = process.argv[2] || 'dist/geo/omawari-graph.json';
const g = JSON.parse(fs.readFileSync(path.resolve(graphFile), 'utf8'));
const name: Record<string, string> = {};
for (const s of g.stations) name[s.id] = s.name;
const fixes = g.csvFixes || { splitAt: [], blankLine: [] };
const same = (x: string, y: string) => normStation(x) === normStation(y);
// public/js/omawari.js の csvRows と同じ規則
function csvRows(line: string, a: string, b: string, names: string[]): [string, string, string, string][] {
  let pieces: [string, string][] = [[a, b]];
  for (const sp of fixes.splitAt) {
    if (sp.line !== line || !((same(a, sp.from) && same(b, sp.to)) || (same(a, sp.to) && same(b, sp.from)))) continue;
    const via = names.find((x) => same(x, sp.via));
    if (!via) continue;
    pieces = [[a, via], [via, b]];
    break;
  }
  return pieces.map(([p, q]) => {
    const free = fixes.blankLine.some((x: { line: string; station: string }) => x.line === line && (same(x.station, p) || same(x.station, q)));
    return [free ? '' : line, free ? '' : '東日本旅客鉄道', p, q];
  });
}

// 本体の trip-data.ts の loadCtx と同じデータ
const vctx = vm.createContext({});
for (const f of ['N02-20_RailroadSection.js', 'N02-20_Station.js', 'abandoned_railway.js', 'abandoned_station.js', 'extra-data.js']) {
  vm.runInContext(fs.readFileSync(path.resolve('public/data', f), 'utf8'), vctx, { filename: f });
}
const rail: RailFeature[] = vm.runInContext('railwayData', vctx).features;
const members: StationPoint[] = JSON.parse(fs.readFileSync(path.resolve('src/data/station-members.json'), 'utf8')).map(
  ([n, line, company, lng, lat, id]: [string, string, string, number, number, string]) => ({ name: n, line, company, lng, lat, id }),
);
const resolver = new RouteResolver(rail, members);

// 1区間（ツールの距離つき）を CSV の行にして本体で解き、本体の距離の合計を返す
interface Seg { kind: string; line: string; from: string; to: string; km: number; names: string[] }
const segs: Seg[] = [];
for (const e of g.edges) {
  const seq: string[] = [e.a, ...e.via, e.b].map((id: string) => name[id]);
  segs.push({ kind: '辺', line: e.line, from: seq[0], to: seq[seq.length - 1], km: e.km, names: seq });
  const kms = [0, ...e.viaKm, e.km];
  for (let i = 0; i + 1 < seq.length; i++) segs.push({ kind: '隣', line: e.line, from: seq[i], to: seq[i + 1], km: kms[i + 1] - kms[i], names: [seq[i], seq[i + 1]] });
}

const ng: string[] = [], far: string[] = [];
let ok = 0, rowCount = 0, freeCount = 0, splitCount = 0;
for (const s of segs) {
  const rows = csvRows(s.line, s.from, s.to, s.names);
  if (rows.length > 1) splitCount++;
  const label = `${s.kind} ${rows.map((r) => `${r[0] || '（路線を空に）'} ${r[2]}〜${r[3]}`).join(' ＋ ')}`;
  let km = 0, bad = false;
  for (const r of rows) {
    rowCount++;
    if (!r[0]) freeCount++;
    const [rec] = rowsToRecords([['route', 'line', 'company', 'from', 'to'], ['x', ...r]]);
    try {
      km += resolver.resolve(rec).reduce((t, p) => t + pathLength(p), 0) / 1000;
    } catch (e) {
      ng.push(`${label}：${(e as Error).message}`);
      bad = true;
    }
  }
  if (bad) continue;
  ok++;
  // 短い区間は誤差が大きいので 1km 以上だけ見る
  if (s.km >= 1 && (km > s.km * 1.25 || km < s.km * 0.8)) far.push(`${label}：本体 約${km.toFixed(1)}km / ツール 約${s.km.toFixed(1)}km`);
}
console.log(`グラフ ${graphFile}（${g.edges.length}辺）`);
console.log(`区間 ${segs.length}（辺 ${g.edges.length}、隣どうし ${segs.length - g.edges.length}）→ CSV ${rowCount}行: 解けた区間 ${ok}、解けない ${ng.length}、分けた ${splitCount}、路線を空にした行 ${freeCount}`);
for (const s of ng) console.log('  ✗', s);
console.log(`距離が大きく違う行（±20〜25%）: ${far.length}`);
for (const s of far) console.log('  △', s);
process.exitCode = ng.length ? 1 : 0;
