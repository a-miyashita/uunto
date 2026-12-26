//! 設定のファイルの読み書き。

use serde::{Serialize, de::DeserializeOwned};
use std::{fs, io, path::Path};

/// 読めなければ、まだ何も決めていないものとして扱う
pub fn load<T: DeserializeOwned + Default>(file: &Path) -> T {
    fs::read(file)
        .ok()
        .and_then(|json| serde_json::from_slice(&json).ok())
        .unwrap_or_default()
}

/// 途中で落ちても壊れないように、書き終えてから置き換える
pub fn save(file: &Path, value: &impl Serialize) -> Result<(), String> {
    let write = || -> io::Result<()> {
        if let Some(dir) = file.parent() {
            fs::create_dir_all(dir)?;
        }
        let temp = file.with_extension("tmp");
        fs::write(&temp, serde_json::to_vec_pretty(value)?)?;
        fs::rename(temp, file)
    };
    write().map_err(|e| format!("設定を保存できませんでした: {e}"))
}
