//! モデルの一覧と、取得。会話に使う接続とは分ける。外へつなぐのは、ここだけ。

use crate::{avatars::Avatar, store};
use futures_util::{StreamExt, TryStreamExt, stream};
use reqwest::{StatusCode, header};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs::{self, File, OpenOptions},
    io::{self, Read, Write},
    os::windows::{ffi::OsStrExt, fs::FileExt, fs::OpenOptionsExt},
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU64, Ordering::Relaxed},
    },
    time::Duration,
};
use windows_sys::Win32::Storage::FileSystem::{FILE_SHARE_READ, GetDiskFreeSpaceExW};

const CATALOG: &str = include_str!("../models.json");
/// 同時に受け取る数。1つずつより速い
const CONNECTIONS: usize = 4;
/// 一度に頼む大きさ。中断すると、受け取り途中の分だけがむだになる
const PIECE: u64 = 32 << 20;
/// つながらないとき、同じ所を続けて試す回数
const TRIES: u32 = 6;
/// 取得した後も、これだけは空けておく
const SPARE: u64 = 500 << 20;

#[derive(Clone, Copy, Debug, Deserialize, Eq, Hash, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Brain,
    Ears,
    Voice,
}

/// 選んだものの id。決めていないものは、一覧の最初のものを使う
#[derive(Clone, Default, Deserialize, Serialize)]
struct Settings {
    #[serde(default)]
    avatar: String,
    /// 種類ごとのモデル。声はアバターで決まるので、ここに書いてあっても使わない
    #[serde(flatten)]
    models: HashMap<Kind, String>,
}

#[derive(Deserialize)]
pub struct Model {
    id: String,
    kind: Kind,
    /// 声だけにある。画面に出すクレジットと、その声の規約の場所
    credit: Option<String>,
    terms: Option<String>,
    /// 声だけにある話者番号
    pub speaker: Option<u32>,
    label: String,
    license: String,
    source: String,
    /// 頭は本体と補助、耳は本体と音の読み取り、声は1つ
    files: Vec<ModelFile>,
}

#[derive(Clone, Deserialize)]
struct ModelFile {
    url: String,
    sha256: String,
    size: u64,
}

impl ModelFile {
    fn name(&self) -> &str {
        self.url.rsplit('/').next().unwrap_or_default()
    }

    fn installed(&self, dir: &Path) -> bool {
        // 中身は、取得したときに確かめてある
        fs::metadata(dir.join(self.name())).is_ok_and(|m| m.len() == self.size)
    }

    /// 取得の途中のファイル。版が替わったら混ざらないように、ハッシュ値で名付ける
    fn part(&self, dir: &Path) -> PathBuf {
        dir.join(format!("{}.part", &self.sha256[..16]))
    }

    /// 受け取り終わった部分の番号を、4バイトずつ書き足すファイル
    fn progress(&self, dir: &Path) -> PathBuf {
        self.part(dir).with_extension("done")
    }
}

/// 画面に出す、一覧の1行
#[derive(Serialize)]
pub struct Listed {
    id: String,
    kind: Kind,
    selected: bool,
    credit: Option<String>,
    terms: Option<String>,
    label: String,
    license: String,
    source: String,
    /// まだないファイルの大きさ。0 なら、そろっている
    missing: u64,
}

