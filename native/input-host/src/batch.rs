//! Varias acciones seguidas (lotes): `begin` guarda cómo están la pantalla y las ventanas, y `probe`, entre
//! dos acciones, espera lo justo y dice qué cambió desde entonces. Quién decide si se sigue es Electron
//! (src/main/computer/batch.ts); aquí solo se mide.
//!
//! `begin {w,h,width,height,points:[[x,y]...]}` → `{front, under:[...], noise}`
//! `probe {min_ms,quiet_ms,max_ms,x?,y?}` → `{front, under?, target?, screen, ms}`
//! Los puntos van en píxeles de la captura (width x height), como los da el modelo. Las ventanas son el
//! identificador de la ventana principal, como texto. También deja la marca que usa `settle` al acabar el lote.

use std::sync::Mutex;
use std::thread::sleep;
use std::time::{Duration, Instant};

use serde_json::{Map, Value};
use windows::Win32::Foundation::{HWND, POINT};
use windows::Win32::UI::WindowsAndMessaging::{GetAncestor, GetForegroundWindow, WindowFromPoint, GA_ROOT};

use crate::settle::{changed_cells, fingerprint, quiet_limit, take_mark, CELLS, CELL_DIFF};
use crate::{capture_scaled, check_display, int, int_or, CmdResult};

/// Zona alrededor del destino que se compara, en píxeles de la captura: lo que ocupa un botón o una casilla.
const HALF_W: i32 = 60;
const HALF_H: i32 = 14;
/// Con menos contenido que esto (4 % de la zona) se compara contra este mínimo: unas motas no son un cambio.
const MIN_CONTENT: usize = 4;
const STEP: Duration = Duration::from_millis(30);

struct Start {
    w: i32,
    h: i32,
    width: i32,
    height: i32,
    shot: Vec<u8>,
    fp: Vec<u8>,
    noise: usize,
}

static START: Mutex<Option<Start>> = Mutex::new(None);

fn window_id(hwnd: HWND) -> String {
    if hwnd.0.is_null() {
        return String::new();
    }
    let root = unsafe { GetAncestor(hwnd, GA_ROOT) };
    let top = if root.0.is_null() { hwnd } else { root };
    (top.0 as isize).to_string()
}

fn front() -> String {
    window_id(unsafe { GetForegroundWindow() })
}

/// Ventana bajo un punto de la captura.
fn under(s: &Start, x: i32, y: i32) -> String {
    let point = POINT { x: x * s.w / s.width, y: y * s.h / s.height };
    window_id(unsafe { WindowFromPoint(point) })
}

pub(crate) fn begin(req: &Value, reply: &mut Map<String, Value>) -> CmdResult {
    let (w, h) = (int(req, "w")?, int(req, "h")?);
    let (width, height) = (int(req, "width")?, int(req, "height")?);
    check_display(w, h, width, height)?;
    let (fp, noise) = take_mark(false)?;
    let shot = capture_scaled(0, 0, w, h, width, height)?;
    let start = Start { w, h, width, height, shot, fp, noise };
    let points = req.get("points").and_then(Value::as_array).cloned().unwrap_or_default();
    let windows: Vec<Value> = points
        .iter()
        .map(|p| {
            let at = |i: usize| p.get(i).and_then(Value::as_f64).map(|v| v.round() as i32);
            match (at(0), at(1)) {
                (Some(x), Some(y)) => under(&start, x, y),
                _ => String::new(),
            }
            .into()
        })
        .collect();
    reply.insert("front".into(), front().into());
    reply.insert("under".into(), windows.into());
    reply.insert("noise".into(), noise.into());
    *START.lock().map_err(|_| "Estado bloqueado".to_string())? = Some(start);
    Ok(())
}

pub(crate) fn probe(req: &Value, reply: &mut Map<String, Value>) -> CmdResult {
    let guard = START.lock().map_err(|_| "Estado bloqueado".to_string())?;
    let start = guard.as_ref().ok_or("No hay ningún lote empezado")?;
    let ms = |key: &str, fallback: i32| Duration::from_millis(int_or(req, key, fallback).clamp(0, 10_000) as u64);
    let (min, quiet) = (ms("min_ms", 100), ms("quiet_ms", 0));
    let max = ms("max_ms", 800).max(min);
    let began = Instant::now();
    let fp = wait_quiet(start, began, min, quiet, max)?;
    reply.insert("screen".into(), (changed_cells(&start.fp, &fp) as f64 / CELLS as f64).into());
    if let (Some(x), Some(y)) = (req.get("x").and_then(Value::as_f64), req.get("y").and_then(Value::as_f64)) {
        let (x, y) = (x.round() as i32, y.round() as i32);
        check_display(start.w, start.h, start.width, start.height)?;
        let now = capture_scaled(0, 0, start.w, start.h, start.width, start.height)?;
        reply.insert("target".into(), changed_around(&start.shot, &now, start.width, start.height, x, y).into());
        reply.insert("under".into(), under(start, x, y).into());
    }
    reply.insert("front".into(), front().into());
    reply.insert("ms".into(), (began.elapsed().as_millis() as u64).into());
    Ok(())
}

