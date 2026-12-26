import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { VOICE_CATALOG, type CatalogEntry } from "../src/main/tts/catalog";
import { englishAsSpoken } from "../src/main/tts/english";
import { spanishNumber, spellNumbers } from "../src/main/tts/numbers";
import { forSpeech } from "../src/main/tts/spanish";
import { encodeMetadata, inspectOnnx, parsePiperConfig, piperMetadata, voiceNameFromFile } from "../src/main/tts/piper";
import type { WorkerReply, WorkerRequest } from "../src/main/tts/protocol";
import { LocalVoices, type VoiceProcess } from "../src/main/tts/voices";
import { stripMarkdown } from "../src/renderer/markdown";
import { measure, speakable, splitUnits, wordTimes } from "../src/renderer/voice-local";
import { localVoiceName, parseLocalVoice } from "../src/shared/local-voice";

const root = process.env.LEMO_TEST_DIR!;
let step = "";
const ok = (name: string): void => console.log(`ok: ${name}`);

// ---------- Archivos de prueba ----------

const field = (tag: number, body: Buffer): Buffer => {
  const varint = (n: number): number[] => (n > 127 ? [(n & 127) | 128, ...varint(n >>> 7)] : [n]);
  return Buffer.concat([Buffer.from([...varint(tag * 8 + 2), ...varint(body.length)]), body]);
};
/** Un ModelProto mínimo con esas entradas. */
const onnx = (inputs: string[]): Buffer =>
  Buffer.concat([Buffer.from([8, 8]), field(7, Buffer.concat([field(2, Buffer.alloc(300)), ...inputs.map((n) => field(11, field(1, Buffer.from(n))))]))]);
const PIPER_INPUTS = ["input", "input_lengths", "scales"];
const symbols = Object.fromEntries([..."_^$ abcdefghij"].map((c, i) => [c, [i]]));
const config = (extra: object = {}): string =>
  JSON.stringify({ audio: { sample_rate: 22050 }, espeak: { voice: "es-419" }, language: { code: "es_MX" }, phoneme_type: "espeak", phoneme_id_map: symbols, num_speakers: 1, speaker_id_map: {}, ...extra });

// ---------- Formato Piper ----------

{
  const model = onnx(PIPER_INPUTS);
  const c = parsePiperConfig(config());
  assert.deepEqual([c.sampleRate, c.espeak, c.lang, c.speakers], [22050, "es-419", "es-MX", ["Voz 1"]]);
  assert.ok(c.tokens.startsWith("_ 0\n^ 1\n$ 2\n  3\na 4\n"), "el espacio también es un sonido");
  const ready = Buffer.concat([model, piperMetadata(model, c)]);
  const { inputs, metadata } = inspectOnnx(ready);
  assert.deepEqual(inputs, PIPER_INPUTS);
  assert.deepEqual(Object.fromEntries(metadata), { model_type: "vits", comment: "piper", language: "es-MX", voice: "es-419", has_espeak: "1", n_speakers: "1", sample_rate: "22050" });
  assert.equal(piperMetadata(ready, c).length, 0, "una voz ya preparada no se toca");
  assert.equal(encodeMetadata({ x: "ñ".repeat(200) }).length > 400, true);

  const two = parsePiperConfig(config({ num_speakers: 2, speaker_id_map: { M: 0, F: 1 } }));
  assert.deepEqual(two.speakers, ["M", "F"]);
  piperMetadata(model, two);
  assert.equal(two.speakers.length, 1, "sin entrada «sid» el modelo solo tiene un hablante");

  assert.throws(() => piperMetadata(onnx(["input_ids"]), c), /no es una voz Piper/);
  for (const bad of [Buffer.from("hola, esto no es un modelo"), model.subarray(0, model.length - 40), Buffer.alloc(0), Buffer.from("PK\u0003\u0004zip")]) {
    assert.throws(() => piperMetadata(bad, c), /no es un modelo ONNX válido/);
  }
  assert.throws(() => parsePiperConfig("{"), /JSON válido/);
  assert.throws(() => parsePiperConfig("[]"), /no es de una voz Piper/);
  assert.throws(() => parsePiperConfig(config({ phoneme_type: "pinyin" })), /no admite/);
  assert.throws(() => parsePiperConfig(config({ espeak: { voice: "../../x" } })), /idioma/);
  assert.throws(() => parsePiperConfig(config({ audio: { sample_rate: 5 } })), /frecuencia/);
  assert.throws(() => parsePiperConfig(config({ num_speakers: 1e9 })), /hablantes/);
  ok("voces Piper: configuración, tabla de sonidos, metadatos y archivos que no lo son");

  assert.equal(voiceNameFromFile("es_MX-cortana-19669-epoch-high.onnx"), "Cortana");
  assert.equal(voiceNameFromFile("es_ES-glados-medium.onnx"), "Glados");
  assert.equal(voiceNameFromFile("miku_espanol.onnx"), "Miku espanol");
  assert.equal(voiceNameFromFile("es_AR-daniela-x_low.onnx"), "Daniela");
  assert.equal(voiceNameFromFile(".onnx"), "Voz importada");
  assert.deepEqual(parseLocalVoice(localVoiceName("supertonic-3", 7)), { id: "supertonic-3", speaker: 7 });
  assert.deepEqual(parseLocalVoice("local:es_MX-cortana"), { id: "es_MX-cortana", speaker: 0 });
  for (const other of ["", "Microsoft Sabina - Spanish (Mexico)", "local:", "local:../x", "local:a#-1"]) assert.equal(parseLocalVoice(other), null);
  ok("nombres de las voces");
}

