// /sitemap.xml : 公開するページの一覧（検索エンジン向け）。/legacy/ と 404 は入れない
// robots.txt はドメインの直下（https://e-shikumi-labo.com/robots.txt）にしか置けないので、このサイトでは出さない。
// 検索エンジンには、robots.txt の Sitemap 行か Search Console からこの URL を知らせる。
import type { APIRoute } from 'astro';
import { getResolvedTrips, stationPageIds } from '../lib/trip-data';
import { getTravelers } from '../lib/trips';
import { stationUrl, topUrl, travelerUrl, tripUrl, tripsUrl, withBase } from '../lib/urls';

export const GET: APIRoute = async ({ site }) => {
  const paths = [
    topUrl(), tripsUrl(), withBase('travelers/'), withBase('about/'), withBase('credits/'),
    withBase('privacy/'), withBase('updates/'), withBase('omawari/'),
    ...(await getResolvedTrips()).map((t) => tripUrl(t.entry.id)),
    ...[...(await getTravelers()).keys()].map(travelerUrl),
    ...[...(await stationPageIds())].sort().map(stationUrl),
  ];
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const body = '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
    + paths.map((p) => `  <url><loc>${esc(new URL(p, site).href)}</loc></url>`).join('\n')
    + '\n</urlset>\n';
  return new Response(body, { headers: { 'Content-Type': 'application/xml; charset=utf-8' } });
};
