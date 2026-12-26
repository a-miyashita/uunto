// 声を1つずつ鳴らし、いまの音の大きさを測る
export class Player {
  private readonly ctx = new AudioContext();
  private readonly analyser = this.ctx.createAnalyser();
  private readonly samples: Float32Array<ArrayBuffer>;
  private current: AudioBufferSourceNode | null = null;

  constructor() {
    this.analyser.fftSize = 1024;
    this.samples = new Float32Array(this.analyser.fftSize);
    this.analyser.connect(this.ctx.destination);
  }

  decode(wav: ArrayBuffer): Promise<AudioBuffer> {
    return this.ctx.decodeAudioData(wav);
  }

  /** 鳴り終わるか、stop されると終わる */
  play(clip: AudioBuffer): Promise<void> {
    this.stop();
    // 最初の操作があるまで、WebView2 は音を止めている
    void this.ctx.resume();
    const source = this.ctx.createBufferSource();
    source.buffer = clip;
    source.connect(this.analyser);
    this.current = source;
    return new Promise((resolve) => {
      source.onended = () => {
        source.disconnect();
        if (this.current === source) this.current = null;
        resolve();
      };
      source.start();
    });
  }

  stop() {
    this.current?.stop();
    this.current = null;
  }

  /** 音の大きさ。0（無音）から1 */
  level(): number {
    this.analyser.getFloatTimeDomainData(this.samples);
    let sum = 0;
    for (const x of this.samples) sum += x * x;
    return Math.min(1, Math.sqrt(sum / this.samples.length) * 6);
  }
}
