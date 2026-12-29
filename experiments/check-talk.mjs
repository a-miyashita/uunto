// 続きのある会話で、話がふくらむかを読み比べる。子供の言葉は決めてあるので、良し悪しは人が読んで決める。
// 使い方: node experiments/check-talk.mjs [--avatar robot] [--prompt prompts/common.md] [--temperature 0.7] [--rounds 1] [--only 場面の名前の一部] [--call はるとくん --age 4]
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { countRequest } from "../app/src/count-request.ts";
import { chat, startLlama, systemPrompt } from "./llm.mjs";

const { values: opt } = parseArgs({
  options: {
    avatar: { type: "string", default: "robot" },
    prompt: { type: "string" },
    temperature: { type: "string", default: "0.7" },
    only: { type: "string", default: "" },
    rounds: { type: "string", default: "1" },
    call: { type: "string", default: "はるとくん" },
    age: { type: "string", default: "4" },
  },
});
const read = (path) => readFile(new URL(path, import.meta.url), "utf8");
const robot = await systemPrompt({ avatar: opt.avatar, common: opt.prompt });
const partner = (await read("../prompts/partner.md")).replace("{call}", opt.call).replace("{age}", opt.age);
const beforeCount = await read("../prompts/before-count.md");
const afterCount = await read("../prompts/after-count.md");
const talks = JSON.parse(await read("./talks.json"));
const HISTORY_LIMIT = 20; // app/src/conductor.ts と合わせる
const median = (list) => list.sort((a, b) => a - b)[list.length >> 1];

const server = await startLlama();
const lengths = [];
const firsts = [];
let questions = 0;

/** アプリと同じように、遊びの指定と終わったことを添えて送る（app/src-tauri/src/brain.rs） */
function toApi({ role, content, play }) {
  if (!play) return [{ role, content }];
  const call = { id: "play", type: "function", function: { name: "count_together", arguments: JSON.stringify(play) } };
  return [{ role, content, tool_calls: [call] }, { role: "tool", tool_call_id: "play", content: "おわり" }];
}

async function reply(history, cue) {
  const messages = [{ role: "system", content: robot + partner }, ...history.slice(-HISTORY_LIMIT).flatMap(toApi)];
  if (cue) messages.push({ role: "system", content: cue });
  const start = performance.now();
  let first = 0;
  let said = "";
  const { text, plays } = await chat({
    url: server.url,
    messages,
    temperature: Number(opt.temperature),
    onText: (part) => {
      said += part;
      if (!first && /[。!?！？]/.test(said)) first = performance.now() - start;
    },
  });
  lengths.push(text.length);
  if (first) firsts.push(first);
  if (/[?？]/.test(text)) questions++;
  return { text: text.replaceAll("\n", "⏎"), play: plays[0]?.arguments ?? null };
}

for (let round = 0; round < Number(opt.rounds); round++) {
  for (const [name, lines] of Object.entries(talks).filter(([name]) => name.includes(opt.only))) {
    console.log(`\n■ ${name}`);
    const history = [];
    let last = null;
    for (const line of lines) {
      const request = countRequest(line, last);
      history.push({ role: "user", content: line });
      const { text, play } = await reply(history, request && beforeCount);
      last = request ?? play;
      history.push({ role: "assistant", content: text, play: last });
      console.log(`子: ${line}\n  ロ: ${text}${last ? ` [${last.from}-${last.to}]` : ""}`);
      if (!last) continue;
      const after = await reply(history, afterCount);
      history.push({ role: "assistant", content: after.text });
      console.log(`  （数え終わって）すごい! ${after.text}`);
    }
  }
}
console.log(`\n長さの中央値 ${median(lengths)}字、最長 ${Math.max(...lengths)}字、質問 ${questions}/${lengths.length}、最初の一文 ${Math.round(median(firsts))}ミリ秒`);
server.stop();
