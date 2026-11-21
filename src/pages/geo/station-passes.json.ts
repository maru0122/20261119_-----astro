// /geo/station-passes.json : stationId ごとに、通った旅・日付・関わり方（board 乗車 / alight 下車 / transfer 乗換 / pass 通過 / stay 泊）
import type { APIRoute } from 'astro';
import { getStationPasses } from '../../lib/trip-data';

export const GET: APIRoute = async () =>
  new Response(JSON.stringify(await getStationPasses()), { headers: { 'Content-Type': 'application/json; charset=utf-8' } });
