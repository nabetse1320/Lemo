// Formularios seguros (herramienta secure_form): Lemo pide al usuario datos que tiene que escribir en
// algún sitio (usuario y contraseña para iniciar sesión, un código…) con una tarjeta de campos en el
// chat. Lo que el usuario escribe en los campos ocultos no llega nunca al modelo: el modelo recibe un
// marcador {{secret:ID.campo}} y Lemo lo sustituye por el valor justo al escribir (browser type,
// phone type o computer type). Los valores viven solo en memoria, en la bóveda de la conversación
// (SecretVault), caducan a los SECRET_TTL_MS y nunca se guardan ni se registran.
//
// Reglas al escribir (ver SecretVault.resolve):
// - Un valor de tipo contraseña solo se escribe solo (el texto es exactamente el marcador) y solo en
//   un campo de contraseña: el navegador y el teléfono lo comprueban; computer type no puede, así
//   que no escribe contraseñas.
// - Los demás valores ocultos (usuario, código) se pueden escribir en cualquier campo: el campo
//   los mostrará en pantalla, pero no quedan en el chat ni en el historial.
// - En cualquier otra herramienta el marcador es texto sin más: no se sustituye.
// - Los resultados de las herramientas que escriben o leen pantalla pasan por scrub(), que cambia
//   cualquier valor guardado que aparezca por su marcador.
import type { SecureFormField, SecureFormKind, SecureFormSpec } from "../shared/host-protocol";

export type { SecureFormField, SecureFormKind, SecureFormSpec };

export const SECURE_FORM_TOOL_NAME = "secure_form";

/** Tiempo que la bóveda guarda los valores de un formulario. */
export const SECRET_TTL_MS = 30 * 60_000;
export const SECURE_FORM_MAX_FIELDS = 6;
export const SECURE_FORM_VALUE_MAX = 512;
const LABEL_MAX = 60;
const TITLE_MAX = 80;
const REASON_MAX = 300;
const SITE_MAX = 120;
const NAME_RE = /^[a-z][a-z0-9_]{0,31}$/;
const KINDS: readonly SecureFormKind[] = ["text", "email", "password", "code"];

/** Marcador de un valor oculto: {{secret:<id del formulario>.<campo>}}. */
export const SECRET_PLACEHOLDER_RE = /\{\{secret:([A-Za-z0-9_-]{6,24})\.([a-z][a-z0-9_]{0,31})\}\}/g;

export function placeholder(formId: string, field: string): string {
  return `{{secret:${formId}.${field}}}`;
}

export function hasPlaceholder(text: unknown): text is string {
  return typeof text === "string" && text.includes("{{secret:");
}

export const SECURE_FORM_TOOL_DESCRIPTION =
  "Pide al usuario, con una tarjeta de campos en el chat, datos que hay que escribir en algún sitio: usuario y contraseña para " +
  "iniciar sesión, un código de verificación, un número de cliente… Úsala en vez de pedirlos en el chat o de pasarle la pantalla " +
  "al usuario. Lo que escribe en los campos ocultos (secret:true; las contraseñas y los códigos siempre lo son) NO lo ves nunca: " +
  "recibes un marcador {{secret:ID.campo}}. Para escribirlo, pon ese marcador EXACTO como texto en browser type (una contraseña " +
  "solo en el campo de contraseña de la página), en phone type (con «Controlar el teléfono») o en computer type (este no escribe " +
  "contraseñas). Lemo lo sustituye al escribir. No pongas el marcador en ninguna otra herramienta ni intentes leer el valor en la " +
  "pantalla. Los campos que no son ocultos te llegan tal cual. Los valores caducan a los 30 minutos.";

export const SECURE_FORM_TOOL_PARAMETERS = {
  type: "object",
  properties: {
    title: { type: "string", description: "Título corto de la tarjeta, p. ej. «Iniciar sesión en Netflix»." },
    reason: { type: "string", description: "Para qué los necesitas, en una frase." },
    site: { type: "string", description: "Dónde se van a escribir (web, app o programa), p. ej. «netflix.com»." },
    fields: {
      type: "array",
      description: `Campos (1 a ${SECURE_FORM_MAX_FIELDS}).`,
      items: {
        type: "object",
        properties: {
          name: { type: "string", description: "Identificador en minúsculas, p. ej. «usuario», «password», «codigo»." },
          label: { type: "string", description: "Etiqueta que ve el usuario." },
          kind: { type: "string", enum: KINDS, description: "text, email, password (oculto y solo en campos de contraseña) o code (oculto)." },
          secret: { type: "boolean", description: "true: no ves el valor, solo su marcador. password y code siempre lo son." },
        },
        required: ["name", "label", "kind"],
      },
    },
  },
  required: ["title", "fields"],
} as const;

