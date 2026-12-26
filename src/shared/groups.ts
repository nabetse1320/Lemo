// Grupos: una conversación sin fin del usuario con varios de sus bots (ver BOTS.md). Aquí está la ficha, que se sincroniza
// como la de un bot, a quién llama un mensaje y cómo se guarda quién dijo cada cosa: el mensaje de un bot es uno normal con
// una primera línea que lo dice, así que las versiones que no los conocen lo enseñan como texto.
import { isBotId, line, type Bot } from "./bots";
import type { ProviderId, SessionSummary, SessionTurn } from "./types";

export interface Group {
  /** «grupo-» y seis letras o números. */
  id: string;
  name: string;
  /** Ids de sus bots, en el orden en que hablan. Alguno puede haberse borrado (ver membersOf). */
  members: string[];
  /** De qué va. Puede estar vacío. */
  instructions: string;
  /** Sin nombrar a nadie, contestan todos los que tengan algo que decir o solo el último que habló. */
  replies: "all" | "named";
  /** El usuario aceptó que lo que diga un bot de casa lo lean los que usan un modelo en la nube. */
  shared?: true;
  createdAt: number;
  updatedAt: number;
}

/** Lo que se elige al crearlo o editarlo. */
export type GroupDraft = Pick<Group, "name" | "members" | "instructions" | "replies">;

/** Un grupo y su conversación, tal como salen en la lista. */
export interface GroupEntry {
  group: Group;
  /** Sin mensajes todavía, `messageCount` es 0. */
  session: SessionSummary;
}

export const MAX_GROUPS = 20;
export const MIN_MEMBERS = 2;
/** Cada uno que contesta es otra consulta. */
export const MAX_MEMBERS = 6;
export const MAX_GROUP_NAME = 40;
export const MAX_GROUP_INSTRUCTIONS = 3_000;

const GROUP_ID = /^grupo-[a-z0-9]{6}$/;

export function isGroupId(id: string): boolean {
  return GROUP_ID.test(id);
}

/** `random`: seis caracteres [a-z0-9]. */
export function groupId(random: string): string {
  return `grupo-${random}`;
}

/** Copia solo lo válido. Lanza Error en español si falta algo. */
export function readGroupDraft(raw: unknown): GroupDraft {
  const g = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  const name = line(g.name, MAX_GROUP_NAME);
  if (name === "") throw new Error("Ponle un nombre al grupo.");
  const members = Array.isArray(g.members) ? [...new Set(g.members.filter((m): m is string => typeof m === "string" && isBotId(m)))] : [];
  if (members.length < MIN_MEMBERS) throw new Error("Un grupo necesita al menos dos bots.");
  if (members.length > MAX_MEMBERS) throw new Error(`En un grupo caben ${MAX_MEMBERS} bots como mucho.`);
  const instructions = typeof g.instructions === "string" ? g.instructions.trim() : "";
  if (instructions.length > MAX_GROUP_INSTRUCTIONS) throw new Error(`La descripción del grupo es demasiado larga (máximo ${MAX_GROUP_INSTRUCTIONS} caracteres).`);
  return { name, members, instructions, replies: g.replies === "named" ? "named" : "all" };
}

/** Una ficha guardada o que llega de otro equipo. */
export function readGroup(raw: unknown, expectedId?: string): Group | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  const { id, shared, createdAt, updatedAt } = raw as Record<string, unknown>;
  if (typeof id !== "string" || !isGroupId(id) || (expectedId !== undefined && id !== expectedId)) return undefined;
  if (typeof createdAt !== "number" || !Number.isFinite(createdAt) || typeof updatedAt !== "number" || !Number.isFinite(updatedAt)) return undefined;
  try {
    return { id, ...readGroupDraft(raw), ...(shared === true ? { shared } : {}), createdAt, updatedAt };
  } catch {
    return undefined;
  }
}

/** Los que siguen existiendo, en su orden. */
export function membersOf(group: Group, bots: readonly Bot[]): Bot[] {
  return group.members.flatMap((id) => bots.find((b) => b.id === id) ?? []);
}

/** Del que se habló más recientemente al que menos. */
export function groupEntries(groups: readonly Group[], sessionOf: (group: Group) => SessionSummary | undefined, provider: ProviderId): GroupEntry[] {
  return groups
    .map((group) => ({
      group,
      session: sessionOf(group) ?? { id: group.id, title: group.name, createdAt: group.createdAt, updatedAt: group.createdAt, messageCount: 0, provider, model: "" },
    }))
    .sort((a, b) => b.session.updatedAt - a.session.updatedAt);
}

// ---------- A quién llama un mensaje ----------

/** Sin acentos ni mayúsculas. */
function plain(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");

/**
 * Los que nombra con @, en ese orden, o "all" con @todos. Vale el primer nombre si no hay otro igual. `opener`: también el
 * que va al principio («Finanzas, …»), que es como se llama a alguien hablando.
 */
export function calledIn(text: string, members: readonly Bot[], opener = false): Bot[] | "all" {
  let rest = plain(text);
  if (/(?<![\p{L}\p{N}])@(?:todos|todas|all)(?![\p{L}\p{N}])/u.test(rest)) return "all";
  const found: Array<{ bot: Bot; at: number }> = [];
  const add = (bot: Bot, at: number): void => {
    if (!found.some((f) => f.bot === bot)) found.push({ bot, at });
  };
  // Los nombres largos primero: «Ana María» no llama a «Ana».
  for (const bot of [...members].sort((a, b) => b.name.length - a.name.length)) {
    const name = escape(plain(bot.name));
    const first = opener ? new RegExp(`^\\s*${name}\\s*[,:]`, "u").exec(rest) : null;
    if (first) add(bot, -1);
    rest = rest.replace(new RegExp(`(?<![\\p{L}\\p{N}])@${name}(?![\\p{L}\\p{N}])`, "gu"), (match, at: number) => {
      add(bot, at);
      return " ".repeat(match.length);
    });
  }
  for (const m of rest.matchAll(/(?<![\p{L}\p{N}])@([\p{L}\p{N}]+)/gu)) {
    const same = members.filter((b) => plain(b.name).split(/[^\p{L}\p{N}]+/u)[0] === m[1]);
    if (same.length === 1) add(same[0], m.index);
  }
  return found.sort((a, b) => a.at - b.at).map((f) => f.bot);
}

// ---------- Quién dijo cada cosa ----------

export interface Said {
  /** El bot, aunque ya no exista. */
  id: string;
  name: string;
  text: string;
}

const HEAD = /^🗣 \[([^\]\n]{1,80})\]\(lemo:\/\/chat\/(bot-[a-z0-9]{6})\)\n\n([\s\S]*)$/u;

export function writeSpeaker(bot: Pick<Bot, "id" | "name">, text: string): string {
  return `🗣 [${bot.name}](lemo://chat/${bot.id})\n\n${text}`;
}

/** Quién dijo un mensaje de un grupo. undefined si no lo dijo un bot en uno. */
export function readSpeaker(turn: Pick<SessionTurn, "role" | "text">): Said | undefined {
  const m = turn.role === "assistant" ? HEAD.exec(turn.text) : null;
  return m ? { name: m[1], id: m[2], text: m[3] } : undefined;
}
