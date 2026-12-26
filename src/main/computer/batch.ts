// Varias acciones de pantalla en una misma respuesta del modelo: cuánto se espera entre una y otra, y
// cuándo hay que parar porque la pantalla ya no es la que el modelo vio al pedirlas.
import { READ_ONLY_ACTIONS, type BatchWait, type IComputer } from "./types";

export interface BatchAction {
  name: string;
  input: Record<string, unknown>;
}

/** Acciones seguidas como mucho: a partir de ahí, el modelo tiene que volver a mirar. */
export const MAX_BATCH = 12;
/** Parte de lo que rodea al destino que puede cambiar sin dejar de ser el mismo sitio. */
const TARGET_LIMIT = 0.5;
/** Parte de la pantalla que puede cambiar antes de dar por hecho que es otra. */
const SCREEN_LIMIT = 0.3;

const CLICKS = new Set(["left_click", "right_click", "middle_click", "double_click", "triple_click"]);
const DRAG_PARTS = new Set(["mouse_move", "left_mouse_up"]);

const LOOK = " Mira la captura adjunta y sigue desde ahí.";
const TOO_MANY = "No ejecutado: demasiadas acciones seguidas sin mirar la pantalla." + LOOK;
const SCROLLED = "No ejecutado: la pantalla se desplazó y esas coordenadas ya no valen." + LOOK;
const BLIND = "No ejecutado: no puedo comprobar que la pantalla siga igual tras la acción anterior." + LOOK;
const FRONT = "No ejecutado: la acción anterior puso otra ventana delante." + LOOK;
const COVERED = "No ejecutado: ahora hay otra ventana en ese punto." + LOOK;
const TARGET = "No ejecutado: lo que había en ese punto cambió con las acciones anteriores." + LOOK;
const SCREEN = "No ejecutado: la acción anterior cambió buena parte de la pantalla." + LOOK;

function point(v: unknown): [number, number] | undefined {
  return Array.isArray(v) && v.length === 2 && v.every((n) => typeof n === "number" && Number.isFinite(n))
    ? [v[0] as number, v[1] as number]
    : undefined;
}

/** Donde va a tocar el mouse; undefined si la acción no lo usa o actúa donde ya está. */
export function targetOf(a: BatchAction): [number, number] | undefined {
  return point(a.name === "left_click_drag" ? a.input.start_coordinate : a.input.coordinate);
}

const keyText = (a: BatchAction): string => (a.name === "key" ? String(a.input.text ?? "").toLowerCase().replace(/\s+/g, "") : "");
/** Atajos que abren Inicio, Buscar o Ejecutar: la ventana de delante cambia porque se ha pedido. */
const opensLauncher = (a: BatchAction): boolean => /^(?:super|super_l|win|windows|cmd|meta)(?:\+[rsq])?$/.test(keyText(a));
const confirms = (a: BatchAction): boolean =>
  /^(?:return|enter|kp_enter|space)$/.test(keyText(a)) || (a.name === "type" && /\n\s*$/.test(String(a.input.text ?? "")));

/** Lo justo para que la app recoja una acción antes de la siguiente. */
export function pauseBetween(prev: BatchAction, next: BatchAction): BatchWait {
  if (opensLauncher(prev)) return { min: 350, quiet: 200, max: 2000 };
  if (confirms(prev)) return { min: 250, quiet: 160, max: 1500 };
  if (CLICKS.has(prev.name)) {
    return targetOf(next) ? { min: 200, quiet: 120, max: 1200 } : { min: 120, quiet: 60, max: 800 };
  }
  if (targetOf(next)) return { min: 100, quiet: 80, max: 800 };
  return { min: 40, quiet: 0, max: 40 };
}

/**
 * Si quien ejecuta la acción `index` esperará después midiendo la pantalla (otra acción del lote o la
 * captura final), la acción no necesita su propia pausa. Zoom y la posición del cursor sí miran enseguida.
 */
export function waitsAfter(actions: ReadonlyArray<BatchAction | undefined>, index: number): boolean {
  const next = actions.slice(index + 1).find((a) => a !== undefined);
  return !next || !(next.name === "zoom" || next.name === "cursor_position");
}

export class ActionBatch {
  private previous: BatchAction | undefined;
  private front = "";
  private readonly under = new Map<number, string>();
  private watching = false;
  private count = 0;
  private scrolled = false;
  private dragging = false;
  /** Inicio, Buscar o Ejecutar abiertos a propósito: hasta confirmar, las ventanas y la pantalla cambian solas. */
  private launching = false;

  /** undefined si la respuesta no trae al menos dos acciones que toquen el mouse o el teclado. */
  static of(computer: IComputer, actions: ReadonlyArray<BatchAction | undefined>): ActionBatch | undefined {
    return actions.filter((a) => a && !READ_ONLY_ACTIONS.has(a.name)).length > 1 ? new ActionBatch(computer, actions) : undefined;
  }

  private constructor(
    private readonly computer: IComputer,
    private readonly actions: ReadonlyArray<BatchAction | undefined>,
  ) {}

  /** Ya se hizo una acción de este lote: las siguientes pueden depender de lo que haya cambiado. */
  get started(): boolean {
    return this.previous !== undefined;
  }

