import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { createSocket } from "node:dgram";
import { isIPv4 } from "node:net";
import { BoardChannel, FrameWaiter, isFrame } from "./board/channel";

export function localIP(ip: string): boolean {
  return isIPv4(ip) && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip) && !ip.endsWith(".255");
}

export function animation(state: string, tone: string | null): number {
  const expressions = new Map(Object.entries({
    happy: 1, thoughtful: 7, surprised: 2, shy: 13, relieved: 1, wink: 5,
    love: 3, laugh: 4, sad: 8, angry: 9, sleepy: 10, confused: 11, excited: 12,
  }));
  if (state === "error") return 11;
  if (tone) return expressions.get(tone) ?? 1;
  return new Map(Object.entries({ listening: 2, working: 7, thinking: 7, talking: 6 })).get(state) ?? 0;
}

export type FaceGesture = "single" | "double" | "hold";

export function faceAction(gesture: FaceGesture, active: boolean) {
  if (gesture === "single") return active ? "toggle_chat" : "ignore";
  if (gesture === "double" && active) return "hide";
  return "wake";
}

/** Sensor counters to gestures, shared by the signed links of ESP-Face and the USB touch board (esp-usb.ts). */
export class GestureState {
  private last = -Infinity;
  private singles = 0;
  private doubles = 0;
  private held = true; // A new session must observe a release before accepting a hold.
  private started?: number;

  constructor(private gesture: (kind: FaceGesture) => void, private voice: (pressed: boolean, renew: boolean) => void,
    private alive = 1300) {}

  connected(now: number): boolean { return now - this.last < this.alive; }

  disconnect(): void {
    this.stop();
    this.last = -Infinity;
    this.held = true;
  }

  stop(): void {
    if (this.started !== undefined) this.voice(false, false);
    this.started = undefined;
  }

  // A hold needs fresh confirmations even when the link itself may stay quiet for longer.
  expire(now: number): void {
    if (!this.connected(now) || (this.started !== undefined && (now-this.started >= 60000 || now-this.last >= 1300))) this.stop();
  }

  observe(now: number, { singles, doubles, held }: { singles: number; doubles: number; held: boolean }): void {
    if (!this.connected(now)) this.stop();
    else {
      // One toggle per gesture. Repeated packets leave both counters unchanged.
      if (!held) {
        if (((doubles-this.doubles) & 0xffff) === 1) this.gesture("double");
        else if (((singles-this.singles) & 0xffff) === 1) this.gesture("single");
      }
      if (!held) this.stop();
      else if (!this.held) {
        this.gesture("hold");
        this.started = now;
        this.voice(true, false);
      } else if (this.started !== undefined) this.voice(true, true);
    }
    this.singles = singles;
    this.doubles = doubles;
    this.held = held;
    this.last = now;
  }
}

export class FaceSession {
  private challenge = Buffer.alloc(16);
  private outstanding = new Map<string, number>();
  private rejected = -Infinity;
  private gestures: GestureState;

  /** `news`: un programa de la placa dejó un aviso para el PC (ver board/channel.ts). */
  constructor(private key: string, gesture: (kind: FaceGesture) => void, voice: (pressed: boolean, renew: boolean) => void,
      private news?: () => void) {
    this.gestures = new GestureState(gesture, voice);
  }

  private mac(data: Buffer): Buffer {
    return createHmac("sha256", this.key).update(data).digest();
  }

  connected(now: number): boolean { return this.gestures.connected(now); }

  status(ip: string, now: number): string {
    if (this.connected(now)) return "Conectado a " + ip;
    if (now-this.rejected < 3500) return "Firma rechazada. Revisa los cuatro grupos de la clave local y vuelve a vincular.";
    return "Esperando respuesta de " + ip;
  }

  disconnect(): void {
    this.gestures.disconnect();
    this.outstanding.clear();
    this.challenge.fill(0);
  }

  stop(): void { this.gestures.stop(); }

  expire(now: number): void { this.gestures.expire(now); }

  query(now: number, face: number): Buffer {
    this.expire(now);
    for (const [id, sent] of this.outstanding) {
      if (now-sent > 450) this.outstanding.delete(id);
    }
    const nonce = randomBytes(16);
    this.outstanding.set(nonce.toString("hex"), now);
    const data = Buffer.concat([Buffer.from("Q"), nonce, this.challenge, Buffer.of(face)]);
    return Buffer.concat([data, this.mac(data)]);
  }

  receive(now: number, msg: Buffer): void {
    if (msg.length !== 70 && msg.length !== 17) return;
    const id = msg.subarray(1,17).toString("hex");
    const sent = this.outstanding.get(id);
    if (sent === undefined || now-sent > 450) return;
    // Unauthenticated diagnostics can only change a hint, never a control or the lease.
    if (msg.length === 17 && msg[0] === 69) {
      this.rejected = now;
      return;
    }
    if (msg.length !== 70 || msg[0] !== 82 ||
        !timingSafeEqual(this.mac(msg.subarray(0,38)), msg.subarray(38))) return;
    this.rejected = -Infinity;
    // Once accepted, discard this nonce and earlier queries to prevent out-of-order holds.
    for (const pending of this.outstanding.keys()) {
      this.outstanding.delete(pending);
      if (pending === id) break;
    }
    this.challenge.set(msg.subarray(17,33));
    this.gestures.observe(now, { held: (msg[33] & 1) === 1, singles: msg.readUInt16BE(34), doubles: msg.readUInt16BE(36) });
    if (msg[33] & 2) this.news?.();
  }
}

export function connectFace(ip: string, key: string, state: () => number, gesture: (kind: FaceGesture) => void,
    voice: (pressed: boolean, renew: boolean) => void, news?: () => void) {
  const session = new FaceSession(key, gesture, voice, news);
  const waiter = new FrameWaiter();
  let closed = false;
  const socket = createSocket("udp4");
  socket.on("error", () => session.stop());
  socket.on("message", (msg, from) => {
    if (from.address !== ip || from.port !== 42727) return;
    if (isFrame(msg)) waiter.resolve(msg);
    else session.receive(performance.now(), msg);
  });
  const timer = setInterval(() => {
    if (closed) return;
    socket.send(session.query(performance.now(), state()), 42727, ip, err => {
      if (err) session.stop();
    });
  }, 180);
  const channel = new BoardChannel({
    chunk: 1000,
    exchange(frame) {
      if (closed) return Promise.resolve(undefined);
      const reply = waiter.expect(500);
      socket.send(frame, 42727, ip, err => { if (err) waiter.resolve(); });
      return reply;
    },
  }, key);
  return {
    channel,
    connected: () => session.connected(performance.now()),
    status: () => session.status(ip, performance.now()),
    stop: () => session.stop(),
    close() {
      if (closed) return;
      closed = true;
      clearInterval(timer);
      waiter.resolve();
      socket.removeAllListeners("message");
      socket.close();
      session.stop();
    },
  };
}
