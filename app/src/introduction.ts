// はじめて会った相手に名前を聞く。順番と台詞はプログラムが決め、LLMには名前の読み取りだけを頼む
import { splitCall } from "./call.ts";
import type { Spoken, State } from "./conductor.ts";

/** 言っていなければ、name は空。gender は、迷うときは unknown */
export type HeardName = { name: string; gender: "boy" | "girl" | "unknown" };

export interface IntroductionDeps<Clip> {
  readName(answer: string): Promise<HeardName>;
  /** 呼び方が決まった */
  save(call: string): Promise<void>;
  /** calls は、文の中に出てくる呼び方 */
  synthesize(text: string, calls: string[]): Promise<Clip>;
  play(clip: Clip): Promise<void>;
  stop(): void;
  onState(state: State): void;
  onSpeak(text: string): void;
  onError(error: unknown): void;
}

const HELLO = "はじめまして! おなまえ、おしえて?";
const AGAIN = "もういちど、おなまえをおしえて?";
const SORRY = "ごめんね。もういちど、おなまえをおしえて?";
const ASK_ADULT = "むずかしいなあ。おとなのひと、みぎうえのはぐるまから、なまえをいれてくれる?";
/** 名前を聞き直すのがこの回数になったら、大人に頼む。その後も、声では答えられる */
const TRIES = 3;

/** 音声認識の書き方の違いをそろえる */
function plain(text: string): string {
  return text
    .normalize("NFKC")
    .replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60))
    .replaceAll("違", "ちが")
    .replaceAll("合", "あ")
    .replaceAll("君", "くん")
    .replaceAll("男", "おとこ")
    .replaceAll("女", "おんな")
    .replaceAll("子", "こ")
    .replace(/[^\p{L}\p{N}]/gu, "");
}

/** 「うんち」や「ないと」のような言葉と間違えないように、全体が返事の形のときだけ認める */
const YES = /^(うん|はい|そう|あってる|あってます|いいよ|せいかい|ん)+(だよ|です|よ|ね|だね)*$/;
const NO = /^(ううん|ちがう|ちがいます|ちがった|いや|いいえ|だめ|あってない|あってません)+(だよ|です|よ|もん|の)*$/;
const DENY = /ちが|ううん|いいえ|あってな/;

export function yesOrNo(text: string): "yes" | "no" | null {
  const answer = plain(text);
  if (NO.test(answer)) return "no";
  return YES.test(answer) ? "yes" : null;
}

/** 「くん」「ちゃんがいい」「おとこのこ」のように、名前を言わない答えから決める */
export function pickSuffix(text: string): string | null {
  const answer = plain(text);
  if (/^(くん|おとこ|ぼく$)/.test(answer)) return "くん";
  if (/^(ちゃん|おんな|わたし$)/.test(answer)) return "ちゃん";
  if (/^(さん(?!さい)|どっちでも|どちらでも)/.test(answer)) return "さん";
  return null;
}

const SUFFIX = { boy: "くん", girl: "ちゃん", unknown: "" };

export class Introduction<Clip> {
  private readonly deps: IntroductionDeps<Clip>;
  private readonly fillers: Spoken<Clip>[];
  /** いま何の答えを待っているか */
  private step: "name" | "confirm" | "suffix" = "name";
  private name = "";
  private call = "";
  private misses = 0;
  /** 「くん」か「ちゃん」かを聞いて、分からなかったことがある */
  private unclear = false;
  private turn = 0;

  constructor(deps: IntroductionDeps<Clip>, fillers: Spoken<Clip>[]) {
    this.deps = deps;
    this.fillers = fillers;
  }

  /** 「うん」「ちがう」という答えを待っているか */
  get wantsYesOrNo() {
    return this.step === "confirm";
  }

  /** 最初から聞く */
  start(): Promise<void> {
    this.step = "name";
    this.name = this.call = "";
    this.misses = 0;
    return this.run((alive) => this.say(HELLO, alive));
  }

  /** やめて黙る */
  quit() {
    this.turn++;
    this.deps.stop();
  }

