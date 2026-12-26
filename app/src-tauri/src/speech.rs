//! 流れてくる返事を、読み上げる一文ずつに分ける。

use crate::brain::BrainEvent;
use regex::Regex;
use serde_json::{Map, Value};
use std::sync::LazyLock;

/// 文の中に文字で書かれてしまった遊びの指定。次の2つの形を読む
/// - {"name": "count_together", "arguments": {"from": 10, "to": 1}}
/// - count_together(from=10, to=1)。前に call: が付くこともある
static WRITTEN_PLAY: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(concat!(
        r#"\{\s*"name"\s*:\s*"(?<json_name>\w+)"\s*(?:,\s*"(?:arguments|parameters)"\s*:\s*(?<json_args>\{[^{}]*\})\s*)?\}"#,
        r"|(?:call\s*:\s*)?(?<name>[A-Za-z]+(?:_[A-Za-z]+)+)\s*(?<args>[(（][^)）]*[)）]|\{[^}]*\})?",
    ))
    .unwrap()
});
/// 指定を囲む印。```json や <tool_call> など
static WRAPPER: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"```[a-z_]*|</?[A-Za-z_]+>").unwrap());
/// その中の値。from=10 と "from": 10 のどちらの形も読む
static WRITTEN_ARG: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r#"([A-Za-z_]+)["']?\s*[=:：＝]\s*["']?(-?[0-9]+)"#).unwrap());
static NUMBER: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"-?[0-9]+").unwrap());
static EMOJI: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}\u{1F3FB}-\u{1F3FF}\u{200D}\u{20E3}\u{FE0F}]")
        .unwrap()
});

fn written_play(c: &regex::Captures) -> BrainEvent {
    let group = |a, b| c.name(a).or(c.name(b)).map_or("", |m| m.as_str());
    let text = group("json_args", "args");
    let number = |s: &str| s.parse::<i64>().ok().map(Value::from);
    let mut args: Map<String, Value> = WRITTEN_ARG
        .captures_iter(text)
        .filter_map(|a| Some((a[1].to_string(), number(&a[2])?)))
        .collect();
    if args.is_empty() {
        // 名前のない (10, 1) は、tools.json に書いた順とみなす
        let numbers = NUMBER.find_iter(text).filter_map(|m| number(m.as_str()));
        args = ["from", "to"]
            .map(String::from)
            .into_iter()
            .zip(numbers)
            .collect();
    }
    BrainEvent::Play {
        name: group("json_name", "name").to_string(),
        args: args.into(),
    }
}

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

fn to_events(text: &str) -> Vec<BrainEvent> {
    let text = &WRAPPER.replace_all(text, "");
    let sentence = clean(text).map(BrainEvent::Sentence);
    let plays = WRITTEN_PLAY.captures_iter(text).map(|c| written_play(&c));
    sentence.into_iter().chain(plays).collect()
}

#[derive(Default)]
pub struct SentenceSplitter {
    rest: String,
}

impl SentenceSplitter {
    /// 続きを足し、できあがった文と、文字で書かれた遊びの指定を返す
    pub fn push(&mut self, text: &str) -> Vec<BrainEvent> {
        self.rest.push_str(text);
        let mut events = Vec::new();
        while let Some(start) = self.rest.find(is_end) {
            // 「!?」のように続く記号は、同じ文に含める
            let tail = &self.rest[start..];
            let end = start + tail.find(|c| !is_end(c)).unwrap_or(tail.len());
            let sentence: String = self.rest.drain(..end).collect();
            events.extend(to_events(&sentence));
        }
        events
    }

    /// 終わりの記号がないまま残った分を返す
    pub fn finish(self) -> Vec<BrainEvent> {
        to_events(&self.rest)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn events(chunks: &[&str]) -> Vec<BrainEvent> {
        let mut splitter = SentenceSplitter::default();
        let mut all: Vec<_> = chunks.iter().flat_map(|c| splitter.push(c)).collect();
        all.extend(splitter.finish());
        all
    }

    fn sentences(events: Vec<BrainEvent>) -> Vec<String> {
        let text = |e| match e {
            BrainEvent::Sentence(text) => Some(text),
            BrainEvent::Play { .. } => None,
        };
        events.into_iter().filter_map(text).collect()
    }

    fn split(chunks: &[&str]) -> Vec<String> {
        sentences(events(chunks))
    }

    #[test]
    fn turns_written_play_into_play() {
        let play = |args| BrainEvent::Play {
            name: "count_together".into(),
            args,
        };
        assert_eq!(
            events(&["数えよう! count_together(from=10, ", "to=1)"]),
            [
                BrainEvent::Sentence("数えよう!".into()),
                play(json!({ "from": 10, "to": 1 }))
            ]
        );
        assert_eq!(
            events(&["count_together{\"from\": 3, \"to\": \"5\"}"]),
            [play(json!({ "from": 3, "to": 5 }))]
        );
        for call in [
            "call:count_together{from:1,to:8}",
            "call:count_together(from=1, to=8)",
        ] {
            assert_eq!(
                events(&["数えよう。", call]),
                [
                    BrainEvent::Sentence("数えよう。".into()),
                    play(json!({ "from": 1, "to": 8 }))
                ]
            );
        }
        assert_eq!(events(&["count_together"]), [play(json!({}))]);
        assert_eq!(
            events(&["count_together(10, 1)"]),
            [play(json!({ "from": 10, "to": 1 }))]
        );
    }

    #[test]
    fn turns_written_json_into_play() {
        let json = r#"{"name": "count_together", "arguments": {"from": 10, "to": 1}}"#;
        let play = BrainEvent::Play {
            name: "count_together".into(),
            args: json!({ "from": 10, "to": 1 }),
        };
        assert_eq!(events(&[json]), std::slice::from_ref(&play));
        for text in [
            format!("数えよう!\n```json\n{json}\n```"),
            format!("数えよう!<tool_call>{json}</tool_call>"),
        ] {
            assert_eq!(
                events(&[&text]),
                [BrainEvent::Sentence("数えよう!".into()), play.clone()]
            );
        }
    }

    #[test]
    fn splits_as_soon_as_a_sentence_ends() {
        let mut s = SentenceSplitter::default();
        assert!(s.push("わあ、きょう").is_empty());
        assert_eq!(
            sentences(s.push("りゅうだ! なんて")),
            ["わあ、きょうりゅうだ!"]
        );
        assert_eq!(sentences(s.push("鳴いてる?")), ["なんて鳴いてる?"]);
        assert!(s.finish().is_empty());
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
