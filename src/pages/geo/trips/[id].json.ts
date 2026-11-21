// /geo/trips/<id>.json : 旅の線（ビルド時に計算済み）と、背景に使う周辺の路線・駅（旅の年に合わせる）
import type { APIRoute } from 'astro';
import { getResolvedTrips, routesBase, stationPageIds, tripYear, type ResolvedTrip } from '../../../lib/trip-data';
import { liveUrl } from '../../../lib/trips';

export async function getStaticPaths() {
  return (await getResolvedTrips()).map((trip) => ({ params: { id: trip.entry.id }, props: { trip } }));
}

export const GET: APIRoute = async ({ props }) => {
  const { trip } = props as { trip: ResolvedTrip };
  const year = tripYear(trip);
  const body = {
    id: trip.entry.id,
    title: trip.entry.title,
    traveler: trip.entry.traveler,
    period: trip.period,
    year,
    live: liveUrl(trip.entry),
    warnings: trip.warnings,
    routes: trip.routes,
    base: routesBase(trip.routes, { year, pages: await stationPageIds() }),
  };
  return new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json; charset=utf-8' } });
};
