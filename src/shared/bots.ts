// Bots: cada uno es un Lemo con un oficio, su modelo y una conversación que no se acaba (ver BOTS.md). Aquí está su
// ficha, que se sincroniza entre los equipos. El hilo, el diario y los recuerdos llevan su id.
import { faceFor, FACES, isFaceId } from "./faces";
import { PROVIDERS, type Effort, type ProviderId, type SessionSummary, type Settings } from "./types";

export interface Bot {
  /** «bot-» y seis letras o números. */
  id: string;
  name: string;
  /** «#rrggbb». */
  color: string;
  /** Una de FACES. Sin elegir, la que le toca por su id (faceFor). */
  face?: string;
  /** Su oficio, con las palabras del usuario. */
  instructions: string;
  /** Sin proveedor usa el mismo modelo que Lemo en cada equipo. */
  provider?: ProviderId;
  /** Vacío: el que tenga elegido ese proveedor. */
  model?: string;
  /** Ese modelo ve imágenes, si se sabe. */
  vision?: boolean;
  effort?: Effort;
  createdAt: number;
  updatedAt: number;
}

/** Lo que se elige al crearlo o editarlo. */
export type BotDraft = Pick<Bot, "name" | "color" | "face" | "instructions" | "provider" | "model" | "vision" | "effort">;

export const MAX_BOTS = 30;
export const MAX_BOT_NAME = 40;
export const MAX_BOT_INSTRUCTIONS = 6_000;
/** Se leen bien sobre fondo claro y oscuro. */
export const BOT_COLORS = ["#3b82f6", "#0d9488", "#16a34a", "#ca8a04", "#ea580c", "#dc2626", "#db2777", "#7c3aed"] as const;

const BOT_ID = /^bot-[a-z0-9]{6}$/;
const APART_CHAT = /^(bot-[a-z0-9]{6})-(?:tarea-[a-z0-9]{10}|encargo-[a-z0-9]{1,12}-[a-z0-9]{6})$/;
const EFFORTS: readonly Effort[] = ["low", "medium", "high", "xhigh", "max"];

export function isBotId(id: string): boolean {
  return BOT_ID.test(id);
}

/** `random`: seis caracteres [a-z0-9]. Cada equipo pone los suyos. */
export function botId(random: string): string {
  return `bot-${random}`;
}

/** Conversación donde un bot hace una tarea programada suya: el id dice de quién es en cualquier equipo. `random`: diez caracteres [a-z0-9]. */
export function taskChatId(bot: string, random: string): string {
  return `${bot}-tarea-${random}`;
}

/** Conversación de un encargo que dejó en marcha un bot. `random`: dos partes, como en taskChatId. */
export function errandChatId(bot: string, random: string): string {
  return `${bot}-encargo-${random}`;
}

export function isBotErrand(id: string): boolean {
  return APART_CHAT.exec(id)?.[0].includes("-encargo-") ?? false;
}

/** El bot que atiende esa conversación: la suya sin fin o la de una de sus tareas o encargos. */
export function botIn(id: string): string | undefined {
  return isBotId(id) ? id : APART_CHAT.exec(id)?.[1];
}

/** Una línea sin lo que rompería un enlace. */
export function line(value: unknown, max: number): string {
  return typeof value === "string" ? value.replace(/[[\]\s]+/g, " ").trim().slice(0, max).trim() : "";
}

/** Copia solo lo válido. Lanza Error en español si falta algo. */
export function readBotDraft(raw: unknown): BotDraft {
  const b = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  const name = line(b.name, MAX_BOT_NAME);
  if (name === "") throw new Error("Ponle un nombre al bot.");
  const instructions = typeof b.instructions === "string" ? b.instructions.trim() : "";
  if (instructions === "") throw new Error("Cuéntale al bot cuál es su trabajo.");
  if (instructions.length > MAX_BOT_INSTRUCTIONS) throw new Error(`Las instrucciones son demasiado largas (máximo ${MAX_BOT_INSTRUCTIONS} caracteres).`);
  const color = typeof b.color === "string" && /^#[0-9a-f]{6}$/i.test(b.color) ? b.color.toLowerCase() : BOT_COLORS[0];
  const provider = PROVIDERS.find((p) => p.id === b.provider)?.id;
  if (b.provider !== undefined && b.provider !== "" && !provider) throw new Error("El proveedor del bot no es válido.");
  const model = provider && typeof b.model === "string" ? b.model.trim().slice(0, 200) : "";
  const effort = EFFORTS.find((e) => e === b.effort);
  return { name, color, ...(isFaceId(b.face) ? { face: b.face } : {}), instructions, ...(provider ? { provider } : {}), ...(model ? { model } : {}), ...(model && typeof b.vision === "boolean" ? { vision: b.vision } : {}), ...(effort ? { effort } : {}) };
}

