// @ts-check
import { defineConfig } from 'astro/config';

// デプロイ先に合わせて設定する。
//   例) GitHub Pages: site: 'https://<user>.github.io', base: '/<repo>'
export default defineConfig({
  output: 'static',
  // site: 'https://example.com',
  // base: '/railway-map',
});
