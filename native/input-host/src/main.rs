//! lemo-input: helper nativo de entrada y captura para el computer use de Lemo en Windows.
//!
//! Sustituye a `resources/input-host.ps1` con el mismo protocolo: una petición JSON por línea en
//! stdin y una respuesta JSON por línea en stdout (`{"id", "ok", ...}` o `{"id", "ok": false, "error"}`).
//! Las coordenadas son píxeles físicos (el proceso es DPI-aware); Electron hace el escalado.
//!
//! Con `--ui` hace otra cosa: lista o activa controles de la ventana en primer plano (ver ui.rs).
//!
//! Comandos: ping, frame, mark, settle (ver settle.rs), begin, probe (ver batch.rs), paste (ver paste.rs), move, button, wheel, key, vkscan, type, cursor.
//! Extensión respecto al .ps1: `frame` acepta una región opcional `x, y, rw, rh` (píxeles físicos)
//! para recortar antes de escalar, lo que sirve para `zoom` sin capturar la pantalla entera en Electron.

mod batch;
mod capture;
mod paste;
mod settle;
mod stt;
mod ui;

use std::io::{self, BufRead, Write};
use std::thread::sleep;
use std::time::Duration;

use base64::Engine as _;
use serde_json::{json, Map, Value};
use windows::Win32::Foundation::POINT;
use windows::Win32::Graphics::Gdi::{
    CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject, GetDC, GetDIBits, ReleaseDC,
    SelectObject, SetBrushOrgEx, SetStretchBltMode, StretchBlt, BITMAPINFO, BITMAPINFOHEADER, BI_RGB,
    DIB_RGB_COLORS, HALFTONE, HGDIOBJ, SRCCOPY,
};
use windows::Win32::UI::HiDpi::{SetProcessDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2};
use windows::Win32::UI::Input::KeyboardAndMouse::{
    MapVirtualKeyW, SendInput, VkKeyScanW, INPUT, INPUT_0, INPUT_KEYBOARD, INPUT_MOUSE, KEYBDINPUT,
    KEYBD_EVENT_FLAGS, KEYEVENTF_EXTENDEDKEY, KEYEVENTF_KEYUP, KEYEVENTF_UNICODE, MAPVK_VK_TO_VSC,
    MOUSEEVENTF_HWHEEL, MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP, MOUSEEVENTF_MIDDLEDOWN,
    MOUSEEVENTF_MIDDLEUP, MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP, MOUSEEVENTF_WHEEL, MOUSEINPUT,
    MOUSE_EVENT_FLAGS, VIRTUAL_KEY,
};
use windows::Win32::UI::WindowsAndMessaging::{
    GetCursorPos, GetSystemMetrics, SetCursorPos, SetProcessDPIAware, SM_CXSCREEN, SM_CYSCREEN,
};

/// Lado largo máximo de una imagen devuelta (igual que MAX_SHOT_SIDE en computer.ts).
const MAX_OUT_SIDE: i32 = 1366;
const JPEG_QUALITY: u8 = 80;
/// Pausa entre caracteres. El .ps1 pedía 5 ms, pero Thread.Sleep de .NET redondea al tic del sistema
/// (~15,6 ms). Rust duerme 5 ms de verdad, y a ese ritmo las apps WinUI recién enfocadas (Bloc de notas)
/// pierden y repiten caracteres de VK_PACKET. 20 ms reproduce el ritmo que ya funcionaba (con 16 ms aún se perdía una letra tras el autocorrector).
const TYPE_CHAR_GAP: Duration = Duration::from_millis(20);
const VK_RETURN: u16 = 0x0D;
const VK_TAB: u16 = 0x09;

type CmdResult = Result<(), String>;

fn main() {
    match std::env::args().nth(1).as_deref() {
        Some("--ui") => std::process::exit(ui::main()),
        Some("--ui-serve") => std::process::exit(ui::serve()),
        Some("--stt") => std::process::exit(stt::main()),
        _ => {}
    }
    let dpi = enable_dpi_awareness();
    let stdin = io::stdin();
    let mut stdout = io::stdout().lock();
    for line in stdin.lock().lines() {
        let Ok(line) = line else { break };
        if line.trim().is_empty() {
            continue;
        }
        let reply = handle_line(&line, dpi);
        // Si Electron cerró la tubería no queda nadie a quien responder.
        if writeln!(stdout, "{reply}").and_then(|_| stdout.flush()).is_err() {
            break;
        }
    }
}

