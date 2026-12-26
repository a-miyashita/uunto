// 進行役。発言を受け取ってから話し終えるまでの、状態と順番を決める
import { type Clock, countTogether, numbersToCount, TEMPO, type VoiceSource } from "./count.ts";

/** listening は、掛け合いで子供の声を待っている間 */
export type State = "idle" | "thinking" | "talking" | "listening";

export type Play = { name: string; args: unknown };

/** play は、この発言で始めた遊び */
export type Message = { role: "user" | "assistant"; content: string; play?: Play };

export type ReplyEvent =
  | { type: "sentence"; text: string }
  | ({ type: "play" } & Play)
  | { type: "done" }
  | { type: "error"; message: string };

export type Spoken<Clip> = { text: string; clip: Clip };

export interface Deps<Clip> {
  startReply(history: Message[], onEvent: (event: ReplyEvent) => void): Promise<void>;
  cancelReply(): Promise<void>;
  synthesize(text: string): Promise<Clip>;
  /** 何度も使う決まった声。一度作ったら使い回す */
  fixed(text: string): Promise<Clip>;
  play(clip: Clip): Promise<void>;
  stop(): void;
  onState(state: State): void;
  onSpeak(text: string): void;
  /** 掛け合いが始まった、終わった */
  onPlay(active: boolean): void;
  onError(error: unknown): void;
  voice: VoiceSource;
  clock: Clock;
}

/** LLMに送る発言の数 */
const HISTORY_LIMIT = 10;
/** 一緒に数える遊びの名前。prompts/tools.json と合わせる */
const COUNT = "count_together";
const READY = "せーの!";
const PRAISE = "すごい!";
const GOODBYE = "またあそぼうね!";
/** ひらがなで渡すと「はち!」が「わ、ち」と読まれるので、数字で渡す */
const numberText = (n: number) => `${n}!`;
/** 遊びの中で、何個先の数まで声を作っておくか */
const LOOKAHEAD = 2;

/** 起動時に作っておく声 */
export const FIXED_TEXTS = [READY, PRAISE, GOODBYE, ...numbersToCount({}).map(numberText)];

/** 読み上げられる返事が1つも来なかったとき。黙り込まないための一言 */
const NOTHING_TO_SAY = "うんうん、それで?";

export class Conductor<Clip> {
  private readonly deps: Deps<Clip>;
  private readonly fillers: Spoken<Clip>[];
  private history: Message[] = [];
  private turn = 0;
  /** 前の返事を待つのをやめる。止めた返事からは、終わりの知らせが来ないため */
  private abandon = () => {};
  private play: AbortController | null = null;

  /** fillers は「うーんと……」などの相づち。すぐ鳴らせるように、先に合成したものを渡す */
  constructor(deps: Deps<Clip>, fillers: Spoken<Clip>[]) {
    this.deps = deps;
    this.fillers = fillers;
  }

  /** 掛け合いを途中でやめる */
  stopPlay() {
    if (!this.play) return;
    this.play.abort();
    this.deps.stop();
  }

  /** 話すのも遊びもやめて、黙る。会話の履歴は残す */
  quit() {
    this.turn++;
    this.abandon();
    this.deps.stop();
    this.deps.cancelReply().catch(() => {});
    if (!this.play) return;
    this.play.abort();
    this.play = null;
    this.deps.onPlay(false);
  }

  /** 話す相手が替わったとき。前の相手との会話を忘れる */
  forget() {
    this.quit();
    this.history = [];
  }

  /** 自分から声をかける。話しかけられたら、やめて答える */
  async greet(text: string): Promise<void> {
    const { deps } = this;
    const turn = ++this.turn;
    const alive = () => turn === this.turn;
    try {
      const clip = await deps.synthesize(text);
      if (!alive()) return;
      deps.onSpeak(text);
      deps.onState("talking");
      await deps.play(clip);
    } catch (error) {
      if (alive()) deps.onError(error);
      return;
    }
    if (alive()) deps.onState("idle");
  }

  /** 発言を受け取る。話している途中なら、やめて新しい発言に答える */
  async hear(text: string): Promise<void> {
    const { deps } = this;
    const turn = ++this.turn;
    const alive = () => turn === this.turn;

    this.abandon();
    this.play?.abort();
    deps.stop();
    deps.onState("thinking");
    const filler = this.fillers[turn % this.fillers.length];
    deps.onSpeak(filler.text);
    // 相づちが鳴り終わってから、返事の声を続ける
    let playing = deps.play(filler.clip);
    let voices: Promise<unknown> = Promise.resolve();

    this.history.push({ role: "user", content: text });
    this.history = this.history.slice(-HISTORY_LIMIT);
    let answer = null as Message | null;

    let said = false;
    let numbers = null as number[] | null;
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
          else if (event.type === "play") {
            // 始めるのは、返事を話し終えてから。いくつ来ても、最初の1つだけを使う
            if (event.name === COUNT) numbers ??= numbersToCount(event.args);
          } else if (event.type === "done") resolve();
          else reject(new Error(event.message));
        };
        // 前の返事を止めてから始める
        deps
          .cancelReply()
          .then(() => (alive() ? deps.startReply([...this.history], onEvent) : resolve()))
          .catch(reject);
      });
      if (alive() && !said && !numbers) say(NOTHING_TO_SAY);
      await playing;
      if (alive() && numbers) {
        // 指定も残さないと、LLMが「数えよう」と言うだけで遊びを呼ばなくなる
        const play = { name: COUNT, args: { from: numbers[0], to: numbers.at(-1) } };
        if (answer) answer.play = play;
        else this.history.push({ role: "assistant", content: "", play });
        await this.count(numbers, alive);
      }
    } catch (error) {
      await playing.catch(() => {});
      if (alive()) deps.onError(error);
    }
    if (alive()) deps.onState("idle");
  }

  /** 一緒に数える。進行はここから先、LLMを待たない */
  private async count(numbers: number[], alive: () => boolean) {
    const { deps } = this;
    const play = new AbortController();
    this.play = play;
    const speak = async (text: string) => {
      const clip = await deps.fixed(text);
      // 声を作っている間に、やめることがある
      if (!alive() || this.play?.signal.aborted) return;
      deps.onSpeak(text);
      deps.onState("talking");
      await deps.play(clip);
    };
    // 先の数の声を作っておく。失敗は、その数を言うときに受け取る
    const prepare = (from: number) => {
      for (const n of numbers.slice(from, from + LOOKAHEAD)) deps.fixed(numberText(n)).catch(() => {});
    };
    deps.onPlay(true);
    try {
      prepare(0);
      let next = 0;
      const finished = await countTogether(
        numbers,
        {
          ready: () => speak(READY),
          say: (n) => {
            prepare(++next);
            return speak(numberText(n));
          },
          onWait: () => deps.onState("listening"),
          voice: deps.voice,
          clock: deps.clock,
          tempo: TEMPO,
        },
        play.signal,
      );
      if (!alive()) return;
      // 遊びの間の言葉は履歴に入れない。「すごい!」を入れると、LLMがまねて、数える前にほめてしまう
      // 終わりの一言は、もう途中でやめる対象ではない
      this.play = null;
      await speak(finished ? PRAISE : GOODBYE);
    } finally {
      if (this.play === play) this.play = null;
      if (alive()) deps.onPlay(false);
    }
  }
}
