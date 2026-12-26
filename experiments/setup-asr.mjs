// 音声認識を比べるための道具とモデル（合計 約4.7GB）を experiments/tools/ に取得する。
// 版とハッシュ値は asr-models.json で固定する。取得済みのものは飛ばし、途中のものは続きから取得する。
// 使い方: node experiments/setup-asr.mjs
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { fetchAll } from "./fetch-file.mjs";

const { files } = JSON.parse(await readFile(new URL("./asr-models.json", import.meta.url), "utf8"));
await fetchAll(files, fileURLToPath(new URL("./tools/", import.meta.url)));
