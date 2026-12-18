import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import path from "node:path";
import { createInterface } from "node:readline";
import { FaceSession, type FaceGesture } from "./esp-face";

// One request in flight. The native process only moves opaque signed frames.
export function connectBluetooth(key: string, state: () => number, gesture: (kind: FaceGesture) => void,
    voice: (pressed: boolean, renew: boolean) => void,
    executable = path.join(__dirname, "esp-ble.exe"), args: string[] = []) {
  const session = new FaceSession("BLE:" + key, gesture, voice);
  let proc: ChildProcessWithoutNullStreams | undefined;
  let closed = false;
  let ready = false;
  let pending = false;
  let progress = 0;
  let nextTry = 0;
  let hint = "Buscando ESP-Face por Bluetooth…";

  function shutdown() {
    const child = proc;
    proc = undefined;
    ready = pending = false;
    nextTry = performance.now() + 2200;
    session.disconnect();
    if (child && child.exitCode === null && !child.killed) child.kill();
  }

  function search() {
    const child = spawn(executable, args, { windowsHide: true, stdio: "pipe" });
    proc = child;
    progress = performance.now();
    child.stderr.resume();
    const failed = () => {
      if (proc !== child) return;
      if (ready) hint = "Bluetooth desconectado. Reconectando…";
      shutdown();
    };
    child.once("error", failed);
    child.once("close", failed);
    child.stdin.on("error", failed);
    createInterface({input: child.stdout}).on("line", line => {
      if (proc !== child || closed) return;
      const now = performance.now();
      progress = now;
      if (line === "FOUND") hint = "Conectando con ESP-Face…";
      if (line === "NO_ADAPTER") hint = "Windows no tiene un adaptador Bluetooth LE disponible.";
      if (line === "NOT_FOUND") hint = "No encuentro ESP-Face. Comprueba Bluetooth y desconecta el teléfono si lo está usando.";
      if (line === "NO_LINK") hint = "No se encontró el servicio de Lemo. Revisa el firmware del ESP32.";
      if (line.startsWith("FAILED")) hint = "Windows no pudo abrir Bluetooth. Reintentando…";
      if (line === "READY") {
        ready = true;
        hint = "Verificando la clave de ESP-Face…";
      }
      if (pending && line.startsWith("DATA ")) {
        pending = false;
        session.receive(now, Buffer.from(line.slice(5), "base64"));
      }
    });
  }

  const timer = setInterval(() => {
    if (closed) return;
    const now = performance.now();
    session.expire(now);
    if (!proc) {
      if (now >= nextTry) search();
      return;
    }
    if (now-progress > (ready ? 3000 : 18000)) {
      hint = "Bluetooth sin respuesta. Reconectando…";
      shutdown();
      return;
    }
    if (!ready || pending) return;
    pending = true;
    proc.stdin.write(session.query(now, state()).toString("base64") + "\n");
  }, 180);
  return {
    status() {
      const status = session.status("ESP-Face por Bluetooth", performance.now());
      return status.startsWith("Esperando") ? hint : status;
    },
    stop: () => session.stop(),
    close() {
      closed = true;
      clearInterval(timer);
      shutdown();
    },
  };
}
