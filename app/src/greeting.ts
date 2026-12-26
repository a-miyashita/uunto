/** 時刻に合うあいさつ。5時から「おはよう」、11時から「こんにちは」、18時から「こんばんは」 */
export function greetingAt(hour: number): string {
  if (hour >= 5 && hour < 11) return "おはよう!";
  return hour >= 11 && hour < 18 ? "こんにちは!" : "こんばんは!";
}