fn handle_line(line: &str, dpi: &str) -> Value {
    let req: Value = match serde_json::from_str(line) {
        Ok(v) => v,
        Err(e) => return json!({ "id": null, "ok": false, "error": format!("JSON no válido: {e}") }),
    };
    let id = req.get("id").cloned().unwrap_or(Value::Null);
    let mut reply = Map::new();
    reply.insert("id".into(), id.clone());
    reply.insert("ok".into(), Value::Bool(true));
    match run(&req, dpi, &mut reply) {
        Ok(()) => Value::Object(reply),
        Err(error) => json!({ "id": id, "ok": false, "error": error }),
    }
}

fn run(req: &Value, dpi: &str, reply: &mut Map<String, Value>) -> CmdResult {
    let cmd = req.get("cmd").and_then(Value::as_str).unwrap_or("");
    match cmd {
        "ping" => {
            reply.insert("dpi".into(), dpi.into());
            reply.insert("native".into(), true.into());
            reply.insert("capture".into(), capture::method().into());
        }
        "frame" => {
            let jpeg = frame(req)?;
            reply.insert("jpeg".into(), jpeg.into());
        }
        "paste" => paste::paste(req, reply)?,
        "mark" => settle::mark(req, reply)?,
        "settle" => settle::settle(req, reply)?,
        "begin" => batch::begin(req, reply)?,
        "probe" => batch::probe(req, reply)?,
        "move" => {
            let (x, y) = (int(req, "x")?, int(req, "y")?);
            unsafe { SetCursorPos(x, y) }.map_err(|e| format!("SetCursorPos falló: {e}"))?;
        }
        "button" => button(text(req, "button")?, down(req)?)?,
        "wheel" => wheel(int_or(req, "dy", 0), int_or(req, "dx", 0))?,
        "key" => {
            let vk = int(req, "vk")?;
            let ext = req.get("ext").and_then(Value::as_bool).unwrap_or(false);
            key(vk as u16, ext, down(req)?)?;
        }
        "vkscan" => {
            let s = text(req, "char")?;
            let units: Vec<u16> = s.encode_utf16().collect();
            if units.len() != 1 {
                return Err("vkscan expects exactly one character".into());
            }
            let r = unsafe { VkKeyScanW(units[0]) };
            if r == -1 {
                return Err("No key maps to the requested character".into());
            }
            let r = r as u16;
            reply.insert("vk".into(), (r & 0xFF).into());
            reply.insert("shift".into(), (r & 0x100 != 0).into());
            reply.insert("ctrl".into(), (r & 0x200 != 0).into());
            reply.insert("alt".into(), (r & 0x400 != 0).into());
        }
        "type" => type_text(req.get("text").and_then(Value::as_str).unwrap_or(""))?,
        "cursor" => {
            let mut p = POINT::default();
            unsafe { GetCursorPos(&mut p) }.map_err(|e| format!("GetCursorPos falló: {e}"))?;
            reply.insert("x".into(), p.x.into());
            reply.insert("y".into(), p.y.into());
        }
        other => return Err(format!("Unknown command: {other}")),
    }
    Ok(())
}

// ---------- Parámetros ----------

fn int(req: &Value, key: &str) -> Result<i32, String> {
    req.get(key)
        .and_then(Value::as_f64)
        .map(|v| v.round() as i32)
        .ok_or_else(|| format!("Falta el número \"{key}\""))
}

fn int_or(req: &Value, key: &str, fallback: i32) -> i32 {
    int(req, key).unwrap_or(fallback)
}

fn text<'a>(req: &'a Value, key: &str) -> Result<&'a str, String> {
    req.get(key).and_then(Value::as_str).ok_or_else(|| format!("Falta el texto \"{key}\""))
}

