mod brain;
mod config;
mod ears;
mod mouth;
mod speech;

use brain::{Brain, BrainEvent, Message, OllamaBrain};
use ears::{Ears, QwenEars};
use mouth::{Mouth, VoicevoxMouth};
use serde::Serialize;
use std::sync::{Arc, Mutex};
use tauri::{State, async_runtime::JoinHandle, ipc};

struct Engines {
    brain: Arc<dyn Brain>,
    mouth: Arc<dyn Mouth>,
    ears: Arc<dyn Ears>,
    /// いま作っている返事。同時に作るのは1つだけ
    reply: Mutex<Option<JoinHandle<()>>>,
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

/// 足りないものを、どうすればよいかの文で返す。空なら使える
#[tauri::command]
async fn check_engines(engines: State<'_, Engines>) -> Result<Vec<String>, String> {
    let problems = [engines.brain.check().await, engines.mouth.check().await];
    Ok(problems.into_iter().flatten().collect())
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

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(Engines {
            brain: Arc::new(OllamaBrain::new()),
            mouth: Arc::new(VoicevoxMouth::new()),
            ears: Arc::new(QwenEars::new()),
            reply: Mutex::new(None),
        })
        .invoke_handler(tauri::generate_handler![
            check_engines,
            warm_up,
            start_reply,
            cancel_reply,
            synthesize,
            check_ears,
            transcribe
        ])
        .run(tauri::generate_context!())
        .expect("アプリを起動できない");
}
