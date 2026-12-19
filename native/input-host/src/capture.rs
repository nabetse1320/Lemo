//! Captura de la pantalla principal con Windows.Graphics.Capture (WGC), en lugar de GDI.
//!
//! WGC copia lo que compone el escritorio (DWM): ve juegos en pantalla completa y ventanas aceleradas por
//! hardware que GDI deja en negro, y gasta menos CPU. Solo entrega fotogramas cuando la pantalla cambia, así que:
//! - una sesión abierta copia cada fotograma nuevo a una textura propia, en la GPU (barato, sin CPU);
//! - al pedir una captura, se lee esa textura (la región pedida) y se escala en la CPU;
//! - la sesión se cierra tras IDLE sin capturas y se vuelve a abrir en la siguiente (~200-300 ms).
//! Si WGC no está disponible o falla, `capture_scaled` devuelve None y main.rs usa GDI. LEMO_CAPTURE=gdi lo fuerza.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};

use windows::core::{factory, Interface};
use windows::Foundation::TypedEventHandler;
use windows::Graphics::Capture::{
    Direct3D11CaptureFramePool, GraphicsCaptureAccess, GraphicsCaptureAccessKind, GraphicsCaptureItem, GraphicsCaptureSession,
};
use windows::Graphics::DirectX::Direct3D11::IDirect3DDevice;
use windows::Graphics::DirectX::DirectXPixelFormat;
use windows::Win32::Foundation::{HMODULE, POINT};
use windows::Win32::Graphics::Direct3D::D3D_DRIVER_TYPE_HARDWARE;
use windows::Win32::Graphics::Direct3D11::*;
use windows::Win32::Graphics::Dxgi::Common::DXGI_FORMAT_B8G8R8A8_UNORM;
use windows::Win32::Graphics::Dxgi::IDXGIDevice;
use windows::Win32::Graphics::Gdi::{MonitorFromPoint, MONITOR_DEFAULTTOPRIMARY};
use windows::Win32::System::Com::{CoInitializeEx, COINIT_MULTITHREADED};
use windows::Win32::System::WinRT::Direct3D11::{CreateDirect3D11DeviceFromDXGIDevice, IDirect3DDxgiInterfaceAccess};
use windows::Win32::System::WinRT::Graphics::Capture::IGraphicsCaptureItemInterop;

/// Sin capturas durante este tiempo, la sesión se cierra. Abierta y sin uso no gasta CPU (las copias son en la
/// GPU), y reabrirla cuesta ~200-300 ms: mejor que dure lo que tarda el modelo en pensar varios pasos.
const IDLE: Duration = Duration::from_secs(120);
/// Espera máxima al primer fotograma de una sesión nueva.
const FIRST_FRAME: Duration = Duration::from_millis(500);

/// Objetos COM/WinRT que se usan desde el hilo principal y desde el de FrameArrived (siempre con candado).
struct Gpu {
    ctx: ID3D11DeviceContext,
    /// Último fotograma (textura propia en la GPU, mismo tamaño que el monitor).
    latest: Option<ID3D11Texture2D>,
    /// Textura de lectura para la CPU (se reutiliza mientras no cambie el tamaño de la región).
    staging: Option<(ID3D11Texture2D, u32, u32)>,
}
unsafe impl Send for Gpu {}

struct Shared {
    device: ID3D11Device,
    gpu: Mutex<Gpu>,
    frames: AtomicU64,
    arrived: Condvar,
}
unsafe impl Send for Shared {}
unsafe impl Sync for Shared {}

struct Session {
    shared: Arc<Shared>,
    pool: Direct3D11CaptureFramePool,
    session: GraphicsCaptureSession,
    width: i32,
    height: i32,
    last_use: Instant,
}
unsafe impl Send for Session {}

impl Drop for Session {
    fn drop(&mut self) {
        let _ = self.session.Close();
        let _ = self.pool.Close();
    }
}

