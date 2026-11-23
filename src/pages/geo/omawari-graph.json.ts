// /geo/omawari-graph.json : 大廻りルート検索の分岐駅グラフ（OMAWARI_PLAN.md 4.2）
// グラフづくりで失敗してもビルドは止めない。空のグラフと警告を返す。
import type { APIRoute } from 'astro';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildGraph, emptyGraph, makeTrackDist, straightDist,
  type DistFn, type EdgeFixes, type KinkoDef, type OmawariGraph, type StationRecord,
} from '../../lib/omawari/build-graph';

const readJson = (f: string) => JSON.parse(fs.readFileSync(path.resolve(f), 'utf8'));

function makeGraph(): OmawariGraph {
  let def: KinkoDef;
  try {
    def = readJson('data/omawari/kinko-tokyo.json');
  } catch (e) {
    return emptyGraph('', [`近郊区間の定義を読めませんでした: ${(e as Error).message}`]);
  }
  try {
    const extra: string[] = [];
    const stations: StationRecord[] = readJson('src/data/stations.json');
    let fixes: EdgeFixes = {};
    try { fixes = readJson('data/omawari/edge-fixes.json'); } catch (e) { extra.push(`隣の駅の補正を読めませんでした: ${(e as Error).message}`); }
    let dist: DistFn = straightDist;
    try { dist = makeTrackDist(readJson('src/data/lines.geojson').features).dist; } catch (e) { extra.push(`線路の形を読めないので直線距離にしました: ${(e as Error).message}`); }
    const g = buildGraph(stations, def, dist, fixes);
    g.warnings.push(...extra);
    return g;
  } catch (e) {
    return emptyGraph(def?.asOf || '', [`グラフを作れませんでした: ${(e as Error).message}`]);
  }
}

export const GET: APIRoute = async () => {
  const g = makeGraph();
  for (const w of g.warnings) console.warn(`[omawari] ${w}`);
  return new Response(JSON.stringify(g), { headers: { 'Content-Type': 'application/json; charset=utf-8' } });
};
