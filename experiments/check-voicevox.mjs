// VOICEVOX 互換エンジンの合成時間を測り、聞き比べ用の音声を保存する。
// 使い方: node experiments/check-voicevox.mjs --list
//         node experiments/check-voicevox.mjs --speaker <番号> [--url http://127.0.0.1:50021]
import { mkdir, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";

const { values: opt } = parseArgs({
  options: {
    list: { type: "boolean", default: false },
    speaker: { type: "string" },
    url: { type: "string", default: "http://127.0.0.1:50021" },
  },
});
if (!opt.list && !opt.speaker) {
  console.error("--list で声の番号を調べ、--speaker <番号> を指定してください。");
  process.exit(1);
}

const phrases = [
  "うーんとね。",
  "せーの!",
  "いち!",
  "わかった、いっしょに数えてみよう!",
  "わあ、きょうりゅうだ! なんて鳴いてる?",
];

async function call(path, init) {
  const res = await fetch(opt.url + path, init);
  if (!res.ok) throw new Error(`${path.split("?")[0]} ${res.status}: ${await res.text()}`);
  return res;
}

async function synthesize(text) {
  const query = await call(`/audio_query?${new URLSearchParams({ text, speaker: opt.speaker })}`, { method: "POST" });
  const wav = await call(`/synthesis?${new URLSearchParams({ speaker: opt.speaker })}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: await query.text(),
  });
  return Buffer.from(await wav.arrayBuffer());
}

try {
  if (opt.list) {
    for (const s of await (await call("/speakers")).json()) {
      console.log(`${s.name}: ${s.styles.map((x) => `${x.name}=${x.id}`).join(", ")}`);
    }
  } else {
    await synthesize("テスト"); // 声の読み込み時間を計測に含めない
    const dir = new URL("./results/", import.meta.url);
    await mkdir(dir, { recursive: true });
    for (const [i, text] of phrases.entries()) {
      const start = performance.now();
      const wav = await synthesize(text);
      const sec = ((performance.now() - start) / 1000).toFixed(2);
      const name = `voice-${opt.speaker}-${i + 1}.wav`;
      await writeFile(new URL(name, dir), wav);
      console.log(`${sec}秒  ${text}  → experiments/results/${name}`);
    }
  }
} catch (e) {
  console.error(
    e.cause?.code === "ECONNREFUSED" ? `${opt.url} に接続できません。音声合成エンジンを起動してください。` : e.message,
  );
  process.exitCode = 1;
}
