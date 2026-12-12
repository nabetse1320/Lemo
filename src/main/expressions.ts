// Expresiones que crea el propio Lemo (herramienta face_expressions). Se guardan en
// userData/expressions.json y llegan al personaje al momento (evento "expressions"), sin
// actualizar la app. Las de fábrica están en shared/expressions.ts y no se pueden borrar.
import fs from "node:fs";
import path from "node:path";
import {
  BUILTIN_EXPRESSIONS,
  DEFAULT_COLOR,
  DEFAULT_HOLD_MS,
  MAX_CUSTOM_EXPRESSIONS,
  MAX_EMOJIS,
  MAX_HOLD_MS,
  MIN_HOLD_MS,
  isColor,
  isEmoji,
  isExpressionName,
  isSvgPath,
  normalizeEmoji,
  type FaceExpression,
  type HiddenEyes,
} from "../shared/expressions";

export const EXPRESSIONS_TOOL_NAME = "face_expressions";

const FILE_NAME = "expressions.json";
const HIDDEN_EYES: readonly HiddenEyes[] = ["both", "left", "right", "none"];

export const EXPRESSIONS_TOOL_DESCRIPTION =
  "Expresiones de tu cara (el robotito-monitor que el usuario ve en el escritorio). Cada expresión se activa sola cuando " +
  "tu respuesta incluye uno de sus emojis; varias en una respuesta se ven en orden. " +
  "action: list (todas, de fábrica y propias, con sus emojis y trazos), create (crea una propia), update (cambia una propia: name y los campos a cambiar), " +
  "delete (borra una propia), preview (la muestra ahora en tu cara para que el usuario la vea). " +
  "Dibujo: trazos SVG (atributo d de <path>) en un lienzo de 160×160; la pantalla de la cara va de x 28 a 132 y de y 40 a 110. " +
  "Los ojos normales son dos óvalos verticales en x 47–63 y x 97–113, y 59–81; la sonrisa normal es «M71 92 Q80 100 89 92». " +
  "Los trazos se pintan con línea de 4 px redondeada y sin relleno. eyes sustituye a los ojos normales (se ocultan según hide_eyes), " +
  "mouth sustituye a la boca en reposo y accent añade detalles (cejas, rubor, lágrimas, sudor, estrellas). " +
  "Ejemplo «happy»: eyes «M44 73 Q55 51 66 73 M94 73 Q105 51 116 73», mouth «M66 87 Q80 110 94 87 Z», accent «M37 83 l3 -4 M120 83 l3 -4». " +
  "Tras crear o cambiar una, usa preview para enseñarla. No pidas permiso para crear, cambiar o borrar expresiones propias.";

export const EXPRESSIONS_TOOL_PARAMETERS = {
  type: "object",
  properties: {
    action: { type: "string", enum: ["list", "create", "update", "delete", "preview"], description: "Qué hacer." },
    name: {
      type: "string",
      description: "Nombre de la expresión: minúsculas, cifras y guiones, hasta 32 (create, update, delete, preview).",
    },
    emojis: {
      type: "array",
      items: { type: "string" },
      description: `Emojis que la activan (create; update opcional), de 1 a ${MAX_EMOJIS}. Si uno es de una expresión de fábrica, la tuya lo sustituye.`,
    },
    description: { type: "string", description: "Para qué sirve, en una frase (create; update opcional)." },
    eyes: { type: "string", description: "Trazo SVG de los ojos; \"\" = ojos normales." },
    mouth: { type: "string", description: "Trazo SVG de la boca en reposo; \"\" = sonrisa normal." },
    accent: { type: "string", description: "Trazos SVG extra (cejas, mejillas…); \"\" = ninguno." },
    hide_eyes: {
      type: "string",
      enum: HIDDEN_EYES,
      description: "Ojos normales que se ocultan cuando hay eyes (por defecto both; right para un guiño con el ojo derecho).",
    },
    hold_ms: {
      type: "integer",
      minimum: MIN_HOLD_MS,
      maximum: MAX_HOLD_MS,
      description: `Cuánto dura si no llega otra, en ms (por defecto ${DEFAULT_HOLD_MS}).`,
    },
    color: { type: "string", description: `Color de los trazos, #RRGGBB (por defecto ${DEFAULT_COLOR}, el morado de la cara).` },
  },
  required: ["action"],
  additionalProperties: false,
} as const;

export interface ExpressionsToolResult {
  label: string;
  text: string;
  isError: boolean;
}

export interface ExpressionsCallbacks {
  /** Cambió la lista de expresiones propias. */
  onChange(list: FaceExpression[]): void;
  /** Mostrar ahora esta expresión en la cara. */
  onPreview(name: string): void;
}

type Raw = Record<string, unknown>;

