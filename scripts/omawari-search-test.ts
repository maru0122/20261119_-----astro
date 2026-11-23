// 大廻りの探索（public/js/omawari-worker.js）の確認（OMAWARI_PLAN.md O-2）。ビルドには使わない。
//   node scripts/omawari-search-test.ts [秒数]   （近い2駅の探索の制限時間。既定 10）
// 1. 手で数えた小さな例と合うか
// 2. 小さな例で、駅単位の総当たり（探索とは別の実装）と上位の距離が合うか
// 3. すべての候補の検算（同じ駅を二度通らない、近郊区間の外に出ない、除外路線を通らない、距離の合計）
// 4. 近い2駅（北小金→馬橋）の最長ルートの探索時間
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { buildGraph, makeTrackDist, normStation, type OmawariGraph } from '../src/lib/omawari/build-graph.ts';

const readJson = (f: string) => JSON.parse(fs.readFileSync(path.resolve(f), 'utf8'));
const graph: OmawariGraph = buildGraph(
  readJson('src/data/stations.json'), readJson('data/omawari/kinko-tokyo.json'),
  makeTrackDist(readJson('src/data/lines.geojson').features).dist, readJson('data/omawari/edge-fixes.json'),
);
const ctx: any = vm.createContext({});
vm.runInContext(fs.readFileSync(path.resolve('public/js/omawari-worker.js'), 'utf8'), ctx);
const OS = ctx.OmawariSearch;

const idOf = (n: string) => {
  const s = graph.stations.find((x) => normStation(x.name) === normStation(n));
  if (!s) throw new Error(`駅が無い: ${n}`);
  return s.id;
};
const nameOf = new Map(graph.stations.map((s) => [s.id, s.name]));
const fmtRoute = (r: any) => r.legs.map((l: any) => `${l.line} ${nameOf.get(l.from)}▶${nameOf.get(l.to)}`).join(' / ');
const exceptLines = (keep: string[]) => graph.lines.filter((l) => !keep.includes(l));

// ---- 駅単位のグラフ（検算と総当たり用。探索のコードは使わない） ----
const hop = new Map<string, { line: string; km: number }>();
const hopKey = (a: string, b: string) => (a < b ? `${a}\t${b}` : `${b}\t${a}`);
for (const e of graph.edges) {
  const st = [e.a, ...e.via, e.b], cum = [0, ...e.viaKm, e.km];
  for (let i = 1; i < st.length; i++) hop.set(hopKey(st[i - 1], st[i]), { line: e.line, km: cum[i] - cum[i - 1] });
}
const inArea = new Set(graph.stations.map((s) => s.id));

function verify(r: any, from: string, to: string, exclude: string[]): string[] {
  const bad: string[] = [];
  const st: string[] = r.stations;
  if (st[0] !== from) bad.push('起点が違う');
  if (st[st.length - 1] !== to) bad.push('終点が違う');
  if (new Set(st).size !== st.length) bad.push(`同じ駅を二度通る: ${st.filter((x, i) => st.indexOf(x) !== i).map((x) => nameOf.get(x)).join('、')}`);
  const out = st.filter((x) => !inArea.has(x));
  if (out.length) bad.push(`近郊区間の外の駅: ${out.join('、')}`);
  let km = 0;
  for (let i = 1; i < st.length; i++) {
    const h = hop.get(hopKey(st[i - 1], st[i]));
    if (!h) { bad.push(`隣でない: ${nameOf.get(st[i - 1])}〜${nameOf.get(st[i])}`); continue; }
    if (exclude.includes(h.line)) bad.push(`除外路線を通る: ${h.line}`);
    km += h.km;
  }
  if (Math.abs(km - r.km) > 0.01) bad.push(`距離の合計が違う: ${km.toFixed(3)} と ${r.km.toFixed(3)}`);
  const legSt = r.legs.flatMap((l: any, i: number) => (i ? l.stations.slice(1) : l.stations));
  if (legSt.join() !== st.join()) bad.push('路線ごとの区間と駅の並びが合わない');
  const legKm = r.legs.reduce((a: number, l: any) => a + l.km, 0);
  if (Math.abs(legKm - r.km) > 0.01) bad.push('路線ごとの距離の合計が合わない');
  return bad;
}