/// 画面に出す、アバターの一覧の1行
#[derive(Serialize)]
pub struct ListedAvatar {
    id: &'static str,
    label: String,
    selected: bool,
    /// 声のモデルの id
    voice: String,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum DownloadEvent {
    /// checking は、受け取り終わったファイルの中身を確かめている間だけ真
    Progress {
        done: u64,
        total: u64,
        checking: bool,
    },
    Done,
    Error {
        message: String,
    },
}

type OnEvent<'a> = dyn Fn(DownloadEvent) + Send + Sync + 'a;

pub struct Models {
    dir: PathBuf,
    catalog: Vec<Model>,
    avatars: Vec<Avatar>,
    settings: Mutex<Settings>,
    settings_file: PathBuf,
    http: reqwest::Client,
    piece: u64,
}

impl Models {
    pub fn new(dir: PathBuf, settings_file: PathBuf) -> Self {
        let settings = store::load(&settings_file);
        let http = reqwest::Client::builder()
            .https_only(true)
            .connect_timeout(Duration::from_secs(15))
            .read_timeout(Duration::from_secs(30))
            .build()
            .expect("HTTPクライアントを作れない");
        Self {
            dir,
            catalog: serde_json::from_str(CATALOG).expect("models.json が正しくない"),
            avatars: Avatar::all(),
            settings: Mutex::new(settings),
            settings_file,
            http,
            piece: PIECE,
        }
    }

    pub fn list(&self) -> Vec<Listed> {
        let listed = |m: &Model| Listed {
            id: m.id.clone(),
            kind: m.kind,
            selected: self.is_selected(m),
            credit: m.credit.clone(),
            terms: m.terms.clone(),
            label: m.label.clone(),
            license: m.license.clone(),
            source: m.source.clone(),
            missing: m
                .files
                .iter()
                .filter(|f| !f.installed(&self.dir))
                .map(|f| f.size)
                .sum(),
        };
        self.catalog.iter().map(listed).collect()
    }

    /// いまのアバター
    pub fn avatar(&self) -> &Avatar {
        let settings = self.settings.lock().unwrap();
        let mut avatars = self.avatars.iter();
        let found = avatars.find(|a| a.id == settings.avatar);
        // 一覧から消えたアバターを選んでいたら、最初のものに戻す
        found.unwrap_or(&self.avatars[0])
    }

    pub fn list_avatars(&self) -> Vec<ListedAvatar> {
        let current = self.avatar().id;
        let listed = |a: &Avatar| ListedAvatar {
            id: a.id,
            label: a.about.label.clone(),
            selected: a.id == current,
            voice: a.about.voice.clone(),
        };
        self.avatars.iter().map(listed).collect()
    }

    /// アバターを替えて、次に起動したときのために残す
    pub fn select_avatar(&self, id: &str) -> Result<(), String> {
        if !self.avatars.iter().any(|a| a.id == id) {
            return Err("一覧にないアバターです".into());
        }
        self.change(|settings| settings.avatar = id.into())
    }

    fn change(&self, edit: impl FnOnce(&mut Settings)) -> Result<(), String> {
        let mut settings = self.settings.lock().unwrap();
        let mut new = settings.clone();
        edit(&mut new);
        store::save(&self.settings_file, &new)?;
        *settings = new;
        Ok(())
    }

    /// いま使うモデル。声は、アバターで決まる
    pub fn selected(&self, kind: Kind) -> &Model {
        let wanted = match kind {
            Kind::Voice => Some(self.avatar().about.voice.clone()),
            Kind::Brain | Kind::Ears => self.settings.lock().unwrap().models.get(&kind).cloned(),
        };
        let mut models = self.catalog.iter().filter(|m| m.kind == kind);
        let first = models.clone().next().expect("一覧に、どの種類もある");
        // 一覧から消えたモデルを選んでいたら、最初のものに戻す
        models
            .find(|m| wanted.as_ref() == Some(&m.id))
            .unwrap_or(first)
    }

    fn is_selected(&self, model: &Model) -> bool {
        self.selected(model.kind).id == model.id
    }

    pub fn paths(&self, model: &Model) -> Vec<PathBuf> {
        model
            .files
            .iter()
            .map(|f| self.dir.join(f.name()))
            .collect()
    }

    fn find(&self, id: &str) -> Result<&Model, String> {
        let found = self.catalog.iter().find(|m| m.id == id);
        found.ok_or_else(|| "一覧にないモデルです".into())
    }

