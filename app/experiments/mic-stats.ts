export type Levels = { quiet: number[]; robotOnly: number[]; humanOnly: number[]; both: number[] };

/** 小さい順に並べたときの、p（0〜1）の位置の値 */
export function percentile(values: number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
}

/** ロボットの声だけのときの大きい側と、人の声の大きい側を比べ、大きさだけで見分けられるかを見る */
export function summarize(title: string, applied: string, levels: Levels): string {
  // 数と数の間の静かな部分を除くため、声の大きさは上位1割の境目で見る
  const loud = (values: number[]) => percentile(values, 0.9);
  const line = (name: string, values: number[]) =>
    `  ${name}  中央 ${percentile(values, 0.5).toFixed(1)}  上位1割 ${loud(values).toFixed(1)}  最大 ${percentile(values, 1).toFixed(1)}`;
  // ロボットの声では反応しない境目を置いたとき、人の声がそれを越える割合
  const border = percentile(levels.robotOnly, 0.99);
  const over = (values: number[]) =>
    `${Math.round((values.filter((x) => x > border).length / values.length) * 100)}%`;
  return [
    `■ ${title}（${applied}）単位 dB`,
    line("静か          ", levels.quiet),
    line("ロボットだけ  ", levels.robotOnly),
    line("人だけ        ", levels.humanOnly),
    line("いっしょに    ", levels.both),
    `  拾ったロボットの声と、静かなときの差: ${(loud(levels.robotOnly) - loud(levels.quiet)).toFixed(1)} dB`,
    `  人の声と、拾ったロボットの声の差: ${(loud(levels.humanOnly) - loud(levels.robotOnly)).toFixed(1)} dB`,
    `  ロボットの声で反応しない境目（${border.toFixed(1)}）を越えた割合: 人だけ ${over(levels.humanOnly)}、いっしょに ${over(levels.both)}`,
  ].join("\n");
}
