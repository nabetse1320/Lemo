//! `lemo-input --ui`: controles con nombre de la ventana en primer plano (UI Automation).
//!
//! Sustituye a `resources/windows-ui.ps1` con el mismo contrato: lee una línea JSON `{"key"?}` de stdin.
//! Sin `key`, escribe `{"items":[{key,name,kind,state?}]}`; con `key`, pulsa, selecciona, marca o despliega ese
//! control y escribe `{"activated":true,"state"?}`. Si falla o la ventana en primer plano cambia, escribe el
//! error en stderr y sale con 1.
//! Las claves tienen el mismo formato que las del .ps1: `hwnd/pid/runtimeId/kind/action/name`. En casillas y
//! desplegables `action` depende del estado (`Toggle.off`, `Expand`): si cambió desde la lista, la clave ya no vale.
//!
//! Con `key` de un campo (`Edit`) y `text`, pone ese texto y escribe `{"written":true,"matches":bool}`. Si el campo
//! ya tenía texto y no llega `"replace":true`, no lo toca: `{"written":false,"reason":"filled"}`.
//!
//! Solo salen nombres y estados de controles visibles y habilitados. El contenido de un campo nunca sale de aquí
//! (solo si está vacío o no) y los campos de contraseña y de solo lectura se omiten.
//! El .ps1 de respaldo solo conoce Invoke y Select: con él no aparecen casillas, desplegables ni campos.
//!
//! `lemo-input --ui-serve` hace lo mismo sin salir: una petición `{"id","key"?}` por línea y una respuesta
//! `{"id","ok":true,...}` o `{"id","ok":false,"error"}` por línea. COM y UI Automation se preparan una sola vez.

use std::collections::VecDeque;
use std::io::{self, BufRead, Write};

use std::thread::sleep;
use std::time::Duration;

use serde_json::{json, Value};
use windows::core::{Interface, BSTR};
use windows::Win32::Foundation::HWND;
use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, SAFEARRAY};
use windows::Win32::System::Ole::{SafeArrayAccessData, SafeArrayDestroy, SafeArrayGetLBound, SafeArrayGetUBound, SafeArrayUnaccessData};
use windows::Win32::UI::Accessibility::*;
use windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow;

/// Igual que el .ps1: hasta 48 controles y 300 hijos encolados como máximo.
const MAX_ITEMS: usize = 48;
const CHILD_BUDGET: i32 = 300;
const MAX_NAME_UNITS: usize = 100;
/// Algunas apps aplican el cambio un poco después de contestar: se relee el estado durante este tiempo como mucho.
const CONFIRM_STEP: Duration = Duration::from_millis(20);
const CONFIRM_TRIES: usize = 15;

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
    let handle = unsafe { GetForegroundWindow() };
    if handle.0.is_null() {
        return Err("No window".into());
    }
    query_window(uia, handle, request, &|| unsafe { GetForegroundWindow() } == handle)
}