// ---------- Cifras (Supertonic) ----------

{
  const cases: [number, string][] = [[0, "cero"], [21, "veintiuno"], [31, "treinta y uno"], [100, "cien"], [101, "ciento uno"], [999, "novecientos noventa y nueve"], [1000, "mil"], [1250, "mil doscientos cincuenta"], [21000, "veintiún mil"], [2026, "dos mil veintiséis"], [1_000_000, "un millón"], [2_300_001, "dos millones trescientos mil uno"], [31_000_000, "treinta y un millones"]];
  for (const [n, words] of cases) assert.equal(spanishNumber(n), words);
  const texts: [string, string][] = [
    ["Son las 8:30 y tienes 3 correos.", "Son las ocho y treinta y tienes 3 correos."],
    ["A las 13:00 o a la 1:05.", "A las trece en punto o a la una y cinco."],
    ["Costó 1.250 €, un 25 % menos.", "Costó mil doscientos cincuenta euros, un veinticinco por ciento menos."],
    ["1 € o 21 €, 3,5 km y 3.14.", "un euro o veintiún euros, tres coma cinco km y tres punto catorce."],
    ["En 2026, con 12 fotos.", "En dos mil veintiséis, con 12 fotos."],
    // Fechas, versiones, códigos y cronos se quedan como estaban.
    ["El 21/12/2026, versión 0.1.90, H264, 1:02:03.", "El 21/12/2026, versión 0.1.90, H264, 1:02:03."],
    ["Código 0045.", "Código cero cero cuatro cinco."],
  ];
  for (const [input, output] of texts) assert.equal(spellNumbers(input), output);
  ok("cifras en palabras: horas, precios, porcentajes y decimales");
}

// ---------- Texto listo para leer ----------