/** Valida la llamada del modelo. Devuelve el formulario o un texto de error. */
export function parseSecureForm(raw: Record<string, unknown>): SecureFormSpec | string {
  const title = typeof raw.title === "string" ? raw.title.trim().slice(0, TITLE_MAX) : "";
  if (!title) return "Falta «title».";
  const reason = typeof raw.reason === "string" ? raw.reason.trim().slice(0, REASON_MAX) : "";
  const site = typeof raw.site === "string" ? raw.site.trim().slice(0, SITE_MAX) : "";
  if (!Array.isArray(raw.fields) || raw.fields.length === 0) return "Falta «fields» (al menos un campo).";
  if (raw.fields.length > SECURE_FORM_MAX_FIELDS) return `Como mucho ${SECURE_FORM_MAX_FIELDS} campos.`;
  const fields: SecureFormField[] = [];
  for (const f of raw.fields) {
    if (typeof f !== "object" || f === null) return "Cada campo debe ser un objeto.";
    const r = f as Record<string, unknown>;
    const name = typeof r.name === "string" ? r.name.trim().toLowerCase() : "";
    if (!NAME_RE.test(name)) return `Nombre de campo no válido: «${String(r.name)}» (minúsculas, números y _).`;
    if (fields.some((x) => x.name === name)) return `Campo repetido: «${name}».`;
    const kind = KINDS.includes(r.kind as SecureFormKind) ? (r.kind as SecureFormKind) : null;
    if (!kind) return `Tipo de campo no válido en «${name}»: usa ${KINDS.join(", ")}.`;
    const label = typeof r.label === "string" && r.label.trim() ? r.label.trim().slice(0, LABEL_MAX) : name;
    const secret = kind === "password" || kind === "code" || r.secret === true;
    fields.push({ name, label, kind, secret });
  }
  return { title, ...(reason ? { reason } : {}), ...(site ? { site } : {}), fields };
}

/** Valores que manda el cliente: solo los campos del formulario, como texto y con tamaño limitado. */
export function parseSecureValues(spec: SecureFormSpec, raw: unknown): Record<string, string> | string {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return "Faltan los valores.";
  const r = raw as Record<string, unknown>;
  const out: Record<string, string> = {};
  for (const f of spec.fields) {
    const v = r[f.name];
    if (v === undefined || v === null) {
      out[f.name] = "";
      continue;
    }
    if (typeof v !== "string") return `El valor de «${f.label}» debe ser texto.`;
    if (v.length > SECURE_FORM_VALUE_MAX) return `«${f.label}» es demasiado largo.`;
    out[f.name] = v;
  }
  return out;
}

interface StoredForm {
  spec: SecureFormSpec;
  values: Record<string, string>;
  expires: number;
}

export type ResolvedSecret =
  | { ok: true; text: string; secret: boolean; password: boolean }
  | { ok: false; error: string };

/** Valores de los formularios de una conversación. Solo en memoria. */
export class SecretVault {
  private readonly forms = new Map<string, StoredForm>();

  constructor(private readonly now: () => number = Date.now) {}

  /** Guarda lo que mandó el usuario y devuelve el texto para el modelo. */
  store(formId: string, spec: SecureFormSpec, values: Record<string, string>): string {
    this.prune();
    this.forms.set(formId, { spec, values, expires: this.now() + SECRET_TTL_MS });
    const lines = spec.fields.map((f) => {
      const v = values[f.name] ?? "";
      if (v === "") return `- ${f.label}: (vacío)`;
      if (!f.secret) return `- ${f.label}: ${v}`;
      const where = f.kind === "password" ? "solo en un campo de contraseña" : "oculto";
      return `- ${f.label}: ${placeholder(formId, f.name)} (${where}; tú no lo ves)`;
    });
    return (
      `El usuario rellenó «${spec.title}».\n${lines.join("\n")}\n` +
      "Para escribir un valor oculto, usa su marcador exacto como texto en browser type, phone type o computer type " +
      "(este último no escribe contraseñas). Lemo lo sustituye al escribir. Caducan en 30 minutos."
    );
  }