/// `is_current` dice si la ventana sigue siendo la que ve el usuario (las pruebas usan una propia sin foco).
fn query_window(uia: &IUIAutomation, handle: HWND, request: &Value, is_current: &dyn Fn() -> bool) -> Result<Value, String> {
    let wanted = request.get("key").and_then(Value::as_str).filter(|k| !k.is_empty());
    unsafe {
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
            if let Some(control) = control_of(&element, kind_id) {
                let key = format!(
                    "{}/{}/{}/{}/{}/{}",
                    handle.0 as isize,
                    element.CurrentProcessId().unwrap_or(0),
                    runtime_id(&element),
                    control.kind,
                    control.pattern.action(),
                    control.name
                );
                if wanted == Some(key.as_str()) {
                    if !is_current() {
                        return Err("Changed".into());
                    }
                    return act(&control.pattern, request);
                }
                let mut item = json!({ "key": key, "name": control.name, "kind": control.kind });
                if let Some(state) = control.pattern.state() {
                    item["state"] = state.into();
                }
                items.push(item);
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
        if wanted.is_some() || !is_current() {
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
        UIA_EditControlTypeId => "Edit",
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

struct Control {
    kind: &'static str,
    name: String,
    pattern: Pattern,
}

/// Lo que se puede hacer con un control, con el estado que tenía al leerlo.
enum Pattern {
    Invoke(IUIAutomationInvokePattern),
    Select(IUIAutomationSelectionItemPattern, bool),
    Toggle(IUIAutomationTogglePattern, ToggleState),
    Expand(IUIAutomationExpandCollapsePattern, ExpandCollapseState),
    /// Campo de texto: `true` si ya tiene contenido.
    Write(IUIAutomationValuePattern, bool),
}

impl Pattern {
    /// Parte de la clave. Incluye el estado cuando actuar dos veces tendría el efecto contrario.
    fn action(&self) -> &'static str {
        match self {
            Pattern::Invoke(_) => "Invoke",
            Pattern::Select(..) => "Select",
            Pattern::Toggle(_, s) if *s == ToggleState_On => "Toggle.on",
            Pattern::Toggle(_, s) if *s == ToggleState_Off => "Toggle.off",
            Pattern::Toggle(..) => "Toggle.mixed",
            Pattern::Expand(_, s) if *s == ExpandCollapseState_Expanded => "Collapse",
            Pattern::Expand(..) => "Expand",
            Pattern::Write(..) => "Write",
        }
    }

    fn state(&self) -> Option<&'static str> {
        match self {
            Pattern::Invoke(_) => None,
            Pattern::Select(_, selected) => selected.then_some("selected"),
            Pattern::Toggle(_, s) => Some(toggle_name(*s)),
            Pattern::Expand(_, s) => Some(expand_name(*s)),
            Pattern::Write(_, filled) => Some(if *filled { "filled" } else { "empty" }),
        }
    }
}

fn toggle_name(s: ToggleState) -> &'static str {
    match s {
        _ if s == ToggleState_On => "on",
        _ if s == ToggleState_Off => "off",
        _ => "mixed",
    }
}

fn expand_name(s: ExpandCollapseState) -> &'static str {
    if s == ExpandCollapseState_Expanded { "expanded" } else { "collapsed" }
}

unsafe fn pattern<T: Interface>(element: &IUIAutomationElement, id: UIA_PATTERN_ID) -> Option<T> {
    element.GetCurrentPattern(id).ok()?.cast::<T>().ok()
}

/// Control habilitado, con nombre y con algo que Lemo sepa hacer; None para los demás.
unsafe fn control_of(element: &IUIAutomationElement, kind_id: UIA_CONTROLTYPE_ID) -> Option<Control> {
    let kind = actionable_kind(kind_id)?;
    if !flag(element.CurrentIsEnabled()) {
        return None;
    }
    if kind_id == UIA_EditControlTypeId {
        return field_of(element, kind);
    }
    let name = clean_name(&element.CurrentName().ok()?.to_string())?;
    let pattern = if kind_id == UIA_CheckBoxControlTypeId {
        toggle_of(element).or_else(|| click_of(element))
    } else if kind_id == UIA_ComboBoxControlTypeId {
        expand_of(element).or_else(|| click_of(element))
    } else {
        // Botones de dos estados y menús que solo se despliegan.
        click_of(element).or_else(|| toggle_of(element)).or_else(|| expand_of(element))
    }?;
    Some(Control { kind, name, pattern })
}

unsafe fn click_of(element: &IUIAutomationElement) -> Option<Pattern> {
    if let Some(p) = pattern(element, UIA_InvokePatternId) {
        return Some(Pattern::Invoke(p));
    }
    let p: IUIAutomationSelectionItemPattern = pattern(element, UIA_SelectionItemPatternId)?;
    let selected = flag(p.CurrentIsSelected());
    Some(Pattern::Select(p, selected))
}

unsafe fn toggle_of(element: &IUIAutomationElement) -> Option<Pattern> {
    let p: IUIAutomationTogglePattern = pattern(element, UIA_TogglePatternId)?;
    let state = p.CurrentToggleState().ok()?;
    Some(Pattern::Toggle(p, state))
}

unsafe fn expand_of(element: &IUIAutomationElement) -> Option<Pattern> {
    let p: IUIAutomationExpandCollapsePattern = pattern(element, UIA_ExpandCollapsePatternId)?;
    let state = p.CurrentExpandCollapseState().ok()?;
    (state != ExpandCollapseState_LeafNode).then_some(Pattern::Expand(p, state))
}

