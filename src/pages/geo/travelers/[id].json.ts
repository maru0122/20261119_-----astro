// /geo/travelers/<id>.json : 旅人の旅を全部重ねた地図（旅ごとに1色）。背景は /geo/base/ の区画から読む
import type { APIRoute } from 'astro';
import { getResolvedTrips, tripsAsRoutes } from '../../../lib/trip-data';
import { getTravelers } from '../../../lib/trips';

export async function getStaticPaths() {
  return [...(await getTravelers()).keys()].map((id) => ({ params: { id } }));
}

export const GET: APIRoute = async ({ params }) => {
  const body = { routes: tripsAsRoutes((await getResolvedTrips()).filter((t) => t.entry.traveler === params.id)), warnings: [] };
  return new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json; charset=utf-8' } });
};
