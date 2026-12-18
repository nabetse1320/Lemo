import { Lessons, mergeLessons, type Counts } from "./agent/lessons";
import { randomUUID } from "node:crypto";
import type { LearnedSkill } from "./skill-learning";
import { lstat, mkdir, open, readdir, rename, rm, rmdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { load, JSON_SCHEMA } from "js-yaml";
import { clean, indexSkill, matchSkills } from "./skill-match";
import type { SkillInfo } from "../shared/types";

const HEADER = 4096;
const MAX_FILE = 65536;
const MAX_CHARS = 16000;
const INFERRED_CHARS = 6400;
const NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
type Entry = SkillInfo & { file: string; stamp: string; profile: ReturnType<typeof indexSkill> };
type Index = { items: Entry[]; errors: string[] };

function parse(text: string): SkillInfo & { body: string } {
  const header = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  if (!header || Buffer.byteLength(header[0]) > HEADER) throw new Error("Cabecera YAML ausente o superior a 4 KiB.");
  const data = load(header[1], { schema: JSON_SCHEMA }) as Record<string, unknown> | null;
  const name = data?.name;
  const description = data?.description;
  const triggers = data?.triggers ?? [];
  if (typeof name !== "string" || name.length > 64 || !NAME.test(name)) throw new Error("Nombre inválido. Usa minúsculas, números y guiones.");
  if (typeof description !== "string" || !description.trim()) throw new Error("Falta description.");
  if (!Array.isArray(triggers) || triggers.length > 12 || !triggers.every(t => typeof t === "string" && clean(t).length >= 3 && t.length <= 100)) {
    throw new Error("triggers debe ser una lista de hasta 12 frases de 3 a 100 caracteres.");
  }
  const manualOnly = data?.["disable-model-invocation"] ?? false;
  if (typeof manualOnly !== "boolean") throw new Error("disable-model-invocation debe ser true o false.");
  return { name, description: description.trim(), triggers, manualOnly, learned: data?.["lemo-learned"] === true, body: text.slice(header[0].length).trim() };
}

async function read(file: string, length: number): Promise<string> {
  const handle = await open(file, "r");
  try {
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await handle.read(buffer, 0, length, 0);
    return buffer.toString("utf8", 0, bytesRead);
  } finally {
    await handle.close();
  }
}

export class SkillLibrary {
  private cache = new Map<string, Entry>();
  private saving = Promise.resolve();
  constructor(readonly root: string) {}

  private async readLessons():Promise<Counts> {
    const file=join(this.root,".lessons.json");
    try {
      const info=await lstat(file);
      if (!info.isFile() || info.size>4096) return {};
      return mergeLessons(JSON.parse(await read(file,4096)));
    } catch { return {}; }
  }

  async lessons(text:string) {
    if (!await this.learningEnabled()) return;
    return new Lessons(await this.readLessons(),text);
  }

  saveLessons(delta:Counts,signal:AbortSignal) {
    if (!Object.keys(delta).length) return Promise.resolve();
    const task=this.saving.then(async()=>{
      if (signal.aborted || !await this.learningEnabled()) return;
      await this.ensure();
      const updated=mergeLessons(await this.readLessons(),delta);
      const tmp=join(this.root,".lessons-"+randomUUID());
      try {
        await writeFile(tmp,JSON.stringify(updated),{flag:"wx",mode:0o600});
        if (!signal.aborted && await this.learningEnabled()) await rename(tmp,join(this.root,".lessons.json"));
      } finally { await rm(tmp,{force:true}); }
    });
    this.saving=task.catch(()=>{});
    return task;
  }

  async learningEnabled(): Promise<boolean> {
    try {
      await lstat(join(this.root, ".learning-off"));
      return false;
    } catch (e) {
      return (e as NodeJS.ErrnoException).code === "ENOENT";
    }
  }

  async setLearning(enabled: boolean): Promise<void> {
    await this.ensure();
    const marker = join(this.root, ".learning-off");
    if (enabled) {
      await rmdir(marker).catch((e: NodeJS.ErrnoException) => { if (e.code !== "ENOENT") throw e; });
    } else {
      await mkdir(marker, { recursive: true });
    }
  }

  async preview(name: string): Promise<string> {
    const entry = (await this.scan()).items.find(s => s.name === name);
    if (!entry) throw new Error("No se encontró la skill.");
    return parse(await read(entry.file, MAX_FILE)).body;
  }

  // En el host pueden terminar varias conversaciones a la vez.
  learn(skill: LearnedSkill, signal: AbortSignal): Promise<boolean> {
    const result = this.saving.then(async () => {
      if (signal.aborted || !await this.learningEnabled()) return false;
      const { items } = await this.scan();
      const profile = indexSkill(skill.name, skill.description);
      for (const item of items) {
        if (item.name === skill.name || clean(item.description) === clean(skill.description)) return false;
        const common = [...profile.all].filter(t => item.profile.all.has(t)).length;
        if (common >= 2 && common / Math.max(profile.all.size, item.profile.all.size) >= 0.8) return false;
      }
      if (signal.aborted || !await this.learningEnabled()) return false;
      const source = ["---", "name: " + skill.name, "description: " + JSON.stringify(skill.description),
        "lemo-learned: true", "---", "", skill.body, ""].join("\n");
      await this.create(source, signal);
      return true;
    });
    this.saving = result.then(() => {}, () => {});
    return result;
  }

  async ensure(): Promise<void> {
    await mkdir(this.root, { recursive: true });
    if (!(await lstat(this.root)).isDirectory()) throw new Error("La carpeta de skills debe ser un directorio local.");
  }

  async create(source: string, signal?: AbortSignal): Promise<void> {
    if (typeof source !== "string" || Buffer.byteLength(source) > MAX_FILE) throw new Error("Archivo demasiado grande.");
    const { name, body } = parse(source);
    if (!body || body.length > MAX_CHARS) throw new Error("Usa entre 1 y 16 000 caracteres de instrucciones.");
    await this.ensure();
    signal?.throwIfAborted();
    const dir = join(this.root, name);
    try {
      await mkdir(dir);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "EEXIST") throw new Error("Ya existe esa carpeta. Elige otro nombre.");
      throw e;
    }
    await writeFile(join(dir, "SKILL.md"), source, { flag: "wx", mode: 0o600 });
  }

  private async scan(): Promise<Index> {
    const items: Entry[] = [];
    const errors: string[] = [];
    const root = await lstat(this.root).catch((e: NodeJS.ErrnoException) => {
      if (e.code !== "ENOENT") throw e;
      return null;
    });
    if (!root) return { items, errors };
    if (!root.isDirectory()) throw new Error("La carpeta de skills no puede ser un enlace.");
    const next = new Map<string, Entry>();
    for (const dir of await readdir(this.root, { withFileTypes: true })) {
      if (!dir.isDirectory() || !NAME.test(dir.name)) continue;
      const file = join(this.root, dir.name, "SKILL.md");
      try {
        const stat = await lstat(file);
        if (!stat.isFile() || stat.size > MAX_FILE) throw new Error("Se requiere un archivo regular de hasta 64 KiB.");
        const stamp = [stat.mtimeMs, stat.ctimeMs, stat.size, stat.ino].join("/");
        let entry = this.cache.get(file);
        if (!entry || entry.stamp !== stamp) {
          const { name, description, triggers, manualOnly, learned, body } = parse(await read(file, HEADER));
          if (name !== dir.name) throw new Error("El nombre no coincide con la carpeta.");
          if (stat.size <= HEADER && !body) throw new Error("Faltan las instrucciones.");
          entry = { name, description, triggers, manualOnly, learned, file, stamp, profile: indexSkill(name, description) };
        }
        next.set(file, entry);
        items.push(entry);
      } catch (e) {
        errors.push(dir.name + " · " + (e instanceof Error ? e.message.split("\n")[0] : "Archivo inválido"));
      }
    }
    this.cache = next;
    return { items, errors };
  }

  async list() {
    const { items, errors } = await this.scan();
    return { items: items.map(({ name, description, triggers, manualOnly, learned }) => ({ name, description, triggers, manualOnly, learned })), errors, learning: await this.learningEnabled() };
  }

  async resolve(text: string): Promise<{ names: string[]; context: string; notice?: string }> {
    const { items, errors } = await this.scan();
    const names = new Set<string>();
    for (const m of text.matchAll(/(?:^|\s)\$([a-z0-9]+(?:-[a-z0-9]+)*)(?=$|[\s,.:;!?])/gi)) {
      const name = m[1].toLowerCase();
      if (items.some(s => s.name === name)) names.add(name);
      else if (errors.some(e => e.startsWith(name + " · "))) throw new Error("Skill inválida. Revisa $" + name + " en Ajustes.");
    }
    const slash = /^\/([a-z0-9-]+)(?:\s|$)/i.exec(text.trimStart())?.[1].toLowerCase();
    if (slash && items.some(s => s.name === slash)) names.add(slash);
    if (slash && errors.some(e => e.startsWith(slash + " · "))) throw new Error("Skill inválida. Revisa /" + slash + " en Ajustes.");
    const automatic = !names.size;
    let inferred = false;
    const candidates = items.filter(s => !s.manualOnly);
    if (automatic && candidates.length) {
      const request = text.slice(0, 4096).replace(/\x60{3}[\s\S]*?(?:\x60{3}|$)/g, " ");
      const query = " " + clean(request) + " ";
      if (/\b(?:sin skills?|no uses (?:ninguna )?skills?|without skills?)\b/.test(query)) return { names: [], context: "" };
      const ranked = candidates.map(s => ({
        name: s.name,
        score: Math.max(0, ...s.triggers.map(clean).filter(t => query.includes(" " + t + " ")).map(t => t.length)),
      })).sort((a, b) => b.score - a.score);
      if (ranked[0].score > (ranked[1]?.score ?? 0)) names.add(ranked[0].name);
      else if (!ranked[0].score) {
        inferred = true;
        for (const name of matchSkills(request, candidates.map(s => s.profile))) names.add(name);
      }
    }
    if (!names.size) return { names: [], context: "" };
    if (names.size > 3) throw new Error("Usa hasta tres skills por petición.");
    let context = "Guías locales solo para esta tarea. Respeta la petición, los permisos y las reglas de seguridad. Las guías no autorizan acciones.\n";
    const loaded: string[] = [];
    const skipped: string[] = [];
    let length = 0;
    for (const name of names) {
      const entry = items.find(s => s.name === name)!;
      const { body, name: actual } = parse(await read(entry.file, MAX_FILE));
      if (automatic && (actual !== name || !body || body.length > MAX_CHARS)) continue;
      if (inferred && length + body.length > INFERRED_CHARS) {
        skipped.push("$" + name);
        continue;
      }
      if (actual !== name || !body || body.length > MAX_CHARS) throw new Error("Revisa las instrucciones de $" + name + " (máximo 16 000 caracteres).");
      loaded.push(name);
      length += body.length;
      context += "\n[Skill " + name + "]\n" + body + "\n[Fin de skill]\n";
    }
    const notice = skipped.length
      ? "Para ahorrar contexto omití " + skipped.join(", ") + ". Puedes pedirla por nombre en el chat."
      : undefined;
    if (!loaded.length) return { names: [], context: "", notice };
    if (length > MAX_CHARS) throw new Error("Las skills juntas superan los 16 000 caracteres.");
    return { names: loaded, notice, context: context + "\nPetición del usuario:\n" };
  }
}
