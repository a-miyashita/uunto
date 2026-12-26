// 名前の呼び方（「はるとくん」など）を扱う

/** 呼び方を、名前と「くん」などに分ける */
export function splitCall(call: string): { name: string; suffix: string } {
  const suffix = /.(くん|ちゃん|さん|さま)$/.exec(call)?.[1] ?? "";
  return { name: call.slice(0, call.length - suffix.length), suffix };
}

export const toKatakana = (text: string) =>
  text.replace(/[ぁ-ゖ]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0x60));

/**
 * 声にする文の中の呼び方を、カタカナに直す。
 * ひらがなのままだと、「はるとくんは」が「はる、と、く、ん、は」のように切れて読まれるため
 */
export function readable(text: string, calls: string[]): string {
  for (const call of calls) {
    const { name, suffix } = splitCall(call);
    // 「くん」などのない短い名前は、ほかの言葉の一部と見分けられない
    if (name && (suffix || name.length > 2)) text = text.replaceAll(call, toKatakana(name) + suffix);
  }
  return text;
}
