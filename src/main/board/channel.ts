// Órdenes a la placa por cualquiera de sus conexiones (USB, Wi-Fi o Bluetooth). El otro lado es Canal.h
// (firmware/esp-tactil): tramas cortas, firmadas como el resto del enlace salvo por USB, que va por el cable.
// Una orden JSON y su respuesta, a trozos. Repetir una trama no la ejecuta dos veces.
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";

export interface FrameLink {
  /** Bytes de datos por trama. */
  chunk: number;
  /** Manda una trama y espera la siguiente respuesta del canal. undefined si no llega a tiempo. */
  exchange(frame: Buffer): Promise<Buffer | undefined>;
}

export type BoardReply = { ok: true; [key: string]: unknown } | { ok: false; error: string };

export class BoardError extends Error {}

const HEAD = 24;
const MAX_BYTES = 40_000;
const TRIES = 5;
const DEADLINE_MS = 20_000;
export const NO_ANSWER =
  "La placa no contesta a las órdenes. Comprueba que esté encendida y conectada; si es la que tiene pantalla o su firmware es anterior, no admite pines ni programas.";

export class BoardChannel {
  private session?: Buffer;
  private order = 0;
  private queue: Promise<unknown> = Promise.resolve();

  /** Sin clave (USB), las tramas no llevan firma. */
  constructor(private readonly link: FrameLink, private readonly key?: string) {}

  get open(): boolean { return this.session !== undefined; }

  /** Una orden cada vez. Lanza BoardError si la placa no contesta; un rechazo suyo es {ok:false}. */
  send(command: Record<string, unknown>, signal?: AbortSignal): Promise<BoardReply> {
    const run = this.queue.then(() => this.run(command, signal));
    this.queue = run.catch(() => undefined);
    return run;
  }

  private mac(data: Buffer): Buffer {
    return this.key ? createHmac("sha256", this.key).update(data).digest() : Buffer.alloc(0);
  }

  /** Repite la trama hasta que llega una respuesta válida para ella. */
  private async ask(frame: Buffer, valid: (reply: Buffer) => boolean, signal?: AbortSignal): Promise<Buffer> {
    const signed = Buffer.concat([frame, this.mac(frame)]);
    for (let i = 0; i < TRIES; i++) {
      if (signal?.aborted) throw new BoardError("Cancelado.");
      const raw = await this.link.exchange(signed);
      const size = raw ? raw.length - (this.key ? 32 : 0) : 0;
      if (!raw || size < 1) continue;
      const body = raw.subarray(0, size);
      if (this.key && !timingSafeEqual(this.mac(body), raw.subarray(size))) continue;
      if (valid(body)) return body;
    }
    throw new BoardError(NO_ANSWER);
  }

  private async connect(signal?: AbortSignal): Promise<void> {
    const nonce = randomBytes(16);
    const reply = await this.ask(Buffer.concat([Buffer.from("A"), nonce]),
      r => r.length === 33 && r[0] === 66 && r.subarray(1, 17).equals(nonce), signal);
    this.session = Buffer.from(reply.subarray(17, 33));
    this.order = 0;
  }

  private step(kind: "E" | "L", total: number, from: number, data: Buffer, signal?: AbortSignal): Promise<Buffer> {
    const head = Buffer.alloc(HEAD);
    head.write("O", 0);
    this.session!.copy(head, 1);
    head.writeUInt16BE(this.order, 17);
    head.write(kind, 19);
    head.writeUInt16BE(total, 20);
    head.writeUInt16BE(from, 22);
    return this.ask(Buffer.concat([head, data]),
      r => r.length >= HEAD && r[0] === 80 && r.subarray(1, 19).equals(head.subarray(1, 19)), signal);
  }

  private async run(command: Record<string, unknown>, signal?: AbortSignal): Promise<BoardReply> {
    const text = Buffer.from(JSON.stringify(command), "utf8");
    if (text.length > MAX_BYTES) throw new BoardError("La orden es demasiado larga para la placa.");
    // Por Bluetooth cada trozo tarda hasta medio segundo: una orden larga tiene más plazo.
    const limit = Date.now() + DEADLINE_MS + Math.ceil(text.length / this.link.chunk) * 1000;
    try {
      // La sesión se pierde si la placa se reinició: mientras no tenga la orden entera, se vuelve a empezar.
      for (let again = 0; ; again++) {
        if (!this.session || this.order >= 32_000) await this.connect(signal);
        this.order++;
        if (await this.write(text, limit, signal)) break;
        this.session = undefined;
        if (again) throw new BoardError(NO_ANSWER);
      }
      return parse(await this.read(limit, signal));
    } catch (err) {
      this.session = undefined;
      throw err;
    }
  }

  /** false si la placa ya no conoce la sesión. */
  private async write(text: Buffer, limit: number, signal?: AbortSignal): Promise<boolean> {
    for (let from = 0; ;) {
      if (Date.now() > limit) throw new BoardError(NO_ANSWER);
      const reply = await this.step("E", text.length, from, text.subarray(from, from + this.link.chunk), signal);
      const state = String.fromCharCode(reply[19]);
      if (state === "T" || state === "L") return true;
      if (state === "N") return false;
      if (state === "G") throw new BoardError("La orden es demasiado larga para la placa.");
      if (state === "O") await wait(100);
      else from = reply.readUInt16BE(20);
    }
  }

  private async read(limit: number, signal?: AbortSignal): Promise<Buffer> {
    const parts: Buffer[] = [];
    let from = 0;
    for (;;) {
      if (Date.now() > limit) throw new BoardError("La placa tarda demasiado en hacer la orden.");
      const reply = await this.step("L", 0, from, Buffer.alloc(0), signal);
      const state = String.fromCharCode(reply[19]);
      if (state === "N") throw new BoardError("La placa se reinició mientras hacía la orden. Mira su estado antes de repetirla.");
      if (state !== "L") { await wait(25); continue; }
      if (reply.readUInt16BE(22) !== from) continue;
      const total = reply.readUInt16BE(20);
      const data = reply.subarray(HEAD);
      parts.push(Buffer.from(data));
      limit += 1000;
      from += data.length;
      if (from >= total || !data.length) return Buffer.concat(parts);
    }
  }
}

function parse(data: Buffer): BoardReply {
  try {
    const reply: unknown = JSON.parse(data.toString("utf8"));
    if (reply && typeof reply === "object" && "ok" in reply) {
      if (reply.ok === true) return reply as BoardReply;
      return { ok: false, error: "error" in reply && typeof reply.error === "string" ? reply.error : "La placa no pudo hacerlo." };
    }
  } catch { /* abajo */ }
  throw new BoardError("La placa contestó algo que no entiendo.");
}

/** Reparte las respuestas del canal a la trama que espera. Una a la vez: BoardChannel no manda dos. */
export class FrameWaiter {
  private done?: (reply?: Buffer) => void;

  expect(ms: number): Promise<Buffer | undefined> {
    this.done?.();
    return new Promise(resolve => {
      const timer = setTimeout(() => this.done?.(), ms);
      this.done = reply => {
        clearTimeout(timer);
        this.done = undefined;
        resolve(reply);
      };
    });
  }

  resolve(reply?: Buffer): void { this.done?.(reply); }
}

/** ¿Es una respuesta del canal (y no del enlace de siempre)? */
export function isFrame(msg: Buffer): boolean { return msg[0] === 66 || msg[0] === 80; }
