// Pruebas de las notas de estado que el modelo imita (shared/state-note.ts): el filtro con el texto partido por
// cualquier sitio y los tres motores de verdad con clientes simulados. Las ejecuta scripts/test-state-note.mjs.
import assert from "node:assert/strict";
import { summaryOf } from "../src/host/session-list";
import { Assistant } from "../src/main/agent/assistant";
import { NOTE_RULE, stateNote } from "../src/main/agent/note";
import { rememberWindow } from "../src/main/context/window";
import { ChatAssistant } from "../src/main/providers/openai-chat";
import { ResponsesAssistant } from "../src/main/providers/openai-responses";
import type { EngineDeps } from "../src/main/providers/types";
import { NoteFilter, stripNoteBlocks, stripNotes } from "../src/shared/state-note";
import { DEFAULT_SETTINGS, type AssistantEvent, type Session, type SessionTurn } from "../src/shared/types";

const OLD = "estado_617cd846cb";
const NOTE = `<${OLD}>\nSin cambios en placa ni reglas.\n</${OLD}>`;
const LEAK = /estado_[0-9a-f]{10}|Sin cambios en placa/;

/** Pasa los trozos y comprueba que nunca se enseña nada que luego haya que retirar. */
function feed(chunks: string[], answer = true): string {
  const notes = new NoteFilter();
  return chunks.map((c) => notes.push(c)).join("") + notes.end(answer);
}

{
  const cases: Array<[name: string, text: string, expected: string, answer?: boolean]> = [
    ["al final, como en la captura", `¿Barrera o prueba? 😊\n\n${NOTE}`, "¿Barrera o prueba? 😊"],
    ["en medio", `Antes.\n${NOTE}\nDespués.`, "Antes.\n\nDespués."],
    ["dos notas", `${NOTE}Uno.${NOTE}Dos.`, "Uno.Dos."],
    ["en la misma línea", `Listo. ${NOTE}`, "Listo."],
    ["cierre suelto", `Listo.</${OLD}>`, "Listo."],
    ["toda la respuesta es una nota: se enseña lo que dice", NOTE, "Sin cambios en placa ni reglas."],
    ["una nota antes de usar herramientas no se enseña", NOTE, "", false],
    ["sin cerrar: no se pierde lo que venga detrás", `Hola.\n<${OLD}>\nLa respuesta de verdad`, "Hola.\n\nLa respuesta de verdad"],
    ["mención como código", `Es \`<${OLD}>\` y \`</${OLD}>\`.`, `Es \`<${OLD}>\` y \`</${OLD}>\`.`],
    ["mención entre comillas", `Es «<${OLD}>», de Lemo.`, `Es «<${OLD}>», de Lemo.`],
    ["texto con signos menor que", "si a < b && <div> </estado> <estado_civil> a<", "si a < b && <div> </estado> <estado_civil> a<"],
    ["etiqueta a medias al terminar", "Va <estado_617cd", "Va <estado_617cd"],
  ];
  for (const [name, text, expected, answer = true] of cases) {
    // Partido por cada sitio posible, letra a letra y entero.
    const splits = [[text], [...text], ...Array.from({ length: text.length }, (_, i) => [text.slice(0, i), text.slice(i)])];
    for (const chunks of splits) assert.equal(feed(chunks, answer).trim(), expected, `${name}: ${JSON.stringify(chunks)}`);
    assert.equal(stripNotes(text, answer).trim(), expected, name);
  }
  // Lo normal sale al momento, sin esperar.
  const notes = new NoteFilter();
  assert.equal(notes.push("Hola, "), "Hola, ");
  assert.equal(notes.push("mundo <"), "mundo ");
  assert.equal(notes.push("b>"), "<b>");
  console.log(`ok: ${cases.length} respuestas, partidas por cualquier sitio`);
}

{
  const think = { type: "thinking", thinking: "x" }, tool = { type: "tool_use", id: "1" };
  const clean = [think, { type: "text", text: "Hola" }];
  assert.equal(stripNoteBlocks(clean, true), clean);
  // La nota reparte sus trozos entre bloques (pasa con las citas) y uno se queda vacío.
  assert.deepEqual(stripNoteBlocks([think, { type: "text", text: `Hola <esta` }, { type: "text", text: `do_617cd846cb>nota</${OLD}>\n` }, tool], false),
    [think, { type: "text", text: "Hola " }, tool]);
  assert.deepEqual(stripNoteBlocks([think, { type: "text", text: NOTE }, tool], false), [think, tool]);
  console.log("ok: bloques de Claude, sin dejar ninguno vacío");
}

{
  const messages: SessionTurn[] = [{ role: "user", text: "hola", at: 1 }, { role: "assistant", text: `Listo.\n\n${NOTE}`, at: 2 }];
  const session: Session = { id: "a", title: "t", createdAt: 1, updatedAt: 2, messageCount: 2, provider: "custom", model: "m", messages };
  assert.equal(summaryOf(session).preview, "Listo.");
  // Lo que escribe el usuario no se toca.
  assert.match(summaryOf({ ...session, messages: [{ role: "user", text: `¿qué es <${OLD}>?`, at: 1 }] }).preview!, /<estado_617cd846cb>/);
  console.log("ok: lista de conversaciones del móvil");
}

/** Trozos de 7 letras: la etiqueta llega siempre partida. */
const pieces = (text: string): string[] => text.match(/[\s\S]{1,7}/g) ?? [];

