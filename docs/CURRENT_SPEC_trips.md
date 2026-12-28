# 鉄道旅マップ：旅人と旅程の更新方法（現状仕様）

作成日 2026-12-27。この文書は、旅人・旅程の更新方法を見直すために、いまの仕様を他の AI に渡す目的で書いた。提案を求めたいのは「10. 見直したい点」。

## 1. サイトの概要
- 日本の鉄道の旅の記録を、地図と駅のページにまとめる個人のサイト（公開：https://railway.e-shikumi-labo.com/）。
- Astro 5 の**静的出力**。サーバー側の処理は無い（GitHub Pages）。データベースも無い。
- 公開の仕組み：GitHub の `main` に push する → GitHub Actions（`.github/workflows/deploy.yml`）が `npm run build` を実行 → `dist/` を GitHub Pages に配信。Actions の画面から手動実行（`workflow_dispatch`）もできる。定時の実行は**まだ無い**。
- 駅・路線の背景データは、国土数値情報（N02 鉄道、N05 廃線）。`npm run build:data`（`scripts/build-data.ts`）が `src/data/stations.json`（名寄せ済みの駅グループ）と `src/data/lines.geojson` を作り、`npm run build` の前に毎回走る。

## 2. 用語
- **旅人（traveler）**：旅の持ち主。種類は `author`（作家。実在の鉄道紀行作家の経路を事実だけ載せる）、`me`（管理人）、`user`（一般の投稿者。**まだ 1 人もいない**）。
- **旅（trip）**：1 回の旅。経路は **CSV 1つ**で表す。
- **区間（leg）**：CSV の 1 行。1 つの路線の、起点から終点まで。
- **経路（route）**：CSV の `route` 列が同じ区間のまとまり。日付が無い旅では、これが「日」の見出しになる。

## 3. 旅人の更新方法
- 1 人 = 1 ファイル `src/content/travelers/<id>.md`（YAML の front matter だけ。`<id>` が URL になる）。
- 項目（`src/content.config.ts` の zod）：`name`（必須）、`kind`（`author` | `me` | `user`、必須）、`description`（任意）、`sources`（任意、出典の文字列の配列）。
- いまの旅人は 2 人：`me`（自分、管理人）、`miyawaki`（宮脇俊三、`author`）。
- 旅人を増やす = md ファイルを手で足してコミット・push。画面や API からは足せない。
- 旅人のページ：`/travelers/`（一覧）、`/travelers/<id>/`（その人の旅と、全旅を重ねた地図）。

## 4. 旅の更新方法
### 4.1 旅の登録（2 通り）
1. `src/content/trips/<id>.md` を書く（ファイル名が旅の id、URL は `/trips/<id>/`）。
2. md が無くても、`src/data/csv/*.csv` を置くと自動で旅になる（id = ファイル名、題 = ファイル名、旅人 = `me`、公開）。下書きにするには md を作って `draft: true`（ファイル名の `_` は下書きの印ではない）。

### 4.2 md の front matter
| 項目 | 必須 | 内容 |
|---|---|---|
| `title` | ○ | 旅の題 |
| `traveler` | ○ | 旅人の id（参照。存在しなければビルドエラー） |
| `csv` | ○ | 公開 CSV の URL（http/https）か、`src/data/csv/` 内のファイル名 |
| `description` | | 説明文 |
| `period` | | `{ start, end? }`。`'YYYY-MM-DD'` か `'YYYY-MM'`。省略すると CSV の `date` 列から自動で出す |
| `ticket` | | 切符の説明（例：最長片道切符） |
| `source` | | 作家の旅の出典 `{ book, pages? }` |
| `stays` | | 「泊」にする駅名の配列（区間の終点で、その駅に泊まった場合） |
| `draft` | | `true` なら公開ビルドに出さない（`npm run dev` では出る。判定は `src/lib/site.ts` の `SHOW_DRAFTS = import.meta.env.DEV`） |

md の本文（front matter の下）は、旅ページに文章として出る。

### 4.3 経路データ（CSV）の置き場所は 2 通り
- **Google スプレッドシートの「ウェブに公開」した CSV の URL**を `csv` に書く（現在の旅の多く。例：`…/pub?gid=0&single=true&output=csv`）。
- **リポジトリ内の CSV**（`src/data/csv/`。`public/` の外なので公開サイトには出ない）。`csv` にファイル名を書く。

### 4.4 CSV の列
見出し行は必須。列の順は自由、無い列は空として扱う。見出しは英語でも日本語でもよい（`src/lib/route-resolver.ts` の `HEADER_ALIAS`）。

