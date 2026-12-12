// Cámara del chat: vista previa sobre la conversación para que el usuario saque una foto (y la
// adjunte a su mensaje) o para que vea lo que mira Lemo cuando usa la herramienta camera.
import type { CameraResult } from "../shared/types";

export const CAMERA_ICON =
  '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 8.5A2.5 2.5 0 0 1 6.5 6h1.6l1.4-2h5l1.4 2h1.6A2.5 2.5 0 0 1 20 8.5v8a2.5 2.5 0 0 1-2.5 2.5h-11A2.5 2.5 0 0 1 4 16.5z"/><circle cx="12" cy="12.5" r="3.5"/></svg>';

const FLIP_ICON =
  '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12a8 8 0 0 1 13.7-5.6L20 8.6M20 4v4.6h-4.6M20 12a8 8 0 0 1-13.7 5.6L4 15.4M4 20v-4.6h4.6"/></svg>';

const CLOSE_ICON =
  '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6 6 18"/></svg>';

/** Lado mayor de la foto (Lemo y adjuntos): suficiente para leer un papel sin pesar demasiado. */
const MAX_SIDE = 1280;
const JPEG_QUALITY = 0.85;
/** Lo que espera Lemo con la cámara abierta antes de la foto (exposición y enfoque automáticos). */
const LEMO_WARMUP_MS = 1400;
/** Lo que sigue a la vista la foto que tomó Lemo antes de cerrar la cámara. */
const LEMO_HOLD_MS = 1200;

export interface CameraPhoto {
  blob: Blob;
  /** JPEG en base64, sin prefijo data:. */
  base64: string;
  width: number;
  height: number;
}

function make<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function iconBtn(icon: string, label: string, className: string): HTMLButtonElement {
  const b = make("button", `${className} interactive`);
  b.type = "button";
  b.title = label;
  b.setAttribute("aria-label", label);
  b.innerHTML = icon;
  return b;
}

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Última cámara usada (deviceId), para abrir la misma la próxima vez. */
const CAMERA_PREF_KEY = "lemo.camera";
/** Cámaras virtuales: van al final (sin su programa abierto no dan imagen o no responden). */
const VIRTUAL_CAMERA = /virtual|obs|droidcam|manycam|xsplit|snap camera|nvidia broadcast|iriun|epoccam/i;
/** Lo que se espera a que una cámara abra antes de probar la siguiente. */
const OPEN_TIMEOUT_MS = 8000;

/** Abre una cámara (o la de por defecto si no hay deviceId), con tiempo límite. */
async function openCamera(deviceId: string | undefined): Promise<MediaStream> {
  const request = navigator.mediaDevices.getUserMedia({
    audio: false,
    video: {
      ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
      width: { ideal: 1920 },
      height: { ideal: 1080 },
    },
  });
  let timer = 0;
  const timeout = new Promise<never>((_, reject) => {
    timer = window.setTimeout(() => {
      // Si al final abre, se suelta: ya se pasó a otra cámara.
      void request.then((s) => s.getTracks().forEach((t) => t.stop())).catch(() => undefined);
      reject(new DOMException("La cámara no responde.", "AbortError"));
    }, OPEN_TIMEOUT_MS);
  });
  try {
    return await Promise.race([request, timeout]);
  } finally {
    window.clearTimeout(timer);
  }
}

/** Mensaje en español para los errores de getUserMedia. */
function cameraError(err: unknown): string {
  const name = err instanceof DOMException ? err.name : "";
  if (name === "NotAllowedError" || name === "SecurityError") {
    return "Windows no deja usar la cámara. Revisa Configuración › Privacidad y seguridad › Cámara.";
  }
  if (name === "NotFoundError" || name === "OverconstrainedError") return "No encuentro ninguna cámara conectada.";
  if (name === "NotReadableError") return "La cámara está ocupada por otra aplicación.";
  if (name === "AbortError") return "La cámara no responde. Prueba a desconectarla y conectarla de nuevo.";
  return err instanceof Error && err.message ? err.message : "No pude abrir la cámara.";
}

export class CameraView {
  readonly el: HTMLElement;
  private readonly video: HTMLVideoElement;
  private readonly still: HTMLImageElement;
  private readonly caption: HTMLElement;
  private readonly errorEl: HTMLElement;
  private readonly shutterBtn: HTMLButtonElement;
  private readonly flipBtn: HTMLButtonElement;
  private readonly closeBtn: HTMLButtonElement;
  private stream: MediaStream | null = null;
  private deviceIds: string[] = [];
  private deviceIndex = 0;
  /** "user": el usuario saca una foto; "lemo": Lemo está mirando. */
  private mode: "user" | "lemo" | null = null;
  /** Foto del usuario: resuelve con la foto o null si cierra. */
  private userDone: ((photo: CameraPhoto | null) => void) | null = null;
  /** Fotos de Lemo en cola (una a la vez). */
  private lemoQueue: Promise<unknown> = Promise.resolve();