/** 駅単位の総当たり：同じ駅を二度通らない道をすべて数え、距離の長い順に返す */
function bruteForce(from: string, to: string, exclude: string[], limit = 2_000_000): number[] {
  const nb = new Map<string, [string, number][]>();
  for (const [k, h] of hop) {
    if (exclude.includes(h.line)) continue;
    const [a, b] = k.split('\t');
    if (!nb.has(a)) nb.set(a, []);
    if (!nb.has(b)) nb.set(b, []);
    nb.get(a)!.push([b, h.km]);
    nb.get(b)!.push([a, h.km]);
  }
  const seen = new Set([from]);
  const out: number[] = [];
  const go = (u: string, len: number) => {
    if (out.length > limit) throw new Error('総当たりの道が多すぎます');
    if (u === to) { out.push(len); return; }
    for (const [v, w] of nb.get(u) || []) {
      if (seen.has(v)) continue;
      seen.add(v);
      go(v, len + w);
      seen.delete(v);
    }
  };
  go(from, 0);
  return out.sort((a, b) => b - a);
}

let allOk = true;
const rows: string[] = [];
const report = (item: string, ok: boolean, detail: string) => {
  if (!ok) allOk = false;
  rows.push(`| ${item} | ${ok ? '○' : '×'} | ${detail} |`);
};
let verified = 0, verifyFail: string[] = [];
const run = (from: string, to: string, exclude: string[], opts: any = {}) => {
  const msg = { from: idOf(from), to: idOf(to), exclude, ...opts };
  const res = OS.run(graph, msg);
  for (const r of [...(res.candidates || []), ...(res.shortest ? [res.shortest] : [])]) {
    const bad = verify(r, msg.from, msg.to, exclude);
    verified++;
    if (bad.length) verifyFail.push(`${from}→${to}: ${bad.join(' / ')}`);
  }
  return res;
};

console.log(`グラフ: 駅 ${graph.stations.length}、分岐駅 ${graph.nodes.length}、辺 ${graph.edges.length}、警告 ${graph.warnings.length}`);

// 1. 手で数えた例：品川→田端、山手線・東海道線・東北線だけ。
//    品川から出る道は 山手線（西側）、東海道線（東京方面）、東海道線（川崎・品鶴線方面）。
//    川崎・品鶴線方面は鶴見で輪になって品川に戻るか、羽沢横浜国大で行き止まりなので、田端へは行けない。
//    東京から東北線で上野へ。上野からは ①日暮里・田端 ②尾久・赤羽・王子・田端 の2通り。黒磯方面は行き止まり。
//    → 道は3本：山手線、東海道線＋東北線（日暮里経由）、東海道線＋東北線（尾久・赤羽・王子経由）
{
  const ex = exceptLines(['山手線', '東海道線', '東北線']);
  const res = run('品川', '田端', ex, { overlap: 2, k: 10 });
  const bf = bruteForce(idOf('品川'), idOf('田端'), ex);
  const got = res.candidates.map((r: any) => r.km);
  const ok = res.status === 'complete' && got.length === 3 && bf.length === 3 && got.every((x: number, i: number) => Math.abs(x - bf[i]) < 1e-6);
  report('手で数えた例 品川→田端（山手線・東海道線・東北線だけ）：道は3本', ok,
    `探索 ${got.length}本 [${got.map((x: number) => x.toFixed(1)).join(', ')}]、総当たり ${bf.length}本。1件目: ${fmtRoute(res.candidates[0])}`);
}

// 2. 総当たりとの突き合わせ（似た候補を外す処理は止めて、上位 k 件の距離を比べる）
const small: [string, string, string[]][] = [
  ['新宿', '東京', ['山手線', '中央線', '東北線', '東海道線', '総武線', '京葉線', '武蔵野線']],
  ['立川', '川崎', ['南武線', '中央線', '山手線', '東海道線', '横浜線', '武蔵野線', '青梅線', '八高線']],
  ['大宮', '千葉', ['東北線', '東北線（埼京線）', '武蔵野線', '常磐線', '総武線', '京葉線', '成田線', '外房線', '内房線', '山手線', '赤羽線（埼京線）']],
  ['横浜', '八王子', ['東海道線', '横浜線', '相模線', '南武線', '中央線', '根岸線', '横須賀線', '武蔵野線']],
];
for (const [from, to, keep] of small) {
  const ex = exceptLines(keep);
  const k = 20;
  const res = run(from, to, ex, { overlap: 2, k, timeLimitMs: 60000 });
  const bf = bruteForce(idOf(from), idOf(to), ex);
  const got = res.candidates.map((r: any) => r.km);
  const want = bf.slice(0, k);
  const ok = res.status === 'complete' && got.length === want.length && got.every((x: number, i: number) => Math.abs(x - want[i]) < 1e-6);
  report(`総当たりと一致 ${from}→${to}（${keep.length}路線）`, ok,
    `道 ${bf.length}本、上位${want.length}件の距離が${ok ? '一致' : `不一致 探索[${got.slice(0, 3).map((x: number) => x.toFixed(1))}] 総当たり[${want.slice(0, 3).map((x) => x.toFixed(1))}]`}。最長 約${(got[0] ?? 0).toFixed(1)}km`);
}

