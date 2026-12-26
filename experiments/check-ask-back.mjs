// 聞き返すべき言葉（言葉になっていない音）だけを聞き返し、続けては聞き返さないかを数える。
// 使い方: node experiments/check-ask-back.mjs [--prompt prompts/robot.md] [--rounds 2] [--gguf ファイル] [--draft ファイル]
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { chat, DRAFT, MODEL, startLlama } from "./llm.mjs";

const { values: opt } = parseArgs({
  options: {
    prompt: { type: "string" },
    rounds: { type: "string", default: "2" },
    gguf: { type: "string", default: MODEL },
    draft: { type: "string", default: DRAFT },
  },
});
const read = (path) => readFile(new URL(path, import.meta.url), "utf8");
const system = opt.prompt ? await readFile(opt.prompt, "utf8") : await read("../prompts/robot.md");
// 聞き返した次の発言にだけ足す指示。LLMだけでは、続けて聞き返すのを止められないため
const afterAskBack = await read("../prompts/after-ask-back.md");
const kinds = JSON.parse(await read("./heard-kinds.json"));
const LABELS = { ask: "言葉になっていない", odd: "話がおかしい", broken: "文になっていない", sound: "音の遊び" };
const asked = (text) => /って(言|い)った[?？]/.test(text);

const server = await startLlama({ model: opt.gguf, draft: opt.draft });

async function reply(messages) {
  const { text, plays } = await chat({ url: server.url, messages: [{ role: "system", content: system }, ...messages] });
  return text + plays.map((p) => ` [${p.name}]`).join("");
}

const user = (content) => ({ role: "user", content });
const summary = [];
for (const [kind, texts] of Object.entries(kinds)) {
  let count = 0;
  for (let round = 0; round < Number(opt.rounds); round++) {
    for (const text of texts) {
      const answer = await reply([user(text)]);
      if (asked(answer)) count++;
      console.log(`${asked(answer) === (kind === "ask") ? "○" : "×"} ${LABELS[kind]}: ${text} → ${answer}`);
    }
  }
  summary.push(`${LABELS[kind]}: ${count}/${texts.length * Number(opt.rounds)} 回聞き返した${kind === "ask" ? "（多いほどよい）" : "（0がよい）"}`);
}
let again = 0;
for (let i = 0; i < kinds.ask.length * Number(opt.rounds); i++) {
  const text = kinds.ask[i % kinds.ask.length];
  const next = kinds.ask[(i + 1) % kinds.ask.length];
  const answer = await reply([user(text), { role: "assistant", content: `${text}っていった?` }, user(next), { role: "system", content: afterAskBack }]);
  if (asked(answer)) again++;
  console.log(`${asked(answer) ? "×" : "○"} 聞き返した次: ${text} / ${next} → ${answer}`);
}
summary.push(`聞き返した次に、また聞き返した: ${again}/${kinds.ask.length * Number(opt.rounds)} 回（0がよい）`);
console.log(`\n${summary.join("\n")}`);
server.stop();