struct State {
    session: Option<Session>,
    /// WGC falló al abrirse: no se reintenta (GDI el resto de la sesión del helper).
    broken: bool,
}

fn state() -> &'static Mutex<State> {
    static STATE: OnceLock<Mutex<State>> = OnceLock::new();
    STATE.get_or_init(|| {
        // Hilo que cierra la sesión tras IDLE sin uso.
        std::thread::spawn(|| loop {
            std::thread::sleep(Duration::from_secs(1));
            if let Ok(mut s) = state().lock() {
                if s.session.as_ref().is_some_and(|x| x.last_use.elapsed() > IDLE) {
                    s.session = None;
                }
            }
        });
        Mutex::new(State { session: None, broken: std::env::var("LEMO_CAPTURE").is_ok_and(|v| v == "gdi") })
    })
}

/// ¿Qué método se está usando? (para el ping y las pruebas).
pub fn method() -> &'static str {
    match state().lock() {
        Ok(s) if !s.broken => "wgc",
        _ => "gdi",
    }
}

unsafe fn open(width: i32, height: i32) -> windows::core::Result<Session> {
    let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
    let mut device = None;
    let mut ctx = None;
    D3D11CreateDevice(
        None,
        D3D_DRIVER_TYPE_HARDWARE,
        HMODULE::default(),
        D3D11_CREATE_DEVICE_BGRA_SUPPORT,
        None,
        D3D11_SDK_VERSION,
        Some(&mut device),
        None,
        Some(&mut ctx),
    )?;
    let device: ID3D11Device = device.unwrap();
    let ctx: ID3D11DeviceContext = ctx.unwrap();
    let dxgi: IDXGIDevice = device.cast()?;
    let d3d: IDirect3DDevice = CreateDirect3D11DeviceFromDXGIDevice(&dxgi)?.cast()?;

    let monitor = MonitorFromPoint(POINT { x: 0, y: 0 }, MONITOR_DEFAULTTOPRIMARY);
    let interop = factory::<GraphicsCaptureItem, IGraphicsCaptureItemInterop>()?;
    let item: GraphicsCaptureItem = interop.CreateForMonitor(monitor)?;
    let size = item.Size()?;
    if size.Width != width || size.Height != height {
        return Err(windows::core::Error::new(windows::core::HRESULT(0x80004005_u32 as i32), "Tamaño del monitor distinto"));
    }

    let shared = Arc::new(Shared {
        device,
        gpu: Mutex::new(Gpu { ctx, latest: None, staging: None }),
        frames: AtomicU64::new(0),
        arrived: Condvar::new(),
    });
    let pool = Direct3D11CaptureFramePool::CreateFreeThreaded(&d3d, DirectXPixelFormat::B8G8R8A8UIntNormalized, 2, size)?;
    let handler_shared = shared.clone();
    pool.FrameArrived(&TypedEventHandler::new(move |pool: &Option<Direct3D11CaptureFramePool>, _| {
        let Some(pool) = pool else { return Ok(()) };
        let frame = pool.TryGetNextFrame()?;
        let texture: ID3D11Texture2D = frame.Surface()?.cast::<IDirect3DDxgiInterfaceAccess>()?.GetInterface()?;
        if let Ok(mut gpu) = handler_shared.gpu.lock() {
            if gpu.latest.is_none() {
                let mut desc = D3D11_TEXTURE2D_DESC::default();
                texture.GetDesc(&mut desc);
                desc.Usage = D3D11_USAGE_DEFAULT;
                desc.BindFlags = 0;
                desc.CPUAccessFlags = 0;
                desc.MiscFlags = 0;
                let mut copy = None;
                handler_shared.device.CreateTexture2D(&desc, None, Some(&mut copy))?;
                gpu.latest = copy;
            }
            if let Some(latest) = &gpu.latest {
                gpu.ctx.CopyResource(latest, &texture);
            }
        }
        let _ = frame.Close();
        handler_shared.frames.fetch_add(1, Ordering::SeqCst);
        handler_shared.arrived.notify_all();
        Ok(())
    }))?;

    let session = pool.CreateCaptureSession(&item)?;
    let _ = session.SetIsCursorCaptureEnabled(false); // como GDI: la captura no lleva el puntero
    // Sin el borde amarillo de Windows 11 (las apps de escritorio sin paquete lo pueden quitar).
    if let Ok(op) = GraphicsCaptureAccess::RequestAccessAsync(GraphicsCaptureAccessKind::Borderless) {
        let _ = op.get();
    }
    let _ = session.SetIsBorderRequired(false);
    session.StartCapture()?;

    // El primer fotograma llega enseguida tras StartCapture.
    {
        let gpu = shared.gpu.lock().map_err(|_| windows::core::Error::from_win32())?;
        let (gpu, _) = shared
            .arrived
            .wait_timeout_while(gpu, FIRST_FRAME, |_| shared.frames.load(Ordering::SeqCst) == 0)
            .map_err(|_| windows::core::Error::from_win32())?;
        drop(gpu);
    }
    if shared.frames.load(Ordering::SeqCst) == 0 {
        return Err(windows::core::Error::new(windows::core::HRESULT(0x80004005_u32 as i32), "Sin fotogramas"));
    }
    Ok(Session { shared, pool, session, width, height, last_use: Instant::now() })
}

