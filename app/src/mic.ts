/** 開いたマイク */
export interface Mic {
  /** いまの音の大きさ（dB）。まだ音が届いていなければ -100 */
  level(): number;
  settings: MediaTrackSettings;
  /** マイクが外れるなどして、音が来なくなった */
  onLost(callback: () => void): void;
  /** 音をそのまま受け取る。溜めるかどうかは、受け取る側が決める */
  onSamples(callback: (samples: Float32Array) => void): Promise<void>;
  close(): void;
}

/** sampleRate を省くと、機器に合わせる */
export async function openMic(echoCancellation: boolean, sampleRate?: number): Promise<Mic> {
  // 雑音除去と自動音量は、声の大きさを変えてしまうので切る
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation, noiseSuppression: false, autoGainControl: false },
  });
  const [track] = stream.getAudioTracks();
  let ctx: AudioContext | undefined;
  const close = () => {
    track.stop();
    void ctx?.close();
  };
  try {
    const opened = new AudioContext({ sampleRate });
    ctx = opened;
    await opened.resume();
    // 待つ間に外れると、外れた知らせ（ended）はもう来ない
    if (track.readyState === "ended") throw new Error("開く途中でマイクが外れた");
    const analyser = opened.createAnalyser();
    analyser.fftSize = 1024;
    const source = opened.createMediaStreamSource(stream);
    source.connect(analyser);
    const samples = new Float32Array(analyser.fftSize);
    return {
      level() {
        analyser.getFloatTimeDomainData(samples);
        let sum = 0;
        for (const x of samples) sum += x * x;
        return 10 * Math.log10(sum / samples.length + 1e-10);
      },
      settings: track.getSettings(),
      onLost: (callback) => track.addEventListener("ended", callback),
      async onSamples(callback) {
        await opened.audioWorklet.addModule("/recorder-worklet.js");
        const node = new AudioWorkletNode(opened, "recorder", {
          channelCount: 1,
          channelCountMode: "explicit",
          numberOfOutputs: 0,
        });
        node.port.onmessage = ({ data }: MessageEvent<Float32Array>) => callback(data);
        source.connect(node);
      },
      close,
    };
  } catch (error) {
    close();
    throw error;
  }
}
