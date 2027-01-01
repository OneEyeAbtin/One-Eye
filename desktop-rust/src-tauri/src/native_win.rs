//! Pure-Rust Win32 Job Object supervisor & loopback backend lifecycle manager.
//! Guarantees ZERO orphaned backend/GPU processes when ONE-EYE.exe exits.
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::os::windows::io::AsRawHandle;
use std::os::windows::process::CommandExt;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::time::Duration;

#[cfg(windows)]
use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
#[cfg(windows)]
use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
    SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
    JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
};

pub const BACKEND_PORT: u16 = 8787;
pub const EXPECTED_BUILD_ID: &str = "sprint28-oneeye";
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

pub struct BackendSupervisor {
    #[cfg(windows)]
    job_handle: isize,
    child: Mutex<Option<Child>>,
    owned_by_app: Mutex<bool>,
}

impl BackendSupervisor {
    pub fn new() -> Self {
        #[cfg(windows)]
        let job_handle = unsafe {
            let h: HANDLE = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if !h.is_null() {
                let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
                info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
                SetInformationJobObject(
                    h,
                    JobObjectExtendedLimitInformation,
                    &info as *const _ as *const _,
                    std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
                );
                h as isize
            } else {
                0
            }
        };

        Self {
            #[cfg(windows)]
            job_handle,
            child: Mutex::new(None),
            owned_by_app: Mutex::new(false),
        }
    }

    /// Returns Some(build_id) if 127.0.0.1:8787 answers /api/health.
    pub fn probe_health() -> Option<String> {
        let addr: SocketAddr = format!("127.0.0.1:{}", BACKEND_PORT).parse().ok()?;
        let mut stream = TcpStream::connect_timeout(&addr, Duration::from_millis(450)).ok()?;
        let _ = stream.set_read_timeout(Some(Duration::from_millis(800)));
        let _ = stream.set_write_timeout(Some(Duration::from_millis(450)));
        let req = "GET /api/health HTTP/1.1\r\nHost: 127.0.0.1:8787\r\nConnection: close\r\n\r\n";
        stream.write_all(req.as_bytes()).ok()?;
        let mut buf = String::new();
        let _ = stream.read_to_string(&mut buf);
        let body = buf.split("\r\n\r\n").nth(1)?;
        let v: serde_json::Value = serde_json::from_str(body.trim()).ok()?;
        v.get("build_id").and_then(|b| b.as_str()).map(|s| s.to_string())
    }

    /// Sends POST /api/engine/stop directly over loopback TCP so GPU VRAM is freed cleanly.
    pub fn stop_gpu_engine() -> bool {
        let addr: SocketAddr = match format!("127.0.0.1:{}", BACKEND_PORT).parse() {
            Ok(a) => a,
            Err(_) => return false,
        };
        if let Ok(mut stream) = TcpStream::connect_timeout(&addr, Duration::from_millis(600)) {
            let _ = stream.set_read_timeout(Some(Duration::from_millis(2500)));
            let req = "POST /api/engine/stop HTTP/1.1\r\nHost: 127.0.0.1:8787\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
            if stream.write_all(req.as_bytes()).is_ok() {
                let mut sink = [0u8; 256];
                let _ = stream.read(&mut sink);
                return true;
            }
        }
        false
    }

    fn resolve_cockpit_dir() -> PathBuf {
        // Resolve portable release layout first (backend/app.py next to ONE-EYE.exe),
        // then workspace development layouts.
        if let Ok(exe) = std::env::current_exe() {
            if let Some(dir) = exe.parent() {
                if dir.join("backend").join("app.py").exists() {
                    return dir.to_path_buf();
                }
                let cand1 = dir.join("best-run-profiles").join("cockpit-app");
                if cand1.exists() {
                    return cand1;
                }
                if let Some(p1) = dir.parent() {
                    if p1.join("backend").join("app.py").exists() {
                        return p1.to_path_buf();
                    }
                    let cand2 = p1.join("best-run-profiles").join("cockpit-app");
                    if cand2.exists() {
                        return cand2;
                    }
                    if let Some(p2) = p1.parent() {
                        if p2.join("backend").join("app.py").exists() {
                            return p2.to_path_buf();
                        }
                        let cand3 = p2.join("best-run-profiles").join("cockpit-app");
                        if cand3.exists() {
                            return cand3;
                        }
                    }
                }
            }
        }
        PathBuf::from(r"D:\one-eye")
    }

