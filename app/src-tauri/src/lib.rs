mod avatars;
mod brain;
mod config;
mod ears;
mod models;
mod mouth;
mod pc;
mod profile;
mod sidecar;
mod speech;
mod store;

use brain::{Brain, BrainEvent, Cue, HeardName, LlamaBrain, Message};
use ears::{Ears, QwenEars};
use models::{DownloadEvent, Kind, Listed, ListedAvatar, Models};
use mouth::{CoreMouth, Mouth};
use profile::{Profile, ProfileStore};
use serde::{Deserialize, Serialize};
use std::{
    path::PathBuf,
    sync::{Arc, Mutex, RwLock},
};
use tauri::{App, AppHandle, Manager, State, async_runtime::JoinHandle, ipc};

struct Engines {
    /// 頭は設定で、口はアバターで替わる
    brain: RwLock<Arc<dyn Brain>>,
    mouth: RwLock<Arc<dyn Mouth>>,
    ears: Arc<dyn Ears>,
    /// いま作っている返事。同時に作るのは1つだけ
    reply: Mutex<Option<JoinHandle<()>>>,
    places: Places,
}

/// npm run setup（app/scripts/setup.mjs）が部品を置く場所と、記録の置き場所
struct Places {
    llama: PathBuf,
    voicevox: PathBuf,
    logs: PathBuf,
}

impl Places {
    fn brain(&self, models: &Models) -> Arc<dyn Brain> {
        let files = models.paths(models.selected(Kind::Brain));
        let files = files.try_into().expect("頭のファイルは2つ");
        Arc::new(LlamaBrain::new(&self.llama, files, &self.logs))
    }

    fn mouth(&self, models: &Models) -> Arc<dyn Mouth> {
        let voice = models.selected(Kind::Voice);
        let [file] = models.paths(voice).try_into().expect("声のファイルは1つ");
        let speaker = voice.speaker.expect("声には話者番号がある");
        Arc::new(CoreMouth::new(&self.voicevox, file, speaker))
    }

    fn ears(&self, models: &Models) -> Arc<dyn Ears> {
        let files = models.paths(models.selected(Kind::Ears));
        let files = files.try_into().expect("耳のファイルは2つ");
        Arc::new(QwenEars::new(&self.llama, files, &self.logs))
    }
}

impl Engines {
    fn new(app: &App, models: &Models) -> tauri::Result<Self> {
        let paths = app.path();
        let places = Places {
            llama: paths.resource_dir()?.join("llama"),
            voicevox: paths.resource_dir()?.join("voicevox"),
            logs: paths.app_log_dir()?,
        };
        Ok(Self {
            brain: RwLock::new(places.brain(models)),
            mouth: RwLock::new(places.mouth(models)),
            ears: places.ears(models),
            reply: Mutex::new(None),
            places,
        })
    }

    fn brain(&self) -> Arc<dyn Brain> {
        self.brain.read().unwrap().clone()
    }

    fn mouth(&self) -> Arc<dyn Mouth> {
        self.mouth.read().unwrap().clone()
    }
}

#[derive(Clone, Serialize)]
#[serde(tag = "type", rename_all = "lowercase")]
enum ReplyEvent {
    Sentence {
        text: String,
    },
    Play {
        name: String,
        args: serde_json::Value,
    },
    Done,
    Error {
        message: String,
    },
}

impl From<BrainEvent> for ReplyEvent {
    fn from(event: BrainEvent) -> Self {
        match event {
            BrainEvent::Sentence(text) => Self::Sentence { text },
            BrainEvent::Play { name, args } => Self::Play { name, args },
        }
    }
}

/// 頭と口が使えるようになるまで待つ。使えない理由を返す。空なら使える
#[tauri::command]
async fn check_engines(engines: State<'_, Engines>) -> Result<Vec<String>, String> {
    let (brain, mouth) = (engines.brain(), engines.mouth());
    let (brain, mouth) = futures_util::join!(brain.check(), mouth.check());
    Ok([brain, mouth].into_iter().flatten().collect())
}

/// LLMへの指示。いまのアバターと、話している相手に合わせる
fn system_prompt(downloads: &Downloads, profiles: &ProfileStore) -> String {
    downloads.models.avatar().prompt() + &profiles.get().prompt()
}

