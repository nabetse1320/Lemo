// Emparejamiento: código de un solo uso en disco y registro de dispositivos (solo hashes de tokens).
import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { normalizePairCode } from "../shared/host-protocol";
import type { HostPaths } from "./setup";
import { HostError, SerialQueue, isNotFound, isRecord, removeIfExists, writeFileAtomic } from "./util";

export const PAIR_CODE_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
export const PAIR_CODE_TTL_MS = 10 * 60 * 1000;
const PAIR_CODE_LENGTH = 8;
const DEVICE_ID_ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";
const DEVICE_ID_LENGTH = 12;

export interface DeviceRecord {
  id: string;
  name: string;
  /** sha256 en hexadecimal del token (el token nunca se guarda). */
  tokenHash: string;
  createdAt: number;
  lastSeenAt: number;
}

export function sha256(input: string): Buffer {
  return createHash("sha256").update(input, "utf8").digest();
}

export function sha256Hex(input: string): string {
  return sha256(input).toString("hex");
}

/** Código de 8 caracteres sin ambigüedades (sin 0, O, 1, I, L). */
export function generatePairCode(): string {
  let out = "";
  for (let i = 0; i < PAIR_CODE_LENGTH; i++) {
    out += PAIR_CODE_ALPHABET[randomInt(PAIR_CODE_ALPHABET.length)];
  }
  return out;
}

/** "K7Q29XMA" → "K7Q2-9XMA". */
export function formatPairCode(code: string): string {
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

/** Guarda el hash del código y su caducidad. Devuelve la marca de caducidad (ms). */
export async function savePairCode(paths: HostPaths, code: string, now = Date.now()): Promise<number> {
  const expiresAt = now + PAIR_CODE_TTL_MS;
  await writeFileAtomic(paths.pairCode, JSON.stringify({ codeHash: sha256Hex(code), expiresAt }) + "\n");
  return expiresAt;
}

/** ¿El código tecleado es el vigente y no ha caducado? Comparación en tiempo constante. */
export function checkPairCode(paths: HostPaths, input: string, now = Date.now()): boolean {
  let stored: unknown;
  try {
    stored = JSON.parse(readFileSync(paths.pairCode, "utf8"));
  } catch {
    return false;
  }
  if (
    !isRecord(stored) ||
    typeof stored.codeHash !== "string" ||
    typeof stored.expiresAt !== "number" ||
    !Number.isFinite(stored.expiresAt) ||
    now > stored.expiresAt
  ) {
    return false;
  }
  const want = Buffer.from(stored.codeHash, "hex");
  const have = sha256(normalizePairCode(input));
  return want.length === have.length && timingSafeEqual(want, have);
}

/** El código solo sirve una vez: se borra al usarlo. */
export async function consumePairCode(paths: HostPaths): Promise<void> {
  await removeIfExists(paths.pairCode);
}

function isDevice(v: unknown): v is DeviceRecord {
  return (
    isRecord(v) &&
    typeof v.id === "string" &&
    typeof v.name === "string" &&
    typeof v.tokenHash === "string" &&
    /^[0-9a-f]{64}$/.test(v.tokenHash) &&
    typeof v.createdAt === "number" &&
    typeof v.lastSeenAt === "number"
  );
}

/** Lee devices.json directamente del disco (así CLI y servidor ven siempre lo mismo). */
export function readDevices(paths: HostPaths): DeviceRecord[] {
  let text: string;
  try {
    text = readFileSync(paths.devices, "utf8");
  } catch (err) {
    if (isNotFound(err)) return [];
    throw err;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = undefined;
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.devices)) {
    throw new HostError(500, "almacen", "El registro de dispositivos (devices.json) está dañado.");
  }
  return parsed.devices.filter(isDevice);
}

function newDeviceId(): string {
  let out = "";
  for (let i = 0; i < DEVICE_ID_LENGTH; i++) {
    out += DEVICE_ID_ALPHABET[randomInt(DEVICE_ID_ALPHABET.length)];
  }
  return out;
}

/** Crea un dispositivo nuevo y su token (el token solo se devuelve una vez, en claro). */
export function createDevice(name: string, now = Date.now()): { device: DeviceRecord; token: string } {
  const token = randomBytes(32).toString("base64url");
  const device: DeviceRecord = {
    id: newDeviceId(),
    name,
    tokenHash: sha256Hex(token),
    createdAt: now,
    lastSeenAt: now,
  };
  return { device, token };
}

export class DeviceStore {
  private readonly queue = new SerialQueue();

  constructor(private readonly paths: HostPaths) {}

  list(): DeviceRecord[] {
    return readDevices(this.paths);
  }

  /** Busca el dispositivo dueño de un token (comparación en tiempo constante). */
  find(token: string): DeviceRecord | undefined {
    const want = sha256(token);
    let hit: DeviceRecord | undefined;
    for (const d of readDevices(this.paths)) {
      const have = Buffer.from(d.tokenHash, "hex");
      if (have.length === want.length && timingSafeEqual(have, want)) hit = d;
    }
    return hit;
  }

  add(device: DeviceRecord): Promise<void> {
    return this.queue.run(async () => {
      const list = readDevices(this.paths);
      list.push(device);
      await this.write(list);
    });
  }

  remove(id: string): Promise<boolean> {
    return this.queue.run(async () => {
      const list = readDevices(this.paths);
      const next = list.filter((d) => d.id !== id);
      if (next.length === list.length) return false;
      await this.write(next);
      return true;
    });
  }

  touch(id: string, now = Date.now()): Promise<void> {
    return this.queue.run(async () => {
      const list = readDevices(this.paths);
      const d = list.find((x) => x.id === id);
      if (!d) return;
      d.lastSeenAt = now;
      await this.write(list);
    });
  }

  private async write(list: DeviceRecord[]): Promise<void> {
    await writeFileAtomic(this.paths.devices, JSON.stringify({ devices: list }, null, 2) + "\n");
  }
}
