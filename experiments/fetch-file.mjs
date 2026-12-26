// 版とハッシュ値を固定したファイルを取得する。検証用と、アプリの開発用で使う
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync } from "node:fs";
import { mkdir, readdir, rename, rm, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

async function sha256(path) {
  const hash = createHash("sha256");
  await pipeline(createReadStream(path), hash);
  return hash.digest("hex");
}

/** dir に取得する。取得済みなら飛ばし、途中のものは続きから取得する。unzip があれば、その名前のフォルダに開く */
export async function fetchFile({ url, sha256: expected, unzip }, dir) {
  const name = basename(new URL(url).pathname);
  const path = join(dir, name);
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
  if (unzip && !existsSync(join(dir, unzip))) {
    const temp = join(dir, `${unzip}.part`);
    await rm(temp, { recursive: true, force: true });
    await mkdir(temp);
    // Windows 標準の tar は zip も開ける。Git Bash の tar は開けないので、場所を指定する
    execFileSync(join(process.env.SystemRoot, "System32", "tar.exe"), ["-xf", path, "-C", temp]);
    // 中身が1つのフォルダに入っていたら、そのフォルダを使う。版の入った名前を、呼ぶ側に書かずに済む
    const [only, ...others] = await readdir(temp, { withFileTypes: true });
    const nested = only?.isDirectory() && !others.length;
    await rename(nested ? join(temp, only.name) : temp, join(dir, unzip));
    if (nested) await rm(temp, { recursive: true });
  }
  console.log(`準備できた: ${name}`);
  return path;
}

/** すべて取得する。1つでも失敗したら、残りを終えてから、終了コードを 1 にする */
export async function fetchAll(files, dir) {
  await mkdir(dir, { recursive: true });
  const results = await Promise.allSettled(files.map((file) => fetchFile(file, dir)));
  for (const { reason } of results.filter((r) => r.status === "rejected")) {
    console.error(`失敗: ${reason.message}`);
    process.exitCode = 1;
  }
}