  constructor(private readonly onVisibility: () => void) {
    this.el = make("div", "camera-view interactive");
    this.el.hidden = true;
    const stage = make("div", "camera-stage");
    this.video = make("video", "camera-video");
    this.video.muted = true;
    this.video.playsInline = true;
    this.still = make("img", "camera-still");
    this.still.alt = "";
    this.still.hidden = true;
    const flash = make("div", "camera-flash");
    this.caption = make("div", "camera-caption");
    this.errorEl = make("p", "camera-error");
    this.errorEl.hidden = true;
    this.closeBtn = iconBtn(CLOSE_ICON, "Cerrar la cámara", "camera-close");
    stage.append(this.video, this.still, flash, this.caption, this.errorEl, this.closeBtn);

    const bar = make("div", "camera-bar");
    this.flipBtn = iconBtn(FLIP_ICON, "Cambiar de cámara", "camera-flip");
    this.flipBtn.hidden = true;
    this.shutterBtn = make("button", "camera-shutter interactive");
    this.shutterBtn.type = "button";
    this.shutterBtn.title = "Sacar la foto";
    this.shutterBtn.setAttribute("aria-label", "Sacar la foto");
    bar.append(this.flipBtn, this.shutterBtn, make("span", "camera-bar-spacer"));
    this.el.append(stage, bar);

    this.closeBtn.addEventListener("click", () => this.finishUser(null));
    this.shutterBtn.addEventListener("click", () => void this.shootForUser());
    this.flipBtn.addEventListener("click", () => void this.flip());
    this.el.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && this.mode === "user") {
        e.stopPropagation();
        this.finishUser(null);
      } else if ((e.key === "Enter" || e.key === " ") && this.mode === "user" && e.target === this.el) {
        e.preventDefault();
        void this.shootForUser();
      }
    });
    this.el.tabIndex = -1;
  }

  get isOpen(): boolean {
    return !this.el.hidden;
  }

  /** El usuario saca una foto: resuelve con ella, o null si cierra la cámara o falla. */
  takePhoto(): Promise<CameraPhoto | null> {
    if (this.mode === "user") return Promise.resolve(null);
    return new Promise((resolve) => {
      this.userDone = resolve;
      this.mode = "user";
      this.show("Encuadra y pulsa el botón");
      this.shutterBtn.hidden = false;
      void this.start().then((ok) => {
        if (ok) this.el.focus();
      });
    });
  }

  /** Lemo mira: abre la cámara (o usa la que tiene abierta el usuario), toma la foto y la enseña un momento. */
  lemoLook(reason: string): Promise<CameraResult & { dataUrl?: string }> {
    const run = this.lemoQueue.then(() => this.lemoLookNow(reason));
    this.lemoQueue = run.catch(() => undefined);
    return run;
  }

  private async lemoLookNow(reason: string): Promise<CameraResult & { dataUrl?: string }> {
    const sharing = this.mode === "user" && this.stream !== null;
    const caption = reason ? `Lemo está mirando ${reason}…` : "Lemo está mirando…";
    if (!sharing) {
      this.mode = "lemo";
      this.show(caption);
      this.shutterBtn.hidden = true;
      if (!(await this.start())) {
        const error = this.errorEl.textContent || "No pude abrir la cámara.";
        await wait(2500);
        this.close();
        return { ok: false, error };
      }
      await wait(LEMO_WARMUP_MS);
    } else {
      this.caption.textContent = caption;
    }
    try {
      const photo = await this.capture();
      const dataUrl = `data:image/jpeg;base64,${photo.base64}`;
      if (!sharing) {
        this.freeze(dataUrl);
        this.caption.textContent = "Lemo ya lo vio";
        await wait(LEMO_HOLD_MS);
        this.close();
      } else {
        this.caption.textContent = "Encuadra y pulsa el botón";
      }
      return { ok: true, data: photo.base64, width: photo.width, height: photo.height, dataUrl };
    } catch (err) {
      if (!sharing) this.close();
      return { ok: false, error: cameraError(err) };
    }
  }

  private show(caption: string): void {
    this.caption.textContent = caption;
    this.errorEl.hidden = true;
    this.still.hidden = true;
    this.video.hidden = false;
    this.el.classList.toggle("is-lemo", this.mode === "lemo");
    this.closeBtn.hidden = this.mode !== "user";
    this.el.hidden = false;
    this.onVisibility();
  }

  /**
   * Abre la cámara elegida y, si no responde, prueba las demás. false (y el aviso en pantalla) si
   * ninguna sirve. Siempre con deviceId exacto: pedir «la de por defecto» hace que Chromium consulte
   * todas, y una cámara virtual sin fuente (OBS, DroidCam sin móvil) lo deja colgado.
   */
  private async start(): Promise<boolean> {
    if (this.stream) return true;
    let lastErr: unknown = new DOMException("", "NotFoundError");
    try {
      if (this.deviceIds.length === 0) await this.loadDevices();
      const tries = Math.max(1, this.deviceIds.length);
      for (let i = 0; i < tries; i++) {
        const idx = (this.deviceIndex + i) % tries;
        const deviceId = this.deviceIds[idx];
        try {
          const stream = await openCamera(deviceId);
          // Si lo cerraron mientras se abría, se suelta enseguida.
          if (this.el.hidden) {
            stream.getTracks().forEach((t) => t.stop());
            return false;
          }
          this.stream = stream;
          this.deviceIndex = idx;
          if (deviceId) localStorage.setItem(CAMERA_PREF_KEY, deviceId);
          this.video.srcObject = stream;
          await this.video.play().catch(() => undefined);
          this.flipBtn.hidden = this.mode !== "user" || this.deviceIds.length < 2;
          return true;
        } catch (err) {
          lastErr = err;
          if (this.el.hidden) return false;
        }
      }
    } catch (err) {
      lastErr = err;
    }
    this.stopStream();
    this.errorEl.textContent = cameraError(lastErr);
    this.errorEl.hidden = false;
    this.shutterBtn.hidden = true;
    return false;
  }

  /** Cámaras de vídeo: primero la última usada, luego las reales y al final las virtuales. */
  private async loadDevices(): Promise<void> {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const cams = devices.filter((d) => d.kind === "videoinput" && d.deviceId);
    const real = cams.filter((d) => !VIRTUAL_CAMERA.test(d.label));
    const virtual = cams.filter((d) => VIRTUAL_CAMERA.test(d.label));
    this.deviceIds = [...real, ...virtual].map((d) => d.deviceId);
    const preferred = localStorage.getItem(CAMERA_PREF_KEY);
    const idx = preferred ? this.deviceIds.indexOf(preferred) : -1;
    this.deviceIndex = idx >= 0 ? idx : 0;
  }

  private async flip(): Promise<void> {
    if (this.deviceIds.length < 2) return;
    this.deviceIndex = (this.deviceIndex + 1) % this.deviceIds.length;
    this.stopStream();
    this.errorEl.hidden = true;
    this.shutterBtn.hidden = false;
    await this.start();
  }

  /** Foto del fotograma actual, reducida a MAX_SIDE. */
  private async capture(): Promise<CameraPhoto> {
    const v = this.video;
    if (v.readyState < 2) {
      await new Promise<void>((resolve, reject) => {
        const t = setTimeout(() => reject(new Error("La cámara no da imagen.")), 5000);
        v.addEventListener("loadeddata", () => (clearTimeout(t), resolve()), { once: true });
      });
    }
    const w0 = v.videoWidth;
    const h0 = v.videoHeight;
    if (!w0 || !h0) throw new Error("La cámara no da imagen.");
    const scale = Math.min(1, MAX_SIDE / Math.max(w0, h0));
    const width = Math.round(w0 * scale);
    const height = Math.round(h0 * scale);
    const canvas = make("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("No pude preparar la foto.");
    ctx.drawImage(v, 0, 0, width, height);
    const blob = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("No pude guardar la foto."))), "image/jpeg", JPEG_QUALITY),
    );
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    this.el.classList.remove("is-flash");
    void this.el.offsetWidth;
    this.el.classList.add("is-flash");
    return { blob, base64: btoa(bin), width, height };
  }

  private async shootForUser(): Promise<void> {
    if (this.mode !== "user" || !this.stream || this.shutterBtn.disabled) return;
    this.shutterBtn.disabled = true;
    try {
      const photo = await this.capture();
      this.finishUser(photo);
    } catch (err) {
      this.errorEl.textContent = cameraError(err);
      this.errorEl.hidden = false;
    } finally {
      this.shutterBtn.disabled = false;
    }
  }

  private finishUser(photo: CameraPhoto | null): void {
    const done = this.userDone;
    this.userDone = null;
    if (this.mode === "user") this.close();
    done?.(photo);
  }

  private freeze(dataUrl: string): void {
    this.still.src = dataUrl;
    this.still.hidden = false;
    this.video.hidden = true;
  }

  private stopStream(): void {
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.video.srcObject = null;
  }

  close(): void {
    const pending = this.userDone;
    this.userDone = null;
    this.stopStream();
    this.mode = null;
    this.el.hidden = true;
    this.el.classList.remove("is-flash", "is-lemo");
    this.onVisibility();
    pending?.(null);
  }
}
