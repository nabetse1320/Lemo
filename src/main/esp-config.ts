import type { FaceMode } from "../shared/types";
import { localIP } from "./esp-face";

export type FaceConfig = { mode: FaceMode; ip: string; key: string };
type Link = { close(): void; status(): string; stop(): void };

export function loadFaceConfig(raw: unknown): FaceConfig {
  const data = raw as Partial<FaceConfig>;
  return {
    mode: data?.mode === "ble" ? "ble" : "wifi",
    ip: typeof data?.ip === "string" && localIP(data.ip) ? data.ip : "",
    key: typeof data?.key === "string" && /^[A-F0-9]{32}$/.test(data.key) ? data.key : "",
  };
}

export class FaceConnection {
  private link?: Link;

  constructor(private config: FaceConfig, private persist: (config: FaceConfig) => void,
              private open: (config: FaceConfig) => Link) {
    this.start();
  }

  private start() {
    const { key, ip, mode } = this.config;
    if (key && (mode === "ble" || ip)) this.link = this.open(this.config);
  }

  stop() { this.link?.stop(); }
  close() { this.link?.close(); this.link = undefined; }

  handle(input: unknown) {
    if (input !== undefined) {
      if (!input || typeof input !== "object" || !("action" in input)) throw new Error("Acción no válida.");
      const next = { ...this.config };
      if (input.action === "forget") {
        next.ip = next.key = "";
      } else {
        if (!("mode" in input) || (input.mode !== "wifi" && input.mode !== "ble")) throw new Error("Método no válido.");
        next.mode = input.mode;
        if (input.action === "connect") {
          if ("key" in input && typeof input.key === "string" && input.key.trim())
            next.key = input.key.replace(/\s/g, "").toUpperCase();
          if (!/^[A-F0-9]{32}$/.test(next.key)) throw new Error("Introduce la clave local de 32 caracteres.");
          if (next.mode === "wifi") {
            const ip = "ip" in input && typeof input.ip === "string" ? input.ip.trim() : "";
            if (!localIP(ip)) throw new Error("Usa la dirección IPv4 privada del ESP32.");
            next.ip = ip;
          }
        } else if (input.action !== "select") throw new Error("Acción no válida.");
      }
      this.persist(next);
      this.close();
      this.config = next;
      this.start();
    }
    const { mode, ip, key } = this.config;
    return { mode, ip, paired: !!key, status: this.link?.status() ?? (key ? "Introduce la IP del ESP32." : "Sin vincular") };
  }
}
