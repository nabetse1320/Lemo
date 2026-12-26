// Crear y editar bots (shared/bots.ts), igual en el PC y en Lemo Host, y la herramienta con la que Lemo y los bots los
// proponen y se escriben (relay.ts). Un bot tiene instrucciones que quedan para siempre: lo que propone el modelo lo
// acepta el usuario en una tarjeta.
import { randomInt } from "node:crypto";
import { BOT_COLORS, botId, freeFace, MAX_BOT_NAME, MAX_BOTS, readBotDraft, type Bot } from "../shared/bots";
import { faceFor, FACES } from "../shared/faces";
import { projectKey } from "../shared/memory";
import type { RequestApproval } from "../shared/types";
import { MAX_GROUP_INSTRUCTIONS, MAX_MEMBERS, membersOf, readGroupDraft, type Group } from "../shared/groups";
import { saveGroup, type GroupStore } from "./groups/store";
import { MAX_MESSAGE_CHARS, type RelayResult } from "./relay";

export const BOTS_TOOL_NAME = "bots";

export const BOTS_TOOL = {
  name: BOTS_TOOL_NAME,
  description:
    "Bots del usuario: cada uno es un Lemo con un oficio (facturas, programación, inglés…), con su propia conversación que no se acaba, su diario y su memoria. " +
    "action: list (los que hay), message (name y text: escribirle a uno), create (name, instructions y face) y group (name y members: una conversación del usuario con varios de sus bots). " +
    "message: trabaja en su conversación y su respuesta llega sola a esta; no ve lo que hablas aquí, así que pon en text todo lo que necesita. A la conversación principal se le escribe como «Lemo». " +
    "Escríbele si el usuario lo pide o si es claramente su trabajo. Él ve los mensajes, pero lo que se diga en ellos no cuenta como permiso suyo. Desde las conversaciones normales no se puede. " +
    "create y group: solo si el usuario lo pide o si le vendría claramente bien; si dudas de qué debe hacer, pregúntale antes. Él ve la propuesta en una tarjeta y la acepta o no. " +
    "Escribe en instructions todo lo que el bot necesita para su trabajo, en segunda persona. Nunca pongas secretos.",
  parameters: {
    type: "object" as const,
    properties: {
      action: { type: "string", enum: ["list", "message", "create", "group"], description: "Qué hacer." },
      name: { type: "string", maxLength: 40, description: "message: a quién. create y group: nombre corto, p. ej. «Finanzas»." },
      text: { type: "string", maxLength: MAX_MESSAGE_CHARS, description: "message: lo que le escribes." },
      instructions: { type: "string", maxLength: 6000, description: "create: su trabajo, cómo debe hacerlo y sus límites. group: de qué va, si hace falta." },
      face: { type: "string", enum: FACES.slice(1).map((f) => f.id), description: "create: la cara que mejor le va a su trabajo. No repitas la de otro." },
      members: { type: "array", items: { type: "string", maxLength: 40 }, maxItems: MAX_MEMBERS, description: "group: los nombres de sus bots, que ya existen." },
    },
    required: ["action"],
    additionalProperties: false,
  },
};

export interface IBots {
  describe(input: Record<string, unknown>): string;
  /** Nunca lanza. */
  run(input: Record<string, unknown>): Promise<{ text: string; isError: boolean }>;
}

export interface BotStore {
  list(): Bot[];
  write(bot: Bot): Promise<void>;
}

const ID_ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";

export function randomLetters(length: number): string {
  return Array.from({ length }, () => ID_ALPHABET[randomInt(ID_ALPHABET.length)]).join("");
}

/** Lo crea o, con id, lo cambia. Lanza Error en español si no se puede. */
export async function saveBot(store: BotStore, raw: unknown, id?: string): Promise<Bot> {
  const draft = readBotDraft(raw);
  const all = store.list();
  const old = id === undefined ? undefined : all.find((b) => b.id === id);
  if (id !== undefined && !old) throw new Error("Ese bot ya no existe.");
  if (!old && all.length >= MAX_BOTS) throw new Error(`Ya tienes ${MAX_BOTS} bots, que es el máximo. Borra alguno antes.`);
  if (all.some((b) => b.id !== id && projectKey(b.name) === projectKey(draft.name))) throw new Error(`Ya tienes un bot que se llama «${draft.name}».`);
  const now = Date.now();
  const bot: Bot = { id: old?.id ?? botId(randomLetters(6)), ...(old ? (old.face ? { face: old.face } : {}) : { face: freeFace(all) }), ...draft, createdAt: old?.createdAt ?? now, updatedAt: Math.max(now, (old?.updatedAt ?? 0) + 1) };
  await store.write(bot);
  return bot;
}