  hear(text: string): Promise<void> {
    return this.run(async (alive) => {
      if (this.step === "confirm") {
        const answer = yesOrNo(text);
        if (answer === "yes") return this.finish(alive);
        if (answer === "no") return this.askAgain(SORRY, alive);
      }
      if (this.step === "suffix") {
        const suffix = pickSuffix(text);
        if (suffix) {
          this.call = this.name + suffix;
          // 「どっちでも」からは決めきれないので、確かめる
          return suffix === "さん" ? this.confirm(alive) : this.finish(alive);
        }
        if (yesOrNo(text) === "no") return this.askAgain(SORRY, alive);
      }
      const heard = await this.read(text);
      if (alive()) await this.understand(heard, DENY.test(plain(text)), alive);
    });
  }

  private async run(work: (alive: () => boolean) => Promise<void>) {
    const turn = ++this.turn;
    const alive = () => turn === this.turn;
    this.deps.stop();
    this.deps.onState("thinking");
    try {
      await work(alive);
    } catch (error) {
      if (alive()) this.deps.onError(error);
      return;
    }
    if (alive()) this.deps.onState("idle");
  }

  /** 名前を読み取る。待つ間は、相づちを打つ */
  private async read(text: string): Promise<HeardName> {
    const { deps } = this;
    const filler = this.fillers[this.turn % this.fillers.length];
    deps.onSpeak(filler.text);
    const [heard] = await Promise.all([deps.readName(text), deps.play(filler.clip)]);
    return heard;
  }

  private async understand(heard: HeardName, denied: boolean, alive: () => boolean) {
    const { name, suffix } = splitCall(heard.name);
    const same = name === this.name;
    if (!name) {
      if (this.step === "name") return this.askAgain(AGAIN, alive);
      if (denied) return this.askAgain(SORRY, alive);
      if (this.step === "confirm") {
        return this.say(`${this.call}、であってる? うん、か、ちがう、でおしえてね。`, alive);
      }
      return this.askSuffix(alive);
    }
    if (this.step === "confirm" && same) {
      const call = suffix ? name + suffix : this.call;
      if (call !== this.call) {
        this.call = call;
        return this.confirm(alive);
      }
      return denied ? this.askAgain(SORRY, alive) : this.finish(alive);
    }
    const picking = this.step === "suffix" && same;
    this.name = name;
    this.call = name + (suffix || SUFFIX[heard.gender]);
    if (this.call === name) {
      if (!picking) this.unclear = false;
      return this.askSuffix(alive);
    }
    // 「ひなたくん」と選んで答えたなら、名前も確かめられている
    return picking && suffix && !denied ? this.finish(alive) : this.confirm(alive);
  }

  private askAgain(text: string, alive: () => boolean) {
    this.step = "name";
    this.name = this.call = "";
    return this.say(++this.misses >= TRIES ? ASK_ADULT : text, alive);
  }

  private confirm(alive: () => boolean) {
    this.step = "confirm";
    return this.say(`${this.call}、であってる?`, alive);
  }

  /** 性別は聞かずに、呼び方を選んでもらう。2回聞いても分からなければ、「さん」にする */
  private askSuffix(alive: () => boolean) {
    if (this.step === "suffix" && this.unclear) {
      this.call = `${this.name}さん`;
      return this.confirm(alive);
    }
    this.unclear = this.step === "suffix";
    this.step = "suffix";
    const calls = [`${this.name}くん`, `${this.name}ちゃん`];
    return this.say(`${calls[0]}と、${calls[1]}、どっちでよんだらいい?`, alive, calls);
  }

  private async finish(alive: () => boolean) {
    await this.deps.save(this.call);
    await this.say(`${this.call}、いいなまえだね。よろしくね!`, alive);
  }

  private async say(text: string, alive: () => boolean, calls = [this.call]) {
    const { deps } = this;
    const clip = await deps.synthesize(text, calls);
    if (!alive()) return;
    deps.onSpeak(text);
    deps.onState("talking");
    await deps.play(clip);
  }
}
