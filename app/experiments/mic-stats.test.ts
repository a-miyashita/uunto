import assert from "node:assert/strict";
import { test } from "node:test";
import { percentile, summarize } from "./mic-stats.ts";

test("並べたときの位置の値を取り出す", () => {
  assert.equal(percentile([3, 1, 2], 0), 1);
  assert.equal(percentile([3, 1, 2], 0.5), 2);
  assert.equal(percentile([3, 1, 2], 1), 3);
});

test("ロボットの声と人の声の差をまとめる", () => {
  const fill = (db: number) => Array<number>(50).fill(db);
  const report = summarize("エコー除去あり", "", {
    quiet: fill(-70),
    robotOnly: fill(-60),
    humanOnly: fill(-30),
    both: [...fill(-30), ...fill(-65)],
  });
  assert.match(report, /静かなときの差: 10\.0 dB/);
  assert.match(report, /ロボットの声の差: 30\.0 dB/);
  assert.match(report, /人だけ 100%、いっしょに 50%/);
});
