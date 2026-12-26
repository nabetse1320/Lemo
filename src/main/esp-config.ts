import { randomBytes } from "node:crypto";
import type { FaceDeviceStatus, FaceMode } from "../shared/types";
import type { BoardLink } from "./board/board";
import { localIP } from "./esp-face";

export type FaceConfig = { mode: FaceMode; ip: string; key: string };
type Link = BoardLink & {
  close(): void; status(): string; stop(): void;
  /** Solo por USB: radios de la placa y su preparación. */
  net?(key: string): { state: string; ip: string } | undefined;
  prepare?(key: string, ssid: string, password: string): Promise<string>;
};

export function loadFaceConfig(raw: unknown): FaceConfig {
  const data = raw as Partial<FaceConfig>;
  return {
    mode: data?.mode === "ble" || data?.mode === "usb" ? data.mode : "wifi",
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
    // Por USB no hay clave: la placa está enchufada a este PC.
    if (mode === "usb" || (key && (mode === "ble" || ip))) this.link = this.open(this.config);
  }

  stop() { this.link?.stop(); }
  close() { this.link?.close(); this.link = undefined; }
  /** Canal de órdenes de la placa vinculada (board/board.ts), esté o no a mano ahora. */
  board(): BoardLink | undefined { return this.link; }

  private save(config: FaceConfig) {
    this.persist(config);
    this.config = config;
  }

  /** Prepara la placa enchufada para usarla sin cable. Reutiliza la clave guardada: así sirve para las dos placas. */
  private async prepare(input: object): Promise<FaceDeviceStatus> {
    const link = this.link;
    if (this.config.mode !== "usb" || !link?.prepare) throw new Error("Elige USB y conecta la placa.");
    const ssid = "ssid" in input && typeof input.ssid === "string" ? input.ssid : "";
    const password = "password" in input && typeof input.password === "string" ? input.password : "";
    if (Buffer.byteLength(ssid) > 32) throw new Error("El nombre de la red es demasiado largo.");
    if (ssid && password && (Buffer.byteLength(password) < 8 || Buffer.byteLength(password) > 63)) {
      throw new Error("La contraseña del Wi-Fi tiene entre 8 y 63 caracteres.");
    }
    if (!ssid && password) throw new Error("Escribe también el nombre de la red.");
    // Antes de mandarla: si el PC no puede guardarla, la placa quedaría con una clave que nadie sabe.
    if (!this.config.key) this.save({ ...this.config, key: randomBytes(16).toString("hex").toUpperCase() });
    const ip = await link.prepare(this.config.key, ssid, password);
    if (ip && ip !== this.config.ip) this.save({ ...this.config, ip });
    return this.status();
  }

  handle(input: unknown): FaceDeviceStatus | Promise<FaceDeviceStatus> {
    if (input && typeof input === "object" && "action" in input && input.action === "prepare") return this.prepare(input);
    // El router pudo darle otra IP: enchufarla por USB basta para ponerla al día.
    const net = this.link?.net?.(this.config.key);
    if (net?.ip && net.ip !== this.config.ip) this.save({ ...this.config, ip: net.ip });
    if (input !== undefined) {
      if (!input || typeof input !== "object" || !("action" in input)) throw new Error("Acción no válida.");
      const next = { ...this.config };
      if (input.action === "forget") {
        next.ip = next.key = "";
      } else {
        if (!("mode" in input) || (input.mode !== "wifi" && input.mode !== "ble" && input.mode !== "usb")) throw new Error("Método no válido.");
        next.mode = input.mode;
        if (input.action === "connect" && next.mode !== "usb") {
          if ("key" in input && typeof input.key === "string" && input.key.trim())
            next.key = input.key.replace(/\s/g, "").toUpperCase();
          if (!/^[A-F0-9]{32}$/.test(next.key)) throw new Error("Introduce la clave local de 32 caracteres.");
          if (next.mode === "wifi") {
            const ip = "ip" in input && typeof input.ip === "string" ? input.ip.trim() : "";
            if (!localIP(ip)) throw new Error("Usa la dirección IPv4 privada del ESP32.");
            next.ip = ip;
          }
        } else if (input.action !== "select" && input.action !== "connect") throw new Error("Acción no válida.");
      }
      this.persist(next);
      this.close();
      this.config = next;
      this.start();
    }
    return this.status();
  }

  private status(): FaceDeviceStatus {
    const { mode, ip, key } = this.config;
    const net = this.link?.net?.(key);
    const wireless = net && (net.ip ? `Preparada para Bluetooth y Wi-Fi (${net.ip}).`
      : net.state === "apagado" ? "Preparada para Bluetooth." : "Preparada para Bluetooth. Ahora no está en el Wi-Fi.");
    return {
      mode, ip, paired: mode === "usb" || !!key, ...(wireless ? { wireless } : {}),
      status: this.link?.status() ?? (key ? "Introduce la IP del ESP32." : "Sin vincular"),
    };
  }
}
