mod brain;
mod config;
mod ears;
mod mouth;
mod sidecar;
mod speech;

use brain::{Brain, BrainEvent, LlamaBrain, Message};
use ears::{Ears, QwenEars};
use mouth::{CoreMouth, Mouth};
use serde::Serialize;
use std::sync::{Arc, Mutex};
use tauri::{App, AppHandle, Manager, State, async_runtime::JoinHandle, ipc};

struct Engines {
    brain: Arc<dyn Brain>,
    mouth: Arc<dyn Mouth>,
    ears: Arc<dyn Ears>,
    /// いま作っている返事。同時に作るのは1つだけ
    reply: Mutex<Option<JoinHandle<()>>>,
}

impl Engines {
    fn new(app: &App) -> tauri::Result<Self> {
        let paths = app.path();
        // npm run setup（app/scripts/setup.mjs）が置く場所と合わせる
        let llama = paths.resource_dir()?.join("llama");
        let voicevox = paths.resource_dir()?.join("voicevox");
        let models_dir = paths.app_local_data_dir()?.join("models");
        let logs = paths.app_log_dir()?;
        Ok(Self {
            brain: Arc::new(LlamaBrain::new(&llama, &models_dir, &logs)),
            mouth: Arc::new(CoreMouth::new(&voicevox, &models_dir)),
            ears: Arc::new(QwenEars::new(&llama, &models_dir, &logs)),
            reply: Mutex::new(None),
        })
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
    let (brain, mouth) = futures_util::join!(engines.brain.check(), engines.mouth.check());
    Ok([brain, mouth].into_iter().flatten().collect())
}

/// 最初の返事と声が遅れないように、先に読み込む
#[tauri::command]
async fn warm_up(engines: State<'_, Engines>) -> Result<(), String> {
    engines.mouth.warm_up().await?;
    engines.brain.warm_up().await
}

/// 返事を作り始める。前の返事が残っていれば止める
#[tauri::command]
fn start_reply(
    history: Vec<Message>,
    channel: ipc::Channel<ReplyEvent>,
    engines: State<'_, Engines>,
) {
    let brain = engines.brain.clone();
    let task = tauri::async_runtime::spawn(async move {
        // 画面が閉じていれば送れないが、することはない
        let send = |event: ReplyEvent| drop(channel.send(event));
        let result = brain.reply(&history, &|event| send(event.into())).await;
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
    engines
        .mouth
        .synthesize(&text)
        .await
        .map(ipc::Response::new)
}

/// 声の聞き取りを確かめ、準備する。使えなければ理由を返す。使えなくても、文字では話せる
#[tauri::command]
async fn check_ears(engines: State<'_, Engines>) -> Result<Option<String>, String> {
    Ok(match engines.ears.check().await {
        None => engines.ears.warm_up().await.err(),
        problem => problem,
    })
}

/// WAV を書き起こす。言葉がなければ空を返す
#[tauri::command]
async fn transcribe(
    request: ipc::Request<'_>,
    engines: State<'_, Engines>,
) -> Result<String, String> {
    let ipc::InvokeBody::Raw(wav) = request.body() else {
        return Err("WAV が届いていない".into());
    };
    engines.ears.transcribe(wav.clone()).await
}

#[derive(Serialize)]
struct Notice {
    title: &'static str,
    text: String,
}

/// 声に使っているものの規約。同梱したファイルから読む
#[tauri::command]
fn notices(app: AppHandle) -> Result<Vec<Notice>, String> {
    let dir = app.path().resource_dir().map_err(|e| e.to_string())?;
    let read = |(title, file)| {
        let text = std::fs::read_to_string(dir.join("voicevox/notices").join(file))
            .map_err(|e| format!("{title}を読めませんでした: {e}"))?;
        Ok(Notice { title, text })
    };
    config::NOTICES.iter().copied().map(read).collect()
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
            notices
        ])
        .build(tauri::generate_context!())
        .expect("アプリを起動できない");
    // 窓は run の中で開くので、画面から呼ばれるより先に用意できる
    let engines = Engines::new(&app).expect("データの置き場所が分からない");
    app.manage(engines);
    app.run(|_, _| {});
}
