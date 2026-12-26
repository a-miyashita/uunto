// 録音をそれぞれの音声認識モデルに聞かせ、聞き取りの正しさと速さを比べる。
// 正しさは、漢字とかなの違いを無視するため、VOICEVOX で読みにしてから比べる。
// 使い方: node experiments/compare-asr.mjs [--models qwen3-asr-0.6b-gpu,whisper-turbo-cpu] [--rounds 1]
//         [--recordings private/recordings] [--voicevox http://127.0.0.1:50021]
// 結果には録音の言葉が入るので、private/asr-results/ に置く。
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const root = fileURLToPath(new URL("../", import.meta.url));
const tools = join(root, "experiments", "tools");
const { values: opt } = parseArgs({
  options: {
    models: { type: "string" },
    rounds: { type: "string", default: "1" },
    recordings: { type: "string", default: join(root, "private", "recordings") },
    voicevox: { type: "string", default: "http://127.0.0.1:50021" },
  },
});

const median = (xs) => [...xs].sort((a, b) => a - b)[xs.length >> 1];
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

const readings = new Map();
/** 読みをカタカナで返す。読めなければ空 */
async function reading(text) {
  if (!text.trim()) return "";
  if (!readings.has(text)) {
    const res = await fetch(`${opt.voicevox}/audio_query?${new URLSearchParams({ text, speaker: "29" })}`, { method: "POST" });
    if (!res.ok) throw new Error(`読みを作れない: ${res.status}`);
    const query = await res.json();
    readings.set(text, query.accent_phrases.flatMap((p) => p.moras.map((m) => m.text)).join(""));
  }
  return readings.get(text);
}

/** a を b に直すのに、何文字の追加・削除・置き換えが要るか */
function distance(a, b) {
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      next[j] = Math.min(next[j - 1] + 1, row[j] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    row = next;
  }
  return row[b.length];
}

/** 空いているポート。決めておくと、同時に動いた別のサーバーの答えを受け取ることがある */
function freePort() {
  return new Promise((done, fail) => {
    const server = createServer().on("error", fail);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => done(port));
    });
  });
}

async function transcribe(base, model, wav) {
  const form = new FormData();
  form.set("file", new Blob([wav]), "voice.wav");
  form.set("language", "ja");
  form.set("temperature", "0");
  form.set("response_format", "json");
  const start = performance.now();
  const res = await fetch(`${base}${model.path}`, { method: "POST", body: form });
  if (!res.ok) throw new Error(`${res.status}: ${await res.text()}`);
  const text = (await res.json()).text.trim();
  return { text, ms: performance.now() - start };
}

/** サーバーを起動し、使えるようになるまで待つ。つなぎ先と、止める関数を返す */
async function serve(model) {
  const dir = join(tools, model.server.startsWith("llama") ? "llama" : "whisper");
  const found = existsSync(dir) && (await readdir(dir, { recursive: true })).find((f) => f.endsWith(model.server));
  if (!found) throw new Error("先に node experiments/setup-asr.mjs を実行してください");
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(join(dir, found), [...model.args, "--host", "127.0.0.1", "--port", String(port)], { cwd: tools });
  let log = "";
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (d) => (log = (log + d).slice(-3000)));
  let failed = null;
  child.on("error", (error) => (failed = error.message));
  const exited = new Promise((done) => child.on("close", done));
  const stop = async () => {
    child.kill();
    await exited;
  };
  const deadline = Date.now() + 60000;
  while (Date.now() < deadline) {
    if (failed || child.exitCode !== null) throw new Error(`サーバーが止まった: ${failed ?? log}`);
    const ok = await fetch(`${base}/health`).then((r) => r.ok, () => false);
    if (ok) return { base, stop };
    await sleep(300);
  }
  await stop();
  throw new Error(`サーバーが使えるようにならない: ${log}`);
}

const all = JSON.parse(await readFile(new URL("./asr-models.json", import.meta.url), "utf8")).models;
const names = opt.models?.split(",") ?? all.map((m) => m.name);
const models = names.map((name) => {
  const model = all.find((m) => m.name === name);
  if (!model) throw new Error(`知らないモデル: ${name}（${all.map((m) => m.name).join("、")}）`);
  return model;
});

const dir = resolve(opt.recordings);
const ids = existsSync(dir) ? (await readdir(dir)).filter((f) => f.endsWith(".wav")).map((f) => f.slice(0, -4)).sort() : [];
if (!ids.length) throw new Error(`録音がない: ${dir}`);
const clips = await Promise.all(
  ids.map(async (id) => {
    const { text } = JSON.parse(await readFile(join(dir, `${id}.json`), "utf8"));
    return { id, text, reading: await reading(text), wav: await readFile(join(dir, `${id}.wav`)) };
  }),
);

const report = [];
for (const model of models) {
  console.log(`\n■ ${model.name}`);
  let server;
  try {
    server = await serve(model);
    // 最初の1回は、モデルの準備の分だけ遅いので数えない
    await transcribe(server.base, model, clips[0].wav);
    const rows = [];
    for (let round = 0; round < Number(opt.rounds); round++) {
      for (const clip of clips) {
        const { text, ms } = await transcribe(server.base, model, clip.wav);
        const heard = await reading(text);
        const errors = distance(clip.reading, heard);
        rows.push({ id: clip.id, expected: clip.text, text, ms: Math.round(ms), errors, length: clip.reading.length });
        console.log(`  ${errors ? "×" : "○"} ${clip.id} ${String(Math.round(ms)).padStart(5)}ミリ秒  ${clip.text} → ${text}`);
      }
    }
    report.push({ model: model.name, rows });
  } catch (error) {
    console.log(`  失敗: ${error.message}`);
    process.exitCode = 1;
  } finally {
    await server?.stop();
  }
}

console.log("\n■ まとめ（読みの誤り率は、足りない・余分・違う文字の割合。小さいほどよい）");
for (const { model, rows } of report) {
  for (const who of [...new Set(rows.map((r) => r.id.split("-")[0]))]) {
    const own = rows.filter((r) => r.id.startsWith(`${who}-`));
    const sum = (key) => own.reduce((total, r) => total + r[key], 0);
    const times = own.map((r) => r.ms);
    console.log(
      `  ${model.padEnd(20)} ${who.padEnd(6)} 完全に正しい ${own.filter((r) => !r.errors).length}/${own.length}` +
        `  読みの誤り率 ${((sum("errors") / sum("length")) * 100).toFixed(1)}%` +
        `  時間 中央 ${median(times)} 最長 ${Math.max(...times)}ミリ秒`,
    );
  }
}
const out = join(root, "private", "asr-results");
await mkdir(out, { recursive: true });
const file = join(out, `${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
await writeFile(file, JSON.stringify(report, null, 2));
console.log(`\n結果: ${file}`);
