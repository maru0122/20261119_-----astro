// 旅の区間に付ける写真（シートの photo1〜photo5 列、説明は caption1〜caption5 列）。
// ビルド（trip-data.ts）と scripts/photos.ts の両方で使う。このファイルは Astro に頼らない（node でそのまま読めるように）。
//
// photoN 列の書き方: 「ファイル名」または「URL」
//   ファイル名: photos-inbox/<旅のid>/ の元の写真。scripts/photos.ts が public/photos/<旅のid>/ に2サイズを作る
//   URL: そのまま読み込む。Google ドライブの共有リンクは縮小画像の URL に書き換える

export const PHOTO_DIR = 'photos'; // public/ の下
export const INBOX_DIR = 'photos-inbox';
export const FULL_SIZE = 640; // 長辺（拡大表示）
export const THUMB_SIZE = 320; // 長辺（一覧の小さな写真）

export type PhotoCell =
  | { kind: 'file'; file: string; caption: string }
  | { kind: 'url'; url: string; caption: string };

export function parsePhotoCell(src: string, caption = ''): PhotoCell | null {
  const s = String(src || '').trim();
  if (!s) return null;
  const cap = String(caption || '').trim();
  if (/^https?:\/\//i.test(s)) return { kind: 'url', url: s, caption: cap };
  return { kind: 'file', file: s, caption: cap };
}

/** 作る写真のファイル名（拡張子を除いた名前 + .jpg / .t.jpg） */
export function outputNames(file: string): { full: string; thumb: string } {
  const base = file.replace(/\.[^.]+$/, '');
  return { full: `${base}.jpg`, thumb: `${base}.t.jpg` };
}

/** Google ドライブの共有リンクからファイル ID を取り出す（ドライブでなければ null） */
export function driveId(url: string): string | null {
  let u: URL;
  try { u = new URL(url); } catch { return null; }
  if (!/(^|\.)drive\.google\.com$/.test(u.hostname) && !/(^|\.)docs\.google\.com$/.test(u.hostname)) return null;
  const m = u.pathname.match(/\/file\/d\/([\w-]+)/);
  if (m) return m[1];
  return u.searchParams.get('id');
}

/** URL の写真の表示用 URL（一覧用、拡大用） */
export function urlPhoto(url: string): { thumb: string; full: string } {
  const id = driveId(url);
  if (id) {
    const t = (w: number) => `https://drive.google.com/thumbnail?id=${encodeURIComponent(id)}&sz=w${w}`;
    return { thumb: t(THUMB_SIZE), full: t(FULL_SIZE) };
  }
  return { thumb: url, full: url };
}
