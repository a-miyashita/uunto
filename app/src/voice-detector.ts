// 音の大きさの並びから、声の始まりと終わりを決める。何の音かは見分けない

export const DETECTOR = {
  /** 周りの静かさより、これだけ大きければ声とみなす（dB） */
  startDb: 12,
  /** これより小さくなったら、声が終わったとみなす（dB）。始まりより低くし、細かく途切れるのを防ぐ */
  endDb: 8,
  /** これより短い音は、物音とみなす */
  startMs: 60,
  /** これより短い途切れは、声の続きとみなす */
  endMs: 250,
  /** 周りの静かさを、直近のどれだけの長さから求めるか */
  floorMs: 5000,
  /** その中で、小さいほうから何割の位置の値を使うか。声が続いても、間の静かな部分を拾えるよう低くする */
  floorRank: 0.1,
  /** 周りの静かさの下限（dB）。とても静かなときに、わずかな音で反応しないようにする */
  minFloorDb: -70,
  /** 開いた直後の音は安定しないことがあるので、この長さだけ、周りの静かさを求めるのに使わない */
  settleMs: 300,
  /** 開いてからこの長さは、周りの静かさをまだ決められないので、openingFloorDb とみなす */
  openingMs: 1000,
  openingFloorDb: -60,
};

/** pause は、声が途切れた知らせ。声が続けば、もう一度来ることがある */
export type VoiceEvent = { type: "start" } | { type: "pause" } | { type: "end"; agoMs: number };

export interface DetectorOptions {
  /** これより短い途切れは、声の続きとみなす */
  endMs?: number;
  /** 途切れがこの長さになったら、終わりと決める前に知らせる。省くと知らせない */
  pauseMs?: number;
}

export class VoiceDetector {
  private readonly recent: { at: number; db: number }[] = [];
  private openedAt: number | null = null;
  private speaking = false;
  /** 声とみなせる大きさの音が、いつから続いているか */
  private loudSince: number | null = null;
  /** 声が、いつから途切れているか。短い物音では、途切れが終わったとみなさない */
  private quietSince: number | null = null;
  private paused = false;
  /** 最後に大きさを受け取った時刻 */
  private now = 0;
  /** いまの声を使わないと決めたか */
  private skipping = false;
  private readonly endMs: number;
  private readonly pauseMs: number;

  constructor({ endMs = DETECTOR.endMs, pauseMs = Infinity }: DetectorOptions = {}) {
    this.endMs = endMs;
    this.pauseMs = pauseMs;
  }

  /** いまの声は使わない。次の声を早く受け取れるよう、短い途切れで終わりとみなす */
  skip() {
    this.skipping = this.speaking;
  }

  /** いま、使う声が出ているか。終わりを長く待つ設定でも、短い途切れで声が止まったとみなす */
  get hearing(): boolean {
    if (!this.speaking || this.skipping) return false;
    return this.quietSince === null || this.now - this.quietSince < DETECTOR.endMs;
  }

  /** 大きさを1つ受け取る。声が始まったか終わったと分かれば、知らせる */
  push(db: number, now: number): VoiceEvent | null {
    this.now = now;
    const over = db - this.floor(db, now);
    const loud = over >= (this.speaking ? DETECTOR.endDb : DETECTOR.startDb);
    if (loud) this.loudSince ??= now;
    else this.loudSince = null;
    const isVoice = this.loudSince !== null && now - this.loudSince >= DETECTOR.startMs;

    if (!this.speaking) {
      if (!isVoice) return null;
      this.speaking = true;
      this.quietSince = null;
      this.paused = false;
      return { type: "start" };
    }
    if (isVoice) {
      this.quietSince = null;
      this.paused = false;
    } else if (!loud) this.quietSince ??= now;
    // 音が出ている間は、声の続きか物音かが分かるまで決めない
    if (loud || this.quietSince === null) return null;
    const agoMs = now - this.quietSince;
    if (agoMs < (this.skipping ? Math.min(this.endMs, DETECTOR.endMs) : this.endMs)) {
      if (this.paused || agoMs < this.pauseMs) return null;
      this.paused = true;
      return { type: "pause" };
    }
    this.speaking = false;
    this.skipping = false;
    return { type: "end", agoMs };
  }

  /** 周りの静かさ（dB） */
  private floor(db: number, now: number): number {
    this.openedAt ??= now;
    const opened = now - this.openedAt;
    if (opened >= DETECTOR.settleMs) this.recent.push({ at: now, db });
    if (opened < DETECTOR.openingMs) return DETECTOR.openingFloorDb;
    while (this.recent[0].at < now - DETECTOR.floorMs) this.recent.shift();
    const sorted = this.recent.map((x) => x.db).sort((a, b) => a - b);
    return Math.max(DETECTOR.minFloorDb, sorted[Math.floor(sorted.length * DETECTOR.floorRank)]);
  }
}
