// La memoria tal como la ve una conversación. Lo que solo es de un bot lleva su id donde iría el proyecto (shared/memory.ts):
// lo ve él, y nadie más.
import { isBotId } from "../../shared/bots";
import { splitProject } from "../../shared/memory";
import type { MemoryItem } from "../../shared/types";
import type { IMemory } from "./types";

/** El bot al que pertenece un recuerdo, si es de alguno. */
export function ownerOf(item: MemoryItem): string | undefined {
  const { project } = splitProject(item.text);
  return project !== null && isBotId(project) ? project : undefined;
}

export function memoryFor(base: IMemory, bot?: () => { id: string; name: string }): IMemory {
  return {
    get own() { return bot?.(); },
    list: () => {
      const id = bot?.().id;
      return base.list().filter((m) => {
        const owner = ownerOf(m);
        return owner === undefined || owner === id;
      });
    },
    add: (text) => base.add(text),
    update: (id, text) => base.update(id, text),
    remove: (id) => base.remove(id),
    clear: () => base.clear(),
  };
}

/** Borraron el bot: lo que solo sabía él se va con él. */
export async function forgetOwn(base: IMemory, bot: string): Promise<void> {
  for (const item of base.list()) if (ownerOf(item) === bot) await base.remove(item.id);
}
