// /geo/all.json : すべての旅を重ねた地図（トップページ）
import type { APIRoute } from 'astro';
import { getResolvedTrips, routesBase, stationPageIds, tripsAsRoutes } from '../../lib/trip-data';

export const GET: APIRoute = async () => {
  const routes = tripsAsRoutes(await getResolvedTrips());
  const body = { routes, warnings: [], base: routesBase(routes, { pages: await stationPageIds() }) };
  return new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json; charset=utf-8' } });
};
