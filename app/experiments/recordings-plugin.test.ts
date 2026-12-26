import assert from "node:assert/strict";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { recordingsHandler } from "./recordings-plugin.ts";

test("決まった名前の録音だけを、この画面からだけ読み書きできる", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "uunto-"));
  const server = createServer((req, res) => void recordingsHandler(dir)(req, res));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    server.close();
    await rm(dir, { recursive: true });
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const put = (path: string, body: string, headers = {}) => fetch(base + path, { method: "PUT", body, headers });

  assert.equal((await put("/adult-01.wav", "おと")).status, 204);
  // 言ったことが書かれるまでは、録音ずみとして扱わない
  assert.deepEqual(await (await fetch(`${base}/`)).json(), {});
  assert.equal((await put("/adult-01.json", '{"text":"いやだ!"}')).status, 204);
  assert.deepEqual(await (await fetch(`${base}/`)).json(), { "adult-01": "いやだ!" });
  assert.equal(await (await fetch(`${base}/adult-01.wav?1`)).text(), "おと");

  for (const path of ["/..%2Fadult-01.wav", "/other.wav", "/adult-01.exe"]) assert.equal((await put(path, "x")).status, 404);
  assert.equal((await put("/child-01.wav", "x", { "Sec-Fetch-Site": "cross-site" })).status, 403);
  assert.deepEqual((await readdir(dir)).sort(), ["adult-01.json", "adult-01.wav"]);
});
