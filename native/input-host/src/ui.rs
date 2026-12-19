//! `lemo-input --ui`: controles con nombre de la ventana en primer plano (UI Automation).
//!
//! Sustituye a `resources/windows-ui.ps1` con el mismo contrato: lee una línea JSON `{"key"?}` de stdin.
//! Sin `key`, escribe `{"items":[{key,name,kind}]}`; con `key`, invoca o selecciona ese control y escribe
//! `{"activated":true}`. Si falla o la ventana en primer plano cambia, escribe el error en stderr y sale con 1.
//! Solo lee nombres de controles visibles y habilitados, nunca valores de texto ni campos de contraseña.
//! Las claves tienen el mismo formato que las del .ps1: `hwnd/pid/runtimeId/kind/action/name`.
//!
//! `lemo-input --ui-serve` hace lo mismo sin salir: una petición `{"id","key"?}` por línea y una respuesta
//! `{"id","ok":true,...}` o `{"id","ok":false,"error"}` por línea. COM y UI Automation se preparan una sola vez.

use std::collections::VecDeque;
use std::io::{self, BufRead, Write};

use serde_json::{json, Value};
use windows::core::Interface;
use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, SAFEARRAY};
use windows::Win32::System::Ole::{SafeArrayAccessData, SafeArrayDestroy, SafeArrayGetLBound, SafeArrayGetUBound, SafeArrayUnaccessData};
use windows::Win32::UI::Accessibility::*;
use windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow;

/// Igual que el .ps1: hasta 48 controles y 300 hijos encolados como máximo.
const MAX_ITEMS: usize = 48;
const CHILD_BUDGET: i32 = 300;
const MAX_NAME_UNITS: usize = 100;

pub fn main() -> i32 {
    match run() {
        Ok(out) => {
            let mut stdout = io::stdout().lock();
            let _ = writeln!(stdout, "{out}").and_then(|_| stdout.flush());
            0
        }
        Err(e) => {
            eprintln!("{e}");
            1
        }
    }
}

fn run() -> Result<Value, String> {
    let mut line = String::new();
    io::stdin().lock().read_line(&mut line).map_err(|e| e.to_string())?;
    let request: Value = serde_json::from_str(line.trim()).map_err(|e| format!("JSON no válido: {e}"))?;
    let uia = automation()?;
    query(&uia, &request)
}

/// Modo persistente: un proceso para todas las consultas de la sesión.
pub fn serve() -> i32 {
    let uia = match automation() {
        Ok(u) => Some(u),
        Err(e) => {
            eprintln!("{e}");
            None
        }
    };
    let stdin = io::stdin();
    let mut stdout = io::stdout().lock();
    for line in stdin.lock().lines() {
        let Ok(line) = line else { break };
        let line = line.trim().trim_start_matches('\u{feff}');
        if line.is_empty() {
            continue;
        }
        let (id, result) = match serde_json::from_str::<Value>(line) {
            Ok(req) => {
                let id = req.get("id").cloned().unwrap_or(Value::Null);
                let result = match &uia {
                    Some(u) => query(u, &req),
                    None => Err("UI Automation no disponible".into()),
                };
                (id, result)
            }
            Err(e) => (Value::Null, Err(format!("JSON no válido: {e}"))),
        };
        let reply = match result {
            Ok(Value::Object(mut map)) => {
                map.insert("id".into(), id);
                map.insert("ok".into(), true.into());
                Value::Object(map)
            }
            Ok(other) => json!({ "id": id, "ok": true, "result": other }),
            Err(e) => json!({ "id": id, "ok": false, "error": e }),
        };
        if writeln!(stdout, "{reply}").and_then(|_| stdout.flush()).is_err() {
            break;
        }
    }
    0
}

fn automation() -> Result<IUIAutomation, String> {
    unsafe {
        CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok().map_err(|e| format!("COM: {e}"))?;
        CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER).map_err(|e| format!("UIAutomation: {e}"))
    }
}

