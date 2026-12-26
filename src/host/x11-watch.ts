// Vigilancia de la pantalla del portátil entre acciones: qué ventana está delante, qué hay bajo el destino y
// cuánto cambió. Es un proceso python3 con libX11 (sin módulos aparte) que se reutiliza mientras se actúa y se
// cierra solo. Va incrustado para que el host siga siendo un único archivo. Solo mira: no toca nada.
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";

export const X11_WATCH = String.raw`import sys, json, time, ctypes as C
from collections import Counter
X = C.CDLL("libX11.so.6")
P = C.c_void_p
U = C.c_ulong
class Image(C.Structure):
    _fields_ = [(n, C.c_int) for n in ("width","height","xoffset","format")] + [("data", P)] + [
        (n, C.c_int) for n in ("byte_order","unit","bit_order","pad","depth","line","bits")]
X.XOpenDisplay.restype = P
X.XOpenDisplay.argtypes = [C.c_char_p]
X.XDefaultRootWindow.restype = U
X.XDefaultRootWindow.argtypes = [P]
X.XGetImage.restype = C.POINTER(Image)
X.XGetImage.argtypes = [P, U, C.c_int, C.c_int, C.c_uint, C.c_uint, U, C.c_int]
X.XDestroyImage.argtypes = [P]
X.XFree.argtypes = [P]
X.XInternAtom.restype = U
X.XInternAtom.argtypes = [P, C.c_char_p, C.c_int]
X.XQueryTree.argtypes = [P, U, C.POINTER(U), C.POINTER(U), C.POINTER(P), C.POINTER(C.c_uint)]
X.XTranslateCoordinates.argtypes = [P, U, U, C.c_int, C.c_int, C.POINTER(C.c_int), C.POINTER(C.c_int), C.POINTER(U)]
X.XGetGeometry.argtypes = [P, U, C.POINTER(U)] + [C.POINTER(C.c_int)]*2 + [C.POINTER(C.c_uint)]*4
X.XGetWindowProperty.argtypes = [P, U, U, C.c_long, C.c_long, C.c_int, U, C.POINTER(U), C.POINTER(C.c_int), C.POINTER(U), C.POINTER(U), C.POINTER(P)]
# Una ventana que se cierra a mitad de una consulta no debe acabar con el proceso.
handler = C.CFUNCTYPE(C.c_int, P, P)(lambda d, e: 0)
X.XSetErrorHandler(handler)
D = X.XOpenDisplay(None)
if not D: raise SystemExit("sin pantalla")
root = X.XDefaultRootWindow(D)
ACTIVE = X.XInternAtom(D, b"_NET_ACTIVE_WINDOW", 0)
DIFF = 36

def frame():
    """(ancho, alto, bytes por linea, pixeles BGRX) de toda la pantalla."""
    r, x, y, w, h, b, d = U(), C.c_int(), C.c_int(), C.c_uint(), C.c_uint(), C.c_uint(), C.c_uint()
    X.XGetGeometry(D, root, *[C.byref(v) for v in (r, x, y, w, h, b, d)])
    img = X.XGetImage(D, root, 0, 0, w.value, h.value, U(-1).value, 2)
    if not img: raise RuntimeError("sin captura")
    i = img.contents
    try:
        if i.bits != 32: raise RuntimeError("formato")
        return i.width, i.height, i.line, C.string_at(i.data, i.line * i.height)
    finally: X.XDestroyImage(img)

def sample(f):
    w, h, line, b = f
    return b"".join(b[y*line+1:y*line+w*4:48] for y in range(6, h, 12))

def changed(a, b):
    if a == b: return 0
    if len(a) != len(b): return max(len(a), len(b))
    return sum(1 for p, q in zip(a, b) if p - q > 12 or q - p > 12)

def top(w):
    """La hija de la raiz que contiene esa ventana (el marco que pone el gestor)."""
    r, parent, kids, n = U(), U(), P(), C.c_uint()
    for _ in range(12):
        if not w or w == root: return ""
        if not X.XQueryTree(D, w, C.byref(r), C.byref(parent), C.byref(kids), C.byref(n)): return ""
        if kids: X.XFree(kids)
        if parent.value == root: return str(w)
        w = parent.value
    return ""

def front():
    t, f, n, rest, data = U(), C.c_int(), U(), U(), P()
    if X.XGetWindowProperty(D, root, ACTIVE, 0, 1, 0, 0, C.byref(t), C.byref(f), C.byref(n), C.byref(rest), C.byref(data)) or not data: return ""
    w = C.cast(data, C.POINTER(U))[0] if n.value else 0
    X.XFree(data)
    return top(w)

def under(x, y):
    a, b, child = C.c_int(), C.c_int(), U()
    X.XTranslateCoordinates(D, root, root, x, y, C.byref(a), C.byref(b), C.byref(child))
    return str(child.value) if child.value else ""

def around(f, g, x, y, rx, ry):
    """Parte (0-1) de lo dibujado alrededor de (x, y) que cambio. El fondo liso no cuenta."""
    if f[:3] != g[:3]: return 1.0
    w, h, line = f[:3]
    x0, x1, y0, y1 = max(0, min(x-rx, w-1)), max(0, min(x+rx, w-1)), max(0, min(y-ry, h-1)), max(0, min(y+ry, h-1))
    cut = lambda b: [b[o:o+3] for r in range(y0, y1+1) for o in range(r*line+x0*4, r*line+x1*4+1, 4)]
    a, b = cut(f[3]), cut(g[3])
    far = lambda p, q: p != q and abs(p[0]-q[0]) + abs(p[1]-q[1]) + abs(p[2]-q[2]) > DIFF
    ba, bb = Counter(a).most_common(1)[0][0], Counter(b).most_common(1)[0][0]
    drawn = sum(1 for p, q in zip(a, b) if far(p, ba) or far(q, bb))
    return min(1.0, sum(1 for p, q in zip(a, b) if far(p, q)) / max(drawn, len(a)*4//100, 1))

base, noise = None, 0
def quiet(start, lo, calm, hi):
    """Espera al menos lo y hasta que la pantalla lleve calm quieta (tope hi). Devuelve (ultima, quieta)."""
    last = frame()
    if not calm:
        time.sleep(max(0, lo - (time.monotonic() - start)))
        return frame(), True
    limit = max(4, noise * 3 // 2 + 2)
    a, since = sample(last), time.monotonic()
    while True:
        time.sleep(.03)
        last = frame()
        b = sample(last)
        now = time.monotonic()
        if changed(a, b) > limit: since = now
        a = b
        if now - start >= lo and now - since >= calm: return last, True
        if now - start >= hi: return last, False

def handle(m):
    global base, noise
    start, cmd = time.monotonic(), m["cmd"]
    if cmd == "mark":
        first = frame()
        time.sleep(.04)
        base = frame()
        noise = min(changed(sample(first), sample(base)), 400)
        return {"front": front(), "under": [under(*p) for p in m.get("points", [])]}
    if cmd == "probe":
        now, _ = quiet(start, m["min"]/1000, m["quiet"]/1000, m["max"]/1000)
        s = sample(now)
        out = {"front": front(), "screen": changed(sample(base), s)/len(s)}
        if "x" in m: out.update(under=under(m["x"], m["y"]), target=around(base, now, m["x"], m["y"], m["rx"], m["ry"]))
        return out
    now, still = quiet(start, m["min"]/1000, m["quiet"]/1000, m["max"]/1000)
    # Nada ha cambiado todavia: hay avisos y paginas que tardan un poco en salir.
    same = lambda: base is not None and base[3] == now[3]
    if same():
        while same() and time.monotonic() - start < m["react"]/1000:
            time.sleep(.03)
            now = frame()
        if not same(): now, still = quiet(start, 0, m["quiet"]/1000, m["max"]/1000)
    out = {"still": not still, "unchanged": base is not None and base[3] == now[3]}
    base = None
    return out

for text in sys.stdin:
    try: out = handle(json.loads(text))
    except Exception as e: out = {"error": str(e) or type(e).__name__}
    print(json.dumps(out), flush=True)`;

