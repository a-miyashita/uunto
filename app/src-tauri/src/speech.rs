//! 流れてくる返事を、読み上げる一文ずつに分ける。

use regex::Regex;
use std::sync::LazyLock;

/// 文の中に文字で書かれてしまった遊びの指定。例: count_together(from=10, to=1)
static WRITTEN_PLAY: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"[A-Za-z]+(?:_[A-Za-z]+)+\s*(?:[(（][^)）]*[)）]|\{[^}]*\})?").unwrap()
});
static EMOJI: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}\u{1F3FB}-\u{1F3FF}\u{200D}\u{20E3}\u{FE0F}]")
        .unwrap()
});

fn is_end(c: char) -> bool {
    matches!(c, '。' | '!' | '?' | '！' | '？')
}

/// 読み上げられないものを取り除く。読むものが残らなければ None
fn clean(text: &str) -> Option<String> {
    let text = WRITTEN_PLAY.replace_all(text, "");
    let text = EMOJI.replace_all(&text, "");
    let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
    text.chars().any(char::is_alphanumeric).then_some(text)
}

#[derive(Default)]
pub struct SentenceSplitter {
    rest: String,
}

impl SentenceSplitter {
    /// 続きを足し、できあがった文を返す
    pub fn push(&mut self, text: &str) -> Vec<String> {
        self.rest.push_str(text);
        let mut sentences = Vec::new();
        while let Some(start) = self.rest.find(is_end) {
            // 「!?」のように続く記号は、同じ文に含める
            let tail = &self.rest[start..];
            let end = start + tail.find(|c| !is_end(c)).unwrap_or(tail.len());
            let sentence: String = self.rest.drain(..end).collect();
            sentences.extend(clean(&sentence));
        }
        sentences
    }

    /// 終わりの記号がないまま残った文を返す
    pub fn finish(self) -> Option<String> {
        clean(&self.rest)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn split(chunks: &[&str]) -> Vec<String> {
        let mut splitter = SentenceSplitter::default();
        let mut all: Vec<String> = chunks.iter().flat_map(|c| splitter.push(c)).collect();
        all.extend(splitter.finish());
        all
    }

    #[test]
    fn splits_as_soon_as_a_sentence_ends() {
        let mut s = SentenceSplitter::default();
        assert!(s.push("わあ、きょう").is_empty());
        assert_eq!(s.push("りゅうだ! なんて"), ["わあ、きょうりゅうだ!"]);
        assert_eq!(s.push("鳴いてる?"), ["なんて鳴いてる?"]);
        assert_eq!(s.finish(), None);
    }

    #[test]
    fn handles_full_width_marks_and_leftovers() {
        assert_eq!(
            split(&["すごい！そうなの？うん。またね"]),
            ["すごい！", "そうなの？", "うん。", "またね"]
        );
    }

    #[test]
    fn keeps_repeated_marks_together() {
        assert_eq!(split(&["ええっ!? ほんと?"]), ["ええっ!?", "ほんと?"]);
        // 記号が次のかたまりに分かれて届いても、記号だけの文は作らない
        assert_eq!(split(&["ええっ!", "? ほんと?"]), ["ええっ!", "ほんと?"]);
    }

    #[test]
    fn removes_written_play() {
        assert_eq!(
            split(&["いっしょに数えよう! count_together(from=10, ", "to=1)"]),
            ["いっしょに数えよう!"]
        );
        assert_eq!(split(&["count_together{\"from\": 1}せーの!"]), ["せーの!"]);
        assert_eq!(split(&["count_together（from=1）"]), Vec::<String>::new());
    }

    #[test]
    fn removes_emoji_and_newlines() {
        assert_eq!(
            split(&["ねこ、\nかわいいね🐱✨! 👨‍👩‍👧"]),
            ["ねこ、 かわいいね!"]
        );
    }

    #[test]
    fn keeps_digits() {
        assert_eq!(split(&["1から10!"]), ["1から10!"]);
    }
}