| 列 | 別名 | 意味 |
|---|---|---|
| `route` | 経路、経路名 | 区間のまとまりの名前。日付が無い行は、これで日ごとにまとめる |
| `line` | 路線、路線名 | 路線名（例：鹿児島線）。**列車名は不可**（「つばめ」は line として見つからない） |
| `company` | 事業者、会社 | 同名の路線を区別する（空でよい） |
| `from` / `to` | 起点、終点 | 駅名。「駅」の有無、ヶ/ケ、空白の違いは吸収する |
| `date` | 年月日、日付 | `2026/11/20`、`1994-08-26` など。ぼかし（年月のみ）も可 |
| `dep` / `arr` | 発車時刻、到着時刻 | `9:05`、`0905`、`9時5分`、全角、`25:10` を受け付ける。「出発」「到着」の見出しは from/to の別名なので、時刻には使えない |
| `comment` | コメント、備考、メモ | 区間のコメント。地図に付箋、道のりに文章で出る |
| `color` | 色 | 区間の色。無ければ経路ごとにパレットから自動 |
| `user1` / `user2` | ユーザ名1/2 | 元のプロトタイプ由来の列。読み込むが、いまのページには出していない |
| `invalid` | 無効判定、無効、skip | `1` の行は読み込まない |
| `via` | 経由、直通、継続 | `1` / `true` / `via` の行は、次の行と1本の列車。旅ページの道のりで1つの区間にまとめる（時刻は先頭の発〜最後の着、コメント・写真は全部）。境目の駅は「通過」。経路の計算は行ごと |
| `photo1`〜`photo5` | 写真1〜5 | ファイル名か画像の URL |
| `caption1`〜`caption5` | 説明1〜5、写真1の説明… | 各写真の説明（photo と別の列） |

### 4.5 経路の決まり方（行ごと。`src/lib/route-resolver.ts`、ブラウザ版 `public/js/routes.js` と同じロジックを両方に保つ）
1. `line` あり・`from`/`to` なし → その路線の**全線**。
2. `line` あり・`from`/`to` あり → その路線の中で、起点から終点までの最短経路（ダイクストラ）。
3. `line` あり・片側だけ → もう一方は路線の最遠端。
4. `line` なし・`from`/`to` あり → **全国の線路網での最短経路**（新幹線は除く）。乗り換えがあっても 1 行で書ける。
- 駅名が路線に見つからない、駅の近くに線路データが無い（1km 超）、つながっていない → その行は描かれず、**ビルドのログに警告が出るだけで、ページには出ない**。
- `line` を省くと、意図しない路線（例：新宿→千葉が都営新宿線経由）を通ることがある。
- 旧駅名・旧路線名（国鉄時代の名前）との対応は無い。
- 背景データに開業年が無いので、昔の旅でも新しい路線（新幹線など）が背景に出る。2020年以降の廃止が「現役」として残っているものもある。足りない線路・駅・航路は `public/data/extra-data.js` に追記して補う。

### 4.6 ビルド時の処理（`src/lib/trip-data.ts` の `getResolvedTrips`）
- 旅ごとに CSV を読み（公開 CSV はビルド時に `fetch`、30 秒でタイムアウト）、行ごとに経路を解く。
- 出力：旅ごとの地図 JSON（`/geo/trips/<id>.json`）、旅人ごとの JSON、全旅の JSON（`/geo/all.json`）、**駅を通った旅人の一覧**（`/geo/station-passes.json`）。
- 経路上 150m 以内の駅を「通った駅」とし、役割を付ける：乗車 / 下車 / 乗換 / 通過 / 泊（`stays`）。
- 旅ページ（`/trips/<id>/`）、駅ページ（`/stations/<駅id>/`、「この駅を通った旅人」と、年代順の日付印）、旅人ページ、全体の地図（トップ）がこの結果から作られる。
- 期間は `period`（front matter）を優先し、無ければ CSV の `date` の最小〜最大から出す。

## 4.7 旅人のスプレッドシート（2026-12-28 追加）
- 旅人1人 = Google スプレッドシート1つ。タブ「プロフィール」（項目・値）、「旅の一覧」（id・sheet・title・start・end・ticket・description・stays・draft・book・pages）、旅ごとのタブ（経路）。作り方は `docs/sheet-template/README.md`。
- 旅人の md に `spreadsheet`（ブラウザの URL）を書き、`npm run sync` で gviz の CSV を取り込む。公開分は `src/data/sheets/<旅人>.json`・`src/data/csv/<旅人>/<旅>.csv`（コミット）、下書きは `src/data/drafts/`（コミットしない）。
- ビルドはキャッシュだけを読む。取得に失敗しても前のキャッシュが残る。`kind` は md だけで決める。同じ id の md があれば md を使う。シートの旅の本文は `src/content/notes/<id>.md`。

