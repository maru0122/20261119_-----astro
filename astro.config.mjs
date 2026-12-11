// @ts-check
import { defineConfig } from 'astro/config';

// 公開先: https://railway.e-shikumi-labo.com/（GitHub Pages、サブドメイン。DNS はお名前.com の CNAME）
//   サイト内の URL は src/lib/urls.ts の withBase() を通すこと（base が付く）。
//   dist/ の中身が、そのままドメインの直下に置かれる。
export default defineConfig({
  output: 'static',
  site: 'https://railway.e-shikumi-labo.com',
  base: '/',
});
