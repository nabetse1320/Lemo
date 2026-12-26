// Voces de Lemo: las instaladas en <userData>/voces, la descarga del catálogo, la importación de voces
// Piper y la lectura (en un proceso aparte, src/main/tts/worker.ts). Sin Electron: lo pone main.ts.

import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream, existsSync } from "node:fs";
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { cpus } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { CatalogVoice, LocalVoice, LocalVoiceRef, LocalVoicesState } from "../../shared/local-voice";
import { VOICE_CATALOG, type CatalogEntry } from "./catalog";
import { spellNumbers } from "./numbers";
import { MAX_CONFIG_BYTES, MAX_MODEL_BYTES, parsePiperConfig, piperMetadata, voiceNameFromFile } from "./piper";
import type { WorkerReply, WorkerRequest } from "./protocol";
import { forSpeech } from "./spanish";

/**
 * Variación que se le deja a una voz Piper. Con la de fábrica (0,667 y 0,8) titubea más: pausas a mitad de
 * frase que nadie escribió. Son los valores que traen la mayoría de las voces en español.
 */
const PIPER_NOISE = { noiseScale: 0.5, noiseScaleW: 0.333 };

/** Lo que se le da a leer. Una voz en otro idioma recibe el texto tal cual. */
function spoken(voice: Pick<Manifest, "lang" | "engine">, text: string): string {
  if (!/^es\b/i.test(voice.lang)) return text;
  // Supertonic habla varios idiomas: el inglés ya lo dice bien, pero no las cifras.
  return voice.engine === "supertonic" ? spellNumbers(forSpeech(text, false)) : forSpeech(text);
}

/** El proceso de voz, visto desde aquí (utilityProcess en Electron, child_process en las pruebas). */
export interface VoiceProcess {
  send(request: WorkerRequest): void;
  onReply(cb: (reply: WorkerReply) => void): void;
  onExit(cb: () => void): void;
  kill(): void;
}

export interface VoicesOptions {
  /** Carpeta de las voces instaladas. */
  dir: string;
  /** Datos de espeak-ng (pronunciación de las voces Piper). */
  espeakDir: string;
  /** Arranca el proceso de voz, o null si esta instalación no lo trae. */
  start: (() => VoiceProcess) | null;
  /** Cambió la lista o avanzó una descarga. */
  onChange?: () => void;
  catalog?: readonly CatalogEntry[];
}

interface Manifest {
  version: 1;
  id: string;
  name: string;
  lang: string;
  engine: "piper" | "supertonic";
  speakers: string[];
  imported: boolean;
}

interface Audio {
  samples: Float32Array;
  sampleRate: number;
}

const JOB_TIMEOUT_MS = 45_000;
/** Sin leer nada en este tiempo, el proceso de voz se cierra y libera su memoria (unos 300 MB). */
const IDLE_MS = 5 * 60_000;
const MAX_TEXT = 600;
const TEST_TEXT = "Hola, soy Lemo.";
const THREADS = Math.max(1, Math.min(4, Math.floor(cpus().length / 2)));

const MISSING_ENGINE = "Esta instalación de Lemo no incluye el motor de voz.";

export class LocalVoices {
  private process: VoiceProcess | null = null;
  /** Carpeta de la voz que tiene cargada el proceso. */
  private loaded = "";
  private job: { id: number; resolve(r: WorkerReply): void; reject(e: Error): void } | null = null;
  private chain: Promise<unknown> = Promise.resolve();
  /** Sube al cancelar: lo que esperaba turno con otro número ya no se lee. */
  private turn = 0;
  private nextId = 1;
  private idle?: NodeJS.Timeout;
  private readonly downloads = new Map<string, { abort: AbortController; fraction: number }>();
  private readonly catalog: readonly CatalogEntry[];

  constructor(private readonly opts: VoicesOptions) {
    this.catalog = opts.catalog ?? VOICE_CATALOG;
  }

  // ---------- Lista ----------

  async state(): Promise<LocalVoicesState> {
    const voices = await this.list();
    const catalog = this.catalog.map((c): CatalogVoice => ({
      id: c.id,
      name: c.name,
      detail: c.detail,
      license: c.license,
      bytes: c.files.reduce((sum, f) => sum + f.bytes, 0),
      installed: voices.some((v) => v.id === c.id),
      progress: this.downloads.get(c.id)?.fraction ?? null,
    }));
    return { available: this.opts.start !== null, voices, catalog };
  }

