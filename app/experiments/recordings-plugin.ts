import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import type { Plugin } from "vite";

const NAME = /^(adult|child)-\d{2}\.(wav|json)$/;
const MAX_BYTES = 5_000_000;

async function readBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BYTES) throw new Error("大きすぎる");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/** /recordings/ への読み書きを、dir の中の決まった名前のファイルにつなぐ */
export function recordingsHandler(dir: string) {
  return async (req: IncomingMessage, res: ServerResponse) => {
    const reply = (status: number, body: string | Buffer = "", type = "text/plain; charset=utf-8") => {
      res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store" }).end(body);
    };
    try {
      // ほかのウェブページから、録音を読み書きさせない
      const site = req.headers["sec-fetch-site"];
      if (site !== undefined && site !== "same-origin") return reply(403, "この画面からだけ使える");
      const name = (req.url ?? "/").split("?")[0].slice(1);
      if (req.method === "GET" && name === "") {
        await mkdir(dir, { recursive: true });
        const files = (await readdir(dir)).filter((file) => NAME.test(file));
        const ids = files.filter((file) => file.endsWith(".json")).map((file) => file.slice(0, -5));
        const entries = ids
          .filter((id) => files.includes(`${id}.wav`))
          .map(async (id) => [id, JSON.parse(await readFile(join(dir, `${id}.json`), "utf8")).text]);
        return reply(200, JSON.stringify(Object.fromEntries(await Promise.all(entries))), "application/json");
      }
      if (!NAME.test(name)) return reply(404, "ない");
      if (req.method === "GET") return reply(200, await readFile(join(dir, name)), name.endsWith(".wav") ? "audio/wav" : "application/json");
      if (req.method !== "PUT") return reply(405, "使えない");
      await writeFile(join(dir, name), await readBody(req));
      return reply(204);
    } catch (error) {
      return reply(500, String(error));
    }
  };
}

/** 録音の画面が、private/recordings/ に保存できるようにする */
export function recordings(dir: string): Plugin {
  return {
    name: "recordings",
    configureServer(server) {
      server.middlewares.use("/recordings", (req, res) => void recordingsHandler(dir)(req, res));
    },
  };
}
