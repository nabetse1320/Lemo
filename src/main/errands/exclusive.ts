// Pantalla, navegador y teléfono: solo hay uno de cada, así que los usa una conversación cada vez. El primero que
// actúa se los queda hasta terminar su petición; a otra se le dice quién los tiene para que siga con lo demás.
import type { IScreenRouter } from "../screen/types";

const NAMES = { pc: "La pantalla del PC", host: "La pantalla del portátil", browser: "El navegador", phone: "El teléfono" } as const;
export type SharedTool = keyof typeof NAMES;

export class Exclusive {
  private readonly held = new Map<SharedTool, { by: string; label: string }>();

  /** `by` lo usa hasta release(). Si lo tiene otro, el motivo para el modelo. */
  take(what: SharedTool, by: string, label: string): string | undefined {
    const holder = this.held.get(what);
    if (holder && holder.by !== by) {
      return `${NAMES[what]} lo está usando ahora ${holder.label}. No se hizo nada: sigue con lo que no lo necesite o inténtalo dentro de un rato, y si no puedes avanzar dilo.`;
    }
    this.held.set(what, { by, label });
    return undefined;
  }

  release(by: string): void {
    for (const [what, holder] of this.held) if (holder.by === by) this.held.delete(what);
  }
}

export type Take = (what: SharedTool) => string | undefined;

/** La pantalla de una conversación, que solo mira y actúa si le toca. */
export function exclusiveScreen(screen: IScreenRouter, take: Take): IScreenRouter {
  const mine = (): void => {
    const why = take(screen.target());
    if (why) throw new Error(why);
  };
  return new Proxy(screen, {
    get(target, prop) {
      const value = Reflect.get(target, prop, target) as unknown;
      if (typeof value !== "function") return value;
      const call = (value as (...a: unknown[]) => unknown).bind(target);
      if (prop !== "execute" && prop !== "screenshot") return call;
      return async (...args: unknown[]) => {
        mine();
        return call(...args);
      };
    },
  });
}

/** Los controles de esa misma pantalla, por accesibilidad. */
export function exclusiveUI<A extends unknown[], R>(ui: (...args: A) => Promise<R>, what: SharedTool, take: Take): (...args: A) => Promise<R> {
  return async (...args) => {
    const why = take(what);
    if (why) throw new Error(why);
    return ui(...args);
  };
}

interface Runs {
  run(...args: never[]): Promise<{ text: string; isError: boolean }>;
}

export function exclusiveTool<T extends Runs>(tool: T, what: SharedTool, take: Take): T {
  return new Proxy(tool, {
    get(target, prop) {
      const value = Reflect.get(target, prop, target) as unknown;
      if (typeof value !== "function") return value;
      const call = (value as (...a: unknown[]) => unknown).bind(target);
      if (prop !== "run") return call;
      return async (...args: unknown[]) => {
        const why = take(what);
        return why ? { text: why, isError: true } : call(...args);
      };
    },
  });
}
