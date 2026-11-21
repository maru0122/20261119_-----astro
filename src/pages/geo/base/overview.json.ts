// /geo/base/overview.json : 全国の概略図（引いた表示用、約400mで簡略化）と区画の一覧
import type { APIRoute } from 'astro';
import { baseOverview } from '../../../lib/trip-data';

export const GET: APIRoute = () =>
  new Response(JSON.stringify(baseOverview()), { headers: { 'Content-Type': 'application/json; charset=utf-8' } });