fn down(req: &Value) -> Result<bool, String> {
    match text(req, "action")? {
        "down" => Ok(true),
        "up" => Ok(false),
        other => Err(format!("Unknown action: {other}")),
    }
}

// ---------- DPI ----------

fn enable_dpi_awareness() -> &'static str {
    if unsafe { SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2) }.is_ok() {
        return "per-monitor-v2";
    }
    let _ = unsafe { SetProcessDPIAware() };
    "system"
}

// ---------- Entrada ----------

fn mouse_event(data: i32, flags: MOUSE_EVENT_FLAGS) -> INPUT {
    INPUT {
        r#type: INPUT_MOUSE,
        Anonymous: INPUT_0 {
            mi: MOUSEINPUT { dx: 0, dy: 0, mouseData: data as _, dwFlags: flags, time: 0, dwExtraInfo: 0 },
        },
    }
}

fn key_event(vk: u16, scan: u16, flags: KEYBD_EVENT_FLAGS) -> INPUT {
    INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT { wVk: VIRTUAL_KEY(vk), wScan: scan, dwFlags: flags, time: 0, dwExtraInfo: 0 },
        },
    }
}

fn send(inputs: &[INPUT]) -> CmdResult {
    let sent = unsafe { SendInput(inputs, std::mem::size_of::<INPUT>() as i32) };
    if sent as usize != inputs.len() {
        let err = windows::core::Error::from_win32();
        return Err(format!("SendInput sent {sent} of {} events ({err})", inputs.len()));
    }
    Ok(())
}

fn button(name: &str, is_down: bool) -> CmdResult {
    let flag = match (name, is_down) {
        ("left", true) => MOUSEEVENTF_LEFTDOWN,
        ("left", false) => MOUSEEVENTF_LEFTUP,
        ("right", true) => MOUSEEVENTF_RIGHTDOWN,
        ("right", false) => MOUSEEVENTF_RIGHTUP,
        ("middle", true) => MOUSEEVENTF_MIDDLEDOWN,
        ("middle", false) => MOUSEEVENTF_MIDDLEUP,
        _ => return Err(format!("Unknown mouse button: {name}")),
    };
    send(&[mouse_event(0, flag)])
}

/// Deltas crudos de rueda (múltiplos de 120). dy positivo = arriba, dx positivo = derecha.
fn wheel(dy: i32, dx: i32) -> CmdResult {
    let mut events = Vec::with_capacity(2);
    if dy != 0 {
        events.push(mouse_event(dy, MOUSEEVENTF_WHEEL));
    }
    if dx != 0 {
        events.push(mouse_event(dx, MOUSEEVENTF_HWHEEL));
    }
    if events.is_empty() {
        return Ok(());
    }
    send(&events)
}

fn key(vk: u16, ext: bool, is_down: bool) -> CmdResult {
    let scan = unsafe { MapVirtualKeyW(vk as u32, MAPVK_VK_TO_VSC) } as u16;
    let mut flags = KEYBD_EVENT_FLAGS(0);
    if ext {
        flags |= KEYEVENTF_EXTENDEDKEY;
    }
    if !is_down {
        flags |= KEYEVENTF_KEYUP;
    }
    send(&[key_event(vk, scan, flags)])
}

/// Escribe en la ventana con foco: "\n" -> Enter, "\t" -> Tab, "\r" se ignora, el resto como Unicode
/// (unidades UTF-16, como el .ps1, así los pares sustitutos llegan en orden).
fn type_text(s: &str) -> CmdResult {
    for unit in s.encode_utf16() {
        match unit {
            0x0D => continue,
            0x0A => {
                key(VK_RETURN, false, true)?;
                key(VK_RETURN, false, false)?;
            }
            0x09 => {
                key(VK_TAB, false, true)?;
                key(VK_TAB, false, false)?;
            }
            c => send(&[
                key_event(0, c, KEYEVENTF_UNICODE),
                key_event(0, c, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP),
            ])?,
        }
        sleep(TYPE_CHAR_GAP);
    }
    Ok(())
}

// ---------- Captura ----------

