//! アプリが起動する llama.cpp のサーバー。起動、準備ができるまでの待ち、後始末を受け持つ。

use reqwest::StatusCode;
use std::{
    fs::{self, File},
    io,
    net::{Ipv4Addr, TcpListener},
    os::windows::{io::AsRawHandle, process::CommandExt},
    path::PathBuf,
    process::{Child, Command, Stdio},
    sync::OnceLock,
    time::{Duration, Instant},
};
use tokio::sync::Mutex;
use windows_sys::Win32::System::{
    JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation,
        SetInformationJobObject,
    },
    Threading::CREATE_NO_WINDOW,
};

/// モデルを読み込み終わるのを、どれだけ待つか
const LOADING_LIMIT: Duration = Duration::from_secs(120);
/// 起動してからこれより早く止まったら、起動し直しても同じだとみなして、一度知らせる
const TOO_SOON: Duration = Duration::from_secs(60);

pub struct Sidecar {
    /// 案内に出す名前
    name: &'static str,
    exe: PathBuf,
    /// なければ起動できないファイル
    models: Vec<PathBuf>,
    args: Vec<String>,
    log: PathBuf,
    http: reqwest::Client,
    running: Mutex<Option<Running>>,
}

/// 起動したサーバーへのつなぎ方
#[derive(Clone)]
pub struct Endpoint {
    pub url: String,
    /// ほかのアプリや Web ページから使われないように、起動のたびに作る
    pub key: String,
}

struct Running {
    child: Child,
    started: Instant,
    endpoint: Endpoint,
}

impl Running {
    fn exited(&mut self) -> bool {
        !matches!(self.child.try_wait(), Ok(None))
    }
}

impl Drop for Running {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

impl Sidecar {
    pub fn new(
        name: &'static str,
        exe: PathBuf,
        models: Vec<PathBuf>,
        args: Vec<String>,
        log: PathBuf,
    ) -> Self {
        Self {
            name,
            exe,
            models,
            args,
            log,
            http: reqwest::Client::builder()
                .no_proxy()
                .timeout(Duration::from_secs(5))
                .build()
                .expect("HTTPクライアントを作れない"),
            running: Mutex::new(None),
        }
    }

    /// 動いていなければ起動し、使えるようになるまで待つ。同時に呼んでも、起動するのは1つだけ
    pub async fn start(&self) -> Result<(), String> {
        let mut running = self.running.lock().await;
        if let Some(server) = running.as_mut() {
            // 落ちた直後は、GPUメモリを片付け終わるまで、まだ動いているように見える
            if !server.exited() && self.healthy(&server.endpoint).await {
                return Ok(());
            }
            let soon = server.started.elapsed() < TOO_SOON;
            let old = running.take();
            // 次を起動する前に、GPUメモリが空くのを待つ
            let _ = tokio::task::spawn_blocking(move || drop(old)).await;
            if soon {
                // 次に呼ばれたら、また起動してみる
                return Err(format!("{}が止まってしまいました", self.name));
            }
        }
        for file in self.models.iter().chain([&self.exe]) {
            if !file.is_file() {
                let file = file.file_name().unwrap_or_default().to_string_lossy();
                return Err(format!("{}に使う {file} がありません", self.name));
            }
        }
        // 選んだポートを、起動するまでの間にほかに取られることがあるので、一度だけやり直す
        let server = match self.launch().await {
            Err(Failure::Exited) => self.launch().await,
            result => result,
        };
        *running = Some(server.map_err(|failure| match failure {
            Failure::Exited => format!("{}を始められませんでした", self.name),
            Failure::TimedOut => format!("{}の準備が終わりませんでした", self.name),
            Failure::Io(e) => format!("{}を始められませんでした: {e}", self.name),
        })?);
        Ok(())
    }

    /// 動いているサーバーへのつなぎ方。止まっていても起動しない。待たせずに、失敗を知らせるため
    pub async fn endpoint(&self) -> Result<Endpoint, String> {
        let mut running = self.running.lock().await;
        running
            .as_mut()
            .and_then(|server| (!server.exited()).then(|| server.endpoint.clone()))
            .ok_or_else(|| format!("{}が動いていません", self.name))
    }

    async fn healthy(&self, server: &Endpoint) -> bool {
        let request = self.http.get(format!("{}/health", server.url));
        matches!(request.send().await.map(|r| r.status()), Ok(StatusCode::OK))
    }