## 5. 写真
- シートの `photoN` にファイル名か URL、`captionN` に説明を書く（1 区間 5 枚まで）。
- ファイル名の場合：元の写真を `photos-inbox/<旅のid>/`（.gitignore。位置情報つきなのでコミットしない）に置き、`node scripts/photos.ts <旅のid>` で `public/photos/<旅のid>/` に縮小版（長辺 640px と 320px、メタデータ削除）を作ってコミットする。
- URL の場合：そのまま使う。Google ドライブの共有リンクは縮小画像の URL に書き換える。ビルド時には取りに行かない。
- 旅ページの区間ごとに小さな写真が並び、押すと拡大。

## 6. 下書きと公開の切り替え
- md の `draft: true` → 公開しない。`npm run dev` でだけ見える。
- **注意**：下書きにしても、`public/` 下のファイル（写真）は公開のまま。Google シートの公開 CSV の URL も、誰でも開ける。リポジトリ内の CSV（`src/data/csv/`）は公開されない。

## 7. 更新が公開サイトに出るまで
| 変えるもの | 手順 | 反映 |
|---|---|---|
| Google シートの内容 | シートを直す → GitHub の Actions で「Run workflow」（数分待ってから。Google の公開 CSV に反映の遅れがある） | 1〜2 分 |
| md（旅・旅人）、`src/data/csv/` | 編集 → コミット → push | push で自動ビルド、1〜2 分 |
| 更新履歴（`src/data/updates.json`） | 手で書く（新しい順）。トップと `/updates/`、`/updates.xml` に出る | 同上 |
- 手元での確認：`npm run dev`（下書きも見える）、`npm run build` → `npm run preview`（公開と同じ）。シートの修正を確かめるには、再ビルドが必要。
- 公開に必要なのは、リポジトリの編集権限（GitHub の push）だけ。管理人以外が旅を足す経路は、まだ無い。

## 8. 一般の人の投稿（計画だけ。未実装）
`PROJECT_PLAN.md` の Step 6〜8。段階は次のとおり。
- Step 6：「試す」ページ（保存しない。書くとその場で地図に線が出て、他の旅人と重なる駅が出る）＋外部の投稿フォーム（Google フォームなど）＋管理者が手作業で CSV と md にしてコミット＋定時ビルド。旅人の `kind` は `user`。
- Step 7：受付を自動化（サーバー側の保存、管理者の承認画面、編集用の秘密の URL）。**静的配信だけの GitHub Pages では、この部分に別のサーバー（Cloudflare Workers など）が要る**。
- Step 8：旅の入力画面（路線と駅を選ぶ）、一般ユーザーの写真。
- 投稿が前提とするプライバシー機能（起点・終点の駅を伏せる、日付をぼかす）は、**まだ実装されていない**。

## 9. 守るべきルール（PROJECT_PLAN.md 6章より）
- 作家の旅は経路（事実）だけ。本文の引用は短く、出典とページを添える。本の写真は載せない。
- 駅スタンプを集めた一覧や図鑑は作らない（写真の 1 枚として扱う）。
- 数えない（いいね、ランキング、達成率、訪問者数の表示）。
- データの出典表示（国土数値情報、地理院タイル）。廃線データ（N05）は非商用に限る。
- プライバシー：日付をぼかせる、写真の位置情報は削除。
- 追加のパッケージを入れない方針（Node 24 で `.ts` を直接実行）。

## 10. 見直したい点（検討してほしいこと）
現状の弱点として、作成者から見えるもの：
1. **旅の追加が md の手編集**。旅人・旅を増やすたびに、コミットと push が要る。管理人以外には開かれていない。
2. **経路の指定が難しい1**：路線名と駅名を正確に書く必要がある。列車名や旧名は通らない。`line` を省くと意図しない経路になることがある。
3. **経路の指定が難しい2**：複数路線をまたぐ一本の列車を設定することができない。（行を分ける必要がある）→ 2026-12-28 に `via` 列で対応済み（4.4）。
4. **公開 CSV の URL が md に直接書かれている**（シートの持ち主が変わる・URL が変わると壊れる）。
5. （2026-12-28 に対応済み）公開と下書きの切り替えは `draft: true` に一本化し、リポジトリ内の CSV は `src/data/csv/` に移して公開されないようにした。写真は `public/photos/` のまま、下書きでも公開される。

（管理人が変えたい方向：【ここに書き足す】）

## 主なファイル
- `src/content.config.ts`（旅人・旅のスキーマ）、`src/content/travelers/*.md`、`src/content/trips/*.md`、`src/data/csv/*.csv`
- `src/lib/trips.ts`（旅の一覧、下書きの扱い、CSV 取得）、`src/lib/route-resolver.ts`（CSV の列と経路計算）、`src/lib/trip-data.ts`（ビルド時の解決、通った駅、写真）、`src/lib/photos.ts`、`scripts/photos.ts`
- `src/pages/trips/[id].astro`、`stations/[id].astro`、`travelers/*.astro`、`geo/*.json.ts`
- `.github/workflows/deploy.yml`、`CLAUDE.md`、`PROJECT_PLAN.md`
