// /geo/all.json : すべての旅を重ねた地図（トップページ）。背景は /geo/base/ の区画から読む
import type { APIRoute } from 'astro';
import { getResolvedTrips, tripsAsRoutes } from '../../lib/trip-data';

export const GET: APIRoute = async () => {
  const body = { routes: tripsAsRoutes(await getResolvedTrips()), warnings: [] };
  return new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json; charset=utf-8' } });
};
