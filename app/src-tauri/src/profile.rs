//! 話す相手のプロフィール。このPCの中にだけ置く。

use crate::{config, store};
use serde::{Deserialize, Serialize};
use std::{path::PathBuf, sync::Mutex};

const MAX_CALL: usize = 20;

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(default)]
pub struct Profile {
    /// 「はるとくん」のような、名前の呼び方。空なら、まだ聞いていない
    pub call: String,
    pub age: Option<u8>,
}

impl Profile {
    /// 呼び方は指示文に入れて読み上げるので、入れられる形に整える
    fn tidy(self) -> Result<Self, String> {
        let call = self.call.split_whitespace().collect::<Vec<_>>().join(" ");
        if call.chars().count() > MAX_CALL {
            return Err(format!("なまえは{MAX_CALL}文字までにしてください"));
        }
        if !call
            .chars()
            .all(|c| c.is_alphanumeric() || " ・ー-".contains(c))
        {
            return Err("なまえに記号は使えません".into());
        }
        if self.age.is_some_and(|age| !(1..=120).contains(&age)) {
            return Err("ねんれいは1から120までにしてください".into());
        }
        Ok(Self { call, ..self })
    }

    /// LLMへの指示に足す文。決まっていないことの行は入れない
    pub fn prompt(&self) -> String {
        let age = self.age.map(|age| age.to_string()).unwrap_or_default();
        let values = [("{call}", self.call.as_str()), ("{age}", age.as_str())];
        if values.iter().all(|(_, value)| value.is_empty()) {
            return String::new();
        }
        config::PARTNER
            .lines()
            .filter(|line| {
                !values
                    .iter()
                    .any(|(key, value)| value.is_empty() && line.contains(key))
            })
            .map(|line| {
                let fill = |line: String, (key, value): &(&str, &str)| line.replace(key, value);
                values.iter().fold(line.to_owned(), fill) + "\n"
            })
            .collect()
    }
}

pub struct ProfileStore {
    file: PathBuf,
    current: Mutex<Profile>,
}

impl ProfileStore {
    pub fn new(file: PathBuf) -> Self {
        // 手で書き換えられて使えない値になっていたら、決まっていないものとして扱う
        let current = store::load::<Profile>(&file).tidy().unwrap_or_default();
        Self {
            file,
            current: Mutex::new(current),
        }
    }

    pub fn get(&self) -> Profile {
        self.current.lock().unwrap().clone()
    }

    pub fn save(&self, profile: Profile) -> Result<Profile, String> {
        let profile = profile.tidy()?;
        let mut current = self.current.lock().unwrap();
        store::save(&self.file, &profile)?;
        *current = profile.clone();
        Ok(profile)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn profile(call: &str, age: Option<u8>) -> Profile {
        Profile {
            call: call.into(),
            age,
        }
    }

    #[test]
    fn tells_the_brain_only_what_is_known() {
        assert_eq!(Profile::default().prompt(), "");
        let both = profile("はるとくん", Some(4)).prompt();
        assert!(
            both.contains("「はるとくん」") && both.contains("4歳"),
            "{both}"
        );
        let name = profile("はるとくん", None).prompt();
        assert!(
            name.contains("はるとくん") && !name.contains("歳"),
            "{name}"
        );
        let age = profile("", Some(4)).prompt();
        assert!(age.contains("4歳") && !age.contains("名前"), "{age}");
        assert!(!format!("{both}{name}{age}").contains(['{', '}']));
    }

    #[test]
    fn remembers_the_profile_and_refuses_broken_values() {
        let dir = std::env::temp_dir().join(format!("uunto-profile-{}", std::process::id()));
        let file = dir.join("profile.json");
        let store = ProfileStore::new(file.clone());
        assert_eq!(store.get(), Profile::default());
        let saved = store.save(profile(" はると\nくん ", Some(4))).unwrap();
        assert_eq!(saved, profile("はると くん", Some(4)));
        assert!(store.save(profile("「はると」", None)).is_err());
        assert!(store.save(profile(&"あ".repeat(21), None)).is_err());
        assert!(store.save(profile("はると", Some(0))).is_err());
        assert_eq!(ProfileStore::new(file.clone()).get(), saved);
        for broken in ["{", r#"{"call":"「","age":3}"#] {
            std::fs::write(&file, broken).unwrap();
            assert_eq!(ProfileStore::new(file.clone()).get(), Profile::default());
        }
        std::fs::remove_dir_all(dir).unwrap();
    }
}