/// Captura la pantalla principal (o una región), la escala a width x height
/// y la devuelve como JPEG en base64.
fn frame(req: &Value) -> Result<String, String> {
    let (w, h) = (int(req, "w")?, int(req, "h")?);
    let (width, height) = (int(req, "width")?, int(req, "height")?);
    check_display(w, h, width, height)?;
    let (x, y) = (int_or(req, "x", 0), int_or(req, "y", 0));
    let (rw, rh) = (int_or(req, "rw", w), int_or(req, "rh", h));
    if x < 0 || y < 0 || rw < 1 || rh < 1 || x + rw > w || y + rh > h {
        return Err("Región fuera de la pantalla".into());
    }
    let bgra = capture_scaled(x, y, rw, rh, width, height)?;
    encode_jpeg(&bgra, width, height)
}

/// Comprueba que (w, h) es la pantalla principal y que la salida cabe en MAX_OUT_SIDE.
fn check_display(w: i32, h: i32, width: i32, height: i32) -> CmdResult {
    let (sw, sh) = unsafe { (GetSystemMetrics(SM_CXSCREEN), GetSystemMetrics(SM_CYSCREEN)) };
    if w != sw || h != sh || width < 1 || height < 1 || width > MAX_OUT_SIDE || height > MAX_OUT_SIDE {
        return Err("Display changed".into());
    }
    Ok(())
}

fn encode_jpeg(bgra: &[u8], width: i32, height: i32) -> Result<String, String> {
    let mut jpeg = Vec::with_capacity((width * height / 4) as usize);
    jpeg_encoder::Encoder::new(&mut jpeg, JPEG_QUALITY)
        .encode(bgra, width as u16, height as u16, jpeg_encoder::ColorType::Bgra)
        .map_err(|e| format!("No se pudo codificar el JPEG: {e}"))?;
    Ok(base64::engine::general_purpose::STANDARD.encode(jpeg))
}

/// Copia la región (x, y, rw, rh) del escritorio a un bitmap de out_w x out_h y devuelve sus píxeles BGRA.
/// Captura escalada en BGRA: Windows.Graphics.Capture si está disponible (capture.rs), si no GDI.
fn capture_scaled(x: i32, y: i32, rw: i32, rh: i32, out_w: i32, out_h: i32) -> Result<Vec<u8>, String> {
    let (sw, sh) = unsafe { (GetSystemMetrics(SM_CXSCREEN), GetSystemMetrics(SM_CYSCREEN)) };
    if let Some(px) = capture::capture_scaled(sw, sh, x, y, rw, rh, out_w, out_h) {
        return Ok(px);
    }
    gdi_capture_scaled(x, y, rw, rh, out_w, out_h)
}

fn gdi_capture_scaled(x: i32, y: i32, rw: i32, rh: i32, out_w: i32, out_h: i32) -> Result<Vec<u8>, String> {
    unsafe {
        let screen = GetDC(None);
        if screen.is_invalid() {
            return Err("GetDC falló".into());
        }
        let mem = CreateCompatibleDC(screen);
        let bmp = CreateCompatibleBitmap(screen, out_w, out_h);
        let old = SelectObject(mem, HGDIOBJ(bmp.0));

        SetStretchBltMode(mem, HALFTONE);
        let _ = SetBrushOrgEx(mem, 0, 0, None);
        let blt = StretchBlt(mem, 0, 0, out_w, out_h, screen, x, y, rw, rh, SRCCOPY);

        let mut info = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: out_w,
                biHeight: -out_h, // negativo = filas de arriba abajo
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        };
        let mut pixels = vec![0u8; (out_w * out_h * 4) as usize];
        SelectObject(mem, old);
        let lines = GetDIBits(
            mem,
            bmp,
            0,
            out_h as u32,
            Some(pixels.as_mut_ptr().cast()),
            &mut info,
            DIB_RGB_COLORS,
        );

        let _ = DeleteObject(HGDIOBJ(bmp.0));
        let _ = DeleteDC(mem);
        ReleaseDC(None, screen);

        if !blt.as_bool() {
            return Err("StretchBlt falló".into());
        }
        if lines != out_h {
            return Err("GetDIBits falló".into());
        }
        Ok(pixels)
    }
}
