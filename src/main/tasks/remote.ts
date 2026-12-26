// Las tareas programadas vistas desde el PC: las guarda y ejecuta el Lemo Host emparejado.
import type { ScheduledTask, TaskCreate, TaskPatch } from "../../shared/host-protocol";
import type { HostClient } from "../host/client";
import type { TasksBackend } from "./tasks";

const OLD_HOST = "Tu portátil tiene una versión de Lemo Host que aún no sabe que un bot puede tener tareas. Actualízalo y vuelve a intentarlo.";

type Client = Pick<HostClient, "listTasks" | "createTask" | "updateTask" | "deleteTask" | "runTask">;

export interface RemoteTasksDeps {
  isAvailable(): boolean;
  /** Lanza Error en español si no hay ninguno emparejado. */
  client(): Client;
  /** Manda al portátil lo que falte: puede que el bot se acabe de crear aquí. */
  sync(): Promise<unknown>;
}

export function remoteTasks({ isAvailable, client, sync }: RemoteTasksDeps): TasksBackend {
  return {
    isAvailable,
    list: () => client().listTasks(),
    create: async (req: TaskCreate): Promise<ScheduledTask> => {
      if (!req.bot) return client().createTask(req);
      await sync();
      const task = await client().createTask(req);
      if (task.bot === req.bot) return task;
      // La haría Lemo, con otro modelo y otra memoria.
      await client().deleteTask(task.id);
      throw new Error(OLD_HOST);
    },
    update: async (id: string, patch: TaskPatch): Promise<ScheduledTask> => {
      if (patch.bot === undefined) return client().updateTask(id, patch);
      await sync();
      // Con el título, un portátil anterior devuelve la tarea en vez de decir que no hay nada que cambiar.
      const title = patch.title ?? (await client().listTasks()).items.find((t) => t.id === id)?.title;
      const task = await client().updateTask(id, { ...patch, ...(title ? { title } : {}) });
      if ((task.bot ?? "") !== patch.bot) throw new Error(OLD_HOST);
      return task;
    },
    remove: (id: string) => client().deleteTask(id),
    run: (id: string) => client().runTask(id),
  };
}