for (const provider of ["custom", "openai", "anthropic"] as const) {
  const settings = structuredClone(DEFAULT_SETTINGS);
  settings.provider = provider;
  settings.memory = settings.webSearch = settings.autoModel = false;
  const config = settings.providers[provider];
  config.model = "prueba";
  config.baseUrl = "http://127.0.0.1:1/v1";
  rememberWindow(provider, config.model, 100_000);
  const events: AssistantEvent[] = [];
  const deps = {
    getSettings: () => settings,
    getCredentials: async () => ({ apiKey: "prueba" }),
    emit: (e: AssistantEvent) => events.push(e),
    computer: { reset: async () => {}, promptSection: () => "" },
    hands: {
      isEnabled: () => true, promptSection: async () => "", describe: () => "prueba", clearResults: () => {},
      run: async () => ({ text: "contenido", isError: false }),
    },
  } as unknown as EngineDeps;
  const engine = provider === "custom" ? new ChatAssistant(deps, provider)
    : provider === "openai" ? new ResponsesAssistant(deps, provider) : new Assistant(deps);

  // La etiqueta de este arranque, como la ve el modelo en su petición.
  const live = NOTE_RULE.match(/estado_[0-9a-f]{10}/)![0];
  assert.ok(stateNote("x").startsWith(`<${live}>`));
  const own = `<${live}>\nSin cambios en placa ni reglas.\n</${live}>`;
  const replies = [
    { text: `Miro el archivo.\n${own}`, call: true },
    { text: own, call: true },
    { text: `Ya está: **S y −** bastan.\n\n${own}`, call: false },
    { text: "Otra cosa.", call: false },
    { text: own, call: false },
  ];
  const asked: string[] = [];
  const next = (body: any) => {
    const said = (body.messages ?? body.input).filter((m: any) => m.role === "assistant");
    for (const m of said) if (Array.isArray(m.content)) for (const b of m.content) assert.ok(b.type !== "text" || b.text.trim(), "bloque de texto vacío");
    asked.push(JSON.stringify(said));
    return replies[asked.length - 1];
  };
  const args = { action: "read", path: "a.txt" };
  const client = {
    chat: { completions: { create: async (body: any) => {
      const { text, call } = next(body);
      return [
        ...pieces(text).map((content) => ({ choices: [{ delta: { content }, finish_reason: null }] })),
        { choices: [{ delta: call ? { tool_calls: [{ index: 0, id: "c" + asked.length, function: { name: "files", arguments: JSON.stringify(args) } }] } : {}, finish_reason: call ? "tool_calls" : "stop" }] },
      ];
    } } },
    responses: { create: async (body: any) => {
      const { text, call } = next(body);
      return [
        ...pieces(text).map((delta) => ({ type: "response.output_text.delta", delta })),
        ...(call ? [{ type: "response.output_item.done", item: { type: "function_call", call_id: "c" + asked.length, name: "files", arguments: JSON.stringify(args) } }] : []),
        { type: "response.completed", response: {} },
      ];
    } },
    beta: { messages: { stream: (body: any) => {
      const { text, call } = next(body);
      const id = "c" + asked.length;
      let onText = (_: string): void => {};
      return {
        on: (name: string, fn: (delta: string) => void) => { if (name === "text") onText = fn; },
        finalMessage: async () => {
          pieces(text).forEach((p) => onText(p));
          return {
            content: [{ type: "text", text }, ...(call ? [{ type: "tool_use", name: "files", id, input: args }] : [])],
            stop_reason: call ? "tool_use" : "end_turn", usage: { input_tokens: 10, output_tokens: 1 },
          };
        },
      };
    } } },
  };
  Object.assign(engine, { getClient: () => client, clientFor: () => client });

  // Una conversación guardada que ya traía una nota de otro arranque.
  engine.loadHistory([{ role: "user", text: "hola", at: 1 }, { role: "assistant", text: `Hola.\n\n${NOTE}`, at: 2 }]);
  const done = () => events.flatMap((e) => (e.type === "message_done" ? [e] : [])).at(-1)!;
  await engine.send("¿Basta con S y −?");
  assert.deepEqual(events.filter((e) => e.type === "error"), []);
  assert.equal(asked.length, 3);
  assert.equal(done().text, "Miro el archivo.\n\nYa está: **S y −** bastan.");
  await engine.send("Sigue");
  assert.equal(done().text, "Otra cosa.");
  assert.doesNotMatch(JSON.stringify(events), LEAK, provider);

  // Si solo escribe una nota, se enseña lo que dice: mejor que una respuesta vacía.
  await engine.send("¿Y ahora?");
  assert.equal(done().text, "Sin cambios en placa ni reglas.");
  assert.doesNotMatch(JSON.stringify(events), /estado_[0-9a-f]{10}/, provider);

  // El modelo tampoco vuelve a verla en lo que ya dijo.
  assert.equal(asked.length, 5);
  assert.match(asked[0], /Hola\./);
  for (const said of asked) assert.doesNotMatch(said, LEAK, provider);
  const shown = events.flatMap((e) => (e.type === "text_delta" ? [e.text] : [])).join("");
  assert.match(shown, /^Miro el archivo\.\s+Ya está: \*\*S y −\*\* bastan\.\s+Otra cosa\.Sin cambios en placa ni reglas\.$/);
  console.log(`ok: ${provider}, ni en pantalla, ni al terminar, ni en lo que relee el modelo`);
}
