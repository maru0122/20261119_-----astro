# 鉄道旅マップ（Astro）

## 進め方
- 計画は PROJECT_PLAN.md。Step 単位で進め、完了条件を確かめてから次へ進む。終わった Step は PROJECT_PLAN.md に反映する。
- 守るべきルール（著作権・プライバシー・数えない・出典表示）は PROJECT_PLAN.md の「6. 守るべきルール」に従う。

## コマンド
- `npm run dev` / `npm run build`：どちらも先に `npm run build:data`（scripts/build-data.ts）が走る。
- .ts のスクリプトは Node 24 でそのまま実行する（`node scripts/x.ts`）。追加のパッケージは入れない。

## 触るときに気をつけるファイル
- public/data/ の N02-20_*.js と abandoned_*.js は「元のまま」のデータ。書き換えない。足りない線路・駅・航路は public/data/extra-data.js に追記する（本体もブラウザ版も同じファイルを読む）。
- public/js/routes.js は元のコード。経路計算のロジックを変えるときは、src/lib/route-resolver.ts と同じ修正を両方に入れる。
- src/lib/route-resolver.ts は routes.js からロジックを変えずに移したもの。結果（経路・距離）が変わる修正は、両方を直すか routes.js を廃止してから行う。
- 旅のページの出力が変わる変更をしたら、変更前後の `npm run build` の dist を比べて、意図しないページが変わっていないことを確かめる。

## 旅人のスプレッドシート（npm run sync）
- 旅人1人 = Google スプレッドシート1つ（タブ「プロフィール」「旅の一覧」＋旅ごとのタブ）。作り方は docs/sheet-template/README.md。
- 旅人の md（src/content/travelers/<id>.md）に spreadsheet を書くと、`npm run sync`（scripts/sync-sheets.ts）が gviz の CSV で取り込み、src/data/sheets/<旅人>.json と src/data/csv/<旅人>/<旅>.csv に書く（コミットする）。下書きは src/data/drafts/（.gitignore）。
- ビルドはネットに出ず、このキャッシュだけを読む（md の csv が URL の旅だけは、これまでどおりビルド時に取りに行く）。取り込みに失敗しても前のキャッシュは消さない。
- kind（author / me / user）は md だけで決める。シートのプロフィール（name / description / sources）は md より優先する。
- 同じ id の md の旅とシートの旅があれば md を使う。シートの旅の本文は src/content/notes/<旅のid>.md。
- 読み取りの共通部分は src/lib/sheets.ts（スクリプトとサイトの両方が使う。Astro に頼らない）。
- シートの路線候補と駅 ID は docs/sheet-template/lines-dropdown.gs（Apps Script）。駅マスタ.csv は `node scripts/station-master.ts` で作る（駅データを変えたら作り直す）。normStation を変えるときは .gs も直す。

## 旅の CSV
- リポジトリ内の CSV は src/data/csv/（public/ の外。公開サイトには出ない）。md の無い CSV は自動で旅になり公開される。下書きにするときは src/content/trips/ に md を作って draft: true を書く（ファイル名の「_」は下書きの印ではない）。
- 列 via（1 / true / via）の行は、CSV の次の行と1本の列車として、旅ページの道のりで1つの区間にまとめる（境目の駅は「通過」）。地図と経路の計算は行ごとのまま。via の読み取りは route-resolver.ts と public/js/routes.js の両方にある。

## 旅の写真
- シートの photo1〜photo5 列にファイル名か URL を、caption1〜caption5 列に説明を書くと、旅のページの「道のり」の区間に出る（src/lib/photos.ts）。
- 元の写真は photos-inbox/<旅のid>/ に置く（.gitignore。位置情報つきなのでコミットしない）。`node scripts/photos.ts <旅のid>` で public/photos/<旅のid>/ に縮小版（長辺640px と 320px、メタデータなし）を作り、そちらをコミットする。
- URL の写真はビルド時に取りに行かない。Google ドライブの共有リンクは縮小画像の URL に書き換える。
- 駅スタンプは「写真の1枚」として扱う。スタンプだけを集めた一覧や図鑑は作らない（PROJECT_PLAN.md 6章）。

## 東京近郊区間 大廻りルート検索（/omawari/）
- 計画と確認方法は OMAWARI_PLAN.md。ファイルは src/pages/omawari/、src/lib/omawari/、public/js/omawari*.js、public/css/omawari.css、data/omawari/。
- 近郊区間の範囲（data/omawari/kinko-tokyo.json）は JR東日本の公式の案内から書き写し、出典と確認日を書く。記憶で書かない。
- グラフづくりで失敗しても、ビルドを止めない（空のグラフと警告を出す）。
- 駅のデータ（stations.json など）や data/omawari/ を変えたら、次で確かめる：
  - `node scripts/omawari-check.ts`（グラフと距離の確認）
  - `node scripts/omawari-search-test.ts`（探索のテスト）
  - `npm run build` のあと `node scripts/omawari-csv-check.ts`（CSV を本体の経路計算で解けるか）
