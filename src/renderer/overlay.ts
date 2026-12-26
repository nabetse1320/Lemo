import type { OverlayRegion } from "../shared/types";
import { getLayout } from "./layout";

function visibleRegion(element: HTMLElement): OverlayRegion[] {
  if (getComputedStyle(element).visibility !== "visible") return [];
  const { left, top, right, bottom } = element.getBoundingClientRect();
  const x = Math.max(0, Math.floor(left));
  const y = Math.max(0, Math.floor(top));
  const width = Math.min(window.innerWidth, Math.ceil(right)) - x;
  const height = Math.min(window.innerHeight, Math.ceil(bottom)) - y;
  return width > 0 && height > 0 ? [{ x, y, width, height }] : [];
}

/** Sigue el tamaño y las animaciones de los elementos de primer nivel. */
export function trackOverlayRegions(
  stage: HTMLElement,
  character: HTMLElement,
  panel: HTMLElement,
  tail: HTMLElement,
): () => void {
  let frame = 0;
  let lastRegions = "";

  function update(): void {
    frame = 0;
    // La imagen ampliada tapa la ventana entera: con la forma del chat saldría recortada.
    const modal = document.querySelector<HTMLElement>("dialog:modal");
    const regions = getLayout() && !stage.classList.contains("relayouting")
      ? (modal ? [modal] : [character, panel, tail]).flatMap(visibleRegion)
      : [];
    const key = JSON.stringify(regions);
    if (key !== lastRegions) {
      lastRegions = key;
      window.lemo.setOverlayRegions(regions);
    }
    // ResizeObserver no detecta las transformaciones de una animación.
    if ([character, panel].some((el) => el.getAnimations().some((animation) => animation.playState === "running"))) {
      scheduleUpdate();
    }
  }

  function scheduleUpdate(): void {
    if (frame === 0) frame = requestAnimationFrame(update);
  }

  const changes = new MutationObserver(scheduleUpdate);
  changes.observe(stage, { attributeFilter: ["class"] });
  changes.observe(character, { attributeFilter: ["class"] });
  changes.observe(panel, { attributeFilter: ["class", "style"] });
  new ResizeObserver(scheduleUpdate).observe(panel);
  character.addEventListener("pointerenter", scheduleUpdate);
  window.addEventListener("resize", scheduleUpdate);
  // Al abrir y cerrar un diálogo (toggle no burbujea).
  document.addEventListener("toggle", scheduleUpdate, { capture: true });
  scheduleUpdate();
  return scheduleUpdate;
}