    /// 使うモデルを替えて、次に起動したときのために残す
    pub fn select(&self, id: &str) -> Result<Kind, String> {
        let model = self.find(id)?;
        if model.kind == Kind::Voice {
            return Err("声は、アバターで決まります".into());
        }
        self.change(|settings| {
            settings.models.insert(model.kind, model.id.clone());
        })?;
        Ok(model.kind)
    }

    /// 選んでいるモデルが使わないファイル。取得の途中のものも含む
    fn unused(&self) -> Vec<PathBuf> {
        let (used, rest): (Vec<_>, Vec<_>) = self.catalog.iter().partition(|m| self.is_selected(m));
        let used: Vec<&str> = used
            .iter()
            .flat_map(|m| &m.files)
            .map(|f| f.name())
            .collect();
        let mut paths: Vec<PathBuf> = rest
            .iter()
            .flat_map(|m| &m.files)
            .filter(|f| !used.contains(&f.name()))
            .flat_map(|f| {
                [
                    self.dir.join(f.name()),
                    f.part(&self.dir),
                    f.progress(&self.dir),
                ]
            })
            .filter(|path| path.exists())
            .collect();
        // 2つの声が、同じファイルを使うことがある
        paths.sort();
        paths.dedup();
        paths
    }

    /// 消すと空く大きさ
    pub fn unused_size(&self) -> u64 {
        let size = |path: &PathBuf| fs::metadata(path).map_or(0, |m| m.len());
        self.unused().iter().map(size).sum()
    }

    pub fn delete_unused(&self) -> Result<(), String> {
        for path in self.unused() {
            let name = path.file_name().unwrap_or_default().to_string_lossy();
            fs::remove_file(&path).map_err(|e| format!("{name} を消せませんでした: {e}"))?;
        }
        Ok(())
    }

    /// まだないファイルを取得する。Future を捨てると止まり、次は続きから始まる
    pub async fn download(&self, ids: &[String], on_event: &OnEvent<'_>) -> Result<(), String> {
        fs::create_dir_all(&self.dir)
            .map_err(|e| format!("モデルを置くフォルダを作れませんでした: {e}"))?;
        let files: Vec<&ModelFile> = self
            .catalog
            .iter()
            .filter(|m| ids.contains(&m.id))
            .flat_map(|m| &m.files)
            .filter(|f| !f.installed(&self.dir))
            .collect();
        let size_on_disk = |f: &&ModelFile| fs::metadata(f.part(&self.dir)).map_or(0, |m| m.len());
        let needed: u64 = files
            .iter()
            .map(|f| f.size - size_on_disk(f).min(f.size))
            .sum();
        let free =
            free_space(&self.dir).map_err(|e| format!("空き容量を調べられませんでした: {e}"))?;
        if needed > 0 && free < needed + SPARE {
            let short = (needed + SPARE - free) as f64 / 1e9;
            return Err(format!(
                "空き容量が足りません。あと {:.1}GB 空けてください",
                (short * 10.0).ceil() / 10.0
            ));
        }
        let total = files.iter().map(|f| f.size).sum();
        let done = AtomicU64::new(0);
        let checking = AtomicBool::new(false);
        let work = async {
            for file in &files {
                self.fetch(file, &done, &checking).await?;
            }
            Ok(())
        };
        let report = async {
            loop {
                on_event(DownloadEvent::Progress {
                    done: done.load(Relaxed),
                    total,
                    checking: checking.load(Relaxed),
                });
                tokio::time::sleep(Duration::from_millis(500)).await;
            }
        };
        tokio::select! {
            result = work => result,
            () = report => unreachable!("終わらない"),
        }
    }

