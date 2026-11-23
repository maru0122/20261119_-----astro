
# このブランチ（feature/omawari）のルール
- 東京近郊区間の大廻りルート検索ツールだけを作る。計画は OMAWARI_PLAN.md。Step 単位で進め、完了条件を確かめてから次へ進む。
- 既存のファイルは変更しない。読むのはよい（src/data/stations.json、/geo/base/*.json、Base.astro、tokens.css など）。
- package.json、PROJECT_PLAN.md、scripts/build-data.ts、src/lib/route-resolver.ts、public/js/trip-map.js は触らない。
- src/pages/index.astro は O-6 でリンクを足すときだけ触る。
- グラフづくりで失敗しても、ビルドを止めない（空のグラフと警告を出す）。
- 近郊区間の範囲は JR東日本の公式の案内から書き写し、出典と確認日を書く。記憶で書かない。
