// サイト全体の設定（公開前に決めるもの。PROJECT_PLAN.md の Step 5.5）
export const SITE = {
  /** サイト名（仮称）。決まったらここだけ直す */
  name: '鉄道旅マップ',
  /** ひとこと */
  tagline: '駅ノートのある、時刻表の余白。',
  /** 感想フォーム（お便り箱）の URL。空のうちはリンクを出さない */
  feedbackUrl: '',
};

/** 下書き（draft）の旅も出すか。開発中（npm run dev）だけ出す */
export const SHOW_DRAFTS = import.meta.env.DEV;
