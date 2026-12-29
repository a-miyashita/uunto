// 思考あり・なしで、返事の速さと中身を比べる。
// 使い方: node experiments/compare-thinking.mjs --model <モデル名> [--avatar robot] [--no-think] [--prompt prompts/common.md] [--utterances experiments/utterances.json] [--ctx 4096] [--url http://127.0.0.1:11434]
// --no-think: 思考なしだけを動かす。プロンプトの手直しを早く確かめるとき
// --prompt: 試すシステムプロンプトのファイル。今いるフォルダーからのパス
// --utterances: 試す発話のファイル。utterances-holdout.json は、プロンプトを直すときに見ていない発話
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { systemPrompt } from "./llm.mjs";

const { values: opt } = parseArgs({
  options: {
    avatar: { type: "string", default: "robot" },
    model: { type: "string" },
    "no-think": { type: "boolean", default: false },
    prompt: { type: "string" },
    utterances: { type: "string" },
    ctx: { type: "string", default: "4096" },
    url: { type: "string", default: "http://127.0.0.1:11434" },
  },
});
if (!opt.model) {
  console.error("--model を指定してください。名前は `ollama list` で確認できます。");
  process.exit(1);
}

const read = (path) => readFile(new URL(path, import.meta.url), "utf8");
const system = await systemPrompt({ avatar: opt.avatar, common: opt.prompt });
const modes = opt["no-think"] ? [false] : [false, true];
const tools = JSON.parse(await read("../prompts/tools.json"));
const utterances = JSON.parse(opt.utterances ? await readFile(opt.utterances, "utf8") : await read("./utterances.json"));

async function ask(text, think) {
  const start = performance.now();
  const elapsed = () => (performance.now() - start) / 1000;
  const res = await fetch(`${opt.url}/api/chat`, {
    method: "POST",
    body: JSON.stringify({
      model: opt.model,
      think,
      tools,
      stream: true,
      keep_alive: "30m",
      options: { num_ctx: Number(opt.ctx) },
      messages: [
        { role: "system", content: system },
        { role: "user", content: text },
      ],
    }),
  });
  if (!res.ok) throw new Error(`Ollama ${res.status}: ${await res.text()}`);

  const r = { text, think, reply: "", thinking: "", plays: [], firstSentence: null };
  const handle = (line) => {
    if (!line.trim()) return;
    const chunk = JSON.parse(line);
    if (chunk.error) throw new Error(chunk.error);
    r.thinking += chunk.message?.thinking ?? "";
    r.reply += chunk.message?.content ?? "";
    for (const call of chunk.message?.tool_calls ?? []) r.plays.push(call.function);
    // 声を出し始められる時点 = 最初の一文、または遊びの指定
    if (r.firstSentence === null && (/[。!?！？]/.test(r.reply) || r.plays.length)) {
      r.firstSentence = elapsed();
    }
    if (chunk.done && chunk.eval_duration) {
      r.tokensPerSec = chunk.eval_count / (chunk.eval_duration / 1e9);
    }
  };

  const decoder = new TextDecoder();
  let buf = "";
  for await (const bytes of res.body) {
    buf += decoder.decode(bytes, { stream: true });
    const lines = buf.split("\n");
    buf = lines.pop();
    lines.forEach(handle);
  }
  handle(buf);
  r.total = elapsed();
  r.firstSentence ??= r.total;
  return r;
}

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

try {
  console.log("モデルを読み込んでいます……");
  await ask("こんにちは", false); // 読み込み時間を計測に含めない

  const results = [];
  for (const text of utterances) {
    console.log(`\n■ ${text}`);
    for (const think of modes) {
      const r = await ask(text, think);
      results.push(r);
      const plays = r.plays.map((p) => `[${p.name} ${JSON.stringify(p.arguments)}]`).join(" ");
      console.log(
        `  思考${think ? "あり" : "なし"} ${r.firstSentence.toFixed(1)}秒: ${r.reply.trim()} ${plays}`.trimEnd(),
      );
    }
  }

  console.log("\n--- まとめ（中央値） ---");
  for (const think of modes) {
    const rs = results.filter((r) => r.think === think);
    const speeds = rs.map((r) => r.tokensPerSec).filter(Boolean);
    console.log(
      `思考${think ? "あり" : "なし"}: 最初の一文 ${median(rs.map((r) => r.firstSentence)).toFixed(1)}秒` +
        ` / 全文 ${median(rs.map((r) => r.total)).toFixed(1)}秒` +
        (speeds.length ? ` / ${median(speeds).toFixed(1)}トークン毎秒` : ""),
    );
  }
  const leaked = results.filter((r) => !r.think && r.thinking.trim()).length;
  if (leaked) console.log(`注意: 思考なしの指定でも、${leaked}件で思考が残りました。`);

  const dir = new URL("./results/", import.meta.url);
  await mkdir(dir, { recursive: true });
  const name = `thinking-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
  await writeFile(new URL(name, dir), JSON.stringify({ model: opt.model, ctx: opt.ctx, prompt: opt.prompt ?? "prompts/common.md", utterances: opt.utterances ?? "experiments/utterances.json", system, results }, null, 2));
  console.log(`全文: experiments/results/${name}`);
} catch (e) {
  console.error(
    e.cause?.code === "ECONNREFUSED" ? `${opt.url} に接続できません。Ollama を起動してください。` : e.message,
  );
  process.exitCode = 1;
}
