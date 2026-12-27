// 数える遊びを、正しい範囲で始められるかを数える。最初の一言、会話の後、遊びの後で比べる。
// 会話の後だけ失敗が増えるモデルがあるので、最初の一言だけで決めない。
// --call と --age を付けると、相手のことを足した指示文（prompts/partner.md）で試し、名前を呼んだ回数も数える。
// 使い方: node experiments/check-counting.mjs [--avatar robot] [--rounds 4] [--call はるとくん --age 4] [--gguf ファイル] [--draft ファイル]
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { chat, DRAFT, MODEL, startLlama, systemPrompt } from "./llm.mjs";

const { values: opt } = parseArgs({
  options: {
    avatar: { type: "string", default: "robot" },
    rounds: { type: "string", default: "4" },
    call: { type: "string" },
    age: { type: "string" },
    gguf: { type: "string", default: MODEL },
    draft: { type: "string", default: DRAFT },
  },
});
const read = (path) => readFile(new URL(path, import.meta.url), "utf8");
if (!opt.call !== !opt.age) throw new Error("--call と --age は、両方付ける");
const partner = opt.call ? (await read("../prompts/partner.md")).replace("{call}", opt.call).replace("{age}", opt.age) : "";
const system = { role: "system", content: (await systemPrompt({ avatar: opt.avatar })) + partner };
let called = 0;
let replies = 0;
const user = (content) => ({ role: "user", content });
const robot = (content) => ({ role: "assistant", content });
/** アプリと同じ形で、終わった遊びを履歴に残す（app/src-tauri/src/brain.rs の to_api） */
const played = (content, from, to) => [
  { ...robot(content), tool_calls: [{ id: "play", type: "function", function: { name: "count_together", arguments: JSON.stringify({ from, to }) } }] },
  { role: "tool", tool_call_id: "play", content: "おわり" },
];

const WANT = { "3から5!": "3-5", "5まで!": "1-5", "3から!": "3-10", "10から1!": "10-1", "かぞえて!": "1-10" };
const HISTORIES = {
  最初の一言: [[]],
  会話の後: [
    [user("恐竜がいたよ。"), robot("わあ、きょうりゅうだ! きょうりゅうはどんなお顔をしてる?")],
    [user("ねこ、すき"), robot("ねこがすきなんだね。どんなねこがすき?"), user("しろいの"), robot("しろいねこさんだね。ふわふわしてるのかな?")],
  ],
  遊びの後: [[user("1から3!"), ...played("いっしょに数えよう!", 1, 3)]],
};

const server = await startLlama({ model: opt.gguf, draft: opt.draft });
for (const [name, histories] of Object.entries(HISTORIES)) {
  const count = { 正しい: 0, "文字で書いた（アプリが遊びに直す）": 0, 始めない: 0, 範囲が違う: 0 };
  const misses = [];
  for (let round = 0; round < Number(opt.rounds); round++) {
    for (const history of histories) {
      for (const [text, want] of Object.entries(WANT)) {
        const { text: reply, plays } = await chat({ url: server.url, messages: [system, ...history, user(text)] });
        replies++;
        if (opt.call && reply.includes(opt.call)) called++;
        const range = plays[0] && `${plays[0].arguments.from}-${plays[0].arguments.to}`;
        const result = range === want ? "正しい" : range ? "範囲が違う" : /count_together/.test(reply) ? "文字で書いた（アプリが遊びに直す）" : "始めない";
        count[result]++;
        if (result === "始めない" || result === "範囲が違う") misses.push(`  ${text} → ${reply.replaceAll("\n", "⏎")} ${range ?? ""}`);
      }
    }
  }
  console.log(`${name}: ${Object.entries(count).map(([k, n]) => `${k} ${n}`).join("、")}`);
  console.log(misses.join("\n"));
}
if (opt.call) console.log(`名前を呼んだ: ${called}/${replies} 回`);
server.stop();
