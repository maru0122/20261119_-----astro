// /geo/trips/<id>.json : 旅の線（ビルド時に計算済み）。背景は /geo/base/ の区画から読み、year で年代表示する
import type { APIRoute } from 'astro';
import { getResolvedTrips, tripYear, type ResolvedTrip } from '../../../lib/trip-data';
import { liveUrl } from '../../../lib/trips';
import { SHOW_DRAFTS } from '../../../lib/site';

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
    year: tripYear(trip),
    live: SHOW_DRAFTS ? liveUrl(trip.entry) : undefined, // ライブ表示は自分用
    warnings: trip.warnings,
    routes: trip.routes,
  };
  return new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json; charset=utf-8' } });
};
