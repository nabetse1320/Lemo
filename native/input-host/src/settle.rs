//! Espera tras una acción: `mark` (antes de actuar) y `settle` (después).
//!
//! `mark` mide el movimiento de fondo de la pantalla (cuatro huellas de 160x90 seguidas): partículas,
//! vídeo o la cámara de un juego que se mueven solos (en Genshin Impact, 6-11 % de las celdas cada
//! 30 ms). También guarda la última huella para saber después si la acción cambió algo; con
//! `"clear": true` no la guarda (p. ej. al mover el mouse, que no tiene por qué cambiar nada).
//!
//! `settle` compara huellas cada SAMPLE y devuelve la captura final cuando:
//! - la pantalla ya cambió respecto a la huella de `mark` (la acción surtió efecto) y lleva QUIET_SPAN
//!   moviéndose solo al nivel del fondo, y pasó min_ms → `stable: true`;
//! - o no cambió nada en react_ms → `stable: true, unchanged: true` (puede que la acción no hiciera nada);
//! - o llegó a max_ms con la pantalla aún cambiando → `stable: false` (animación o carga en curso).
//! Si el fondo se mueve mucho (más de REACT_MAX_CELLS), un cambio pequeño no se distingue del ruido:
//! no se juzga si la acción surtió efecto, solo se espera a que vuelva al nivel del fondo.
//! Sin `mark` previo, solo espera a que se quede quieta.

use std::sync::Mutex;
use std::thread::sleep;
use std::time::{Duration, Instant};

use serde_json::{Map, Value};

use crate::{capture_scaled, check_display, encode_jpeg, int, int_or, CmdResult};
use windows::Win32::UI::WindowsAndMessaging::{GetSystemMetrics, SM_CXSCREEN, SM_CYSCREEN};

const FP_W: i32 = 160;
const FP_H: i32 = 90;
pub(crate) const CELLS: usize = (FP_W * FP_H) as usize;
/// Diferencia mínima (suma de |ΔR|+|ΔG|+|ΔB|) para que una celda cuente como cambiada.
pub(crate) const CELL_DIFF: i32 = 36;
/// Una muestra es quieta si cambian menos celdas que esto o que 1,5 veces el fondo (+ margen).
const QUIET_CELLS: usize = CELLS / 100;
/// Celdas cambiadas respecto a la huella previa para dar la acción por surtida (además del fondo).
const REACT_CELLS: usize = 3;
/// Con más ruido que esto (5 % de las celdas) no se juzga si la acción surtió efecto.
const REACT_MAX_CELLS: usize = CELLS * 5 / 100;
/// Máximo de celdas cambiadas que todavía cuentan como "quieta" por mucho ruido de fondo que haya.
const QUIET_MAX_CELLS: usize = CELLS / 3;
const SAMPLE: Duration = Duration::from_millis(40);
/// Cuántas celdas pueden cambiar entre dos huellas para seguir contando como quieta, con ese ruido de fondo.
pub(crate) fn quiet_limit(noise: usize) -> usize {
    QUIET_CELLS.max(noise * 3 / 2 + 8).min(QUIET_MAX_CELLS)
}
const QUIET_SPAN: Duration = Duration::from_millis(200);
const MARK_GAP: Duration = Duration::from_millis(20);
const MARK_SAMPLES: usize = 4;

struct Baseline {
    /// Huella justo antes de la acción; None si no se quiere comprobar que la acción cambie algo.
    fp: Option<Vec<u8>>,
    /// Celdas que cambian solas entre dos huellas seguidas antes de la acción.
    noise: usize,
}

static BASELINE: Mutex<Option<Baseline>> = Mutex::new(None);

pub(crate) fn fingerprint() -> Result<Vec<u8>, String> {
    let (w, h) = unsafe { (GetSystemMetrics(SM_CXSCREEN), GetSystemMetrics(SM_CYSCREEN)) };
    capture_scaled(0, 0, w, h, FP_W, FP_H)
}

pub(crate) fn changed_cells(a: &[u8], b: &[u8]) -> usize {
    a.chunks_exact(4)
        .zip(b.chunks_exact(4))
        .filter(|(p, q)| (0..3).map(|i| (p[i] as i32 - q[i] as i32).abs()).sum::<i32>() > CELL_DIFF)
        .count()
}

