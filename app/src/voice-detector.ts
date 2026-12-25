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
};

export type VoiceEvent = { type: "start" } | { type: "end"; agoMs: number };

export class VoiceDetector {
  private readonly recent: { at: number; db: number }[] = [];
  private speaking = false;
  /** いまの状態と食い違う音が、いつから続いているか */
  private changedAt: number | null = null;

  /** 大きさを1つ受け取る。声が始まったか終わったと分かれば、知らせる */
  push(db: number, now: number): VoiceEvent | null {
    this.recent.push({ at: now, db });
    while (this.recent[0].at < now - DETECTOR.floorMs) this.recent.shift();

    const over = db - this.floor();
    const changing = this.speaking ? over < DETECTOR.endDb : over >= DETECTOR.startDb;
    if (!changing) {
      this.changedAt = null;
      return null;
    }
    this.changedAt ??= now;
    const lasted = now - this.changedAt;
    if (lasted < (this.speaking ? DETECTOR.endMs : DETECTOR.startMs)) return null;
    this.speaking = !this.speaking;
    this.changedAt = null;
    return this.speaking ? { type: "start" } : { type: "end", agoMs: lasted };
  }

  private floor(): number {
    const sorted = this.recent.map((x) => x.db).sort((a, b) => a - b);
    return Math.max(DETECTOR.minFloorDb, sorted[Math.floor(sorted.length * DETECTOR.floorRank)]);
  }
}