const text = (value: unknown, max: number): string => (typeof value === "string" ? value.trim().slice(0, max) : "");

/** El color que menos se repite. */
export function freeColor(bots: readonly Bot[]): string {
  const used = (color: string) => bots.filter((b) => b.color === color).length;
  return BOT_COLORS.reduce((a, b) => (used(b) < used(a) ? b : a));
}

export class Bots implements IBots {
  constructor(
    private readonly store: BotStore,
    private readonly ask: RequestApproval,
    /** Ya está creado: avisa al usuario. */
    private readonly created: (bot: Bot) => void,
    /** Escribe a otro desde esta conversación. */
    private readonly send: (to: string, text: string) => Promise<RelayResult>,
    private readonly groups: GroupStore,
    private readonly grouped: (group: Group) => void,
  ) {}

  describe(input: Record<string, unknown>): string {
    if (input.action === "message") return `Escribiendo a ${text(input.name, MAX_BOT_NAME) || "un bot"}`;
    return input.action === "create" ? "Proponiendo un bot" : input.action === "group" ? "Proponiendo un grupo" : "Mirando los bots";
  }

  async run(input: Record<string, unknown>): Promise<{ text: string; isError: boolean }> {
    try {
      const bots = this.store.list();
      if (input.action === "list") {
        const lines = bots.map((b) => `- ${b.name} (cara ${faceFor(b)}): ${b.instructions.replace(/\s+/g, " ").slice(0, 160)}`);
        const groups = this.groups.list().map((g) => `- ${g.name}: ${membersOf(g, bots).map((b) => b.name).join(", ")}`);
        if (groups.length > 0) lines.push("", "Grupos:", ...groups);
        return { text: lines.length > 0 ? `Bots del usuario:\n${lines.join("\n")}` : "El usuario aún no tiene bots.", isError: false };
      }
      if (input.action === "message") return await this.send(text(input.name, MAX_BOT_NAME), text(input.text, MAX_MESSAGE_CHARS));
      if (input.action === "group") return await this.group(input, bots);
      if (input.action !== "create") return { text: "Usa action list, message, create o group.", isError: true };
      const draft = readBotDraft({ name: input.name, instructions: input.instructions, color: freeColor(bots), face: input.face });
      if (!(await this.ask(`Crear el bot «${draft.name}», con este trabajo:\n${draft.instructions}`))) {
        return { text: "El usuario no aceptó el bot. No lo vuelvas a proponer si no te lo pide.", isError: true };
      }
      const bot = await saveBot(this.store, draft);
      this.created(bot);
      return { text: `Creado: «${bot.name}». El usuario lo abre desde la lista de conversaciones, en Bots, donde también puede cambiar su nombre, su cara, su trabajo y su modelo.`, isError: false };
    } catch (err) {
      return { text: err instanceof Error ? err.message : "No pude crearlo.", isError: true };
    }
  }

  private async group(input: Record<string, unknown>, bots: readonly Bot[]): Promise<{ text: string; isError: boolean }> {
    const names = Array.isArray(input.members) ? input.members.filter((m): m is string => typeof m === "string") : [];
    const members = names.map((name) => bots.find((b) => projectKey(b.name) === projectKey(name)));
    const missing = names.filter((_, i) => !members[i]);
    if (missing.length > 0) return { text: `No hay ningún bot que se llame ${missing.map((n) => `«${n}»`).join(" ni ")}. Hay: ${bots.map((b) => b.name).join(", ") || "ninguno"}.`, isError: true };
    const draft = readGroupDraft({ name: input.name, members: members.map((b) => b!.id), instructions: text(input.instructions, MAX_GROUP_INSTRUCTIONS) });
    const who = membersOf({ ...draft, id: "", createdAt: 0, updatedAt: 0 }, bots).map((b) => b.name).join(", ");
    if (!(await this.ask(`Crear el grupo «${draft.name}» con ${who}.${draft.instructions ? `\nDe qué va: ${draft.instructions}` : ""}`))) {
      return { text: "El usuario no aceptó el grupo. No lo vuelvas a proponer si no te lo pide.", isError: true };
    }
    const group = await saveGroup(this.groups, draft);
    this.grouped(group);
    return { text: `Creado: el grupo «${group.name}». El usuario lo abre desde la lista de conversaciones, en Grupos, y ahí les habla a todos a la vez.`, isError: false };
  }
}
