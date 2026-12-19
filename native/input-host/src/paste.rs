//! `paste`: escribe un texto largo pegándolo desde el portapapeles, sin perder lo que había.
//!
//! 1. Guarda el contenido actual del portapapeles (todos los formatos en memoria global: texto,
//!    HTML, imágenes DIB, archivos copiados...; los de GDI se descartan, Windows los vuelve a sintetizar).
//! 2. Pone el texto con marcas para que no entre en el historial del portapapeles ni en la nube.
//! 3. Pulsa Ctrl+V y espera `restore_ms` a que la app lo lea.
//! 4. Restaura lo guardado, solo si nadie ha copiado otra cosa entretanto (número de secuencia).
//! Responde `restored` (si se restauró) y `formats` (cuántos formatos se guardaron).

use std::thread::sleep;
use std::time::Duration;

use serde_json::{Map, Value};
use windows::core::w;
use windows::Win32::Foundation::{HANDLE, HGLOBAL, HWND};
use windows::Win32::System::DataExchange::{
    CloseClipboard, EmptyClipboard, EnumClipboardFormats, GetClipboardData, GetClipboardSequenceNumber,
    OpenClipboard, RegisterClipboardFormatW, SetClipboardData,
};
use windows::Win32::System::Memory::{GlobalAlloc, GlobalLock, GlobalSize, GlobalUnlock, GMEM_MOVEABLE};
use windows::Win32::UI::Input::KeyboardAndMouse::VkKeyScanW;
use windows::Win32::UI::WindowsAndMessaging::{CreateWindowExW, DestroyWindow, HWND_MESSAGE, WINDOW_EX_STYLE, WINDOW_STYLE};

use crate::{int_or, key, text, CmdResult};

const CF_UNICODETEXT: u32 = 13;
const VK_CONTROL: u16 = 0x11;
const KEY_GAP: Duration = Duration::from_millis(15);

struct Saved {
    format: u32,
    data: Vec<u8>,
}

/// Portapapeles abierto; se cierra al salir del ámbito.
struct Open;

impl Open {
    fn new(owner: HWND) -> Result<Self, String> {
        for _ in 0..30 {
            if unsafe { OpenClipboard(owner) }.is_ok() {
                return Ok(Open);
            }
            sleep(Duration::from_millis(10));
        }
        Err("El portapapeles está ocupado por otra app".into())
    }
}

impl Drop for Open {
    fn drop(&mut self) {
        let _ = unsafe { CloseClipboard() };
    }
}

/// Formatos cuyos datos son memoria global copiable (los de GDI y los privados de cada app no).
fn is_memory_format(f: u32) -> bool {
    !matches!(f, 2 | 3 | 9 | 14 | 0x80 | 0x82 | 0x83 | 0x8E) && !(0x200..=0x3FF).contains(&f)
}

unsafe fn save() -> Vec<Saved> {
    let mut out = Vec::new();
    let mut format = EnumClipboardFormats(0);
    while format != 0 {
        if is_memory_format(format) {
            if let Ok(handle) = GetClipboardData(format) {
                let global = HGLOBAL(handle.0);
                let size = GlobalSize(global);
                let ptr = GlobalLock(global) as *const u8;
                if size > 0 && !ptr.is_null() {
                    out.push(Saved { format, data: std::slice::from_raw_parts(ptr, size).to_vec() });
                }
                if !ptr.is_null() {
                    let _ = GlobalUnlock(global);
                }
            }
        }
        format = EnumClipboardFormats(format);
    }
    out
}

/// Pone unos bytes en el portapapeles abierto (el portapapeles pasa a ser dueño de la memoria).
unsafe fn put(format: u32, bytes: &[u8]) -> CmdResult {
    let global = GlobalAlloc(GMEM_MOVEABLE, bytes.len().max(1)).map_err(|e| format!("GlobalAlloc: {e}"))?;
    let ptr = GlobalLock(global) as *mut u8;
    if ptr.is_null() {
        return Err("GlobalLock falló".into());
    }
    std::ptr::copy_nonoverlapping(bytes.as_ptr(), ptr, bytes.len());
    let _ = GlobalUnlock(global);
    SetClipboardData(format, HANDLE(global.0)).map_err(|e| format!("SetClipboardData: {e}"))?;
    Ok(())
}

unsafe fn set_text(owner: HWND, s: &str) -> CmdResult {
    let _open = Open::new(owner)?;
    EmptyClipboard().map_err(|e| format!("EmptyClipboard: {e}"))?;
    let mut utf16: Vec<u16> = s.encode_utf16().collect();
    utf16.push(0);
    let bytes = std::slice::from_raw_parts(utf16.as_ptr().cast::<u8>(), utf16.len() * 2);
    put(CF_UNICODETEXT, bytes)?;
    // Que no lo guarden el historial (Win+V), la nube ni los gestores de portapapeles.
    let zero = 0u32.to_ne_bytes();
    for name in [w!("ExcludeClipboardContentFromMonitorProcessing"), w!("CanIncludeInClipboardHistory"), w!("CanUploadToCloudClipboard")] {
        let format = RegisterClipboardFormatW(name);
        if format != 0 {
            let _ = put(format, &zero);
        }
    }
    Ok(())
}

unsafe fn restore(owner: HWND, saved: &[Saved]) -> CmdResult {
    let _open = Open::new(owner)?;
    EmptyClipboard().map_err(|e| format!("EmptyClipboard: {e}"))?;
    for s in saved {
        let _ = put(s.format, &s.data);
    }
    Ok(())
}

fn ctrl_v() -> CmdResult {
    let v = (unsafe { VkKeyScanW('v' as u16) } as u16 & 0xFF) as u16;
    key(VK_CONTROL, false, true)?;
    let result = (|| {
        sleep(KEY_GAP);
        key(v, false, true)?;
        key(v, false, false)?;
        sleep(KEY_GAP);
        Ok(())
    })();
    // Ctrl se suelta siempre, aunque falle la V.
    let up = key(VK_CONTROL, false, false);
    result.and(up)
}

pub(crate) fn paste(req: &Value, reply: &mut Map<String, Value>) -> CmdResult {
    let s = text(req, "text")?;
    let wait = Duration::from_millis(int_or(req, "restore_ms", 400).clamp(50, 5000) as u64);
    unsafe {
        // SetClipboardData necesita una ventana dueña: una ventana de solo mensajes.
        let owner = CreateWindowExW(
            WINDOW_EX_STYLE(0), w!("STATIC"), w!("lemo-input"), WINDOW_STYLE(0),
            0, 0, 0, 0, HWND_MESSAGE, None, None, None,
        )
        .map_err(|e| format!("No se pudo crear la ventana del portapapeles: {e}"))?;
        let result = (|| {
            let saved = {
                let _open = Open::new(owner)?;
                save()
            };
            set_text(owner, s)?;
            let ours = GetClipboardSequenceNumber();
            let pasted = ctrl_v();
            sleep(wait);
            let restored = if GetClipboardSequenceNumber() == ours { restore(owner, &saved).is_ok() } else { false };
            pasted?;
            reply.insert("restored".into(), restored.into());
            reply.insert("formats".into(), saved.len().into());
            Ok(())
        })();
        let _ = DestroyWindow(owner);
        result
    }
}
