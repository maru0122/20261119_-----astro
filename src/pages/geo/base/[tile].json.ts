// /geo/base/<区画>.json : 背景の路線と駅（0.5度四方の区画。区画名は「経度/0.5 の整数部_緯度/0.5 の整数部」）
import type { APIRoute } from 'astro';
import { baseTile, baseTileKeys, stationPageIds } from '../../../lib/trip-data';

export function getStaticPaths() {
  return baseTileKeys().map((tile) => ({ params: { tile } }));
}

export const GET: APIRoute = async ({ params }) =>
  new Response(JSON.stringify(baseTile(params.tile!, await stationPageIds())), { headers: { 'Content-Type': 'application/json; charset=utf-8' } });