function isRecord(value: unknown): value is Raw {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Lee una expresión del archivo o de la herramienta; devuelve un mensaje de error si algo no vale. */
function parse(raw: Raw, base?: FaceExpression): FaceExpression | string {
  const name = typeof raw.name === "string" ? raw.name.trim().toLowerCase() : base?.name ?? "";
  if (!isExpressionName(name)) return "Error: name debe tener minúsculas, cifras o guiones (hasta 32).";
  const str = (key: string, fallback: string): string | null =>
    raw[key] === undefined ? fallback : typeof raw[key] === "string" ? (raw[key] as string).trim() : null;

  let emojis = base?.emojis ?? [];
  if (raw.emojis !== undefined) {
    const list = typeof raw.emojis === "string" ? [raw.emojis] : raw.emojis;
    if (!Array.isArray(list) || list.some((e) => typeof e !== "string" || !isEmoji(e))) {
      return "Error: emojis debe ser una lista de emojis sueltos.";
    }
    emojis = [...new Set(list.map((e: string) => normalizeEmoji(e.trim())))];
  }
  if (emojis.length === 0 || emojis.length > MAX_EMOJIS) return `Error: hace falta de 1 a ${MAX_EMOJIS} emojis.`;

  const description = str("description", base?.description ?? "");
  const eyes = str("eyes", base?.eyes ?? "");
  const mouth = str("mouth", base?.mouth ?? "");
  const accent = str("accent", base?.accent ?? "");
  if (description === null || eyes === null || mouth === null || accent === null) return "Error: los textos deben ser cadenas.";
  for (const [key, value] of [["eyes", eyes], ["mouth", mouth], ["accent", accent]] as const) {
    if (!isSvgPath(value)) return `Error: ${key} no es un trazo SVG válido (solo órdenes M L H V C S Q T A Z y números, empezando por M).`;
  }
  if (!eyes && !mouth && !accent) return "Error: la expresión necesita al menos eyes, mouth o accent.";

  const hideRaw = raw.hide_eyes ?? raw.hideEyes;
  const hideEyes = hideRaw === undefined ? base?.hideEyes ?? "both" : hideRaw;
  if (!HIDDEN_EYES.includes(hideEyes as HiddenEyes)) return "Error: hide_eyes debe ser both, left, right o none.";

  const holdRaw = raw.hold_ms ?? raw.holdMs;
  const holdMs = holdRaw === undefined ? base?.holdMs ?? DEFAULT_HOLD_MS : holdRaw;
  if (typeof holdMs !== "number" || !Number.isFinite(holdMs)) return "Error: hold_ms debe ser un número.";

  const color = str("color", base?.color ?? DEFAULT_COLOR);
  if (color === null || !isColor(color)) return "Error: color debe ser #RRGGBB.";

  return {
    name,
    emojis,
    description: description.slice(0, 200),
    eyes,
    mouth,
    accent,
    hideEyes: hideEyes as HiddenEyes,
    holdMs: Math.round(Math.min(MAX_HOLD_MS, Math.max(MIN_HOLD_MS, holdMs))),
    color,
  };
}

function describe(e: FaceExpression, builtin: boolean): string {
  const parts = [
    `- ${e.name}${builtin ? " (de fábrica)" : ""} ${e.emojis.join("")}: ${e.description || "sin descripción"}`,
    `  eyes «${e.eyes}» mouth «${e.mouth}» accent «${e.accent}» hide_eyes ${e.hideEyes} hold_ms ${e.holdMs} color ${e.color}`,
  ];
  return parts.join("\n");
}

/** Lo que usan los motores (EngineDeps.expressions). */
export interface IExpressions {
  promptSection(): string;
  describe(input: Raw): string;
  run(input: Raw): ExpressionsToolResult;
}

export class ExpressionStore implements IExpressions {
  private items: FaceExpression[] = [];
  private readonly file: string;

  constructor(private readonly callbacks: ExpressionsCallbacks) {
    // electron se carga aquí y no arriba: assistant.ts importa las constantes de este módulo y Lemo Host
    // (Node sin Electron) usa assistant.ts; el host nunca crea un ExpressionStore.
    const { app } = require("electron") as typeof import("electron");
    this.file = path.join(app.getPath("userData"), FILE_NAME);
    this.items = this.load();
  }

  list(): FaceExpression[] {
    return this.items.map((e) => ({ ...e, emojis: [...e.emojis] }));
  }

  /** Sección del prompt: qué emojis cambian la cara. Cambia solo al crear o borrar expresiones. */
  promptSection(): string {
    const all = [...BUILTIN_EXPRESSIONS.filter((b) => !this.items.some((c) => c.name === b.name)), ...this.items];
    const custom = new Set(this.items.flatMap((e) => e.emojis));
    const cues = all
      .map((e) => {
        const emojis = BUILTIN_EXPRESSIONS.includes(e) ? e.emojis.filter((m) => !custom.has(m)) : e.emojis;
        return emojis.length > 0 ? `${emojis.join("")} ${e.name}` : "";
      })
      .filter(Boolean);
    return [
      "## Tu cara",
      `Tu cara cambia cuando escribes estos emojis (puedes poner varios en una respuesta y se ven en orden): ${cues.join(" · ")}.`,
      "- Úsalos con naturalidad, no en cada frase.",
      `- Si el usuario te pide una expresión nueva, créala con ${EXPRESSIONS_TOOL_NAME} y enséñala con preview.`,
    ].join("\n");
  }

  describe(input: Raw): string {
    const name = typeof input.name === "string" ? ` «${input.name}»` : "";
    switch (input.action) {
      case "create":
        return `Creando la expresión${name}`;
      case "update":
        return `Cambiando la expresión${name}`;
      case "delete":
        return `Borrando la expresión${name}`;
      case "preview":
        return `Poniendo la cara${name}`;
      default:
        return "Mirando mis expresiones";
    }
  }

  /** Ejecuta una llamada de face_expressions. Nunca lanza. */
  run(input: Raw): ExpressionsToolResult {
    const label = this.describe(input);
    const fail = (text: string): ExpressionsToolResult => ({ label, text, isError: true });
    const ok = (text: string): ExpressionsToolResult => ({ label, text, isError: false });
    const name = typeof input.name === "string" ? input.name.trim().toLowerCase() : "";
    const isBuiltin = BUILTIN_EXPRESSIONS.some((b) => b.name === name);
    try {
      switch (input.action) {
        case "list": {
          const lines = [
            ...BUILTIN_EXPRESSIONS.map((e) => describe(e, true)),
            ...(this.items.length > 0 ? this.items.map((e) => describe(e, false)) : ["(Aún no hay expresiones propias.)"]),
          ];
          return ok(lines.join("\n"));
        }
        case "create": {
          if (isBuiltin) return fail(`Error: «${name}» es una expresión de fábrica; elige otro nombre.`);
          if (this.items.some((e) => e.name === name)) return fail(`Error: ya existe «${name}»; usa update para cambiarla.`);
          if (this.items.length >= MAX_CUSTOM_EXPRESSIONS) return fail(`Error: como mucho ${MAX_CUSTOM_EXPRESSIONS} expresiones propias.`);
          const parsed = parse(input);
          if (typeof parsed === "string") return fail(parsed);
          const clash = this.emojiClash(parsed);
          if (clash) return fail(clash);
          this.save([...this.items, parsed]);
          return ok(`Expresión «${parsed.name}» creada: se activa con ${parsed.emojis.join(" ")}.`);
        }
        case "update": {
          if (isBuiltin) return fail("Error: las expresiones de fábrica no se cambian; crea una propia con sus emojis para sustituirla.");
          const index = this.items.findIndex((e) => e.name === name);
          if (index < 0) return fail(`Error: no hay ninguna expresión propia «${name}».`);
          const parsed = parse(input, this.items[index]);
          if (typeof parsed === "string") return fail(parsed);
          const clash = this.emojiClash(parsed);
          if (clash) return fail(clash);
          const next = [...this.items];
          next[index] = parsed;
          this.save(next);
          return ok(`Expresión «${parsed.name}» actualizada.`);
        }
        case "delete": {
          if (isBuiltin) return fail("Error: las expresiones de fábrica no se pueden borrar.");
          if (!this.items.some((e) => e.name === name)) return fail(`Error: no hay ninguna expresión propia «${name}».`);
          this.save(this.items.filter((e) => e.name !== name));
          return ok(`Expresión «${name}» borrada.`);
        }
        case "preview": {
          if (!isBuiltin && !this.items.some((e) => e.name === name)) return fail(`Error: no existe la expresión «${name}».`);
          this.callbacks.onPreview(name);
          return ok(`Mostrando «${name}» en tu cara.`);
        }
        default:
          return fail("Error: action debe ser list, create, update, delete o preview.");
      }
    } catch (err) {
      return fail(`Error: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** Un emoji solo puede activar una expresión propia. */
  private emojiClash(e: FaceExpression): string | null {
    for (const other of this.items) {
      if (other.name === e.name) continue;
      const shared = e.emojis.find((m) => other.emojis.includes(m));
      if (shared) return `Error: ${shared} ya activa «${other.name}».`;
    }
    return null;
  }

  private load(): FaceExpression[] {
    try {
      const data: unknown = JSON.parse(fs.readFileSync(this.file, "utf8"));
      const list = isRecord(data) && Array.isArray(data.items) ? data.items : [];
      const out: FaceExpression[] = [];
      for (const raw of list) {
        if (!isRecord(raw)) continue;
        const parsed = parse(raw);
        if (typeof parsed !== "string" && !out.some((e) => e.name === parsed.name)) out.push(parsed);
      }
      return out.slice(0, MAX_CUSTOM_EXPRESSIONS);
    } catch {
      return [];
    }
  }

  private save(next: FaceExpression[]): void {
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify({ v: 1, items: next }, null, 2)}\n`);
    fs.renameSync(tmp, this.file);
    this.items = next;
    this.callbacks.onChange(this.list());
  }
}
