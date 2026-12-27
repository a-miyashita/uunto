//! アバター。見た目、声、性格を1つの組にしたもの。中身は app/avatars/ にある。

use crate::config;
use serde::Deserialize;

macro_rules! avatar {
    ($id:literal) => {
        (
            $id,
            include_str!(concat!("../../avatars/", $id, "/avatar.json")),
            include_str!(concat!("../../avatars/", $id, "/persona.md")),
        )
    };
}

/// 選べるアバター。決めていなければ、最初のものを使う
const AVATARS: &[(&str, &str, &str)] = &[
    avatar!("robot"),
    avatar!("dinosaur"),
    avatar!("cat"),
    avatar!("ghost"),
    avatar!("fairy"),
];

pub struct Avatar {
    pub id: &'static str,
    persona: &'static str,
    pub about: About,
}

#[derive(Deserialize)]
pub struct About {
    pub label: String,
    /// 自分の呼び方
    me: String,
    /// 声の、models.json での id
    pub voice: String,
}

impl Avatar {
    pub fn all() -> Vec<Self> {
        let read = |&(id, about, persona)| Self {
            id,
            persona,
            about: serde_json::from_str(about).expect("avatar.json が正しくない"),
        };
        AVATARS.iter().map(read).collect()
    }

    /// 共通の指示に、性格と自分の呼び方を入れたもの。検証用の experiments/llm.mjs と合わせる
    pub fn prompt(&self) -> String {
        config::COMMON_PROMPT
            .replace("{persona}", self.persona.trim_end())
            .replace("{me}", &self.about.me)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fills_the_common_prompt_with_the_avatar() {
        for avatar in Avatar::all() {
            let prompt = avatar.prompt();
            assert!(!prompt.contains(['{', '}']), "{}", avatar.id);
            assert!(prompt.contains(&avatar.about.me), "{}", avatar.id);
            // 痛いときや危ないときの決まりは、どのアバターでも同じ
            assert!(prompt.contains("# はしゃがないとき"), "{}", avatar.id);
        }
        let robot = Avatar::all().remove(0).prompt();
        assert!(robot.starts_with("あなたは、小さな子供と遊ぶのが大好きな、元気なロボットです。"));
    }
}