{
  const texts: [string, string][] = [
    // Fechas, horas, rangos y ordinales.
    ["El 21/12/2026 a las 8:30, del 10-20 de enero.", "El 21 de diciembre de 2026 a las 8 y 30, del 10 al 20 de enero."],
    ["Es a la 1:00 p. m. en la sala. Nos vemos a las 8:00 a. m.", "Es a la una pe eme en la sala. Nos vemos a las 8 a eme."],
    ["El 45/13/2026, 16:9, 1:02:03 y 300-123-4567.", "El 45/13/2026, 16:9, 1:02:03 y 300-123-4567."],
    ["El 3/4 y el lunes 21/12, con 3/4 de taza. GPT-5 v2.1.", "El 3 de abril y el lunes 21 de diciembre, con tres cuartos de taza. GPT 5 versión 2.1."],
    // Precios: con miles son pesos; sin ellos, dólares.
    ["Costó $1.250, US$ 30 o $9.99.", "Costó 1.250 pesos, 30 dólares o 9 dólares con 99."],
    ["$3 millones, 50.000 COP y 1 €.", "3 millones de pesos, 50.000 pesos y un euro."],
    // Unidades: solo tras un número.
    ["Mide 20 cm, pesa 1 kg y tarda 1 h.", "Mide 20 centímetros, pesa un kilo y tarda una hora."],
    ["Ocupa 3,2 GB a 5 MB/s, 30 °C. Plan B, m y s.", "Ocupa 3,2 gigas a 5 megas por segundo, 30 grados. Plan B, m y s."],
    // Siglas que sonaban a palabra; las palabras en mayúsculas se quedan.
    ["La IA, la UI, un USB y dos URLs. NO, YA. Siglo XXI.", "La i a, la u i, un u ese be y dos u erre ele. NO, YA. Siglo XXI."],
    // Abreviaturas y símbolos.
    ["El Sr. Pérez, p. ej., etc. Aprox. 5 uds.", "El señor Pérez, por ejemplo, etcétera. Aproximadamente 5 unidades."],
    ["A → B, x = y, uno/dos y ~5.", "A, B, x igual a y, uno dos y aproximadamente 5."],
    // Direcciones, rutas y archivos.
    ["Mira https://bonsalia.com.co/blog/post?x=1. Ya está.", "Mira bonsalia punto com punto co. Ya está."],
    ["Está en C:\\Users\\Ana\\informe.pdf.", "Está en informe punto pdf."],
    // Inglés, sin tocar lo que también es español.
    ["Descargué el update de Windows y el driver.", "Descargué el ápdeit de wíndous y el dráiver."],
    ["Él resume la nota base con el son y el pie.", "Él resume la nota base con el son y el pie."],
    ["Usa OneDrive y pushea el commit.", "Usa wan draiv y puchea el komit."],
    ["", ""],
  ];
  for (const [input, output] of texts) assert.equal(forSpeech(input), output);
  assert.equal(forSpeech("El update pesa 20 MB.", false), "El update pesa 20 megas.");
  for (const word of "mesa locales planes sean finales miles morales capaz once red come pie son sin base nota resume personal usual".split(" ")) assert.equal(englishAsSpoken(word), null, word);
  assert.equal(englishAsSpoken("Backups"), "bákaps");
  assert.equal(stripMarkdown("## Fotos\n\nEncontré:\n- **dos** repetidas\n- una `rota`\n\nLas\nborro. ¿[Sí](https://x.y)?"), "Fotos. Encontré: dos repetidas. una rota. Las borro. ¿Sí?");
  assert.equal(stripMarkdown("| Mes | Total |\n|---|---:|\n| Enero | 5 |\n\n---\n> Listo ✅\n1. Abre"), "Mes, Total. Enero, 5. Listo ✅. Abre");
  ok("texto para leer: fechas, precios, unidades, siglas, rutas, listas e inglés");
}

// ---------- Frases, palabras y volumen ----------

{
  const texts = [
    "¡Hola! Soy Lemo. ¿Qué tal, Sr. Pérez? Son las 8:30 y cuesta 1.250 € 😀.",
    "Una frase muy larga, con comas por en medio, para que se tenga que partir en dos trozos parecidos, porque si no tardaría demasiado en empezar a sonar la primera vez que se lee.",
    "palabra ".repeat(60),
    "👍",
    "Listo. 🎉🎉",
    "x".repeat(400),
  ];
  for (const t of texts) {
    const units = splitUnits(t);
    assert.equal(units.join(""), t, "no se pierde ni se repite texto");
    if (t.includes(" ")) for (const u of units) assert.ok(u.length <= 280, `frase demasiado larga: ${u.length}`);
  }
  assert.ok(splitUnits(texts[0]!)[0]!.startsWith("¡Hola! Soy Lemo."), "«¡Hola!» no se lee suelto");
  assert.ok(!splitUnits(texts[0]!).some((u) => /8:$|1\.$/.test(u.trim())), "ni las horas ni los números se parten");
  assert.equal(splitUnits("Habla con el Sr. Pérez a las 8:30 a. m. y vuelve pronto. Es la segunda frase.").length, 2, "las abreviaturas no cortan la frase");
  assert.equal(speakable("Listo 👍🏽 ¡ya! 🇪🇸"), "Listo ¡ya!");
  assert.equal(speakable("👍 …"), "");
  assert.equal(speakable("Tengo 3 correos"), "Tengo 3 correos");

  const words = wordTimes("Hola, tienes 25 correos.", 2);
  assert.deepEqual(words.map((w) => "Hola, tienes 25 correos.".slice(w.start, w.end)), ["Hola,", "tienes", "25", "correos."]);
  assert.equal(words[0]!.at, 0);
  for (let i = 1; i < words.length; i++) assert.ok(words[i]!.at > words[i - 1]!.at && words[i]!.at < 2);
  assert.deepEqual(wordTimes("…", 1), []);

  const samples = new Float32Array(22050);
  for (let i = 5000; i < 15000; i++) samples[i] = 0.5 * Math.sin(i / 10);
  const m = measure(samples, 22050);
  assert.ok(m.from > 3500 && m.from <= 5000 && m.to >= 15000 && m.to < 16500, `recorte ${m.from}-${m.to}`);
  assert.ok(Math.abs(m.rms - 0.354) < 0.02 && Math.abs(m.peak - 0.5) < 0.01);
  assert.deepEqual(measure(new Float32Array(1000), 22050), { from: 0, to: 0, rms: 0, peak: 0 });
  ok("reparto en frases, momento de cada palabra y volumen");
}