fn query(uia: &IUIAutomation, request: &Value) -> Result<Value, String> {
    let wanted = request.get("key").and_then(Value::as_str).filter(|k| !k.is_empty());
    unsafe {
        let handle = GetForegroundWindow();
        if handle.0.is_null() {
            return Err("No window".into());
        }
        let root = uia.ElementFromHandle(handle).map_err(|e| format!("ElementFromHandle: {e}"))?;
        let walker = uia.ControlViewWalker().map_err(|e| format!("ControlViewWalker: {e}"))?;

        let mut queue = VecDeque::from([root]);
        let mut items = Vec::new();
        let mut budget = CHILD_BUDGET;
        while let Some(element) = queue.pop_front() {
            if items.len() >= MAX_ITEMS {
                break;
            }
            // Un elemento que desaparece a mitad del recorrido se salta, no aborta la lista.
            let Ok(kind_id) = element.CurrentControlType() else { continue };
            if flag(element.CurrentIsPassword()) || flag(element.CurrentIsOffscreen()) {
                continue;
            }
            if let Some(kind) = actionable_kind(kind_id) {
                if flag(element.CurrentIsEnabled()) {
                    if let Some(name) = element.CurrentName().ok().and_then(|n| clean_name(&n.to_string())) {
                        if let Some((action, pattern)) = action_of(&element) {
                            let key = format!(
                                "{}/{}/{}/{kind}/{action}/{name}",
                                handle.0 as isize,
                                element.CurrentProcessId().unwrap_or(0),
                                runtime_id(&element)
                            );
                            if wanted == Some(key.as_str()) {
                                if GetForegroundWindow() != handle {
                                    return Err("Changed".into());
                                }
                                activate(action, &pattern)?;
                                return Ok(json!({ "activated": true }));
                            }
                            items.push(json!({ "key": key, "name": name, "kind": kind }));
                        }
                    }
                }
            }
            if budget > 0 && kind_id != UIA_EditControlTypeId {
                let mut child = walker.GetFirstChildElement(&element).ok();
                while let Some(c) = child {
                    if budget <= 0 {
                        break;
                    }
                    child = walker.GetNextSiblingElement(&c).ok();
                    queue.push_back(c);
                    budget -= 1;
                }
            }
        }
        if wanted.is_some() || GetForegroundWindow() != handle {
            return Err("Changed".into());
        }
        Ok(json!({ "items": items }))
    }
}

fn flag(v: windows::core::Result<windows::Win32::Foundation::BOOL>) -> bool {
    v.map(|b| b.as_bool()).unwrap_or(false)
}

/// Nombre del tipo de control tal como lo da .NET (ControlType.ProgrammaticName sin "ControlType.").
#[allow(non_upper_case_globals)]
fn actionable_kind(id: UIA_CONTROLTYPE_ID) -> Option<&'static str> {
    Some(match id {
        UIA_ButtonControlTypeId => "Button",
        UIA_MenuItemControlTypeId => "MenuItem",
        UIA_TabItemControlTypeId => "TabItem",
        UIA_ListItemControlTypeId => "ListItem",
        UIA_HyperlinkControlTypeId => "Hyperlink",
        UIA_RadioButtonControlTypeId => "RadioButton",
        UIA_CheckBoxControlTypeId => "CheckBox",
        UIA_ComboBoxControlTypeId => "ComboBox",
        _ => return None,
    })
}

/// Caracteres de control a espacio y recorte; descarta nombres vacíos o de más de 100 unidades UTF-16.
fn clean_name(raw: &str) -> Option<String> {
    let name: String = raw.chars().map(|c| if (c as u32) < 0x20 { ' ' } else { c }).collect();
    let name = name.trim().to_string();
    let units = name.encode_utf16().count();
    (units > 0 && units <= MAX_NAME_UNITS).then_some(name)
}

enum Pattern {
    Invoke(IUIAutomationInvokePattern),
    Select(IUIAutomationSelectionItemPattern),
}

unsafe fn action_of(element: &IUIAutomationElement) -> Option<(&'static str, Pattern)> {
    if let Ok(p) = element.GetCurrentPattern(UIA_InvokePatternId) {
        if let Ok(p) = p.cast::<IUIAutomationInvokePattern>() {
            return Some(("Invoke", Pattern::Invoke(p)));
        }
    }
    if let Ok(p) = element.GetCurrentPattern(UIA_SelectionItemPatternId) {
        if let Ok(p) = p.cast::<IUIAutomationSelectionItemPattern>() {
            return Some(("Select", Pattern::Select(p)));
        }
    }
    None
}

unsafe fn activate(action: &str, pattern: &Pattern) -> Result<(), String> {
    match pattern {
        Pattern::Invoke(p) => p.Invoke(),
        Pattern::Select(p) => p.Select(),
    }
    .map_err(|e| format!("{action}: {e}"))
}

/// RuntimeId unido con puntos, como `GetRuntimeId() -join '.'` en PowerShell.
unsafe fn runtime_id(element: &IUIAutomationElement) -> String {
    let Ok(psa) = element.GetRuntimeId() else { return String::new() };
    if psa.is_null() {
        return String::new();
    }
    let out = read_i32_array(psa).unwrap_or_default();
    let _ = SafeArrayDestroy(psa);
    out.iter().map(i32::to_string).collect::<Vec<_>>().join(".")
}

unsafe fn read_i32_array(psa: *mut SAFEARRAY) -> Option<Vec<i32>> {
    let lo = SafeArrayGetLBound(psa, 1).ok()?;
    let hi = SafeArrayGetUBound(psa, 1).ok()?;
    let len = (hi - lo + 1).max(0) as usize;
    let mut data: *mut core::ffi::c_void = std::ptr::null_mut();
    SafeArrayAccessData(psa, &mut data).ok()?;
    let values = std::slice::from_raw_parts(data as *const i32, len).to_vec();
    let _ = SafeArrayUnaccessData(psa);
    Some(values)
}
