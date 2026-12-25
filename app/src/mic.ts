/** 開いたマイク。音の大きさだけを取り出す。録音は残さない */
export interface Mic {
  /** いまの音の大きさ（dB）。まだ音が届いていなければ -100 */
  level(): number;
  settings: MediaTrackSettings;
  /** マイクが外れるなどして、音が来なくなった */
  onLost(callback: () => void): void;
  close(): void;
}

export async function openMic(echoCancellation: boolean): Promise<Mic> {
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
    ctx = new AudioContext();
    await ctx.resume();
    // 待つ間に外れると、外れた知らせ（ended）はもう来ない
    if (track.readyState === "ended") throw new Error("開く途中でマイクが外れた");
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    ctx.createMediaStreamSource(stream).connect(analyser);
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
      close,
    };
  } catch (error) {
    close();
    throw error;
  }
}
