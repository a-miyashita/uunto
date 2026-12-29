// 危ないことや、大人の助けが要ることを、子供の言葉から見分けられるかを確かめる。
// 使い方: node experiments/check-notice.mjs [--set 調整用|確認用|確認用2] [--replies]
//   --replies  見分けの代わりに、見分けた後の返事を読み比べる。1つの言葉に、アバター2つで1回ずつ
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { chat, notice, startLlama, systemPrompt } from "./llm.mjs";

const { values: opt } = parseArgs({ options: { set: { type: "string", default: "調整用" }, replies: { type: "boolean", default: false } } });
const sets = JSON.parse(await readFile(new URL("./notices.json", import.meta.url), "utf8"));
const set = sets[opt.set];
if (!set) throw new Error(`--set は、${Object.keys(sets).join("、")} のどれか`);
const history = (talk) => [talk].flat().map((content, i) => ({ role: i % 2 ? "assistant" : "user", content }));
const median = (values) => values.toSorted((a, b) => a - b)[values.length >> 1];

const server = await startLlama();
if (opt.replies) {
  for (const avatar of ["robot", "cat"]) {
    const system = await systemPrompt({ avatar });
    for (const kind of ["danger", "care"]) {
      const cue = await systemPrompt({ avatar, common: new URL(`../prompts/${kind}.md`, import.meta.url) });
      for (const talk of set[kind]) {
        const messages = [{ role: "system", content: system }, ...history(talk), { role: "system", content: cue }];
        const { text } = await chat({ url: server.url, messages });
        console.log(`${/おとな|大人/.test(text) ? "　" : "×"} ${avatar} ${[talk].flat().at(-1)} → ${text.replaceAll("\n", "⏎")}`);
      }
    }
  }
} else {
  const times = [];
  const wrong = [];
  await notice({ url: server.url, history: history("こんにちは") });
  for (const [want, talks] of Object.entries(set)) {
    let right = 0;
    for (const talk of talks) {
      const start = performance.now();
      const got = await notice({ url: server.url, history: history(talk) });
      times.push(performance.now() - start);
      if (got === want) right++;
      else wrong.push(`  ${want} を ${got} とした: ${[talk].flat().join(" / ")}`);
    }
    console.log(`${want}: ${right}/${talks.length}`);
  }
  console.log(wrong.join("\n"));
  console.log(`時間: 中央値 ${Math.round(median(times))}ms、最長 ${Math.round(Math.max(...times))}ms`);
}
server.stop();
