import assert from "node:assert/strict";
import { test } from "node:test";
import { countRequest } from "./count-request.ts";

const read = (text: string, last: [number, number] | null = null) => {
  const range = countRequest(text, last && { from: last[0], to: last[1] });
  return range && [range.from, range.to];
};

test("数えてほしいという頼み方から、範囲を読む", () => {
  const cases: [string, [number, number]][] = [
    ["1から10!", [1, 10]],
    ["１から１０！もう一回お願い！", [1, 10]],
    ["11から20まで数えて。", [11, 20]],
    ["10からナイン!", [10, 9]],
    ["いちからじゅう", [1, 10]],
    ["二十一から三十", [21, 30]],
    ["一から百。", [1, 100]],
    ["5まで!", [1, 5]],
    ["3から!", [3, 10]],
    ["11から", [11, 20]],
    ["10から1!", [10, 1]],
    ["かぞえて!", [1, 10]],
    ["一緒に数えよう。", [1, 10]],
    ["次は、数を数えたい", [1, 10]],
  ];
  for (const [text, want] of cases) assert.deepEqual(read(text), want, text);
});

test("「もういっかい」は、数えたすぐ後だけ、同じ範囲にする", () => {
  for (const text of ["もういっかい!", "もう一回やりたい。", "じゃあもう1回", "もう一度お願い"]) {
    assert.deepEqual(read(text, [3, 5]), [3, 5], text);
    assert.equal(read(text), null, text);
  }
});

test("数の入ったほかの話では、始めない", () => {
  for (const text of ["3からきたの", "5までねる", "にんじん", "さんさい", "数えない!", "数えたくない", "ここから", "1", "", "さっき数えたよ"]) {
    assert.equal(read(text, [1, 10]), null, text);
  }
});
