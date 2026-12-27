// 「1から10!」のような、はっきりした頼み方を聞き分ける。
// LLMに任せると、数えずに「数えられたね」と言うことがあるので、ここで分かるものは必ず始める

export type Range = { from: number; to: number };

const WORDS: Record<string, number> = {
  ...{ いち: 1, に: 2, さん: 3, よん: 4, し: 4, ご: 5, ろく: 6, なな: 7, しち: 7, はち: 8, きゅう: 9, く: 9, じゅう: 10 },
  ...{ わん: 1, つー: 2, すりー: 3, ふぉー: 4, ふぁいぶ: 5, しっくす: 6, せぶん: 7, えいと: 8, ないん: 9, てん: 10 },
};
const DIGITS = "〇一二三四五六七八九";
const NUMBER = `\\d{1,3}|[〇一二三四五六七八九十百]+|${Object.keys(WORDS).sort((a, b) => b.length - a.length).join("|")}`;

function toNumber(text: string): number {
  if (/^\d/.test(text)) return Number(text);
  if (text in WORDS) return WORDS[text];
  if (text === "百") return 100;
  const [tens, ones] = text.includes("十") ? text.split("十") : ["〇", text];
  return (tens ? DIGITS.indexOf(tens) : 1) * 10 + (ones ? DIGITS.indexOf(ones) : 0);
}

const START = "(?:じゃあ?|ねえ|つぎは?|こんどは?|えっと|いっしょに)*";
const END = "(?:を|で|も)?(?:いっしょに)?(?:かぞえ(?:て|よう|たい|る)|やって|やろう|やりたい|いこう|おねがい|もういっかい)?(?:みよう|みたい|ください|おねがい|ね|よ|の|もういっかい)*";
const BOTH = new RegExp(`^${START}(${NUMBER})から(${NUMBER})(?:まで)?${END}$`);
const TO = new RegExp(`^${START}(${NUMBER})まで${END}$`);
const FROM = new RegExp(`^${START}(${NUMBER})から${END}$`);
const COUNT = new RegExp(`^${START}(?:かず|すうじ)?(?:を)?(?:いっしょに)?かぞえ(?:て|よう|たい)(?:みよう|みたい|ください|おねがい|ね|よ|の)*$`);
const AGAIN = new RegExp(`^${START}(?:もう(?:いっかい|いちど)|もっかい)+${END}$`);

function plain(text: string): string {
  return text
    .normalize("NFKC")
    .replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60))
    .replace(/[^\p{L}\p{N}]/gu, "")
    .replace(/[一1]回/g, "いっかい")
    .replace(/[一1]度/g, "いちど")
    .replaceAll("数え", "かぞえ")
    .replaceAll("数字", "すうじ")
    .replaceAll("数", "かず")
    .replaceAll("一緒", "いっしょ")
    .replaceAll("次", "つぎ")
    .replaceAll("今度", "こんど")
    .replaceAll("願い", "ねがい");
}

/** 数えてほしいと分かれば範囲、分からなければ null。last は、さっき数えた範囲 */
export function countRequest(text: string, last: Range | null): Range | null {
  const asked = plain(text);
  const both = BOTH.exec(asked);
  if (both) return { from: toNumber(both[1]), to: toNumber(both[2]) };
  const to = TO.exec(asked);
  if (to) return { from: 1, to: toNumber(to[1]) };
  const from = FROM.exec(asked);
  if (from) {
    // 「3から」は10まで、「11から」は20まで
    const first = toNumber(from[1]);
    return { from: first, to: Math.floor(first / 10) * 10 + 10 };
  }
  if (COUNT.test(asked)) return { from: 1, to: 10 };
  return last && AGAIN.test(asked) ? last : null;
}