pub(crate) fn mark(req: &Value, reply: &mut Map<String, Value>) -> CmdResult {
    let clear = req.get("clear").and_then(Value::as_bool).unwrap_or(false);
    let (_, noise) = take_mark(clear)?;
    reply.insert("noise".into(), noise.into());
    Ok(())
}

/// Guarda la marca para el siguiente `settle` y devuelve la última huella y el ruido de fondo.
pub(crate) fn take_mark(clear: bool) -> Result<(Vec<u8>, usize), String> {
    let mut last = fingerprint()?;
    let mut noise = 0;
    for _ in 1..MARK_SAMPLES {
        sleep(MARK_GAP);
        let fp = fingerprint()?;
        // El ruido varía de una muestra a otra: se queda el mayor de los pares.
        noise = noise.max(changed_cells(&last, &fp));
        last = fp;
    }
    *BASELINE.lock().map_err(|_| "Estado bloqueado".to_string())? = Some(Baseline { fp: (!clear).then(|| last.clone()), noise });
    Ok((last, noise))
}

pub(crate) fn settle(req: &Value, reply: &mut Map<String, Value>) -> CmdResult {
    let (w, h) = (int(req, "w")?, int(req, "h")?);
    let (width, height) = (int(req, "width")?, int(req, "height")?);
    check_display(w, h, width, height)?;
    let ms = |key: &str, fallback: i32| Duration::from_millis(int_or(req, key, fallback).clamp(0, 10_000) as u64);
    let min = ms("min_ms", 150);
    let max = ms("max_ms", 1500).max(min);
    let react = ms("react_ms", 600).min(max);

    // La huella sirve para una sola espera: la siguiente acción marca otra.
    let baseline = BASELINE.lock().map_err(|_| "Estado bloqueado".to_string())?.take();
    let noise = baseline.as_ref().map_or(0, |b| b.noise);
    // Tope: con un fondo que cambia más de un tercio de la pantalla (p. ej. la cámara de un juego en
    // movimiento) no se puede distinguir una animación; mejor esperar a max_ms y avisar.
    let quiet_limit = quiet_limit(noise);
    let react_limit = REACT_CELLS.max(noise * 2 + REACT_CELLS);

    let start = Instant::now();
    // Solo se exige que la acción cambie algo si hay huella y el ruido permite distinguirlo.
    let reference = baseline.as_ref().and_then(|b| b.fp.as_ref()).filter(|_| react_limit <= REACT_MAX_CELLS);
    let mut reacted = reference.is_none();
    let mut previous: Option<Vec<u8>> = None;
    let mut quiet_since: Option<Instant> = None;
    let mut samples = 0u32;
    let (stable, unchanged) = loop {
        let sample_start = Instant::now();
        let fp = capture_scaled(0, 0, w, h, FP_W, FP_H)?;
        samples += 1;
        if !reacted {
            reacted = reference.is_some_and(|r| changed_cells(&fp, r) > react_limit);
        }
        if let Some(prev) = &previous {
            // Solo cuenta como quieta después de que la acción haya surtido efecto.
            if reacted && changed_cells(&fp, prev) <= quiet_limit {
                quiet_since.get_or_insert(sample_start);
            } else {
                quiet_since = None;
            }
        }
        previous = Some(fp);
        let elapsed = start.elapsed();
        if quiet_since.is_some_and(|q| q.elapsed() >= QUIET_SPAN) && elapsed >= min {
            break (true, false);
        }
        if !reacted && elapsed >= react {
            break (true, true);
        }
        if elapsed >= max {
            break (false, false);
        }
        if let Some(rest) = SAMPLE.checked_sub(sample_start.elapsed()) {
            sleep(rest);
        }
    };
    let bgra = capture_scaled(0, 0, w, h, width, height)?;
    reply.insert("jpeg".into(), encode_jpeg(&bgra, width, height)?.into());
    reply.insert("stable".into(), stable.into());
    reply.insert("unchanged".into(), unchanged.into());
    reply.insert("noise".into(), noise.into());
    reply.insert("checked".into(), reference.is_some().into());
    reply.insert("ms".into(), (start.elapsed().as_millis() as u64).into());
    reply.insert("samples".into(), samples.into());
    Ok(())
}
