// 音声認識を比べるための道具とモデル（合計 約4.7GB）を experiments/tools/ に取得する。
// 版とハッシュ値は asr-models.json で固定する。取得済みのものは飛ばし、途中のものは続きから取得する。
// 使い方: node experiments/setup-asr.mjs
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync } from "node:fs";
import { mkdir, readFile, rename, rm, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";

const tools = fileURLToPath(new URL("./tools/", import.meta.url));
const { files } = JSON.parse(await readFile(new URL("./asr-models.json", import.meta.url), "utf8"));

async function sha256(path) {
  const hash = createHash("sha256");
  await pipeline(createReadStream(path), hash);
  return hash.digest("hex");
}

async function fetchFile({ url, sha256: expected, unzip }) {
  const name = basename(new URL(url).pathname);
  const path = join(tools, name);
  if (!existsSync(path)) {
    console.log(`取得中: ${name}`);
    // 途中で切れていたら、続きから取得する
    const got = existsSync(`${path}.part`) ? (await stat(`${path}.part`)).size : 0;
    const res = await fetch(url, { headers: got ? { Range: `bytes=${got}-` } : {} });
    // 416 は、もう最後まで取得してあるとき
    if (res.status !== 416) {
      if (!res.ok) throw new Error(`${name} を取得できない: ${res.status}`);
      const flags = res.status === 206 ? "a" : "w";
      await pipeline(Readable.fromWeb(res.body), createWriteStream(`${path}.part`, { flags }));
    }
    const actual = await sha256(`${path}.part`);
    if (actual !== expected) {
      await rm(`${path}.part`);
      throw new Error(`${name} の中身が、決めたものと違う: ${actual}`);
    }
    // 確かめ終わったものだけを、使える名前にする
    await rename(`${path}.part`, path);
  }
  if (unzip && !existsSync(join(tools, unzip))) {
    const temp = join(tools, `${unzip}.part`);
    await rm(temp, { recursive: true, force: true });
    await mkdir(temp);
    // Windows 標準の tar は zip も開ける。Git Bash の tar は開けないので、場所を指定する
    execFileSync(join(process.env.SystemRoot, "System32", "tar.exe"), ["-xf", path, "-C", temp]);
    await rename(temp, join(tools, unzip));
  }
  console.log(`準備できた: ${name}`);
}

await mkdir(tools, { recursive: true });
const results = await Promise.allSettled(files.map(fetchFile));
for (const { reason } of results.filter((r) => r.status === "rejected")) {
  console.error(`失敗: ${reason.message}`);
  process.exitCode = 1;
}