/// 最初の返事と声が遅れないように、先に読み込む
#[tauri::command]
async fn warm_up(
    engines: State<'_, Engines>,
    profiles: State<'_, ProfileStore>,
    downloads: State<'_, Downloads>,
) -> Result<(), String> {
    let (brain, mouth) = (engines.brain(), engines.mouth());
    mouth.warm_up().await?;
    brain.warm_up(&system_prompt(&downloads, &profiles)).await
}

/// 返事を作り始める。前の返事が残っていれば止める
#[tauri::command]
fn start_reply(
    history: Vec<Message>,
    cue: Option<Cue>,
    channel: ipc::Channel<ReplyEvent>,
    engines: State<'_, Engines>,
    profiles: State<'_, ProfileStore>,
    downloads: State<'_, Downloads>,
) {
    let brain = engines.brain();
    let system = system_prompt(&downloads, &profiles);
    let task = tauri::async_runtime::spawn(async move {
        // 画面が閉じていれば送れないが、することはない
        let send = |event: ReplyEvent| drop(channel.send(event));
        let result = brain
            .reply(&system, &history, cue, &|event| send(event.into()))
            .await;
        send(match result {
            Ok(()) => ReplyEvent::Done,
            Err(message) => ReplyEvent::Error { message },
        });
    });
    if let Some(previous) = engines.reply.lock().unwrap().replace(task) {
        previous.abort();
    }
}

#[tauri::command]
fn cancel_reply(engines: State<'_, Engines>) {
    if let Some(task) = engines.reply.lock().unwrap().take() {
        task.abort();
    }
}

#[tauri::command]
async fn synthesize(text: String, engines: State<'_, Engines>) -> Result<ipc::Response, String> {
    let mouth = engines.mouth();
    mouth.synthesize(&text).await.map(ipc::Response::new)
}

/// 話す相手のプロフィール。call が空なら、まだ名前を聞いていない
#[tauri::command]
fn get_profile(profiles: State<'_, ProfileStore>) -> Profile {
    profiles.get()
}

/// 整えて保存し、保存したものを返す。次の返事から使う
#[tauri::command]
fn save_profile(profile: Profile, profiles: State<'_, ProfileStore>) -> Result<Profile, String> {
    profiles.save(profile)
}

/// 名前を聞いた答えから、名前を読み取る
#[tauri::command]
async fn read_name(answer: String, engines: State<'_, Engines>) -> Result<HeardName, String> {
    let brain = engines.brain();
    brain.read_name(&answer).await
}

/// 声の聞き取りを確かめ、準備する。使えなければ理由を返す。使えなくても、文字では話せる
#[tauri::command]
async fn check_ears(engines: State<'_, Engines>) -> Result<Option<String>, String> {
    Ok(match engines.ears.check().await {
        None => engines.ears.warm_up().await.err(),
        problem => problem,
    })
}

/// WAV を書き起こす。言葉がなければ空を返す。
/// 本文は WAV だけなので、「うん」「はい」を待っていることは、ヘッダーで受け取る
#[tauri::command]
async fn transcribe(
    request: ipc::Request<'_>,
    engines: State<'_, Engines>,
) -> Result<String, String> {
    let ipc::InvokeBody::Raw(wav) = request.body() else {
        return Err("WAV が届いていない".into());
    };
    let yes_or_no = request.headers().contains_key("x-yes-or-no");
    engines.ears.transcribe(wav.clone(), yes_or_no).await
}

struct Downloads {
    models: Arc<Models>,
    /// いましている取得。同時にするのは1つだけ
    task: Mutex<Option<JoinHandle<()>>>,
}

/// 選べるモデルと、もうあるか
#[tauri::command]
fn list_models(downloads: State<'_, Downloads>) -> Vec<Listed> {
    downloads.models.list()
}

/// 選べるアバター
#[tauri::command]
fn list_avatars(downloads: State<'_, Downloads>) -> Vec<ListedAvatar> {
    downloads.models.list_avatars()
}

/// アバターを、声ごと替える。声のファイルは先に取得しておく
#[tauri::command]
fn select_avatar(
    id: String,
    engines: State<'_, Engines>,
    downloads: State<'_, Downloads>,
) -> Result<(), String> {
    let models = &downloads.models;
    models.select_avatar(&id)?;
    *engines.mouth.write().unwrap() = engines.places.mouth(models);
    Ok(())
}