    async fn fetch(
        &self,
        file: &ModelFile,
        done: &AtomicU64,
        checking: &AtomicBool,
    ) -> Result<(), String> {
        let (part, progress) = (file.part(&self.dir), file.progress(&self.dir));
        let name = file.name();
        let failed = |e: io::Error| format!("{name} を保存できませんでした: {e}");
        // もう1つ起動したアプリと、同じファイルに書かないようにする
        let output = OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(false)
            .share_mode(FILE_SHARE_READ)
            .open(&part)
            .map_err(failed)?;
        let fresh = output.metadata().map_err(failed)?.len() != file.size;
        if fresh {
            output.set_len(file.size).map_err(failed)?;
            fs::write(&progress, []).map_err(failed)?;
        }
        let finished: Vec<u64> = fs::read(&progress)
            .unwrap_or_default()
            .as_chunks()
            .0
            .iter()
            .map(|&number| u32::from_le_bytes(number).into())
            .collect();
        let range = |n: u64| (n * self.piece, ((n + 1) * self.piece).min(file.size));
        let count = file.size.div_ceil(self.piece);
        let (have, missing): (Vec<u64>, Vec<u64>) = (0..count).partition(|n| finished.contains(n));
        done.fetch_add(have.iter().map(|&n| range(n).1 - range(n).0).sum(), Relaxed);

        let output = Arc::new(output);
        let mut record = OpenOptions::new()
            .create(true)
            .append(true)
            .open(&progress)
            .map_err(failed)?;
        stream::iter(missing)
            .map(|n| {
                let output = output.clone();
                async move {
                    self.fetch_piece(file, range(n), &output, done).await?;
                    // 電源が切れても「受け取った」という記録だけが残らないように、先に書き切る
                    tokio::task::spawn_blocking(move || output.sync_data())
                        .await
                        .map_err(io::Error::other)
                        .flatten()
                        .map_err(failed)?;
                    Ok::<_, String>(n)
                }
            })
            .buffer_unordered(CONNECTIONS)
            .try_for_each(|n| {
                let written = record.write_all(&(n as u32).to_le_bytes()).map_err(failed);
                async { written }
            })
            .await?;
        drop((output, record));

        checking.store(true, Relaxed);
        let path = part.clone();
        let actual = tokio::task::spawn_blocking(move || sha256(&path))
            .await
            .map_err(io::Error::other)
            .flatten()
            .map_err(|e| format!("{name} を確かめられませんでした: {e}"))?;
        checking.store(false, Relaxed);
        let _ = fs::remove_file(&progress);
        if actual != file.sha256 {
            let _ = fs::remove_file(&part);
            return Err(format!(
                "{name} の中身が、決めたものと違いました。もう一度ダウンロードしてください"
            ));
        }
        // 確かめ終わったものだけを、使える名前にする
        fs::rename(&part, self.dir.join(name)).map_err(failed)
    }

    /// つながらない間は、間をあけて何度か試す
    async fn fetch_piece(
        &self,
        file: &ModelFile,
        range: (u64, u64),
        output: &File,
        done: &AtomicU64,
    ) -> Result<(), String> {
        let mut wait = Duration::from_secs(1);
        for _ in 1..TRIES {
            match self.try_piece(file, range, output, done).await {
                Err(Failure::Network) => tokio::time::sleep(wait).await,
                Err(Failure::Fatal(message)) => return Err(message),
                Ok(()) => return Ok(()),
            }
            wait *= 2;
        }
        match self.try_piece(file, range, output, done).await {
            Err(Failure::Network) => Err(
                "ダウンロードが途中で止まりました。ネットワークを確かめてください。続きから始められます。"
                    .into(),
            ),
            Err(Failure::Fatal(message)) => Err(message),
            Ok(()) => Ok(()),
        }
    }

