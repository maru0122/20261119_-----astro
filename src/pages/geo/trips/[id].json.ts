// /geo/trips/<id>.json : 旅の線（ビルド時に計算済み）と、背景に使う周辺の路線・駅
import type { APIRoute } from 'astro';
import { getResolvedTrips, tripBase, type ResolvedTrip } from '../../../lib/trip-data';
import { liveUrl, tripPageUrl } from '../../../lib/trips';

export async function getStaticPaths() {
  return (await getResolvedTrips()).map((trip) => ({ params: { id: trip.entry.id }, props: { trip } }));
}

export const GET: APIRoute = ({ props }) => {
  const { trip } = props as { trip: ResolvedTrip };
  const body = {
    id: trip.entry.id,
    title: trip.entry.title,
    traveler: trip.entry.traveler,
    period: trip.period,
    page: tripPageUrl(trip.entry.id),
    live: liveUrl(trip.entry),
    warnings: trip.warnings,
    routes: trip.routes,
    base: tripBase(trip),
  };
  return new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json; charset=utf-8' } });
};