/// Lee la región (x, y, rw, rh) del último fotograma en BGRA, filas de arriba abajo.
unsafe fn read_region(shared: &Shared, x: i32, y: i32, rw: i32, rh: i32) -> windows::core::Result<Vec<u8>> {
    let mut gpu = shared.gpu.lock().map_err(|_| windows::core::Error::from_win32())?;
    let latest = gpu.latest.clone().ok_or_else(windows::core::Error::from_win32)?;
    let (w, h) = (rw as u32, rh as u32);
    if !gpu.staging.as_ref().is_some_and(|(_, sw, sh)| *sw == w && *sh == h) {
        let desc = D3D11_TEXTURE2D_DESC {
            Width: w,
            Height: h,
            MipLevels: 1,
            ArraySize: 1,
            Format: DXGI_FORMAT_B8G8R8A8_UNORM,
            SampleDesc: windows::Win32::Graphics::Dxgi::Common::DXGI_SAMPLE_DESC { Count: 1, Quality: 0 },
            Usage: D3D11_USAGE_STAGING,
            BindFlags: 0,
            CPUAccessFlags: D3D11_CPU_ACCESS_READ.0 as u32,
            MiscFlags: 0,
        };
        let mut staging = None;
        shared.device.CreateTexture2D(&desc, None, Some(&mut staging))?;
        gpu.staging = staging.map(|s| (s, w, h));
    }
    let staging = gpu.staging.as_ref().map(|(s, _, _)| s.clone()).ok_or_else(windows::core::Error::from_win32)?;
    let region = D3D11_BOX { left: x as u32, top: y as u32, front: 0, right: (x + rw) as u32, bottom: (y + rh) as u32, back: 1 };
    gpu.ctx.CopySubresourceRegion(&staging, 0, 0, 0, 0, &latest, 0, Some(&region));
    let mut mapped = D3D11_MAPPED_SUBRESOURCE::default();
    gpu.ctx.Map(&staging, 0, D3D11_MAP_READ, 0, Some(&mut mapped))?;
    let row = (w * 4) as usize;
    let mut out = vec![0u8; row * h as usize];
    let src = mapped.pData as *const u8;
    for r in 0..h as usize {
        std::ptr::copy_nonoverlapping(src.add(r * mapped.RowPitch as usize), out.as_mut_ptr().add(r * row), row);
    }
    gpu.ctx.Unmap(&staging, 0);
    Ok(out)
}