/// Campo de texto editable. Ante la duda de si es una contraseña, se omite.
unsafe fn field_of(element: &IUIAutomationElement, kind: &'static str) -> Option<Control> {
    if element.CurrentIsPassword().ok()?.as_bool() {
        return None;
    }
    let p: IUIAutomationValuePattern = pattern(element, UIA_ValuePatternId)?;
    if p.CurrentIsReadOnly().ok()?.as_bool() {
        return None;
    }
    let value = p.CurrentValue().ok()?.to_string();
    let name = field_name(element, &value)?;
    Some(Control { kind, name, pattern: Pattern::Write(p, !value.is_empty()) })
}

/// Nombre del campo: el suyo, el de su etiqueta, la ayuda o el identificador que le puso la app.
/// Hay apps que dan como nombre el propio contenido: ese no se usa.
unsafe fn field_name(element: &IUIAutomationElement, value: &str) -> Option<String> {
    let content = clean_name(value);
    let usable = |raw: windows::core::Result<BSTR>| {
        raw.ok().and_then(|n| clean_name(&n.to_string())).filter(|n| content.as_ref() != Some(n))
    };
    usable(element.CurrentName())
        .or_else(|| element.CurrentLabeledBy().ok().and_then(|label| usable(label.CurrentName())))
        .or_else(|| usable(element.CurrentHelpText()))
        .or_else(|| usable(element.CurrentAutomationId()).filter(|id| id.chars().filter(|c| c.is_alphabetic()).count() >= 3))
}

unsafe fn act(pattern: &Pattern, request: &Value) -> Result<Value, String> {
    let text = request.get("text").and_then(Value::as_str);
    if let Pattern::Write(p, filled) = pattern {
        let text = text.ok_or("Falta el texto")?;
        let replace = request.get("replace").and_then(Value::as_bool).unwrap_or(false);
        return write(p, *filled, text, replace);
    }
    if text.is_some() {
        return Err("No es un campo de texto".into());
    }
    let state = match pattern {
        Pattern::Invoke(p) => p.Invoke().map(|_| None),
        Pattern::Select(p, _) => p.Select().map(|_| None),
        Pattern::Toggle(p, before) => p.Toggle().map(|_| {
            let after = settled(|| p.CurrentToggleState().ok(), |s| s != before);
            after.map(toggle_name)
        }),
        Pattern::Expand(p, before) => {
            let open = *before == ExpandCollapseState_Expanded;
            if open { p.Collapse() } else { p.Expand() }.map(|_| {
                let after = settled(|| p.CurrentExpandCollapseState().ok(), |s| s != before);
                after.map(expand_name)
            })
        }
        Pattern::Write(..) => unreachable!(),
    }
    .map_err(|e| format!("{}: {e}", pattern.action()))?;
    let mut reply = json!({ "activated": true });
    if let Some(state) = state {
        reply["state"] = state.into();
    }
    Ok(reply)
}

unsafe fn write(p: &IUIAutomationValuePattern, filled: bool, text: &str, replace: bool) -> Result<Value, String> {
    if filled && !replace {
        return Ok(json!({ "written": false, "reason": "filled" }));
    }
    // UI Automation ya pone el foco en el control antes de cada acción (AutoSetFocus): así la app valida el campo
    // al salir de él. Pedirlo aquí otra vez duplica la espera (2 s) si la ventana pierde el primer plano.
    p.SetValue(&BSTR::from(text)).map_err(|e| format!("Write: {e}"))?;
    let wanted = lines(text);
    let matches = settled(|| p.CurrentValue().ok().map(|v| lines(&v.to_string()) == wanted), |same| *same);
    Ok(json!({ "written": true, "matches": matches.unwrap_or(false) }))
}

/// Saltos de línea iguales: cada app guarda "\r\n", "\r" o "\n".
fn lines(s: &str) -> String {
    s.replace("\r\n", "\n").replace('\r', "\n")
}

/// Relee hasta que `done` o hasta agotar CONFIRM_TRIES; devuelve la última lectura.
fn settled<T>(read: impl Fn() -> Option<T>, done: impl Fn(&T) -> bool) -> Option<T> {
    let mut last = read();
    for _ in 0..CONFIRM_TRIES {
        if last.as_ref().is_some_and(&done) {
            break;
        }
        sleep(CONFIRM_STEP);
        last = read();
    }
    last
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

#[cfg(test)]
#[path = "ui_tests.rs"]
mod tests;
