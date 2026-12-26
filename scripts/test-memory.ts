// Pruebas de la memoria: proyectos, lo que llega al prompt y la búsqueda por significado. Las ejecuta
// scripts/test-memory.mjs. Los recuerdos son inventados.
import assert from "node:assert/strict";
import { likeness, meaningOf, rank } from "../src/main/memory/meaning";
import { memoryPromptSection, runMemoryCall, searchMemories } from "../src/main/memory/tool";
import { MAX_MEMORIES, type IMemory } from "../src/main/memory/types";
import { projectName, splitProject, withProject } from "../src/shared/memory";
import type { MemoryItem } from "../src/shared/types";

let passed = 0;
const failures: string[] = [];
async function test(name: string, fn: () => void | Promise<void>): Promise<void> {
  try {
    await fn();
    passed++;
  } catch (err) {
    failures.push(`${name}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

class Memory implements IMemory {
  items: MemoryItem[] = [];
  private n = 0;
  constructor(texts: string[] = []) {
    for (const text of texts) void this.add(text);
  }
  list = () => structuredClone(this.items);
  async add(text: string) {
    const same = this.items.find((m) => m.text === text);
    if (same) return same;
    const item = { id: `m${++this.n}`, text, createdAt: this.n, updatedAt: this.n };
    this.items.push(item);
    return item;
  }
  async update(id: string, text: string) {
    const item = this.items.find((m) => m.id === id);
    if (!item) throw new Error(`No existe el recuerdo ${id}.`);
    item.text = text;
    return item;
  }
  async remove(id: string) {
    this.items = this.items.filter((m) => m.id !== id);
  }
  async clear() {
    this.items = [];
  }
}
const listed = (section: string) => section.slice(section.indexOf("Lo que recuerdas ahora:"));

// ---------- Proyectos ----------

await test("el proyecto va y vuelve en el texto", () => {
  assert.deepEqual(splitProject("[Mi Web] Usa Divi"), { project: "Mi Web", text: "Usa Divi" });
  assert.deepEqual(splitProject("Se llama Ana"), { project: null, text: "Se llama Ana" });
  assert.deepEqual(splitProject("[sin cierre"), { project: null, text: "[sin cierre" });
  assert.deepEqual(splitProject("[] nada"), { project: null, text: "[] nada" });
  assert.equal(withProject("Tienda", " Vende telas "), "[Tienda] Vende telas");
  assert.equal(projectName("  [Tienda]  "), "Tienda");
  assert.equal(projectName("[]"), null);
});

await test("herramienta: guardar, cambiar y buscar en un proyecto", async () => {
  const m = new Memory(["Se llama Ana"]);
  const call = (input: Record<string, unknown>) => runMemoryCall(m, input, true);
  await call({ action: "save", text: "La web usa WordPress", project: "Bonsalia" });
  await call({ action: "save", text: "Los clientes son bancos", project: "BONSALIA" });
  await call({ action: "save", text: "El servidor está en Alemania", project: "Zumbi" });
  assert.deepEqual(m.items.map((i) => i.text), ["Se llama Ana", "[Bonsalia] La web usa WordPress", "[Bonsalia] Los clientes son bancos", "[Zumbi] El servidor está en Alemania"]);
  await call({ action: "update", id: "m2", text: "La web usa Divi" });
  assert.equal(m.items[1].text, "[Bonsalia] La web usa Divi", "sin project, sigue en el suyo");
  await call({ action: "update", id: "m3", text: "Sus clientes son bancos", project: "" });
  assert.equal(m.items[2].text, "Sus clientes son bancos", "vacío lo vuelve general");
  const all = await call({ action: "search", query: "", project: "bonsalia" });
  assert.match(all.text, /\[m2\] \[Bonsalia\] La web usa Divi$/);
  assert.doesNotMatch(all.text, /Alemania|Ana/);
  assert.match((await call({ action: "search", query: "algo", project: "Otro" })).text, /No hay ningún recuerdo/);
  assert.equal((await call({ action: "search" })).isError, true);
  assert.equal((await call({ action: "save", text: " ", project: "Zumbi" })).isError, true, "sin texto no se guarda");
  assert.equal((await runMemoryCall(m, { action: "search", query: "x" }, false)).isError, true);
});

await test("herramienta: avisa de un recuerdo casi igual, pero no de uno distinto", async () => {
  const m = new Memory(["Prefiere las respuestas cortas y directas", "Su perro se llama Toby"]);
  assert.match((await runMemoryCall(m, { action: "save", text: "Prefiere respuestas cortas y directas" }, true)).text, /Se parece a \[m1\]/);
  assert.doesNotMatch((await runMemoryCall(m, { action: "save", text: "Su gato se llama Luna" }, true)).text, /Se parece/);
  assert.doesNotMatch((await runMemoryCall(m, { action: "save", text: "Prefiere respuestas cortas y directas", project: "Tesis" }, true)).text, /Se parece/);
});

// ---------- Lo que llega al prompt ----------

await test("prompt: pocos recuerdos van todos; los de un proyecto, solo si se habla de él", () => {
  const items = new Memory(["Se llama Ana", "[Bonsalia] La web usa Divi", "[Zumbi] La app se despliega sola"]).list();
  const plain = listed(memoryPromptSection(items, "hola"));
  assert.match(plain, /- \[m1\] Se llama Ana/);
  assert.doesNotMatch(plain, /Divi|despliega/);
  assert.match(plain, /Otros proyectos .*Bonsalia \(1\), Zumbi \(1\)\./);
  const about = listed(memoryPromptSection(items, "Cambia el pie de página de BONSALIA, por favor"));
  assert.match(about, /Del proyecto Bonsalia:\n- \[m2\] La web usa Divi/);
  assert.doesNotMatch(about, /despliega/);
  assert.match(listed(memoryPromptSection([], "hola")), /Aún no recuerdas nada/);
  const app = new Memory(["[Zumbi App] Usa Laravel", "[C#] Prefiere var"]).list();
  assert.match(listed(memoryPromptSection(app, "mejora la app de Zumbi")), /Usa Laravel/);
  assert.doesNotMatch(listed(memoryPromptSection(app, "mejora la app, por c")), /Usa Laravel|Prefiere var/);
});

const fillers = Array.from({ length: 300 }, (_, i) => {
  const things = ["la lámpara", "el sofá", "una mesa", "el paraguas", "la alfombra", "un reloj"];
  const colors = ["roja", "verde", "gris", "blanca", "marrón"];
  return `Compró ${things[i % 6]} ${colors[i % 5]} número ${i}`;
});

await test("prompt: con muchos, van los primeros, los últimos y los que vienen al caso", () => {
  const items = new Memory(["Se llama Ana", ...fillers.slice(0, 150), "Su canario se llama Piolín", ...fillers.slice(150)]).list();
  const text = listed(memoryPromptSection(items, "¿Cómo se llama mi pájaro?"));
  assert.match(text, /Se llama Ana/);
  assert.match(text, /Piolín/, "elige el del pájaro entre 300");
  assert.match(text, /número 299/);
  assert.equal(text.split("\n").filter((l) => l.startsWith("- ")).length, 200);
  assert.match(text, /Hay 102 más que no ves aquí: usa search/);
  const few = new Memory(["Es alérgica a los cacahuetes", ...fillers.slice(0, 190)]).list();
  assert.match(listed(memoryPromptSection(few, "¿Qué ceno hoy?")), /cacahuetes/, "hasta 200, no se deja ninguno fuera");
});

// ---------- Búsqueda por significado ----------

/** No se usaron para ajustar la tabla: [recuerdo, cómo lo pregunta el usuario]. */
const CASES: Array<[string, string]> = [
  ["Su canario se llama Piolín", "¿cómo se llama mi pájaro?"],
  ["Trabaja de enfermera en un hospital", "¿a qué me dedico?"],
  ["Le encanta la pizza con piña", "mi comida favorita"],
  ["Tiene el coche en el taller por los frenos", "la avería de mi carro"],
  ["Su hermano vive en Alemania", "¿tengo familia en Europa?"],
  ["Compra el pan en la panadería de la esquina", "¿dónde consigo mis barras y bollos?"],
  ["Quiere aprender a nadar este verano", "clases en la piscina"],
  ["Se levanta a las seis de la mañana", "¿a qué hora me despierto?"],
  ["Su contraseña del wifi está en la nevera", "la clave de internet"],
  ["Tiene miedo a las arañas", "bichos que me asustan"],
  ["Lee novelas policíacas antes de dormir", "¿qué libros me gustan?"],
  ["Pinta acuarelas los fines de semana", "mi pasatiempo artístico"],
  ["Tiene una reunión con el cliente cada lunes", "mis juntas semanales"],
  ["Usa Photoshop para retocar fotos", "programa para editar imágenes"],
  ["Su abuela vive con ellos", "personas mayores en casa"],
  ["Va a terapia los miércoles", "cita con el psicólogo"],
  ["Tiene la tensión alta", "problemas del corazón"],
  ["Está buscando un piso más grande", "quiero mudarme"],
  ["Le deben tres facturas de octubre", "clientes que no me han pagado"],
  ["Su moto es una Yamaha azul", "¿qué vehículo tengo?"],
  ["Cultiva tomates en el balcón", "mi huerto"],
  ["Prefiere el tren al avión", "¿cómo me gusta viajar?"],
  ["Su equipo es el Atlético Nacional", "el club de fútbol que sigo"],
  ["Imprime piezas en PLA con una Ender 3", "mi impresora tridimensional"],
  ["The backup runs every night at 2", "¿cuándo se hace la copia de seguridad?"],
];

await test("encuentra el recuerdo dicho con otras palabras", () => {
  const m = new Memory(CASES.map(([text]) => text)).list();
  const misses: string[] = [];
  let first = 0;
  let five = 0;
  for (const [text, query] of CASES) {
    const position = rank(query, m, (i) => i.text).findIndex((r) => r.item.text === text) + 1;
    if (position === 1) first++;
    if (position <= 5) five++;
    else misses.push(`${query} (${position})`);
  }
  console.log(`  por significado: ${first}/${CASES.length} el primero, ${five}/${CASES.length} entre los cinco primeros${misses.length ? `; peores: ${misses.join(", ")}` : ""}`);
  assert.ok(five >= CASES.length * 0.76, "acierta poco");
});

await test("los nombres propios, los plurales y las faltas de acento también cuentan", () => {
  const m = new Memory(["Su jefa se llama Xiomara", "El proyecto Zarvox va retrasado", "Guarda las facturas en Drive", "Toma el teléfono con la izquierda"]).list();
  const top = (q: string) => searchMemories(m, q)[0]?.id;
  assert.equal(top("quién es xiomara"), "m1");
  assert.equal(top("zarvox"), "m2");
  assert.equal(top("la factura"), "m3");
  assert.equal(top("telefonos"), "m4");
  assert.deepEqual(searchMemories([], "algo"), []);
});

await test("textos raros no rompen nada", () => {
  for (const text of ["", "   ", "¿?¡!", "12345", "東京 タワー", "a".repeat(5_000)]) {
    const score = likeness(meaningOf(text), meaningOf("Se llama Ana"));
    assert.ok(Number.isFinite(score), text);
  }
});

await test(`con ${MAX_MEMORIES} recuerdos sigue siendo inmediato`, () => {
  const items = new Memory(Array.from({ length: MAX_MEMORIES }, (_, i) => `${fillers[i % 300]} y luego lo guardó en la oficina de Bogotá ${i}`)).list();
  memoryPromptSection(items, "calentar");
  const started = performance.now();
  memoryPromptSection(items, "¿dónde está el sofá de la oficina?");
  const ms = performance.now() - started;
  console.log(`  ${MAX_MEMORIES} recuerdos: ${ms.toFixed(0)} ms`);
  assert.ok(ms < 300, `${ms} ms`);
});

if (failures.length > 0) {
  console.error(`Fallan ${failures.length} de ${passed + failures.length} pruebas:`);
  for (const f of failures) console.error(`  - ${f}`);
  process.exitCode = 1;
} else {
  console.log(`Todas las pruebas de memoria pasan (${passed}).`);
}
