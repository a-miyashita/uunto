// 足りないモデルをダウンロードする画面
import * as engines from "./engines.ts";
import { gigabytes, remaining } from "./amount.ts";

const $ = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!;

export class Downloader {
  private panel = $("#download");
  private list = $("#models");
  private status = $("#download-status");
  private bar = $<HTMLProgressElement>("#download-progress");
  private start = $<HTMLButtonElement>("#download-start");
  private cancel = $<HTMLButtonElement>("#download-cancel");
  private missing: engines.Model[] = [];
  private canGoBack = false;
  /** 始めた回ごとに増やす。やめた後に届いた知らせを使わないため */
  private attempt = 0;

  private back = $<HTMLButtonElement>("#download-back");
  private about = $("#download-about");
  private onDone = () => {};
  private onBack = () => {};

  constructor() {
    this.back.addEventListener("click", () => this.onBack());
    this.start.addEventListener("click", () => void this.download());
    this.cancel.addEventListener("click", () => {
      this.attempt++;
      void engines.cancelDownload();
      this.stop("やめました。続きから始められます。");
    });
  }

  /** 取得している最中か */
  get running() {
    return !this.panel.hidden && !this.cancel.hidden;
  }

  /** onDone は、すべてそろったときに呼ばれる。onBack があれば、取得せずに戻るボタンを出す */
  show(missing: engines.Model[], about: string, onDone: () => void, onBack?: () => void) {
    this.onDone = onDone;
    this.onBack = onBack ?? (() => {});
    this.canGoBack = !!onBack;
    this.about.textContent = about;
    this.missing = missing;
    this.list.replaceChildren(
      ...missing.map(({ label, missing, license, source, terms }) => {
        const item = document.createElement("li");
        const detail = document.createElement("small");
        detail.textContent = `取得元: ${source}　規約: ${license}${terms ? `、${terms}` : ""}`;
        item.append(`${label} ${gigabytes(missing)}`, detail);
        return item;
      }),
    );
    const total = missing.reduce((sum, model) => sum + model.missing, 0);
    this.start.textContent = `ダウンロードする（${gigabytes(total)}）`;
    this.stop("");
    this.panel.hidden = false;
  }

  hide() {
    this.panel.hidden = true;
  }

  private stop(message: string) {
    this.status.textContent = message;
    this.bar.hidden = true;
    this.start.hidden = false;
    this.back.hidden = !this.canGoBack;
    this.cancel.hidden = true;
  }

  private async download() {
    const attempt = ++this.attempt;
    this.start.hidden = true;
    this.back.hidden = true;
    this.cancel.hidden = false;
    this.bar.hidden = false;
    this.bar.removeAttribute("value");
    this.status.textContent = "じゅんびしています……";
    const startedAt = performance.now();
    let before: number | null = null;
    const onEvent = (event: engines.DownloadEvent) => {
      if (attempt !== this.attempt) return;
      if (event.type === "progress") {
        const { done, total, checking } = event;
        before ??= done;
        this.bar.max = total;
        this.bar.value = done;
        const left = checking
          ? "中身を確かめています"
          : remaining(done - before, total - done, performance.now() - startedAt);
        this.status.textContent = `${gigabytes(done)} / ${gigabytes(total)}${left && `（${left}）`}`;
      } else if (event.type === "done") this.onDone();
      else this.stop(event.message);
    };
    try {
      await engines.downloadModels(
        this.missing.map(({ id }) => id),
        onEvent,
      );
    } catch (error) {
      onEvent({ type: "error", message: String(error) });
    }
  }
}