// ---------- Gestor, con un proceso de voz falso ----------

interface Fake extends VoiceProcess {
  requests: WorkerRequest[];
  dead: boolean;
}
let fakes: Fake[] = [];
let behave: (r: WorkerRequest) => WorkerReply | "crash" | "wait" = (r) => ({ id: r.id, samples: new Float32Array(16000).fill(0.1), sampleRate: 16000 });
const normal = behave;
/** Mientras no se cumpla, el proceso falso no contesta. */
let gate: Promise<void> = Promise.resolve();
const start = (): VoiceProcess => {
  let reply: (r: WorkerReply) => void = () => undefined;
  let exit: () => void = () => undefined;
  const fake: Fake = {
    requests: [],
    dead: false,
    send(r) {
      fake.requests.push(r);
      setTimeout(async () => {
        await gate;
        const out = behave(r);
        if (out === "crash") {
          fake.dead = true;
          exit();
        } else if (out !== "wait" && !fake.dead) reply(out);
      }, 5);
    },
    onReply: (cb) => void (reply = cb),
    onExit: (cb) => void (exit = cb),
    kill: () => {
      fake.dead = true;
      setTimeout(exit, 1);
    },
  };
  fakes.push(fake);
  return fake;
};
const leftovers = (dir: string): string[] => readdirSync(dir).filter((n) => n.startsWith(".tmp-"));

