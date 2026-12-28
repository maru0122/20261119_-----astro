import { defineCollection, reference, z } from 'astro:content';
import { glob } from 'astro/loaders';

// 旅人: src/content/travelers/<id>.md
const travelers = defineCollection({
  loader: glob({ pattern: '**/*.md', base: './src/content/travelers' }),
  schema: z.object({
    name: z.string(),
    kind: z.enum(['author', 'me', 'user']),
    description: z.string().optional(),
    sources: z.array(z.string()).optional(),
  }),
});

// 旅: src/content/trips/<id>.md（ファイル名が id・URL になる）
// 経路は CSV（旅1件 = CSV 1つ）。src/data/csv/ にあって Markdown が無い CSV も、自動で旅として扱う（公開。下書きにするなら md に draft: true）（src/lib/trips.ts）。
const trips = defineCollection({
  loader: glob({ pattern: '**/*.md', base: './src/content/trips' }),
  schema: z.object({
    title: z.string(),
    traveler: reference('travelers'),
    /** 公開 CSV の URL（http/https）か、src/data/csv/ 内のファイル名 */
    csv: z.string(),
    description: z.string().optional(),
    /** 省略時は CSV の date 列から出す。'YYYY-MM-DD' または 'YYYY-MM'（ぼかし可） */
    period: z.object({ start: z.string(), end: z.string().optional() }).optional(),
    ticket: z.string().optional(),
    /** 作家の旅の出典 */
    source: z.object({ book: z.string(), pages: z.string().optional() }).optional(),
    /** 「泊」にする駅名（区間の終点で、その駅に泊まった場合） */
    stays: z.array(z.string()).optional(),
    /** 下書き。true なら公開するビルドに出さない（npm run dev では出す） */
    draft: z.boolean().optional(),
  }),
});

export const collections = { travelers, trips };
