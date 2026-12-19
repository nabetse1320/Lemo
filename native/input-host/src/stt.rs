//! `lemo-input --stt`: reconocimiento de voz de Windows (WinRT `SpeechRecognizer`) para el dictado.
//!
//! Sustituye a `resources/stt-windows.ps1` con el mismo protocolo (ver src/main/stt/windows.ts):
//! órdenes por stdin, una por línea (`listen`, `stop`, `quit`), y mensajes JSON por stdout:
//! - `{"type":"ready","language"}` al arrancar, o `{"type":"fatal","code":"privacy"|"unavailable","message"}`.
//! - `{"type":"result","status":"ok"|"silence"|"cancelled"|"privacy"|"error","text","message"?,"reason"?}`.

use std::io::{self, BufRead, Write};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::time::Duration;

use serde_json::{json, Value};
use windows::core::HRESULT;
use windows::Foundation::{AsyncStatus, IAsyncOperation, TimeSpan};
use windows::Media::SpeechRecognition::{SpeechRecognitionResult, SpeechRecognitionResultStatus, SpeechRecognizer};
use windows::Win32::System::Com::{CoInitializeEx, COINIT_MULTITHREADED};

/// SPERR_SPEECH_PRIVACY_POLICY_NOT_ACCEPTED: "Reconocimiento de voz en línea" desactivado.
const PRIVACY_HRESULT: HRESULT = HRESULT(0x80045509_u32 as i32);
const POLL: Duration = Duration::from_millis(30);

fn send(v: Value) {
    let mut out = io::stdout().lock();
    let _ = writeln!(out, "{v}").and_then(|_| out.flush());
}

fn is_privacy(e: &windows::core::Error) -> bool {
    e.code() == PRIVACY_HRESULT || e.message().to_lowercase().contains("privacy policy")
}

fn ticks(seconds: f64) -> TimeSpan {
    TimeSpan { Duration: (seconds * 10_000_000.0) as i64 }
}

fn prepare() -> windows::core::Result<(SpeechRecognizer, String)> {
    // Idioma: el del sistema si es español; si no, uno español de los disponibles; si no, el del sistema.
    let mut lang = SpeechRecognizer::SystemSpeechLanguage()?;
    if !lang.LanguageTag()?.to_string().starts_with("es") {
        for candidate in SpeechRecognizer::SupportedTopicLanguages()? {
            if candidate.LanguageTag()?.to_string().starts_with("es") {
                lang = candidate;
                break;
            }
        }
    }
    let rec = SpeechRecognizer::Create(&lang)?;
    // Ojo: con más de ~6 s el reconocedor de Windows falla (se cuelga o devuelve UserCanceled/Unknown).
    let timeouts = rec.Timeouts()?;
    timeouts.SetInitialSilenceTimeout(ticks(5.0))?;
    timeouts.SetEndSilenceTimeout(ticks(0.9))?;
    // Sin restricciones: gramática de dictado predeterminada.
    let compiled = rec.CompileConstraintsAsync()?.get()?;
    let status = compiled.Status()?;
    if status != SpeechRecognitionResultStatus::Success {
        return Err(windows::core::Error::new(
            HRESULT(0x80004005_u32 as i32),
            format!("No se pudo preparar la gramática de dictado ({}).", status_name(status)),
        ));
    }
    Ok((rec, lang.LanguageTag()?.to_string()))
}

fn status_name(s: SpeechRecognitionResultStatus) -> &'static str {
    match s.0 {
        0 => "Success",
        1 => "TopicLanguageNotSupported",
        2 => "GrammarLanguageMismatch",
        3 => "GrammarCompilationFailure",
        4 => "AudioQualityFailure",
        5 => "UserCanceled",
        6 => "Unknown",
        7 => "TimeoutExceeded",
        8 => "PauseLimitExceeded",
        9 => "NetworkFailure",
        10 => "MicrophoneUnavailable",
        _ => "Unknown",
    }
}