    async fn launch(&self) -> Result<Running, Failure> {
        let port = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?
            .local_addr()?
            .port();
        let key = new_key()?;
        if let Some(dir) = self.log.parent() {
            fs::create_dir_all(dir)?;
        }
        let log = File::create(&self.log)?;
        let child = Command::new(&self.exe)
            .args(&self.args)
            .args(["--host", "127.0.0.1", "--port", &port.to_string()])
            .args(["--offline", "--no-webui"])
            // 引数に書くと、ほかのプロセスから見える
            .env("LLAMA_API_KEY", &key)
            .stdin(Stdio::null())
            .stdout(log.try_clone()?)
            .stderr(log)
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()?;
        let mut server = Running {
            child,
            started: Instant::now(),
            endpoint: Endpoint {
                url: format!("http://127.0.0.1:{port}"),
                key,
            },
        };
        end_with_app(&server.child)?;

        while server.started.elapsed() < LOADING_LIMIT {
            // モデルを読み込んでいる間は、つながらないか、503 を返す
            let healthy = self.healthy(&server.endpoint).await;
            // 同じポートの別のサーバーと間違えないように、返事の後に確かめる
            if server.exited() {
                return Err(Failure::Exited);
            }
            if healthy {
                return Ok(server);
            }
            tokio::time::sleep(Duration::from_millis(200)).await;
        }
        Err(Failure::TimedOut)
    }
}

enum Failure {
    Exited,
    TimedOut,
    Io(io::Error),
}

impl From<io::Error> for Failure {
    fn from(error: io::Error) -> Self {
        Self::Io(error)
    }
}

fn new_key() -> io::Result<String> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).map_err(io::Error::other)?;
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}

/// アプリが終わったら、子プロセスも終わるようにする。アプリが落ちたときにも効く
fn end_with_app(child: &Child) -> io::Result<()> {
    /// アプリが終わると Windows がこのハンドルを閉じ、中のプロセスをすべて終わらせる。自分では閉じない
    static JOB: OnceLock<usize> = OnceLock::new();
    let job = match JOB.get() {
        Some(&job) => job,
        None => {
            let job = new_job()?;
            *JOB.get_or_init(|| job)
        }
    };
    // SAFETY: どちらのハンドルも、この呼び出しの間は開いている
    let ok = unsafe { AssignProcessToJobObject(job as _, child.as_raw_handle()) };
    if ok == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

fn new_job() -> io::Result<usize> {
    // SAFETY: 引数は、省けるものを省いただけ
    let job = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
    if job.is_null() {
        return Err(io::Error::last_os_error());
    }
    let mut info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
    info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    // SAFETY: info は、種類に合った構造体で、大きさも合っている
    let ok = unsafe {
        SetInformationJobObject(
            job,
            JobObjectExtendedLimitInformation,
            (&raw const info).cast(),
            size_of_val(&info) as u32,
        )
    };
    if ok == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(job as usize)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sidecar(exe: PathBuf, models: Vec<PathBuf>, log: &str) -> Sidecar {
        let log = std::env::temp_dir().join(format!("uunto-test-{}-{log}", std::process::id()));
        Sidecar::new("試し", exe, models, vec![], log)
    }

    #[tokio::test]
    async fn names_the_missing_file() {
        let exe = std::env::current_exe().unwrap();
        let server = sidecar(exe, vec!["nowhere/model.gguf".into()], "missing");
        let error = server.start().await.unwrap_err();
        assert_eq!(error, "試しに使う model.gguf がありません");
        assert!(server.endpoint().await.is_err());
    }

    #[tokio::test]
    async fn stops_waiting_when_the_server_exits() {
        // 知らない引数を渡されて、すぐに終わるプログラム
        let exe = PathBuf::from(std::env::var("SystemRoot").unwrap()).join("System32/where.exe");
        let server = sidecar(exe, vec![], "exits");
        let started = Instant::now();
        let error = server.start().await.unwrap_err();
        assert_eq!(error, "試しを始められませんでした");
        assert!(started.elapsed() < Duration::from_secs(30));
        let _ = fs::remove_file(&server.log);
    }

    #[test]
    fn makes_a_new_key_every_time() {
        let key = new_key().unwrap();
        assert_eq!(key.len(), 64);
        assert_ne!(key, new_key().unwrap());
    }
}