/// 使うモデルを替える。読み込みは、次に使うとき。ファイルは先に取得しておく
#[tauri::command]
async fn select_model(
    id: String,
    engines: State<'_, Engines>,
    downloads: State<'_, Downloads>,
) -> Result<(), String> {
    let models = &downloads.models;
    match models.select(&id)? {
        Kind::Brain => {
            let reply = engines.reply.lock().unwrap().take();
            if let Some(reply) = reply {
                reply.abort();
                let _ = reply.await;
            }
            let new = engines.places.brain(models);
            let old = std::mem::replace(&mut *engines.brain.write().unwrap(), new);
            // 2つはGPUメモリに載らないので、前のサーバーが終わるまで待つ
            let _ = tauri::async_runtime::spawn_blocking(move || drop(old)).await;
        }
        Kind::Voice | Kind::Ears => {}
    }
    Ok(())
}

/// 使っていないモデルを消すと、空く大きさ
#[tauri::command]
fn unused_size(downloads: State<'_, Downloads>) -> u64 {
    downloads.models.unused_size()
}

#[tauri::command]
fn delete_unused(downloads: State<'_, Downloads>) -> Result<(), String> {
    downloads.models.delete_unused()
}

#[tauri::command]
fn download_models(
    ids: Vec<String>,
    channel: ipc::Channel<DownloadEvent>,
    downloads: State<'_, Downloads>,
) {
    cancel_download(downloads.clone());
    let models = downloads.models.clone();
    let task = tauri::async_runtime::spawn(async move {
        let send = |event| _ = channel.send(event);
        send(match models.download(&ids, &send).await {
            Ok(()) => DownloadEvent::Done,
            Err(message) => DownloadEvent::Error { message },
        });
    });
    *downloads.task.lock().unwrap() = Some(task);
}

/// 止める。受け取った分は残り、次は続きから始まる
#[tauri::command]
fn cancel_download(downloads: State<'_, Downloads>) {
    if let Some(task) = downloads.task.lock().unwrap().take() {
        task.abort();
    }
}

#[derive(Serialize)]
struct Notice {
    title: &'static str,
    text: String,
}

/// 性能が足りないかもしれないPCなら、その案内
#[tauri::command]
fn check_pc() -> Option<String> {
    pc::warning()
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum About {
    Voice,
    Software,
}

/// 使っているものの規約とライセンス。同梱したファイルから読む
#[tauri::command]
fn notices(about: About, app: AppHandle) -> Result<Vec<Notice>, String> {
    let dir = app.path().resource_dir().map_err(|e| e.to_string())?;
    let read = |(title, file)| {
        let text = std::fs::read_to_string(dir.join("notices").join(file))
            .map_err(|e| format!("{title}を読めませんでした: {e}"))?;
        Ok(Notice { title, text })
    };
    let files = match about {
        About::Voice => config::VOICE_NOTICES,
        About::Software => config::SOFTWARE_NOTICES,
    };
    files.iter().copied().map(read).collect()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            check_engines,
            warm_up,
            start_reply,
            cancel_reply,
            synthesize,
            check_ears,
            transcribe,
            get_profile,
            save_profile,
            read_name,
            notices,
            check_pc,
            list_avatars,
            select_avatar,
            list_models,
            download_models,
            cancel_download,
            select_model,
            unused_size,
            delete_unused
        ])
        .build(tauri::generate_context!())
        .expect("アプリを起動できない");
    // 窓は run の中で開くので、画面から呼ばれるより先に用意できる
    setup(&app).expect("データの置き場所が分からない");
    app.run(|_, _| {});
}

fn setup(app: &App) -> tauri::Result<()> {
    let paths = app.path();
    let models = Models::new(
        paths.app_local_data_dir()?.join("models"),
        paths.app_config_dir()?.join("settings.json"),
    );
    app.manage(ProfileStore::new(
        paths.app_config_dir()?.join("profile.json"),
    ));
    app.manage(Engines::new(app, &models)?);
    app.manage(Downloads {
        models: Arc::new(models),
        task: Mutex::new(None),
    });
    Ok(())
}