fn failure(e: &windows::core::Error, prefix: &str) -> Value {
    if is_privacy(e) {
        json!({ "type": "result", "status": "privacy", "text": "", "message": "Reconocimiento de voz en línea desactivado." })
    } else {
        json!({ "type": "result", "status": "error", "text": "", "message": format!("{prefix}: {}", e.message()) })
    }
}

fn finished(op: &IAsyncOperation<SpeechRecognitionResult>, stop_requested: bool) -> Value {
    let status = op.Status().unwrap_or(AsyncStatus::Error);
    if status == AsyncStatus::Canceled {
        return json!({ "type": "result", "status": "cancelled", "text": "" });
    }
    let result = match op.GetResults() {
        Ok(r) => r,
        Err(e) if stop_requested => {
            let _ = e;
            return json!({ "type": "result", "status": "cancelled", "text": "" });
        }
        Err(e) => return failure(&e, "Fallo al escuchar"),
    };
    let status = result.Status().unwrap_or(SpeechRecognitionResultStatus::Unknown);
    let text = result.Text().map(|t| t.to_string()).unwrap_or_default().trim().to_string();
    if stop_requested && status != SpeechRecognitionResultStatus::Success {
        json!({ "type": "result", "status": "cancelled", "text": "" })
    } else if status == SpeechRecognitionResultStatus::Success && !text.is_empty() {
        json!({ "type": "result", "status": "ok", "text": text })
    } else if matches!(
        status,
        SpeechRecognitionResultStatus::Success | SpeechRecognitionResultStatus::TimeoutExceeded | SpeechRecognitionResultStatus::PauseLimitExceeded
    ) {
        json!({ "type": "result", "status": "silence", "text": "" })
    } else {
        let name = status_name(status);
        json!({ "type": "result", "status": "error", "text": "", "reason": name,
                "message": format!("Windows no pudo reconocer la voz (estado: {name}).") })
    }
}

pub fn main() -> i32 {
    unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
    }
    let rec = match prepare() {
        Ok((rec, language)) => {
            send(json!({ "type": "ready", "language": language }));
            rec
        }
        Err(e) => {
            let code = if is_privacy(&e) { "privacy" } else { "unavailable" };
            send(json!({ "type": "fatal", "code": code,
                         "message": format!("No se pudo iniciar el reconocedor de voz de Windows: {}", e.message()) }));
            return 0;
        }
    };

    // stdin en su hilo; el principal atiende órdenes y vigila la escucha en curso.
    let (tx, rx) = mpsc::channel::<String>();
    std::thread::spawn(move || {
        for line in io::stdin().lock().lines() {
            let Ok(line) = line else { break };
            if tx.send(line.trim().trim_start_matches('\u{feff}').to_string()).is_err() {
                break;
            }
        }
    });

    let mut current: Option<IAsyncOperation<SpeechRecognitionResult>> = None;
    let mut stop_requested = false;
    loop {
        if let Some(op) = &current {
            if op.Status().map(|s| s != AsyncStatus::Started).unwrap_or(true) {
                send(finished(op, stop_requested));
                current = None;
                stop_requested = false;
            }
        }
        match rx.recv_timeout(POLL) {
            Ok(cmd) => match cmd.as_str() {
                "quit" => break,
                "listen" if current.is_none() => match rec.RecognizeAsync() {
                    Ok(op) => current = Some(op),
                    Err(e) => send(failure(&e, "No pude empezar a escuchar")),
                },
                "stop" => {
                    if let Some(op) = &current {
                        stop_requested = true;
                        let _ = op.Cancel();
                    }
                }
                _ => {}
            },
            Err(RecvTimeoutError::Timeout) => {}
            // EOF: Lemo cerró el proceso.
            Err(RecvTimeoutError::Disconnected) => break,
        }
    }
    if let Some(op) = current {
        let _ = op.Cancel();
    }
    0
}