{
  const dir = path.join(root, "voces");
  const files = path.join(root, "archivos ñ");
  mkdirSync(files, { recursive: true });
  const model = path.join(files, "es_MX-cortana-19669-epoch-high.onnx");
  writeFileSync(model, onnx(PIPER_INPUTS));
  assert.equal(LocalVoices.configFor(model), null);
  writeFileSync(`${model}.json`, "\uFEFF" + config());
  assert.equal(LocalVoices.configFor(model), `${model}.json`);

  let changes = 0;
  const voices = new LocalVoices({ dir, espeakDir: "espeak", start, onChange: () => changes++, catalog: [] });
  assert.deepEqual(await voices.state(), { available: true, voices: [], catalog: [] });
  const cortana = await voices.importPiper(model, `${model}.json`);
  assert.deepEqual([cortana.name, cortana.lang, cortana.imported, cortana.speakers], ["Cortana", "es-MX", true, ["Voz 1"]]);
  assert.ok(changes > 0 && leftovers(dir).length === 0);
  assert.equal(inspectOnnx(readFileSync(path.join(dir, cortana.id, "model.onnx"))).metadata.get("comment"), "piper");
  assert.equal(inspectOnnx(readFileSync(model)).metadata.size, 0, "el archivo del usuario no se toca");
  const again = await voices.importPiper(model, `${model}.json`);
  assert.deepEqual([again.name, (await voices.state()).voices.length], ["Cortana (2)", 2]);
  ok("importar una voz: se copia, se prueba y no pisa otra con el mismo nombre");

  step = "importar algo que no sirve";
  const bad = path.join(files, "mala.onnx");
  writeFileSync(bad, "no soy un modelo");
  await assert.rejects(voices.importPiper(bad, `${model}.json`), /no es un modelo ONNX válido/);
  behave = () => "crash";
  await assert.rejects(voices.importPiper(model, `${model}.json`), /La voz no funciona: el motor de voz se cerró/);
  behave = (r) => ({ id: r.id, samples: new Float32Array(16000).fill(Number.NaN), sampleRate: 16000 });
  await assert.rejects(voices.importPiper(model, `${model}.json`), /no produce sonido/);
  behave = normal;
  assert.deepEqual([(await voices.state()).voices.length, leftovers(dir).length], [2, 0]);
  ok("una voz dañada no se instala ni deja restos");

  step = "leer";
  fakes = [];
  const ref = { id: cortana.id, speaker: 9 };
  const audio = await voices.speak(ref, "Hola", 1.2);
  assert.equal(audio!.samples.length, 16000);
  assert.deepEqual([fakes[0]!.requests[0]!.speaker, fakes[0]!.requests[0]!.speed], [0, 1.2], "un hablante que no existe pasa a ser el primero");
  let open = (): void => undefined;
  gate = new Promise((r) => (open = r));
  const a = voices.speak(ref, "uno", 1);
  while (!fakes[0]!.requests.some((r) => r.text === "Uno.")) await new Promise((r) => setTimeout(r, 1));
  const [b, c] = [voices.speak(ref, "dos", 1), voices.speak(ref, "tres", 1)];
  voices.cancel();
  const d = voices.speak(ref, "cuatro", 1);
  open();
  const results = await Promise.all([a, b, c, d]);
  assert.ok(results[0] && !results[1] && !results[2] && results[3], "lo cancelado no se lee y lo nuevo sí");
  assert.deepEqual(fakes[0]!.requests.map((r) => r.text), ["Hola.", "Uno.", "Cuatro."]);
  ok("leer, y cancelar lo que esperaba turno");

  const importing = voices.importPiper(model, `${model}.json`);
  voices.cancel();
  const third = await importing;
  ok("cancelar una lectura no estropea una importación");

  behave = () => "crash";
  await assert.rejects(voices.speak(ref, "Hola", 1), /se cerró/);
  behave = normal;
  assert.ok(await voices.speak(ref, "Hola otra vez", 1), "tras una caída, la siguiente frase arranca otro proceso");
  const before = fakes.length;
  await voices.speak({ id: again.id, speaker: 0 }, "Otra voz", 1);
  assert.ok(fakes.length === before + 1 && fakes[before - 1]!.dead, "al cambiar de voz se cierra el proceso anterior");
  ok("el motor se recupera de una caída y no acumula voces en memoria");

  await voices.remove(again.id);
  await voices.remove(third.id);
  assert.deepEqual((await voices.state()).voices.map((v) => v.id), [cortana.id]);
  await assert.rejects(voices.speak({ id: again.id, speaker: 0 }, "Hola", 1), /ya no está instalada/);
  await assert.rejects(voices.remove("../archivos ñ"), /no está instalada/);
  mkdirSync(path.join(dir, ".tmp-resto"));
  await voices.cleanUp();
  assert.equal(leftovers(dir).length, 0);
  voices.dispose();
  const none = new LocalVoices({ dir, espeakDir: "", start: null, catalog: [] });
  assert.equal((await none.state()).available, false);
  await assert.rejects(none.speak(ref, "Hola", 1), /no incluye el motor/);
  ok("borrar voces, restos de instalaciones y Lemo sin motor de voz");
}

// ---------- Descargas ----------

