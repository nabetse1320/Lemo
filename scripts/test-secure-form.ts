// Pruebas de los formularios seguros: bóveda, marcadores, tarjeta del host y recogida desde el móvil.
// Uso: node scripts/test-secure-form.mjs
import assert from "node:assert/strict";
import { SecretVault, guardComputer, parseSecureForm } from "../src/main/secure-form";
import { HostSecureForms } from "../src/host/brain/secure-form";
import { HostPhone } from "../src/host/brain/phone";
import { LocalSecureForms } from "../src/main/secure-form-local";

const events: Array<{ sessionId: string; event: Record<string, unknown> }> = [];
const publish = (sessionId: string, event: unknown): void => {
  events.push({ sessionId, event: event as Record<string, unknown> });
};

async function main(): Promise<void> {
  // Validación
  assert.equal(typeof parseSecureForm({ title: "", fields: [] }), "string");
  const spec = parseSecureForm({
    title: "Iniciar sesión en Netflix",
    site: "netflix.com",
    fields: [
      { name: "correo", label: "Correo", kind: "email" },
      { name: "password", label: "Contraseña", kind: "password", secret: false },
      { name: "usuario", label: "Usuario", kind: "text", secret: true },
    ],
  });
  assert.ok(typeof spec !== "string");
  assert.equal(spec.fields[1].secret, true, "las contraseñas siempre son ocultas");

  // Tarjeta → valores → texto para el modelo
  const forms = new HostSecureForms({ publish, log: () => undefined });
  const vault = new SecretVault();
  const tool = forms.forSession("s1", vault);
  const ac = new AbortController();
  const pending = tool.request(spec as unknown as Record<string, unknown>, ac.signal);
  const req = events.find((e) => e.event.type === "secure_form_request");
  assert.ok(req, "publica la tarjeta");
  assert.equal(JSON.stringify(req.event).includes("hunter2"), false);
  assert.equal(forms.list().length, 1);
  const id = req.event.id as string;
  assert.equal(forms.submit({ id: "nooooooo" , values: {} }), false);
  assert.throws(() => forms.submit({ id, values: { correo: 5 } }));
  assert.equal(forms.submit({ id, values: { correo: "ana@x.com", password: "hunter2-secreta", usuario: "ana99" } }), true);
  const res = await pending;
  assert.equal(res.isError, false);
  assert.ok(res.text.includes("ana@x.com"), "lo visible llega tal cual");
  assert.equal(res.text.includes("hunter2-secreta"), false, "la contraseña no llega al modelo");
  assert.equal(res.text.includes("ana99"), false, "lo oculto no llega al modelo");
  assert.equal(forms.list().length, 0);
  assert.ok(events.some((e) => e.event.type === "secure_form_resolved" && e.event.ok === true));
  const pw = `{{secret:${id}.password}}`;
  const user = `{{secret:${id}.usuario}}`;
  assert.ok(res.text.includes(pw) && res.text.includes(user));

  // Bóveda
  assert.deepEqual(vault.resolve(pw), { ok: true, text: "hunter2-secreta", secret: true, password: true });
  assert.equal(vault.resolve(`x ${pw}`).ok, false, "la contraseña va sola");
  const u = vault.resolve(`hola ${user}`);
  assert.ok(u.ok && u.text === "hola ana99" && !u.password);
  assert.equal(vault.resolve("{{secret:zzzzzzzz.password}}").ok, false);
  assert.equal(vault.scrub("Escrito hunter2-secreta y ana99"), `Escrito ${pw} y ${user}`);

  // computer type: escribe lo oculto que no es contraseña, nunca contraseñas
  const typed: string[] = [];
  const fake = {
    execute: async (name: string, input: Record<string, unknown>) => {
      typed.push(String(input.text));
      return `Escribí «${String(input.text)}»`;
    },
    describe: () => "x",
  };
  const guarded = guardComputer(fake, vault);
  assert.equal(await guarded.execute("type", { text: user }), `Escribí «${user}»`);
  assert.equal(typed[0], "ana99");
  await assert.rejects(guarded.execute("type", { text: pw }), /no escribe contraseñas/);
  assert.equal(guarded.describe(), "x");

  // Teléfono: el valor no va en el evento; se recoge una vez
  const phone = new HostPhone({ publish, requireApproval: () => false, log: () => undefined });
  phone.setStatus({ see: false, control: true, width: 1080, height: 2392 });
  const ip = phone.forSession("s1", async () => true, vault);
  const before = events.length;
  const running = ip.run({ action: "type", text: pw }, new AbortController().signal);
  await new Promise((r) => setTimeout(r, 10));
  const pr = events.slice(before).find((e) => e.event.type === "phone_request");
  assert.ok(pr, "publica la acción");
  assert.equal(JSON.stringify(pr.event).includes("hunter2"), false, "el evento no lleva la contraseña");
  const request = pr.event.request as Record<string, unknown>;
  assert.equal(request.secret, "password");
  const prId = pr.event.id as string;
  assert.deepEqual(phone.takeSecret({ id: prId }), { text: "hunter2-secreta", password: true });
  assert.equal(phone.takeSecret({ id: prId }), null, "solo una vez");
  phone.setResult({ id: prId, ok: true, text: "Escribí hunter2-secreta." });
  const out = await running;
  assert.equal(out.text.includes("hunter2"), false, "el resultado no repite la contraseña");

  // Cancelar y Detener
  const p2 = tool.request(spec as unknown as Record<string, unknown>, ac.signal);
  const id2 = events.filter((e) => e.event.type === "secure_form_request").at(-1)?.event.id as string;
  forms.submit({ id: id2, cancel: true });
  assert.equal((await p2).isError, true);
  const p3 = tool.request(spec as unknown as Record<string, unknown>, ac.signal);
  forms.stop("s1");
  assert.equal((await p3).isError, true);

  // Cerebro del PC: tarjeta en la ventana, valores a la bóveda, nada de valores en los eventos.
  const pcEvents: Array<Record<string, unknown>> = [];
  const opens: number[] = [];
  const pc = new LocalSecureForms({ emit: (e) => pcEvents.push(e as unknown as Record<string, unknown>), onChange: (n) => opens.push(n), log: () => undefined });
  const pcAc = new AbortController();
  const q1 = pc.secureForm.request(spec as unknown as Record<string, unknown>, pcAc.signal);
  const pcReq = pcEvents.find((e) => e.type === "secure_form_request");
  assert.ok(pcReq, "sale la tarjeta");
  assert.equal(pc.open, 1);
  assert.throws(() => pc.submit(pcReq.id, { correo: "x".repeat(600) }), "valores demasiado largos");
  assert.equal(pc.submit(pcReq.id, { correo: "ana@example.com", password: "pc-clave-secreta", usuario: "ana99" }), true);
  const pcOut = await q1;
  assert.equal(pcOut.isError, false);
  assert.equal(pcOut.text.includes("pc-clave-secreta") || pcOut.text.includes("ana99"), false, "el modelo no ve lo oculto");
  assert.ok(pcOut.text.includes("ana@example.com"), "el correo sí lo ve");
  assert.equal(JSON.stringify(pcEvents).includes("pc-clave-secreta"), false, "los eventos no llevan valores");
  assert.deepEqual(opens, [1, 0]);
  const pcId = pcReq.id as string;
  const pcResolved = pc.vault.resolve(`{{secret:${pcId}.password}}`);
  assert.ok(pcResolved.ok && pcResolved.password && pcResolved.text === "pc-clave-secreta");
  assert.equal(pc.submit(pcId, {}), false, "ya no está pendiente");
  const q2 = pc.secureForm.request(spec as unknown as Record<string, unknown>, pcAc.signal);
  pc.submit(pcEvents.filter((e) => e.type === "secure_form_request").at(-1)?.id, null);
  assert.equal((await q2).isError, true, "cancelar");
  const q3 = pc.secureForm.request(spec as unknown as Record<string, unknown>, pcAc.signal);
  pc.reset();
  assert.equal((await q3).isError, true, "cambiar de conversación cierra la tarjeta");
  assert.equal(pc.vault.resolve(`{{secret:${pcId}.password}}`).ok, false, "y olvida los valores");

  console.log("ok: formularios seguros");
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
