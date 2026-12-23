// 進行役。発言を受け取ってから話し終えるまでの、状態と順番を決める
export type State = "idle" | "thinking" | "talking";

export type Message = { role: "user" | "assistant"; content: string };

export type ReplyEvent =
  | { type: "sentence"; text: string }
  | { type: "play"; name: string; args: unknown }
  | { type: "done" }
  | { type: "error"; message: string };

export type Spoken<Clip> = { text: string; clip: Clip };

export interface Deps<Clip> {
  startReply(history: Message[], onEvent: (event: ReplyEvent) => void): Promise<void>;
  cancelReply(): Promise<void>;
  synthesize(text: string): Promise<Clip>;
  play(clip: Clip): Promise<void>;
  stop(): void;
  onState(state: State): void;
  onSpeak(text: string): void;
  onError(error: unknown): void;
}

/** LLMに送る発言の数 */
const HISTORY_LIMIT = 10;
/** 一緒に数える遊びは v0.2 で作る。それまでの返事 */
const PLAY_NOT_READY = "いっしょに数えるの、もうすこしまってね。";
/** 読み上げられる返事が1つも来なかったとき。黙り込まないための一言 */
const NOTHING_TO_SAY = "うんうん、それで?";

export class Conductor<Clip> {
  private readonly deps: Deps<Clip>;
  private readonly fillers: Spoken<Clip>[];
  private history: Message[] = [];
  private turn = 0;
  /** 前の返事を待つのをやめる。止めた返事からは、終わりの知らせが来ないため */
  private abandon = () => {};

  /** fillers は「うーんと……」などの相づち。すぐ鳴らせるように、先に合成したものを渡す */
  constructor(deps: Deps<Clip>, fillers: Spoken<Clip>[]) {
    this.deps = deps;
    this.fillers = fillers;
  }

  /** 発言を受け取る。話している途中なら、やめて新しい発言に答える */
  async hear(text: string): Promise<void> {
    const { deps } = this;
    const turn = ++this.turn;
    const alive = () => turn === this.turn;

    this.abandon();
    deps.stop();
    deps.onState("thinking");
    const filler = this.fillers[turn % this.fillers.length];
    deps.onSpeak(filler.text);
    // 相づちが鳴り終わってから、返事の声を続ける
    let playing = deps.play(filler.clip);
    let voices: Promise<unknown> = Promise.resolve();

    this.history.push({ role: "user", content: text });
    this.history = this.history.slice(-HISTORY_LIMIT);
    let answer: Message | null = null;

    let said = false;
    const say = (sentence: string) => {
      said = true;
      const voice = voices.then(() => (alive() ? deps.synthesize(sentence) : null));
      voices = voice;
      playing = playing.then(async () => {
        const clip = await voice;
        if (clip === null || !alive()) return;
        // 途中で止められることがあるので、実際に話した文だけを履歴に残す
        if (answer) answer.content += sentence;
        else this.history.push((answer = { role: "assistant", content: sentence }));
        deps.onSpeak(sentence);
        deps.onState("talking");
        await deps.play(clip);
      });
      // 失敗は最後にまとめて受け取る。それまで「誰も受け取らない失敗」として扱わせない
      voice.catch(() => {});
      playing.catch(() => {});
    };

    try {
      await new Promise<void>((resolve, reject) => {
        this.abandon = resolve;
        const onEvent = (event: ReplyEvent) => {
          if (!alive()) return;
          if (event.type === "sentence") say(event.text);
          else if (event.type === "play") say(PLAY_NOT_READY);
          else if (event.type === "done") resolve();
          else reject(new Error(event.message));
        };
        // 前の返事を止めてから始める
        deps
          .cancelReply()
          .then(() => (alive() ? deps.startReply([...this.history], onEvent) : resolve()))
          .catch(reject);
      });
      if (alive() && !said) say(NOTHING_TO_SAY);
      await playing;
    } catch (error) {
      await playing.catch(() => {});
      if (alive()) deps.onError(error);
    }
    if (alive()) deps.onState("idle");
  }
}
