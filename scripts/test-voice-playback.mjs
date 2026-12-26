// Lectura con las voces de Lemo en una ventana oculta y silenciada de Electron: cola, pausa, salto, tono,
// boca y fallos. El motor es falso (tonos); el de verdad se prueba en test-voices.mjs.
// Uso: node scripts/test-voice-playback.mjs   (antes, npm run build)
import { build } from "esbuild";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import electron from "electron";

const dir = mkdtempSync(join(tmpdir(), "lemo-lectura-"));
try {
  writeFileSync(join(dir, "test.html"), '<!doctype html><meta charset="utf-8"><script src="voice.js"></script>');
  await build({ entryPoints: ["src/renderer/voice.ts"], bundle: true, format: "iife", globalName: "Voice", platform: "browser", outfile: join(dir, "voice.js") });
  writeFileSync(join(dir, "test.cjs"), `
    const { app, BrowserWindow, ipcMain } = require("electron");
    const asked = [];
    let cancelled = 0;
    ipcMain.handle("lemo:speak-local-voice", async (_e, voice, text, speed) => {
      asked.push({ voice, text, speed });
      await new Promise((r) => setTimeout(r, 40));
      if (voice.includes("rota") && !text.startsWith("Bien")) throw new Error("La voz elegida ya no está instalada.");
      const rate = 16000, n = Math.round((text.length * 0.02 / speed) * rate), samples = new Float32Array(n + rate * 0.4);
      for (let i = 0; i < n; i++) samples[i + rate * 0.2] = 0.2 * Math.sin(i / 8);
      return { samples: samples.buffer, sampleRate: rate };
    });
    ipcMain.on("lemo:cancel-local-voice", () => cancelled++);
    ipcMain.handle("test:asked", () => ({ asked: asked.splice(0), cancelled }));
    app.whenReady().then(async () => {
      const win = new BrowserWindow({ show: false, webPreferences: { preload: ${JSON.stringify(resolve("dist/preload.js"))}, backgroundThrottling: false } });
      win.webContents.on("console-message", (e) => console.log(e.message));
      await win.loadFile(__dirname + "/test.html");
      await win.webContents.executeJavaScript(${JSON.stringify("(" + check.toString() + ")()")});
      const { asked: all, cancelled: c } = { asked, cancelled };
      const pitched = all.find((a) => a.text.startsWith("Con otro tono"));
      if (Math.abs(pitched.speed - 1 / 1.25) > 0.01) throw Error("El tono no se compensa con la velocidad: " + pitched.speed);
      if (all.some((a) => /[\\u{1F300}-\\u{1FAFF}]/u.test(a.text))) throw Error("Se pidió leer un emoji");
      if (c === 0) throw Error("Callar no descarta lo pendiente en el motor");
      app.exit(0);
    }).catch((e) => { console.error(e); app.exit(1); });
  `);
  const run = spawnSync(electron, ["--mute-audio", "--user-data-dir=" + dir, join(dir, "test.cjs")], { stdio: "inherit", timeout: 60000, windowsHide: true });
  if (run.status !== 0) throw run.error ?? new Error("Falló la prueba de lectura");
} finally {
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}