const TIMEOUT_MS = 6000;
const IDLE_MS = 90_000;

export type WatchReply = Record<string, unknown>;

export interface ScreenWatch {
  /** Rechaza si no hay python3, libX11 o pantalla: quien llama sigue sin vigilancia. */
  ask(env: NodeJS.ProcessEnv, request: Record<string, unknown>): Promise<WatchReply>;
  stop(): void;
}

export class X11Watch implements ScreenWatch {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private key = "";
  private buffer = "";
  private waiting: { resolve: (r: WatchReply) => void; reject: (e: Error) => void } | null = null;
  private idle: NodeJS.Timeout | undefined;

  /** Una petición cada vez: el controlador de la pantalla ya las pone en cola. */
  ask(env: NodeJS.ProcessEnv, request: Record<string, unknown>): Promise<WatchReply> {
    const key = JSON.stringify([env.DISPLAY, env.XAUTHORITY]);
    if (!this.proc || this.key !== key) this.start(env, key);
    clearTimeout(this.idle);
    return new Promise<WatchReply>((resolve, reject) => {
      const timer = setTimeout(() => this.fail(new Error("La pantalla no respondió a tiempo.")), TIMEOUT_MS);
      const done = (): void => {
        clearTimeout(timer);
        this.waiting = null;
        this.idle = setTimeout(() => this.stop(), IDLE_MS);
        this.idle.unref();
      };
      this.waiting = {
        resolve: (r) => { done(); if (typeof r.error === "string") reject(new Error(r.error)); else resolve(r); },
        reject: (e) => { done(); reject(e); },
      };
      this.proc?.stdin.write(JSON.stringify(request) + "\n");
    });
  }

  stop(): void {
    clearTimeout(this.idle);
    const proc = this.proc;
    this.proc = null;
    proc?.kill();
    this.waiting?.reject(new Error("Vigilancia detenida."));
  }

  private start(env: NodeJS.ProcessEnv, key: string): void {
    this.stop();
    const proc = spawn("python3", ["-I", "-c", X11_WATCH], { env, stdio: ["pipe", "pipe", "pipe"] });
    this.proc = proc;
    this.key = key;
    this.buffer = "";
    proc.stdout.setEncoding("utf8");
    proc.stdout.on("data", (chunk: string) => {
      if (this.proc !== proc) return;
      this.buffer += chunk;
      const end = this.buffer.indexOf("\n");
      if (end < 0) return;
      const line = this.buffer.slice(0, end);
      this.buffer = this.buffer.slice(end + 1);
      try { this.waiting?.resolve(JSON.parse(line) as WatchReply); } catch { this.fail(new Error("Respuesta no válida.")); }
    });
    proc.stderr.resume();
    proc.stdin.on("error", () => undefined);
    const gone = (): void => { if (this.proc === proc) this.fail(new Error("No se puede vigilar la pantalla en este equipo.")); };
    proc.on("error", gone);
    proc.on("exit", gone);
  }

  private fail(err: Error): void {
    const waiting = this.waiting;
    this.waiting = null;
    this.stop();
    waiting?.reject(err);
  }
}
