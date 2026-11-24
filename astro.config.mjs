// @ts-check
import { defineConfig } from 'astro/config';

// 公開先: https://e-shikumi-labo.com/railway-map/
//   サイト内の URL は src/lib/urls.ts の withBase() を通すこと（base が付く）。
//   dist/ の中身を、公開先の railway-map/ にそのまま置く。
export default defineConfig({
  output: 'static',
  site: 'https://e-shikumi-labo.com',
  base: '/railway-map',
});