  /**
   * Sustituye los marcadores de un texto que se va a escribir. secret: había alguno. password: es
   * una contraseña (entonces el texto es solo el marcador y hay que escribirlo en un campo de
   * contraseña).
   */
  resolve(text: string): ResolvedSecret {
    this.prune();
    let secret = false;
    let password = false;
    let missing = "";
    const matches = [...text.matchAll(SECRET_PLACEHOLDER_RE)];
    if (matches.length === 0) {
      return hasPlaceholder(text)
        ? { ok: false, error: "Ese marcador no es válido: cópialo exacto, como {{secret:ID.campo}}." }
        : { ok: true, text, secret: false, password: false };
    }
    const out = text.replace(SECRET_PLACEHOLDER_RE, (whole, id: string, name: string) => {
      const form = this.forms.get(id);
      const field = form?.spec.fields.find((f) => f.name === name);
      if (!form || !field) {
        missing ||= whole;
        return whole;
      }
      if (field.secret) secret = true;
      if (field.kind === "password") password = true;
      return form.values[name] ?? "";
    });
    if (missing) {
      return { ok: false, error: `El valor ${missing} no existe o ya caducó. Vuelve a pedirlo con secure_form.` };
    }
    if (password && (matches.length > 1 || matches[0][0] !== text)) {
      return { ok: false, error: "Una contraseña se escribe sola: el texto tiene que ser solo su marcador, sin nada más." };
    }
    return { ok: true, text: out, secret, password };
  }

  /** Cambia por su marcador cualquier valor oculto que aparezca en un texto (resultados de herramientas). */
  scrub(text: string): string {
    if (this.forms.size === 0 || !text) return text;
    let out = text;
    for (const [id, form] of this.forms) {
      for (const f of form.spec.fields) {
        const v = form.values[f.name];
        if (!f.secret || !v || v.length < 3) continue;
        out = out.split(v).join(placeholder(id, f.name));
      }
    }
    return out;
  }

  clear(): void {
    this.forms.clear();
  }

  private prune(): void {
    const now = this.now();
    for (const [id, form] of this.forms) if (form.expires <= now) this.forms.delete(id);
  }
}

/** Formulario seguro en los motores (EngineDeps.secureForm). */
export interface ISecureForm {
  /** Muestra la tarjeta y espera. Nunca lanza. */
  request(input: Record<string, unknown>, signal: AbortSignal): Promise<{ text: string; isError: boolean }>;
  describe(input: Record<string, unknown>): string;
}

export function secureFormLabel(input: Record<string, unknown>): string {
  const title = typeof input.title === "string" ? input.title.trim().slice(0, 60) : "";
  return title ? `Pidiéndote datos: ${title}` : "Pidiéndote datos con un formulario seguro";
}

/** Contraseñas por computer type: no se puede comprobar que el foco esté en un campo de contraseña. */
const COMPUTER_NO_PASSWORD =
  "computer type no escribe contraseñas (no puede comprobar que el campo sea de contraseña): escríbela con browser type en " +
  "el campo de contraseña de la página, o con phone type en el teléfono.";

/**
 * Control de pantalla con formularios seguros: type sustituye los marcadores (salvo contraseñas) y
 * los textos de vuelta no repiten los valores. El resto se usa tal cual.
 */
export function guardComputer<T extends Pick<import("./computer/types").IComputer, "execute">>(
  computer: T,
  vault: SecretVault,
): T {
  const execute = async (
    name: string,
    input: Record<string, unknown>,
    options?: import("./computer/types").ExecuteOptions,
  ): Promise<import("./computer/types").ToolOutput> => {
    let next = input;
    if (name === "type" && hasPlaceholder(input.text)) {
      const resolved = vault.resolve(input.text);
      if (!resolved.ok) throw new Error(resolved.error);
      if (resolved.password) throw new Error(COMPUTER_NO_PASSWORD);
      next = { ...input, text: resolved.text };
    }
    try {
      const out = await computer.execute(name, next, options);
      if (typeof out === "string") return vault.scrub(out);
      return out.map((b) => (b.type === "text" ? { ...b, text: vault.scrub(b.text) } : b));
    } catch (e) {
      throw new Error(vault.scrub(e instanceof Error ? e.message : String(e)));
    }
  };
  return new Proxy(computer, {
    get(target, prop) {
      if (prop === "execute") return execute;
      const value = Reflect.get(target, prop, target) as unknown;
      return typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(target) : value;
    },
  });
}
