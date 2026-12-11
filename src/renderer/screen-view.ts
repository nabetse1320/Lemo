// Página de la ventana «Pantalla de <host>» (ver main/screen-viewer.ts y preload/viewer.ts).
import type { ViewerUpdate } from "../shared/types";
import type { ViewerAPI } from "../preload/viewer";

declare global {
  interface Window {
    lemoViewer: ViewerAPI;
  }
}

function byId<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Falta #${id}`);
  return el as T;
}

const title = byId<HTMLSpanElement>("title");
const status = byId<HTMLSpanElement>("status");
const shot = byId<HTMLImageElement>("shot");
const empty = byId<HTMLDivElement>("empty");
const pin = byId<HTMLButtonElement>("pin");
const control = byId<HTMLButtonElement>("control");
const toast = byId<HTMLDivElement>("toast");
let toastTimer = 0;

function render(u: ViewerUpdate): void {
  const name = u.hostName || "el portátil";
  title.textContent = `Pantalla de ${name}`;
  status.textContent = u.busy ? u.status : "";
  document.body.classList.toggle("busy", u.busy);
  if (u.dataUrl) {
    if (shot.src !== u.dataUrl) shot.src = u.dataUrl;
    shot.alt = `Lo que ve Lemo en la pantalla de ${name}`;
    shot.hidden = false;
    empty.hidden = true;
  } else {
    shot.hidden = true;
    shot.removeAttribute("src");
    empty.hidden = false;
  }
  const pinned = u.pinned === true;
  pin.setAttribute("aria-pressed", String(pinned));
  pin.title = pinned ? "Siempre encima (activado)" : "Siempre encima";
}

function showError(text: string): void {
  toast.textContent = text;
  toast.hidden = false;
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (toast.hidden = true), 6000);
}

pin.addEventListener("click", () => {
  window.lemoViewer.setPinned(pin.getAttribute("aria-pressed") !== "true");
});

control.addEventListener("click", () => {
  control.disabled = true;
  window.lemoViewer
    .takeControl()
    .catch((err: unknown) => {
      // Los errores de invoke llegan como «Error invoking remote method '…': Error: <mensaje>».
      const raw = err instanceof Error ? err.message : String(err);
      showError(raw.replace(/^Error invoking remote method '[^']+': (Error: )?/, ""));
    })
    .finally(() => (control.disabled = false));
});

window.lemoViewer.onUpdate(render);
