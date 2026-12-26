// ダウンロードの量と残り時間を、読みやすい言葉にする

export const gigabytes = (bytes: number) => `${(bytes / 1e9).toFixed(bytes < 1e9 ? 2 : 1)}GB`;

/** 残り時間の見込み。始めたばかりで分からないうちは空 */
export function remaining(received: number, left: number, elapsedMs: number): string {
  if (elapsedMs < 5000 || received <= 0 || left <= 0) return "";
  const minutes = Math.ceil((left / received) * (elapsedMs / 60_000));
  return minutes <= 60 ? `あと約${minutes}分` : `あと約${(minutes / 60).toFixed(1)}時間`;
}