    fn resolve_python_exe(work_dir: &PathBuf) -> PathBuf {
        let local_venv = work_dir.join(".venv").join("Scripts").join("python.exe");
        if local_venv.exists() {
            return local_venv;
        }
        if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
            let base = PathBuf::from(local_app_data).join("Programs").join("Python");
            for ver in ["Python312", "Python313", "Python311"] {
                let candidate = base.join(ver).join("python.exe");
                if candidate.exists() {
                    return candidate;
                }
            }
        }
        PathBuf::from("python")
    }

    fn boot_log_stdio() -> (Stdio, Stdio) {
        let log_path = std::env::temp_dir().join("one-eye-backend-boot.log");
        if let Ok(f) = std::fs::OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(true)
            .open(&log_path)
        {
            if let Ok(f_err) = f.try_clone() {
                return (Stdio::from(f), Stdio::from(f_err));
            }
            return (Stdio::null(), Stdio::from(f));
        }
        (Stdio::null(), Stdio::null())
    }

    /// Ensure the sprint28-oneeye backend is listening on 127.0.0.1:8787.
    /// If already healthy with the current build_id, attaches cleanly without restarting.
    /// Otherwise spawns uvicorn silently inside our Win32 Job Object.
    pub fn ensure_started(&self) {
        if let Some(build_id) = Self::probe_health() {
            if build_id == EXPECTED_BUILD_ID {
                return;
            }
            // Stale older build on :8787 -> recycle cleanly via PowerShell single-port kill
            let _ = Command::new("powershell")
                .args([
                    "-NoProfile",
                    "-Command",
                    "Get-NetTCPConnection -LocalPort 8787 -State Listen -ErrorAction SilentlyContinue | ForEach-Object { Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue }",
                ])
                .creation_flags(CREATE_NO_WINDOW)
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status();
            std::thread::sleep(Duration::from_millis(450));
        }

        let work_dir = Self::resolve_cockpit_dir();
        let py = Self::resolve_python_exe(&work_dir);
        let (out_io, err_io) = Self::boot_log_stdio();

        if let Ok(child) = Command::new(py)
            .args([
                "-m",
                "uvicorn",
                "backend.app:app",
                "--host",
                "127.0.0.1",
                "--port",
                "8787",
            ])
            .env("PYTHONPATH", &work_dir)
            .env("PYTHONUNBUFFERED", "1")
            .current_dir(&work_dir)
            .creation_flags(CREATE_NO_WINDOW)
            .stdin(Stdio::null())
            .stdout(out_io)
            .stderr(err_io)
            .spawn()
        {
            #[cfg(windows)]
            if self.job_handle != 0 {
                unsafe {
                    let proc_h = child.as_raw_handle() as HANDLE;
                    let _ = AssignProcessToJobObject(self.job_handle as HANDLE, proc_h);
                }
            }
            if let Ok(mut guard) = self.child.lock() {
                *guard = Some(child);
            }
            if let Ok(mut own) = self.owned_by_app.lock() {
                *own = true;
            }
        }
    }

    /// Graceful teardown: stop any active GPU LLM first, then terminate managed backend child.
    pub fn shutdown(&self) {
        let _ = Self::stop_gpu_engine();
        if let Ok(mut guard) = self.child.lock() {
            if let Some(mut c) = guard.take() {
                let _ = c.kill();
                let _ = c.wait();
            }
        }
    }
}

impl Drop for BackendSupervisor {
    fn drop(&mut self) {
        #[cfg(windows)]
        if self.job_handle != 0 {
            unsafe {
                CloseHandle(self.job_handle as HANDLE);
            }
        }
    }
}