  private async list(): Promise<LocalVoice[]> {
    const names = await readdir(this.opts.dir).catch(() => [] as string[]);
    const found = await Promise.all(
      names.map(async (id): Promise<LocalVoice | null> => {
        const m = await this.manifest(id);
        if (!m) return null;
        const files = await readdir(path.join(this.opts.dir, id));
        const sizes = await Promise.all(files.map((f) => stat(path.join(this.opts.dir, id, f)).then((s) => s.size, () => 0)));
        return { id, name: m.name, lang: m.lang, speakers: m.speakers, bytes: sizes.reduce((a, b) => a + b, 0), imported: m.imported };
      }),
    );
    return found.filter((v) => v !== null).sort((a, b) => a.name.localeCompare(b.name, "es"));
  }

  private async manifest(id: string): Promise<Manifest | null> {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) return null;
    try {
      const m = JSON.parse(await readFile(path.join(this.opts.dir, id, "voice.json"), "utf8")) as Manifest;
      return m.version === 1 && m.id === id && Array.isArray(m.speakers) && m.speakers.length > 0 ? m : null;
    } catch {
      return null;
    }
  }

  // ---------- Añadir y borrar ----------

  /** Descarga e instala una voz del catálogo. */
  async download(id: string): Promise<LocalVoice> {
    const entry = this.catalog.find((c) => c.id === id);
    if (!entry) throw new Error("Esa voz no está en el catálogo.");
    this.requireEngine();
    if (this.downloads.has(id)) throw new Error("Esa voz ya se está descargando.");
    const job = { abort: new AbortController(), fraction: 0 };
    this.downloads.set(id, job);
    this.opts.onChange?.();
    const total = entry.files.reduce((sum, f) => sum + f.bytes, 0);
    let done = 0;
    let shown = 0;
    try {
      return await this.install(entry.id, async (tmp) => {
        for (const file of entry.files) {
          await fetchFile(file, path.join(tmp, file.name), job.abort.signal, (n) => {
            done += n;
            job.fraction = Math.min(1, done / total);
            if (Date.now() - shown > 200) {
              shown = Date.now();
              this.opts.onChange?.();
            }
          });
        }
        if (entry.engine === "piper") {
          const config = await preparePiper(tmp);
          const speakers = entry.speakers?.length === config.speakers.length ? entry.speakers : config.speakers;
          return { name: entry.name, lang: entry.lang, engine: "piper", speakers, imported: false };
        }
        return { name: entry.name, lang: entry.lang, engine: entry.engine, speakers: entry.speakers ?? ["Voz 1"], imported: false };
      });
    } catch (err) {
      if (job.abort.signal.aborted) throw new Error("Descarga cancelada.");
      throw err;
    } finally {
      this.downloads.delete(id);
      this.opts.onChange?.();
    }
  }

  cancelDownload(id: string): void {
    this.downloads.get(id)?.abort.abort();
  }

  /** El .onnx.json que acompaña a un modelo Piper, si está a su lado. */
  static configFor(model: string): string | null {
    return [`${model}.json`, model.replace(/\.onnx$/i, ".json")].find((f) => f !== model && existsSync(f)) ?? null;
  }

  /** Importa una voz Piper del usuario: copia sus archivos, los comprueba y prueba a leer con ella. */
  async importPiper(model: string, config: string): Promise<LocalVoice> {
    this.requireEngine();
    const [m, c] = await Promise.all([stat(model), stat(config)]);
    if (!m.isFile() || m.size > MAX_MODEL_BYTES) throw new Error("El modelo es demasiado grande para ser una voz Piper.");
    if (!c.isFile() || c.size > MAX_CONFIG_BYTES) throw new Error("El archivo de configuración no es de una voz Piper.");
    const name = voiceNameFromFile(path.basename(model));
    const base = path.basename(model).replace(/\.onnx$/i, "").replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 56) || "voz";
    const taken = new Set([...(await readdir(this.opts.dir).catch(() => [])), ...this.catalog.map((v) => v.id)].map((v) => v.toLowerCase()));
    let id = base;
    for (let n = 2; taken.has(id.toLowerCase()); n++) id = `${base}-${n}`;
    const voice = await this.install(id, async (tmp) => {
      await Promise.all([
        writeFile(path.join(tmp, "config.json"), await readFile(config)),
        pipeline(createReadStream(model), createWriteStream(path.join(tmp, "model.onnx"))),
      ]);
      const parsed = await preparePiper(tmp);
      return { name: id === base ? name : `${name} (${id.slice(base.length + 1)})`, lang: parsed.lang, engine: "piper", speakers: parsed.speakers, imported: true };
    });
    this.opts.onChange?.();
    return voice;
  }

  /** Prepara la voz en una carpeta temporal, comprueba que habla y solo entonces la deja instalada. */
  private async install(id: string, prepare: (tmp: string) => Promise<Omit<Manifest, "version" | "id">>): Promise<LocalVoice> {
    const target = path.join(this.opts.dir, id);
    const tmp = path.join(this.opts.dir, `.tmp-${randomUUID()}`);
    await mkdir(tmp, { recursive: true });
    try {
      const manifest: Manifest = { version: 1, id, ...(await prepare(tmp)) };
      const audio = await this.run(tmp, manifest, TEST_TEXT, 0, 1, null).catch((err: unknown) => {
        throw new Error(`La voz no funciona: ${err instanceof Error ? err.message : String(err)}`);
      });
      if (!audio || audio.samples.length < audio.sampleRate * 0.2 || !audio.samples.every(Number.isFinite)) {
        throw new Error("La voz no funciona: no produce sonido.");
      }
      await writeFile(path.join(tmp, "voice.json"), JSON.stringify(manifest, null, 2));
      this.release(tmp); // Windows no deja renombrar una carpeta con el modelo abierto.
      this.release(target);
      await rm(target, { recursive: true, force: true });
      await retry(() => rename(tmp, target));
    } catch (err) {
      this.release(tmp);
      await retry(() => rm(tmp, { recursive: true, force: true })).catch(() => undefined);
      throw err;
    }
    return (await this.list()).find((v) => v.id === id)!;
  }

  async remove(id: string): Promise<void> {
    if (!(await this.manifest(id))) throw new Error("Esa voz no está instalada.");
    this.release(path.join(this.opts.dir, id));
    await retry(() => rm(path.join(this.opts.dir, id), { recursive: true, force: true }));
    this.opts.onChange?.();
  }

  /** Borra restos de instalaciones que quedaron a medias (Lemo se cerró mientras tanto). */
  async cleanUp(): Promise<void> {
    const names = await readdir(this.opts.dir).catch(() => [] as string[]);
    await Promise.all(names.filter((n) => n.startsWith(".tmp-")).map((n) => rm(path.join(this.opts.dir, n), { recursive: true, force: true }).catch(() => undefined)));
  }

  // ---------- Lectura ----------

  /** Carga la voz para que la primera frase salga enseguida. */
  async prepare(ref: LocalVoiceRef): Promise<void> {
    await this.speak(ref, "", 1);
  }

  /** Audio de una frase, o null si se canceló mientras esperaba. */
  async speak(ref: LocalVoiceRef, text: string, speed: number): Promise<Audio | null> {
    const turn = this.turn;
    const manifest = await this.manifest(ref.id);
    if (!manifest) throw new Error("La voz elegida ya no está instalada.");
    const speaker = ref.speaker < manifest.speakers.length ? ref.speaker : 0;
    return this.run(path.join(this.opts.dir, ref.id), manifest, text.slice(0, MAX_TEXT), speaker, speed, turn);
  }

  /** Descarta lo que esperaba turno (la frase en marcha termina, pero su audio ya no se usa). */
  cancel(): void {
    this.turn++;
  }

  dispose(): void {
    for (const d of this.downloads.values()) d.abort.abort();
    this.cancel();
    this.stop();
  }

  /** Lee cuando le toque. `turn`: número al pedirlo (si cambia, se descarta); null = no se puede cancelar. */
  private run(dir: string, voice: Manifest, text: string, speaker: number, speed: number, turn: number | null): Promise<Audio | null> {
    const next = this.chain.then(async () => {
      if (turn !== null && turn !== this.turn) return null;
      const reply = await this.request({
        id: this.nextId++,
        key: dir,
        engine: voice.engine,
        model: this.modelConfig(dir, voice.engine),
        threads: THREADS,
        text: spoken(voice, text),
        speaker,
        speed,
      });
      if (reply.error) throw new Error(reply.error);
      return { samples: reply.samples ?? new Float32Array(0), sampleRate: reply.sampleRate ?? 0 };
    });
    this.chain = next.catch(() => undefined);
    return next;
  }

  private modelConfig(dir: string, engine: Manifest["engine"]): Record<string, unknown> {
    const file = (name: string): string => path.join(dir, name);
    if (engine === "supertonic") {
      return {
        supertonic: {
          durationPredictor: file("duration_predictor.int8.onnx"),
          textEncoder: file("text_encoder.int8.onnx"),
          vectorEstimator: file("vector_estimator.int8.onnx"),
          vocoder: file("vocoder.int8.onnx"),
          ttsJson: file("tts.json"),
          unicodeIndexer: file("unicode_indexer.bin"),
          voiceStyle: file("voice.bin"),
        },
      };
    }
    return { vits: { model: file("model.onnx"), tokens: file("tokens.txt"), dataDir: this.opts.espeakDir, ...PIPER_NOISE } };
  }

  private request(request: WorkerRequest): Promise<WorkerReply> {
    // Un proceso por voz: al cambiar, cerrar el anterior devuelve toda su memoria.
    if (this.process && this.loaded !== request.key) this.stop();
    const proc = this.ensureProcess();
    this.loaded = request.key;
    clearTimeout(this.idle);
    return new Promise<WorkerReply>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error("La voz tardó demasiado en responder."));
        this.stop();
      }, JOB_TIMEOUT_MS);
      this.job = { id: request.id, resolve, reject };
      const settle = (): void => {
        clearTimeout(timer);
        this.job = null;
        clearTimeout(this.idle);
        this.idle = setTimeout(() => this.stop(), IDLE_MS);
        this.idle.unref();
      };
      this.job.resolve = (r) => { settle(); resolve(r); };
      this.job.reject = (e) => { settle(); reject(e); };
      proc.send(request);
    });
  }

  private ensureProcess(): VoiceProcess {
    if (this.process) return this.process;
    const start = this.requireEngine();
    const proc = start();
    this.process = proc;
    proc.onReply((reply) => {
      if (this.process === proc && this.job?.id === reply.id) this.job.resolve(reply);
    });
    proc.onExit(() => {
      if (this.process !== proc) return;
      this.process = null;
      this.job?.reject(new Error("el motor de voz se cerró al usarla."));
    });
    return proc;
  }

  private requireEngine(): () => VoiceProcess {
    if (!this.opts.start) throw new Error(MISSING_ENGINE);
    return this.opts.start;
  }

  /** Cierra el proceso si está usando esa carpeta. */
  private release(dir: string): void {
    if (this.process && this.loaded === dir) this.stop();
  }

  private stop(): void {
    clearTimeout(this.idle);
    const proc = this.process;
    this.process = null;
    proc?.kill();
    this.job?.reject(new Error("Lectura interrumpida."));
  }
}

