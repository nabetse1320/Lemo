// Crear y editar grupos (shared/groups.ts), igual en el PC y en Lemo Host.
import { MAX_GROUPS, groupId, membersOf, MIN_MEMBERS, readGroupDraft, type Group } from "../../shared/groups";
import type { Bot } from "../../shared/bots";
import { projectKey } from "../../shared/memory";
import { randomLetters } from "../bots";

export interface GroupStore {
  list(): Group[];
  bots(): Bot[];
  write(group: Group): Promise<void>;
}

/** Lo crea o, con id, lo cambia. Lanza Error en español si no se puede. */
export async function saveGroup(store: GroupStore, raw: unknown, id?: string): Promise<Group> {
  const draft = readGroupDraft(raw);
  const all = store.list();
  const old = id === undefined ? undefined : all.find((g) => g.id === id);
  if (id !== undefined && !old) throw new Error("Ese grupo ya no existe.");
  if (!old && all.length >= MAX_GROUPS) throw new Error(`Ya tienes ${MAX_GROUPS} grupos, que es el máximo. Borra alguno antes.`);
  if (all.some((g) => g.id !== id && projectKey(g.name) === projectKey(draft.name))) throw new Error(`Ya tienes un grupo que se llama «${draft.name}».`);
  const now = Date.now();
  const group: Group = { id: old?.id ?? groupId(randomLetters(6)), ...draft, createdAt: old?.createdAt ?? now, updatedAt: Math.max(now, (old?.updatedAt ?? 0) + 1) };
  // Los que se borraron no vuelven a la ficha.
  group.members = membersOf(group, store.bots()).map((b) => b.id);
  if (group.members.length < MIN_MEMBERS) throw new Error("Un grupo necesita al menos dos bots.");
  // Lo que se aceptó compartir era entre los de antes.
  if (old?.shared && group.members.every((m) => old.members.includes(m))) group.shared = true;
  await store.write(group);
  return group;
}

/** El usuario aceptó que lo que dicen los bots de casa llegue a los de la nube. */
export async function shareGroup(store: GroupStore, id: string): Promise<void> {
  const group = store.list().find((g) => g.id === id);
  if (group && !group.shared) await store.write({ ...group, shared: true, updatedAt: Math.max(Date.now(), group.updatedAt + 1) });
}