/// Escala BGRA (w x h) a (ow x oh) promediando el área de cada píxel de destino (como HALFTONE al reducir).
/// Al ampliar (zoom de una región pequeña) usa el píxel más cercano. El alfa se deja a 255.
fn scale(src: &[u8], w: usize, h: usize, ow: usize, oh: usize) -> Vec<u8> {
    let mut out = vec![0u8; ow * oh * 4];
    if ow >= w || oh >= h {
        for oy in 0..oh {
            let sy = (oy * h / oh).min(h - 1);
            for ox in 0..ow {
                let sx = (ox * w / ow).min(w - 1);
                let s = (sy * w + sx) * 4;
                let d = (oy * ow + ox) * 4;
                out[d..d + 3].copy_from_slice(&src[s..s + 3]);
                out[d + 3] = 255;
            }
        }
        return out;
    }
    // Columnas de origen de cada columna de destino (precalculadas).
    let xs: Vec<(usize, usize)> = (0..ow).map(|ox| (ox * w / ow, ((ox + 1) * w / ow).max(ox * w / ow + 1))).collect();
    let mut acc = vec![0u32; ow * 3];
    for oy in 0..oh {
        let (y0, y1) = (oy * h / oh, ((oy + 1) * h / oh).max(oy * h / oh + 1));
        acc.iter_mut().for_each(|a| *a = 0);
        for sy in y0..y1 {
            let line = &src[sy * w * 4..(sy + 1) * w * 4];
            for (ox, &(x0, x1)) in xs.iter().enumerate() {
                let (mut b, mut g, mut r) = (0u32, 0u32, 0u32);
                for px in line[x0 * 4..x1 * 4].chunks_exact(4) {
                    b += px[0] as u32;
                    g += px[1] as u32;
                    r += px[2] as u32;
                }
                acc[ox * 3] += b;
                acc[ox * 3 + 1] += g;
                acc[ox * 3 + 2] += r;
            }
        }
        let rows = (y1 - y0) as u32;
        for (ox, &(x0, x1)) in xs.iter().enumerate() {
            let n = rows * (x1 - x0) as u32;
            let d = (oy * ow + ox) * 4;
            out[d] = ((acc[ox * 3] + n / 2) / n) as u8;
            out[d + 1] = ((acc[ox * 3 + 1] + n / 2) / n) as u8;
            out[d + 2] = ((acc[ox * 3 + 2] + n / 2) / n) as u8;
            out[d + 3] = 255;
        }
    }
    out
}

/// Captura la región (x, y, rw, rh) del monitor principal (w x h físicos) escalada a (out_w x out_h), en BGRA.
/// None si WGC no está disponible: el llamador usa GDI.
pub fn capture_scaled(screen_w: i32, screen_h: i32, x: i32, y: i32, rw: i32, rh: i32, out_w: i32, out_h: i32) -> Option<Vec<u8>> {
    if rw <= 0 || rh <= 0 || x < 0 || y < 0 || x + rw > screen_w || y + rh > screen_h {
        return None;
    }
    let mut st = state().lock().ok()?;
    if st.broken {
        return None;
    }
    // Una sesión de otro tamaño (cambió la resolución) se rehace.
    if st.session.as_ref().is_some_and(|s| s.width != screen_w || s.height != screen_h) {
        st.session = None;
    }
    if st.session.is_none() {
        match unsafe { open(screen_w, screen_h) } {
            Ok(s) => st.session = Some(s),
            Err(e) => {
                eprintln!("[capture] WGC no disponible, uso GDI: {e}");
                st.broken = true;
                return None;
            }
        }
    }
    let session = st.session.as_mut()?;
    session.last_use = Instant::now();
    let shared = session.shared.clone();
    drop(st);
    let region = match unsafe { read_region(&shared, x, y, rw, rh) } {
        Ok(r) => r,
        Err(e) => {
            eprintln!("[capture] lectura WGC fallida, uso GDI: {e}");
            if let Ok(mut st) = state().lock() {
                st.session = None;
            }
            return None;
        }
    };
    if rw == out_w && rh == out_h {
        return Some(region);
    }
    Some(scale(&region, rw as usize, rh as usize, out_w as usize, out_h as usize))
}
