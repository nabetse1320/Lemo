// Lista de conversaciones (GET /v1/agent/sessions): resúmenes, la más reciente primero, entera o por
// páginas. El cursor es la posición del último resumen entregado («<updatedAt>.<id>»), así que no se
// repite ni se salta ninguna aunque entre página y página cambien otras. La app Android ordena igual
// su copia (data/SessionPages.kt): si cambia aquí, cambia allí. La de los bots va aparte (GET /v1/agent/bots).
import type { AgentSessionsResponse } from "../shared/host-protocol";
import { previewOf } from "../shared/session-preview";
import type { Session } from "../shared/types";

export type SessionSummary = AgentSessionsResponse["items"][number];
type Position = Pick<SessionSummary, "id" | "updatedAt">;

export interface SessionPageRequest {
  limit: number;
  /** Desde dónde seguir (excluido); sin él, desde la más reciente. */
  before?: Position;
}

/** Más reciente primero; con la misma fecha, por id. */
function order(a: Position, b: Position): number {
  return b.updatedAt - a.updatedAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/** null si no es un cursor de esta lista. Los ids no llevan puntos. */
export function parseCursor(raw: string): Position | null {
  const m = /^(\d{1,16}(?:\.\d{1,10})?)\.([A-Za-z0-9_-]{1,128})$/.exec(raw);
  return m ? { updatedAt: Number(m[1]), id: m[2] } : null;
}

export function summaryOf(s: Session): SessionSummary {
  const preview = previewOf(s.messages.at(-1));
  return {
    id: s.id,
    title: s.title,
    createdAt: s.createdAt,
    updatedAt: s.updatedAt,
    messageCount: s.messageCount,
    provider: s.provider,
    model: s.model,
    ...(preview === undefined ? {} : { preview }),
  };
}

/** Sin `page`, todas (lo que esperan el escritorio y las apps anteriores). */
export function listSessions(
  positions: Position[],
  get: (id: string) => Session | undefined,
  page?: SessionPageRequest,
): AgentSessionsResponse {
  const before = page?.before;
  const pending = (before ? positions.filter((p) => order(before, p) < 0) : positions).sort(order);
  const wanted = page ? pending.slice(0, page.limit) : pending;
  const items = wanted.flatMap((p) => {
    const s = get(p.id);
    return s ? [summaryOf(s)] : [];
  });
  const last = wanted.at(-1);
  return pending.length > wanted.length && last ? { items, next: `${last.updatedAt}.${last.id}` } : { items };
}
