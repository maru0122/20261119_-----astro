// /updates.xml : 更新履歴の Atom フィード（src/data/updates.json から作る）
import type { APIRoute } from 'astro';
import updates from '../data/updates.json';
import { SITE } from '../lib/site';
import { topUrl, withBase } from '../lib/urls';

export const GET: APIRoute = ({ site }) => {
  const abs = (p: string) => new URL(p, site).href;
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const ts = (d: string) => `${d}T00:00:00+09:00`;
  const self = abs(withBase('updates.xml'));
  const page = abs(withBase('updates/'));
  const entries = updates.map((u, i) => [
    '  <entry>',
    `    <id>${esc(`${page}#${u.date}-${updates.length - i}`)}</id>`,
    `    <title>${esc(u.text)}</title>`,
    `    <updated>${ts(u.date)}</updated>`,
    `    <link href="${esc(page)}" />`,
    '  </entry>',
  ].join('\n'));
  const body = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<feed xmlns="http://www.w3.org/2005/Atom" xml:lang="ja">',
    `  <title>${esc(SITE.name)} 更新履歴</title>`,
    `  <id>${esc(self)}</id>`,
    `  <link rel="self" href="${esc(self)}" />`,
    `  <link href="${esc(abs(topUrl()))}" />`,
    `  <updated>${ts(updates[0]?.date ?? '2026-01-01')}</updated>`,
    `  <author><name>${esc(SITE.name)}</name></author>`,
    ...entries,
    '</feed>',
    '',
  ].join('\n');
  return new Response(body, { headers: { 'Content-Type': 'application/atom+xml; charset=utf-8' } });
};