async function check() {
  const V = globalThis.Voice;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const must = (cond, what) => { if (!cond) throw Error(what); };
  const until = async (cond, what, ms = 15000) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(10)) if (cond()) return;
    throw Error("No llegó: " + what);
  };
  let log = [], words = [], text = "";
  const reset = () => { log = []; words = []; text = ""; };
  V.setSpeechListener({ onStart: () => log.push("empieza"), onWord: (w) => words.push(w), onText: (t) => (text += t), onEnd: () => log.push("acaba") });
  const windows = [];
  speechSynthesis.speak = (u) => { windows.push(u.text); setTimeout(() => { u.onstart?.(); u.onend?.(); }, 20); };
  const opts = { voiceName: "local:prueba#2", rate: 1, pitch: 1 };

  const message = "Hola, he terminado de revisarlo todo 🎉. Tienes 3 fotos repetidas en la carpeta.";
  V.speak(message, opts, { onStart: () => log.push("1"), onEnd: () => log.push("fin 1") });
  V.speakQueued("Este es el segundo mensaje.", opts, { onStart: () => log.push("2"), onEnd: () => log.push("fin 2") });
  must(V.isSpeaking() && V.queuedSpeech() === 1 && !V.speechIdle(), "hay una lectura y otra en cola");
  await until(() => V.speechIdle(), "el fin de los dos mensajes");
  must(log.join() === "1,empieza,fin 1,acaba,2,empieza,fin 2,acaba", "orden de los avisos: " + log);
  must(text === message + "Este es el segundo mensaje.", "el texto llega entero y una vez: " + text);
  must(words.length >= 16 && words[0] === "Hola,", "la boca sigue las palabras: " + words.length);
  console.log("ok: dos mensajes seguidos, con todas sus palabras y emojis");

  reset();
  V.speak("Una frase larga para poder pararla a la mitad y seguir después donde estaba, sin repetir nada.", opts);
  await until(() => words.length >= 3, "que empiece");
  V.pauseSpeech();
  await sleep(150);
  const at = words.length;
  await sleep(500);
  must(words.length === at && V.isSpeaking(), "en pausa no avanza");
  V.resumeSpeech();
  await until(() => V.speechIdle(), "el fin tras la pausa");
  must(words.length === 17 && log.join() === "empieza,acaba", "sigue donde estaba: " + words.length);
  console.log("ok: pausar y seguir donde iba (interrupciones en las llamadas)");

  reset();
  V.speak("Mensaje largo que se va a saltar enseguida porque ya no interesa escucharlo entero.", opts, { onEnd: () => log.push("saltado") });
  V.speakQueued("Y este sí se escucha.", opts, { onEnd: () => log.push("oído") });
  await until(() => words.length >= 2, "que empiece el que se salta");
  V.skipSpeech();
  await until(() => V.speechIdle(), "el fin tras saltar");
  must(log.join() === "empieza,saltado,acaba,empieza,oído,acaba" && text.endsWith("Y este sí se escucha."), "saltar: " + log);
  reset();
  V.speak("Esto se corta en seco.", opts, { onEnd: () => log.push("cortado") });
  V.speakQueued("Esto no llega a sonar.", opts, { onEnd: () => log.push("no") });
  await sleep(120);
  V.pauseSpeech();
  V.cancelSpeech();
  must(V.speechIdle() && log.at(-2) === "cortado" && !log.includes("no"), "cancelar calla y vacía la cola: " + log);
  V.speak("Con otro tono, tras una pausa.", { ...opts, pitch: 1.25 });
  await until(() => V.speechIdle(), "una lectura nueva nunca empieza en pausa");
  console.log("ok: saltar, cancelar y volver a hablar");

  reset();
  V.speak("Bien leída esta primera frase. Aquí falla la voz de repente.", { ...opts, voiceName: "local:rota" }, { onEnd: () => log.push("fin") });
  await until(() => V.speechIdle(), "el fin con la voz de Windows");
  must(windows.join() === "Aquí falla la voz de repente." && log.join() === "empieza,fin,acaba", "sigue Windows con el resto: " + windows + " / " + log);
  reset();
  let error = "";
  V.speak("Prueba en Ajustes.", { ...opts, voiceName: "local:rota" }, { onError: (m) => (error = m), onEnd: () => log.push("fin") });
  await until(() => V.speechIdle(), "el fin de la prueba fallida");
  must(error === "La voz elegida ya no está instalada." && windows.length === 1, "al probar una voz se dice el fallo: " + error);
  console.log("ok: si la voz falla, sigue la de Windows; en la prueba de Ajustes se explica");
}