/// Espera a que la pantalla lleve `quiet` moviéndose solo al nivel del fondo. Devuelve la última huella.
fn wait_quiet(start: &Start, began: Instant, min: Duration, quiet: Duration, max: Duration) -> Result<Vec<u8>, String> {
    if quiet.is_zero() {
        sleep(min);
        return fingerprint();
    }
    let limit = quiet_limit(start.noise);
    let mut last = fingerprint()?;
    let mut since = Instant::now();
    loop {
        sleep(STEP);
        let fp = fingerprint()?;
        if changed_cells(&last, &fp) > limit {
            since = Instant::now();
        }
        last = fp;
        let elapsed = began.elapsed();
        if elapsed >= max || elapsed >= min && since.elapsed() >= quiet {
            return Ok(last);
        }
    }
}

/// Parte (0-1) de lo dibujado alrededor de (x, y) que cambió: letras, iconos y bordes, no el fondo liso, que
/// es igual en casi cualquier ventana. Si el fondo entero cambia de color, cuenta como cambio total.
fn changed_around(before: &[u8], now: &[u8], width: i32, height: i32, x: i32, y: i32) -> f64 {
    let (x0, x1) = ((x - HALF_W).clamp(0, width - 1), (x + HALF_W).clamp(0, width - 1));
    let (y0, y1) = ((y - HALF_H).clamp(0, height - 1), (y + HALF_H).clamp(0, height - 1));
    let zone = |img: &[u8]| -> Vec<[u8; 3]> {
        (y0..=y1)
            .flat_map(|row| (x0..=x1).map(move |col| ((row * width + col) * 4) as usize))
            .filter_map(|i| img.get(i..i + 3).map(|p| [p[0], p[1], p[2]]))
            .collect()
    };
    let (a, b) = (zone(before), zone(now));
    if a.len() != b.len() || a.is_empty() {
        return 1.0;
    }
    let differs = |p: &[u8; 3], q: &[u8; 3]| (0..3).map(|i| (p[i] as i32 - q[i] as i32).abs()).sum::<i32>() > CELL_DIFF;
    let (back_a, back_b) = (background(&a), background(&b));
    let drawn = a.iter().zip(&b).filter(|(p, q)| differs(p, &back_a) || differs(q, &back_b)).count();
    let changed = a.iter().zip(&b).filter(|(p, q)| differs(p, q)).count();
    (changed as f64 / drawn.max(a.len() * MIN_CONTENT / 100).max(1) as f64).min(1.0)
}

/// Color más repetido (agrupado de 16 en 16).
fn background(zone: &[[u8; 3]]) -> [u8; 3] {
    let mut counts = std::collections::HashMap::new();
    for p in zone {
        let entry = counts.entry(p.map(|v| v >> 4)).or_insert((0usize, *p));
        entry.0 += 1;
    }
    counts.into_values().max_by_key(|(n, p)| (*n, *p)).map(|(_, p)| p).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    const W: i32 = 300;
    const H: i32 = 100;

    fn blank(color: u8) -> Vec<u8> {
        vec![color; (W * H * 4) as usize]
    }

    /// Texto de mentira: rayas verticales de 2 px dentro de (x0..x1, y0..y1).
    fn stripes(img: &mut [u8], x0: i32, x1: i32, y0: i32, y1: i32, phase: i32) {
        for y in y0..y1 {
            for x in x0..x1 {
                if (x + phase) % 6 < 2 {
                    let i = ((y * W + x) * 4) as usize;
                    img[i..i + 3].fill(20);
                }
            }
        }
    }

    #[test]
    fn same_place_is_unchanged() {
        let mut a = blank(250);
        stripes(&mut a, 100, 200, 40, 60, 0);
        assert_eq!(changed_around(&a, &a, W, H, 150, 50), 0.0);
        assert_eq!(changed_around(&blank(250), &blank(250), W, H, 150, 50), 0.0);
    }

    #[test]
    fn different_label_is_a_change() {
        let (mut a, mut b) = (blank(250), blank(250));
        stripes(&mut a, 100, 200, 40, 60, 0);
        stripes(&mut b, 100, 200, 40, 60, 3);
        assert!(changed_around(&a, &b, W, H, 150, 50) > 0.9);
        assert!(changed_around(&a, &blank(250), W, H, 150, 50) > 0.9);
        assert!(changed_around(&blank(250), &blank(60), W, H, 150, 50) > 0.9);
    }

    #[test]
    fn small_marks_and_far_changes_are_not() {
        let mut a = blank(250);
        stripes(&mut a, 100, 200, 40, 60, 0);
        let mut b = a.clone();
        // Una marca de casilla de 8x8 al lado del texto y un cambio lejos del destino.
        for y in 45..53 {
            for x in 92..100 {
                let i = ((y * W + x) * 4) as usize;
                b[i..i + 3].fill(120);
            }
        }
        stripes(&mut b, 0, 80, 5, 25, 1);
        assert!(changed_around(&a, &b, W, H, 150, 50) < 0.2);
    }

    #[test]
    fn edges_do_not_panic() {
        let a = blank(250);
        assert_eq!(changed_around(&a, &a, W, H, 0, 0), 0.0);
        assert_eq!(changed_around(&a, &a, W, H, 9999, -5), 0.0);
    }
}