// エラーのとき
{
  const r1 = OS.run(graph, { from: idOf('新宿'), to: idOf('新宿'), exclude: [] });
  const r2 = OS.run(graph, { from: idOf('新宿'), to: '存在しない駅', exclude: [] });
  const r3 = OS.run(graph, { from: idOf('北小金'), to: idOf('馬橋'), exclude: ['常磐線'] });
  // 日光線は宇都宮で東北線にしかつながらない
  const r4 = OS.run(graph, { from: idOf('日光'), to: idOf('東京'), exclude: ['東北線'] });
  report('起点と終点が同じ／区間の外／路線を除外／道が無い', r1.code === 'same' && r2.code === 'notInArea' && r3.code === 'excluded' && r4.status === 'noPath',
    `${r1.code} / ${r2.code} / ${r3.code} / ${r4.status}`);
}

// Web Worker としてメッセージで動くか（importScripts / postMessage を持つ模擬の環境で）
{
  const posted: any[] = [];
  const wctx: any = vm.createContext({ importScripts() {}, postMessage: (m: any) => posted.push(m) });
  wctx.self = wctx;
  vm.runInContext(fs.readFileSync(path.resolve('public/js/omawari-worker.js'), 'utf8'), wctx);
  wctx.onmessage({ data: { type: 'search', graph, from: idOf('品川'), to: idOf('田端'), exclude: exceptLines(['山手線', '東海道線', '東北線']) } });
  const done = posted.find((m) => m.type === 'done');
  report('Worker のメッセージで探索できる', !!done && done.result.status === 'complete' && done.result.candidates.length === 3,
    done ? `${done.result.status}、候補${done.result.candidates.length}件、${done.result.message}` : 'done が来ない');
}

// 4. 近い2駅の最長ルート
const sec = Number(process.argv[2] || 10);
console.log(`\n## 近い2駅の最長ルート（制限時間 ${sec}秒）`);
for (const [from, to] of [['北小金', '馬橋'], ['新宿', '代々木']]) {
  const t0 = Date.now();
  let progressCount = 0;
  const prep = OS.prepare(graph, idOf(from), idOf(to), []);
  const res = OS.search(prep, { timeLimitMs: sec * 1000 }, () => { progressCount++; });
  for (const r of res.candidates) {
    const bad = verify(r, idOf(from), idOf(to), []);
    verified++;
    if (bad.length) verifyFail.push(`${from}→${to}: ${bad.join(' / ')}`);
  }
  const p = res.progress;
  console.log(`${from}→${to}: ${res.status}（${((Date.now() - t0) / 1000).toFixed(1)}秒）、点 ${prep.ids.length}、調べた点 ${p.steps.toLocaleString()}、見つけた道 ${p.pathsFound.toLocaleString()}、枝切り ${p.pruned.toLocaleString()}、途中経過 ${progressCount}回`);
  res.candidates.forEach((r: any, i: number) => console.log(`  候補${i + 1}: 約${r.km.toFixed(1)}km、${r.lines.length}路線、乗り換え${r.transfers}回、${r.stations.length}駅`));
  console.log(`  1件目: ${fmtRoute(res.candidates[0])}`);
  console.log(`  最短: 約${res.shortest.km.toFixed(1)}km ${fmtRoute(res.shortest)}`);
  report(`${from}→${to} が制限時間で止まる（または終わる）`, (Date.now() - t0) / 1000 < sec + 2 && res.candidates.length > 0,
    `${res.status === 'complete' ? 'すべて調べた' : '打ち切り'}、最長 約${res.candidates[0].km.toFixed(1)}km、候補${res.candidates.length}件`);
}

report('すべての候補の検算', verifyFail.length === 0, `${verified}件を検算、失敗 ${verifyFail.length}件${verifyFail.length ? `: ${verifyFail.slice(0, 3).join(' ／ ')}` : ''}`);

console.log('\n## 確認項目\n| 項目 | 結果 | 内容 |\n|---|---|---|\n' + rows.join('\n'));
process.exitCode = allOk ? 0 : 1;