  /** Llamar justo antes de ejecutar la acción `index`. Devuelve por qué no debe ejecutarse, o undefined si puede seguir. */
  async check(index: number, signal: AbortSignal): Promise<string | undefined> {
    const next = this.actions[index];
    if (!next || READ_ONLY_ACTIONS.has(next.name)) return undefined;
    const prev = this.previous;
    const reason = prev ? await this.compare(prev, next, index, signal) : await this.begin(signal);
    if (reason) return reason;
    this.previous = next;
    this.count++;
    this.scrolled ||= next.name === "scroll";
    if (next.name === "left_mouse_down") this.dragging = true;
    if (next.name === "left_mouse_up") this.dragging = false;
    return undefined;
  }

  private async begin(signal: AbortSignal): Promise<undefined> {
    const targets = this.actions.flatMap((a, i) => {
      const p = a && !READ_ONLY_ACTIONS.has(a.name) ? targetOf(a) : undefined;
      return p ? [{ i, p }] : [];
    });
    const start = await this.computer.beginBatch?.(targets.map((t) => t.p), signal);
    if (!start) return;
    this.watching = true;
    this.front = start.front;
    targets.forEach((t, n) => this.under.set(t.i, start.under[n] ?? ""));
  }

  private async compare(prev: BatchAction, next: BatchAction, index: number, signal: AbortSignal): Promise<string | undefined> {
    if (this.count >= MAX_BATCH) return TOO_MANY;
    // Arrastre a mano (pulsar, mover, soltar): es un solo gesto y no se interrumpe.
    if (this.dragging && DRAG_PARTS.has(next.name)) return undefined;
    const target = targetOf(next);
    if (target && this.scrolled && next.name !== "scroll") return SCROLLED;
    const wait = pauseBetween(prev, next);
    if (!this.watching || !this.computer.probe) {
      if (target) return BLIND;
      await new Promise((resolve) => setTimeout(resolve, Math.max(wait.min, 120)));
      signal.throwIfAborted();
      return undefined;
    }
    const now = await this.computer.probe(target, wait, signal).catch(() => undefined);
    signal.throwIfAborted();
    if (!now) return BLIND;
    if (opensLauncher(prev)) this.launching = true;
    else if (confirms(prev)) this.launching = false;
    if (now.front !== this.front) {
      // Un clic en otra ventana la pone delante: es lo esperado. Cualquier otro cambio, no.
      const clicked = CLICKS.has(prev.name) ? this.under.get(this.actions.indexOf(prev)) : undefined;
      if (!this.launching && !(clicked && now.front === clicked)) return FRONT;
      this.front = now.front;
    }
    if (target && now.under !== undefined && now.under !== this.under.get(index)) return COVERED;
    // En un arrastre (dibujar, ordenar) el origen puede haber cambiado con el gesto anterior.
    if (target && next.name !== "left_click_drag" && (now.target ?? 0) > TARGET_LIMIT) return TARGET;
    if (!this.launching && now.screen > SCREEN_LIMIT) return SCREEN;
    return undefined;
  }
}

/** Cómo actuar en pantalla sin gastar una consulta por gesto. `how` = cómo se piden varias acciones a ese modelo. */
export function actingPrompt(how: string): string {
  return (
    `Al actuar en pantalla, agrupa ${how} todas las acciones seguidas que no necesiten mirar en medio: por ejemplo, clic en un campo, escribir, clic en el siguiente, escribir y Enter. ` +
    "Lemo comprueba la pantalla entre una y otra, se detiene si algo cambia de sitio y te adjunta una captura al final: no la pidas aparte ni repitas lo que ya se hizo. " +
    "Actúa de una en una solo si lo siguiente depende de lo que vaya a aparecer (un menú, un aviso, otra página) o si acabas de desplazarte. " +
    "Lo difícil de deshacer (enviar, pagar, borrar, publicar) va siempre solo y después de revisar en la captura que todo está bien. " +
    "Prefiere atajos de teclado cuando sean fiables y di brevemente qué estás haciendo."
  );
}

/** Qué le falta a un paso para saber qué hacer. Suelto, un clic sin coordenadas vale (donde está el mouse); en un lote, solo tras moverlo. */
function missing(step: Record<string, unknown>, before: unknown): string | undefined {
  const name = step.action as string;
  const at = point(step.coordinate);
  if (name === "left_click_drag") return at && point(step.start_coordinate) ? undefined : "start_coordinate y coordinate";
  if (name === "mouse_move" || (CLICKS.has(name) && before !== "mouse_move")) return at ? undefined : "coordinate";
  if (name === "type" || name === "key" || name === "hold_key") return typeof step.text === "string" && step.text !== "" ? undefined : "text";
  return undefined;
}

/** Pasos de la acción `batch` de la herramienta computer, como acciones sueltas, o por qué no valen. */
export function batchSteps(params: Record<string, unknown>, known: ReadonlySet<string>): Record<string, unknown>[] | string {
  let steps = params.steps;
  // Algunos modelos mandan las listas anidadas como texto JSON.
  if (typeof steps === "string") {
    try { steps = JSON.parse(steps); } catch { /* se explica abajo */ }
  }
  if (!Array.isArray(steps) || steps.length === 0 || steps.length > MAX_BATCH) return `steps debe traer entre 1 y ${MAX_BATCH} acciones.`;
  for (const [i, s] of steps.entries()) {
    if (typeof s !== "object" || s === null || typeof s.action !== "string" || !known.has(s.action)) return `El paso ${i + 1} no tiene una acción válida.`;
    const lack = missing(s, steps[i - 1]?.action);
    if (lack) return `Al paso ${i + 1} (${s.action}) le falta ${lack}: cada paso lleva sus propios campos.`;
  }
  return steps;
}