{
  step = "descargas";
  const model = Buffer.concat([onnx(PIPER_INPUTS), field(20, Buffer.alloc(300_000, 7))]);
  const json = Buffer.from(config());
  const server = createServer((req, res) => {
    if (req.url === "/no") return void res.writeHead(404).end();
    if (req.url === "/json") return void res.end(json);
    if (req.url === "/corto") return void res.end(model.subarray(0, 1000));
    if (req.url === "/lento") return void res.write(model.subarray(0, 1000));
    res.end(model);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const sha256 = createHash("sha256").update(model).digest("hex");
  const entry = (id: string, url: string, sha = sha256): CatalogEntry => ({
    id, name: id, detail: "", lang: "es-ES", license: "CC0", engine: "piper",
    files: [{ url: base + url, name: "model.onnx", bytes: model.length, sha256: sha }, { url: `${base}/json`, name: "config.json", bytes: json.length }],
  });
  const dir = path.join(root, "descargas");
  const voices = new LocalVoices({ dir, espeakDir: "", start, catalog: [entry("buena", "/ok"), entry("falta", "/no"), entry("corta", "/corto"), entry("cambiada", "/ok", "0".repeat(64)), entry("lenta", "/lento")] });
  const good = await voices.download("buena");
  assert.deepEqual([good.id, good.imported], ["buena", false]);
  assert.deepEqual((await voices.state()).catalog.find((c) => c.id === "buena"), { id: "buena", name: "buena", detail: "", license: "CC0", bytes: model.length + json.length, installed: true, progress: null });
  await assert.rejects(voices.download("falta"), /HTTP 404/);
  await assert.rejects(voices.download("corta"), /incompleta/);
  await assert.rejects(voices.download("cambiada"), /no es la esperada/);
  await assert.rejects(voices.download("otra"), /no está en el catálogo/);
  const slow = voices.download("lenta");
  slow.catch(() => undefined);
  await assert.rejects(voices.download("lenta"), /ya se está descargando/);
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(typeof (await voices.state()).catalog.find((c) => c.id === "lenta")!.progress, "number");
  voices.cancelDownload("lenta");
  await assert.rejects(slow, /Descarga cancelada/);
  assert.deepEqual([(await voices.state()).voices.map((v) => v.id), leftovers(dir)], [["buena"], []]);
  voices.dispose();
  server.closeAllConnections();
  server.close();
  for (const c of VOICE_CATALOG) {
    for (const f of c.files) assert.match(f.url, /^https:\/\/huggingface\.co\/[^/]+\/[^/]+\/resolve\/[0-9a-f]{40}\//);
    for (const f of c.files.filter((x) => /\.(onnx|bin)$/.test(x.name))) assert.match(f.sha256!, /^[0-9a-f]{64}$/);
  }
  assert.equal(new Set(VOICE_CATALOG.map((c) => c.id)).size, VOICE_CATALOG.length);
  ok("descargas: correcta, inexistente, cortada, cambiada y cancelada");
}

// ---------- Motor real (con una voz de verdad) ----------

const real = process.env.LEMO_TEST_VOICE;
if (real) {
  step = "motor real";
  const engine = (): VoiceProcess => {
    const p = fork(path.join(root, "worker.cjs"), [process.env.LEMO_TEST_ADDON!], { serialization: "advanced", stdio: ["ignore", "ignore", "ignore", "ipc"] });
    return { send: (r) => void p.send(r), onReply: (cb) => void p.on("message", (m) => cb(m as WorkerReply)), onExit: (cb) => void p.on("exit", cb), kill: () => void p.kill() };
  };
  const voices = new LocalVoices({ dir: path.join(root, "real ñ á"), espeakDir: process.env.LEMO_TEST_ESPEAK!, start: engine, catalog: [] });
  const t0 = performance.now();
  const v = await voices.importPiper(real, LocalVoices.configFor(real)!);
  const t1 = performance.now();
  await voices.prepare({ id: v.id, speaker: 0 });
  const t2 = performance.now();
  const audio = (await voices.speak({ id: v.id, speaker: 0 }, "Hola, he terminado de revisar tus archivos.", 1))!;
  const t3 = performance.now();
  const seconds = audio.samples.length / audio.sampleRate;
  assert.ok(seconds > 1 && seconds < 8 && measure(audio.samples, audio.sampleRate).rms > 0.01);
  const fast = (await voices.speak({ id: v.id, speaker: 0 }, "Hola, he terminado de revisar tus archivos.", 2))!;
  assert.ok(fast.samples.length < audio.samples.length * 0.75, "la velocidad cambia la duración");
  // Un modelo con la cabecera correcta y el contenido inventado cierra el proceso, no Lemo.
  const broken = path.join(root, "rota.onnx");
  writeFileSync(broken, onnx(PIPER_INPUTS));
  await assert.rejects(voices.importPiper(broken, LocalVoices.configFor(real)!), /La voz no funciona/);
  assert.ok(await voices.speak({ id: v.id, speaker: 0 }, "Sigo aquí.", 1));
  await voices.remove(v.id);
  voices.dispose();
  ok(`motor real con «${v.name}»: importar ${Math.round(t1 - t0)} ms, cargar ${Math.round(t2 - t1)} ms, ${Math.round(t3 - t2)} ms para ${seconds.toFixed(1)} s de voz`);
}

process.on("exit", (code) => code && console.error(`Falló en: ${step}`));
console.log("Voces de Lemo: todo bien.");
process.exit(0);