/** Comprueba model.onnx y config.json de una carpeta y la deja lista para el motor. */
async function preparePiper(dir: string): Promise<ReturnType<typeof parsePiperConfig>> {
  const config = parsePiperConfig((await readFile(path.join(dir, "config.json"), "utf8")).replace(/^\uFEFF/, ""));
  const model = path.join(dir, "model.onnx");
  const extra = piperMetadata(await readFile(model), config);
  if (extra.length > 0) await writeFile(model, extra, { flag: "a" });
  await writeFile(path.join(dir, "tokens.txt"), config.tokens);
  return config;
}

async function fetchFile(
  file: CatalogEntry["files"][number],
  target: string,
  signal: AbortSignal,
  onBytes: (n: number) => void,
): Promise<void> {
  const res = await fetch(file.url, { signal }).catch((err: unknown) => {
    throw signal.aborted ? err : new Error("No pude descargar la voz: revisa la conexión a internet.");
  });
  if (!res.ok || !res.body) throw new Error(`No pude descargar la voz (HTTP ${res.status}).`);
  const hash = createHash("sha256");
  let size = 0;
  const body = Readable.fromWeb(res.body as import("node:stream/web").ReadableStream);
  body.on("data", (chunk: Buffer) => {
    size += chunk.length;
    hash.update(chunk);
    onBytes(chunk.length);
    if (size > file.bytes) body.destroy(new Error("La voz descargada no es la esperada."));
  });
  await pipeline(body, createWriteStream(target), { signal });
  if (size !== file.bytes) throw new Error("La voz se descargó incompleta. Inténtalo de nuevo.");
  if (file.sha256 && hash.digest("hex") !== file.sha256) throw new Error("La voz descargada no es la esperada.");
}

/** Windows tarda un momento en soltar los archivos de un proceso que acaba de cerrarse. */
async function retry(action: () => Promise<unknown>): Promise<void> {
  for (let i = 0; ; i++) {
    try {
      await action();
      return;
    } catch (err) {
      if (i >= 20) throw err;
      await new Promise((r) => setTimeout(r, 100));
    }
  }
}
