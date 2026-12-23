// LLMの返事を流しながら、文ができるたびに声を合成し、話しかけてから最初の声ができるまでの時間を測る。
// LLMと音声合成を同じマシンで同時に動かしたときの速さを見るためのもの。
// 使い方: node experiments/check-pipeline.mjs [--model gemma4:12b] [--speaker 29] [--rounds 2]
//         [--utterances experiments/utterances.json] [--ollama http://127.0.0.1:11434] [--voicevox http://127.0.0.1:50021]
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";

const { values: opt } = parseArgs({
  options: {
    model: { type: "string", default: "gemma4:12b" },
    speaker: { type: "string", default: "29" },
    rounds: { type: "string", default: "2" },
    utterances: { type: "string" },
    ctx: { type: "string", default: "4096" },
    ollama: { type: "string", default: "http://127.0.0.1:11434" },
    voicevox: { type: "string", default: "http://127.0.0.1:50021" },
  },
});

const read = (path) => readFile(new URL(path, import.meta.url), "utf8");
const system = await read("../prompts/robot.md");
const tools = JSON.parse(await read("../prompts/tools.json"));
const utterances = JSON.parse(opt.utterances ? await readFile(opt.utterances, "utf8") : await read("./utterances.json"));

const now = () => performance.now() / 1000;
const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const fmt = (x) => `${x.toFixed(2)}秒`;

async function call(base, path, init) {
  const res = await fetch(base + path, init);
  if (!res.ok) throw new Error(`${path.split("?")[0]} ${res.status}: ${await res.text()}`);
  return res;
}

async function synthesize(text) {
  const start = now();
  const q = new URLSearchParams({ text, speaker: opt.speaker });
  const query = await call(opt.voicevox, `/audio_query?${q}`, { method: "POST" });
  const wav = await call(opt.voicevox, `/synthesis?${new URLSearchParams({ speaker: opt.speaker })}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: await query.text(),
  });
  await wav.arrayBuffer();
  return now() - start;
}

// 返事を流し、文ができるたびに onSentence を呼ぶ
async function reply(text, onSentence) {
  const res = await call(opt.ollama, "/api/chat", {
    method: "POST",
    body: JSON.stringify({
      model: opt.model,
      think: false,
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
  let all = "";
  let rest = "";
  const plays = [];
  const handle = (line) => {
    if (!line.trim()) return;
    const chunk = JSON.parse(line);
    if (chunk.error) throw new Error(chunk.error);
    for (const c of chunk.message?.tool_calls ?? []) plays.push(c.function);
    rest += chunk.message?.content ?? "";
    let m;
    while ((m = /^[\s\S]*?[。!?！？]+/.exec(rest))) {
      const s = m[0].trim();
      rest = rest.slice(m[0].length);
      if (s) onSentence(s);
    }
    all += chunk.message?.content ?? "";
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
  if (rest.trim()) onSentence(rest.trim());
  return { text: all.trim(), plays };
}

try {
  console.log("温めています……");
  await call(opt.voicevox, `/initialize_speaker?speaker=${opt.speaker}`, { method: "POST" });
  const warmTexts = ["うーんとね。", "せーの!", "いち!", "わかった、いっしょに数えてみよう!", "わあ、きょうりゅうだ! なんて鳴いてる?"];
  for (let i = 0; i < 3; i++) for (const t of warmTexts) await synthesize(t);
  for (let i = 0; i < 2; i++) await reply("こんにちは", () => {});

  // 1. 声だけ（LLMは止まっている）
  const alone = [];
  for (const t of ["ぱぴぷぺぽ、じょうずだね。", "おばけはどんな顔をしてるの?", "さん!", "ぞうさん、おっきいね。"]) alone.push(await synthesize(t));
  console.log(`\n声だけ: 1文 ${fmt(median(alone))}（中央値、${alone.length}文）`);

  // 2. LLMの返事を流しながら、文ができるたびに合成する
  const results = [];
  for (let round = 1; round <= Number(opt.rounds); round++) {
    console.log(`\n--- ${round}回目 ---`);
    for (const text of utterances) {
      const start = now();
      let firstSentence = null;
      let firstVoice = null;
      const voices = [];
      let queue = Promise.resolve();
      const { text: answer, plays } = await reply(text, (s) => {
        firstSentence ??= now() - start;
        queue = queue.then(async () => {
          const at = now();
          const sec = await synthesize(s);
          firstVoice ??= now() - start;
          voices.push({ text: s, sec, at });
        });
      });
      const llmEnd = now();
      const llmTotal = llmEnd - start;
      await queue;
      // 合成を始めた時点で、LLMがまだ返事を作っていたか
      for (const v of voices) v.whileLlm = v.at < llmEnd;
      const r = { text, answer, plays, firstSentence, firstVoice, voices, llmTotal };
      results.push(r);
      const play = plays.map((p) => ` [${p.name} ${JSON.stringify(p.arguments)}]`).join("");
      console.log(
        `■ ${text}\n  一文 ${firstSentence === null ? "-" : fmt(firstSentence)} / 最初の声 ${firstVoice === null ? "-" : fmt(firstVoice)}: ${answer}${play}`,
      );
    }
  }

  const fs = results.map((r) => r.firstSentence).filter((x) => x !== null);
  const fv = results.map((r) => r.firstVoice).filter((x) => x !== null);
  const during = results.flatMap((r) => r.voices.filter((v) => v.whileLlm).map((v) => v.sec));
  const after = results.flatMap((r) => r.voices.filter((v) => !v.whileLlm).map((v) => v.sec));
  console.log("\n--- まとめ（中央値） ---");
  console.log(`LLMの最初の一文: ${fmt(median(fs))}`);
  console.log(`最初の声ができるまで: ${fmt(median(fv))}（最長 ${fmt(Math.max(...fv))}）`);
  console.log(`声だけ: 1文 ${fmt(median(alone))}`);
  if (during.length) console.log(`LLMが動いている間の合成: 1文 ${fmt(median(during))}（${during.length}文）`);
  if (after.length) console.log(`LLMが終わった後の合成: 1文 ${fmt(median(after))}（${after.length}文）`);

  const dir = new URL("./results/", import.meta.url);
  await mkdir(dir, { recursive: true });
  const name = `pipeline-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
  await writeFile(new URL(name, dir), JSON.stringify({ opt, alone, results }, null, 2));
  console.log(`全文: experiments/results/${name}`);
} catch (e) {
  console.error(e.cause?.code === "ECONNREFUSED" ? `接続できません。Ollama と VOICEVOX を起動してください。(${e.message})` : e.message);
  process.exitCode = 1;
}
