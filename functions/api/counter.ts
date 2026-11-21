// トップページの訪問者カウンターの API（Cloudflare Pages Functions）。
// KV の名前空間を COUNTER という名前でバインドする（Pages の設定 → Functions → KV namespace bindings）。
//   GET  /api/counter … 今の数を返す
//   POST /api/counter … 1つ数えてから返す（1日1回の制限はブラウザ側）
// KV は同時に書かれると数え漏れることがあるが、雰囲気の数なので気にしない。
interface Env {
  COUNTER?: { get(key: string): Promise<string | null>; put(key: string, value: string): Promise<void> };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

export const onRequest = async ({ request, env }: { request: Request; env: Env }) => {
  if (!env.COUNTER) return json({ count: null }, 503);
  let count = Number(await env.COUNTER.get('top')) || 0;
  if (request.method === 'POST') {
    count += 1;
    await env.COUNTER.put('top', String(count));
  } else if (request.method !== 'GET') {
    return json({ error: 'method not allowed' }, 405);
  }
  return json({ count });
};