    async fn try_piece(
        &self,
        file: &ModelFile,
        (start, end): (u64, u64),
        output: &File,
        done: &AtomicU64,
    ) -> Result<(), Failure> {
        let name = file.name();
        let request = self
            .http
            .get(&file.url)
            .header(header::RANGE, format!("bytes={start}-{}", end - 1));
        let mut res = request.send().await.map_err(|_| Failure::Network)?;
        let status = res.status();
        if status.is_server_error() || status == StatusCode::TOO_MANY_REQUESTS {
            return Err(Failure::Network);
        }
        let expected = format!("bytes {start}-{}/{}", end - 1, file.size);
        let actual = res.headers().get(header::CONTENT_RANGE);
        if status != StatusCode::PARTIAL_CONTENT || actual.is_none_or(|v| v != &expected) {
            return Err(Failure::Fatal(format!(
                "{name} を取得元から受け取れませんでした（{status}）"
            )));
        }
        let mut at = start;
        let result = loop {
            match res.chunk().await {
                Ok(Some(bytes)) if at + bytes.len() as u64 <= end => {
                    if let Err(e) = write_at(output, &bytes, at) {
                        break Err(Failure::Fatal(format!(
                            "{name} を保存できませんでした: {e}"
                        )));
                    }
                    at += bytes.len() as u64;
                    done.fetch_add(bytes.len() as u64, Relaxed);
                }
                Ok(None) if at == end => break Ok(()),
                _ => break Err(Failure::Network),
            }
        };
        if result.is_err() {
            // この部分は、最初から受け取り直す
            done.fetch_sub(at - start, Relaxed);
        }
        result
    }
}

enum Failure {
    /// 待てば直るかもしれない
    Network,
    Fatal(String),
}

fn write_at(file: &File, mut bytes: &[u8], mut at: u64) -> io::Result<()> {
    while !bytes.is_empty() {
        let n = file.seek_write(bytes, at)?;
        bytes = &bytes[n..];
        at += n as u64;
    }
    Ok(())
}

fn sha256(path: &Path) -> io::Result<String> {
    let mut file = File::open(path)?;
    let mut hash = Sha256::new();
    let mut buf = vec![0; 1 << 20];
    loop {
        match file.read(&mut buf)? {
            0 => return Ok(format!("{:x}", hash.finalize())),
            n => hash.update(&buf[..n]),
        }
    }
}

fn free_space(dir: &Path) -> io::Result<u64> {
    let path: Vec<u16> = dir.as_os_str().encode_wide().chain([0]).collect();
    let mut free = 0;
    // SAFETY: path は0で終わり、free は呼び出しの間ずっと有効
    let ok = unsafe {
        GetDiskFreeSpaceExW(
            path.as_ptr(),
            &mut free,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
        )
    };
    if ok == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(free)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::{
        io::{AsyncReadExt, AsyncWriteExt},
        net::TcpListener,
    };

    const SIZE: usize = 100_000;

    fn body() -> Vec<u8> {
        (0..SIZE).map(|i| (i * 7 % 251) as u8).collect()
    }

    /// 頼まれた範囲を返すサーバー。頼まれた範囲の始まりを記録し、cut 番目までの依頼は途中で切る
    async fn serve(body: Vec<u8>, cut: usize) -> (String, Arc<Mutex<Vec<usize>>>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/m.gguf", listener.local_addr().unwrap());
        let asked = Arc::new(Mutex::new(Vec::new()));
        let log = asked.clone();
        tokio::spawn(async move {
            loop {
                let (mut socket, _) = listener.accept().await.unwrap();
                let mut request = vec![0; 4096];
                let n = socket.read(&mut request).await.unwrap();
                let request = String::from_utf8_lossy(&request[..n]).to_lowercase();
                let range = request.split("bytes=").nth(1).unwrap();
                let (start, end) = range.lines().next().unwrap().split_once('-').unwrap();
                let (start, end): (usize, usize) = (start.parse().unwrap(), end.parse().unwrap());
                let nth = {
                    let mut log = log.lock().unwrap();
                    log.push(start);
                    log.len()
                };
                let head = format!(
                    "HTTP/1.1 206 Partial Content\r\nContent-Range: bytes {start}-{end}/{}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len(),
                    end - start + 1
                );
                let mut data = &body[start..=end];
                if nth <= cut {
                    data = &data[..data.len() / 2];
                }
                let _ = socket.write_all(head.as_bytes()).await;
                let _ = socket.write_all(data).await;
            }
        });
        (url, asked)
    }

    fn models(test: &str, url: String) -> Models {
        let dir = std::env::temp_dir().join(format!("uunto-{test}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        Models {
            settings: Mutex::default(),
            settings_file: dir.join("settings.json"),
            avatars: Avatar::all(),
            dir,
            catalog: vec![Model {
                id: "m".into(),
                kind: Kind::Voice,
                credit: None,
                terms: None,
                speaker: None,
                label: String::new(),
                license: String::new(),
                source: String::new(),
                files: vec![ModelFile {
                    url,
                    sha256: format!("{:x}", Sha256::digest(body())),
                    size: SIZE as u64,
                }],
            }],
            http: reqwest::Client::builder().no_proxy().build().unwrap(),
            piece: 30_000,
        }
    }

    async fn download(models: &Models) -> Result<(), String> {
        models.download(&["m".into()], &|_| {}).await
    }

    #[tokio::test]
    async fn retries_a_connection_cut_in_the_middle() {
        let (url, asked) = serve(body(), 1).await;
        let models = models("cut", url);
        download(&models).await.unwrap();
        assert_eq!(fs::read(models.dir.join("m.gguf")).unwrap(), body());
        assert_eq!(asked.lock().unwrap().len(), 5);
        assert_eq!(models.list()[0].missing, 0);
        // 途中のファイルは残さない
        assert_eq!(fs::read_dir(&models.dir).unwrap().count(), 1);
        fs::remove_dir_all(&models.dir).unwrap();
    }

    #[tokio::test]
    async fn continues_from_the_finished_pieces() {
        let (url, asked) = serve(body(), 0).await;
        let models = models("resume", url);
        let file = &models.catalog[0].files[0];
        fs::create_dir_all(&models.dir).unwrap();
        let mut part = vec![0; SIZE];
        part[..60_000].copy_from_slice(&body()[..60_000]);
        fs::write(file.part(&models.dir), part).unwrap();
        // 最後の番号は、書きかけで途切れている
        fs::write(file.progress(&models.dir), [0, 0, 0, 0, 1, 0, 0, 0, 2, 0]).unwrap();
        assert_eq!(models.list()[0].missing, SIZE as u64);
        download(&models).await.unwrap();
        let mut asked = asked.lock().unwrap().clone();
        asked.sort();
        assert_eq!(asked, [60_000, 90_000]);
        assert_eq!(fs::read(models.dir.join("m.gguf")).unwrap(), body());
        fs::remove_dir_all(&models.dir).unwrap();
    }

    #[tokio::test]
    async fn throws_away_a_file_with_wrong_content() {
        let mut wrong = body();
        wrong[50_000] ^= 1;
        let (url, _) = serve(wrong, 0).await;
        let models = models("wrong", url);
        let error = download(&models).await.unwrap_err();
        assert!(error.contains("決めたものと違いました"), "{error}");
        assert_eq!(fs::read_dir(&models.dir).unwrap().count(), 0);
        fs::remove_dir_all(&models.dir).unwrap();
    }

    #[tokio::test]
    async fn stops_before_starting_when_the_disk_is_too_small() {
        let mut models = models("small", "http://127.0.0.1:9/m.gguf".into());
        models.catalog[0].files[0].size = 1 << 60;
        let error = download(&models).await.unwrap_err();
        assert!(error.contains("空き容量が足りません"), "{error}");
        assert_eq!(fs::read_dir(&models.dir).unwrap().count(), 0);
        fs::remove_dir_all(&models.dir).unwrap();
    }

    fn catalog(test: &str) -> Models {
        let dir = std::env::temp_dir().join(format!("uunto-{test}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        Models::new(dir.clone(), dir.join("settings.json"))
    }

    /// 替えられることを確かめるための、声だけが違うアバター
    fn add_second_avatar(models: &mut Models) {
        let mut second = Avatar::all().remove(0);
        second.id = "second";
        second.about.voice = "voicevox-zundamon".into();
        models.avatars.push(second);
    }

    #[test]
    fn catalog_has_what_each_kind_needs() {
        let models = catalog("catalog");
        for model in &models.catalog {
            let files = match model.kind {
                Kind::Brain | Kind::Ears => 2,
                Kind::Voice => 1,
            };
            assert_eq!(model.files.len(), files, "{}", model.id);
            let voice = model.kind == Kind::Voice;
            assert_eq!(model.speaker.is_some(), voice, "{}", model.id);
            assert_eq!(model.credit.is_some(), voice, "{}", model.id);
            assert_eq!(model.terms.is_some(), voice, "{}", model.id);
            for file in &model.files {
                assert!(file.url.starts_with("https://"));
                assert_eq!(file.sha256.len(), 64);
            }
        }
        for avatar in &models.avatars {
            let voice = models.find(&avatar.about.voice).unwrap();
            assert_eq!(voice.kind, Kind::Voice, "{}", avatar.id);
        }
        fs::remove_dir_all(&models.dir).unwrap();
    }

    #[test]
    fn remembers_the_avatar_and_the_model() {
        let mut models = catalog("select");
        add_second_avatar(&mut models);
        let voice = |models: &Models| models.selected(Kind::Voice).id.clone();
        assert_eq!(voice(&models), "voicevox-no7");
        models.select_avatar("second").unwrap();
        assert_eq!(voice(&models), "voicevox-zundamon");
        assert!(models.select_avatar("no-such-avatar").is_err());
        assert_eq!(models.select("gemma-4-12b-qat"), Ok(Kind::Brain));
        // 声だけを替えることはできない
        assert!(models.select("voicevox-himari").is_err());
        assert!(models.select("no-such-model").is_err());
        let reopen = || {
            let mut models = Models::new(models.dir.clone(), models.settings_file.clone());
            add_second_avatar(&mut models);
            models
        };
        assert_eq!(reopen().avatar().id, "second");
        let brain = |models: &Models| models.settings.lock().unwrap().models[&Kind::Brain].clone();
        assert_eq!(brain(&reopen()), "gemma-4-12b-qat");
        // 声を選べたころの設定、一覧から消えたアバター、壊れたファイルなら、最初のものを使う
        for old in [
            r#"{"voice":"voicevox-zundamon"}"#,
            r#"{"avatar":"gone"}"#,
            "{",
        ] {
            fs::write(&models.settings_file, old).unwrap();
            assert_eq!(voice(&reopen()), "voicevox-no7", "{old}");
        }
        fs::remove_dir_all(&models.dir).unwrap();
    }

    #[test]
    fn deletes_only_files_the_selected_models_do_not_use() {
        let mut models = catalog("delete");
        add_second_avatar(&mut models);
        let half = "ecd35374d4182cd8.part";
        for name in ["6.vvm", "0.vvm", half, "other.txt"] {
            fs::write(models.dir.join(name), "12345").unwrap();
        }
        // 読み聞かせは、選んでいる声と同じ 6.vvm を使うので残る
        assert_eq!(models.unused_size(), 10);
        models.delete_unused().unwrap();
        let left = |name| models.dir.join(name).exists();
        assert!(left("6.vvm") && left("other.txt"));
        assert!(!left("0.vvm") && !left(half));
        models.select_avatar("second").unwrap();
        assert_eq!(models.unused_size(), 5);
        fs::remove_dir_all(&models.dir).unwrap();
    }

    #[test]
    fn knows_the_free_space() {
        assert!(free_space(&std::env::temp_dir()).unwrap() > 0);
    }
}
