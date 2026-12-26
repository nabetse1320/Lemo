import type { Effort, ProviderAuthState, ProviderConfig, ProviderInfo } from "../shared/types";

/** Ayudas de UI compartidas por el chat y los ajustes. */

/** ¿Lemo puede hablar ya con el proveedor con lo que hay guardado? */
export function isProviderReady(info: ProviderInfo, auth: ProviderAuthState, cfg: ProviderConfig): boolean {
  if (info.id === "chatgpt") return auth.connected;
  if (info.auth.includes("none")) return cfg.baseUrl.trim() !== "" || info.baseUrl !== "";
  if (info.auth.includes("apikey")) return auth.hasKey;
  return false;
}

export const EFFORTS: ReadonlyArray<{ value: Effort; label: string }> = [
  { value: "low", label: "Bajo" },
  { value: "medium", label: "Medio" },
  { value: "high", label: "Alto" },
  { value: "xhigh", label: "Muy alto" },
  { value: "max", label: "Máximo" },
];

/** Nombre corto para la cabecera: "Claude (Anthropic)" -> "Claude". */
export function shortProviderLabel(info: ProviderInfo): string {
  const idx = info.label.indexOf(" (");
  return idx > 0 ? info.label.slice(0, idx) : info.label;
}