/** La cara que menos se repite, para uno nuevo. La de Lemo se queda para Lemo. */
export function freeFace(bots: readonly Bot[]): string {
  const faces = withFaces(bots).map((b) => b.face);
  const used = (id: string) => faces.filter((f) => f === id).length;
  return FACES.slice(1).reduce((a, b) => (used(b.id) < used(a.id) ? b : a)).id;
}

/**
 * Los de antes de que hubiera caras, cada uno con la suya: sale de su id y de los que ya estaban cuando se creó. Es la
 * misma en todos los equipos y no cambia porque a otro se le elija una.
 */
export function withFaces(bots: readonly Bot[]): Bot[] {
  const given = new Map<string, string>();
  const taken = new Set<string>();
  for (const { id } of [...bots].sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1))) {
    const own = faceFor({ id });
    const face = taken.has(own) ? (FACES.slice(1).find((f) => !taken.has(f.id))?.id ?? own) : own;
    taken.add(face);
    given.set(id, face);
  }
  return bots.map((b) => ({ ...b, face: b.face ?? given.get(b.id) }));
}

/** Una ficha guardada o que llega de otro equipo. Los campos que no conoce los pasa por alto: serán de una versión posterior. */
export function readBot(raw: unknown, expectedId?: string): Bot | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  const { id, createdAt, updatedAt } = raw as Record<string, unknown>;
  if (typeof id !== "string" || !isBotId(id) || (expectedId !== undefined && id !== expectedId)) return undefined;
  if (typeof createdAt !== "number" || !Number.isFinite(createdAt) || typeof updatedAt !== "number" || !Number.isFinite(updatedAt)) return undefined;
  try {
    return { id, ...readBotDraft(raw), createdAt, updatedAt };
  } catch {
    return undefined;
  }
}

/** Los ajustes con el modelo del bot. Con uno propio no se reparte el trabajo entre otros modelos. */
export function settingsFor<S extends Settings>(s: S, bot: Bot | undefined): S {
  if (!bot) return s;
  const provider = bot.provider ?? s.provider;
  const saved = s.providers[provider];
  const model = (bot.provider && bot.model) || saved.model;
  // Lo que se sabe del modelo guardado no vale para otro.
  const { reasoningEfforts, reasoningEffort, ...rest } = saved;
  const config = model === saved.model ? { ...saved } : { ...rest, model, vision: bot.vision ?? saved.vision };
  if (bot.effort) config.reasoningEffort = bot.effort;
  return {
    ...s, provider, effort: bot.effort ?? s.effort, autoModel: bot.provider ? false : s.autoModel,
    providers: { ...s.providers, [provider]: config },
  };
}

/** Un bot y su conversación, tal como salen en la lista. */
export interface BotEntry {
  bot: Bot;
  /** Sin mensajes todavía, `messageCount` es 0. */
  session: SessionSummary;
}

/** Del que se habló más recientemente al que menos. */
export function botEntries(bots: readonly Bot[], sessionOf: (bot: Bot) => SessionSummary | undefined, provider: ProviderId): BotEntry[] {
  return withFaces(bots)
    .map((bot) => ({
      bot,
      session: sessionOf(bot) ?? {
        id: bot.id, title: bot.name, createdAt: bot.createdAt, updatedAt: bot.createdAt, messageCount: 0, provider: bot.provider ?? provider, model: bot.model ?? "",
      },
    }))
    .sort((a, b) => b.session.updatedAt - a.session.updatedAt);
}

/** Lo que cambia cómo trabaja, y no solo cómo se ve. */
export function sameJob(a: Bot, b: Bot): boolean {
  return a.name === b.name && a.instructions === b.instructions;
}

const WHERE = {
  thread: "Es una conversación que no se acaba: retómala donde quedó. Si programas una tarea, la harás tú, y lo que avises quedará aquí.",
  task: "Esta conversación es la de una tarea programada tuya. Lo que avises queda también en la que tienes siempre con el usuario.",
  errand: "Esta conversación es la de un encargo tuyo, que va aparte para que sigas disponible: ocúpate solo de eso. El resultado aparece en la que tienes siempre con el usuario.",
  group: "Aquí hablas en un grupo. Lo que se dice en él no lo ves en la conversación que tienes a solas con el usuario, ni al revés: si algo hará falta en las dos, guárdalo en la memoria.",
};

/** Lo primero de sus instrucciones, antes que los recuerdos. `where`: en la suya de siempre, en la de una tarea o un encargo suyo o en un grupo. */
export function botPrompt(bot: Pick<Bot, "name" | "instructions">, where: keyof typeof WHERE = "thread"): string {
  return [
    `## Tu trabajo aquí: ${bot.name}`,
    `En esta conversación eres «${bot.name}», uno de los bots que el usuario creó dentro de Lemo. Sigues siendo Lemo, con sus herramientas y sus normas, pero te ocupas de esto y respondes como ${bot.name}.`,
    WHERE[where],
    "Si te piden algo que no es de tu trabajo, ayuda igual, en pocas palabras.",
    "Así describió el usuario tu trabajo:",
    "",
    bot.instructions,
  ].join("\n");
}
