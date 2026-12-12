// Pestaña «Conectores» de Ajustes: servicios conectados por MCP (correo, calendario, documentos…).
// Los cambios se aplican al momento (no usan el botón Guardar de Ajustes) y valen desde la próxima
// conversación. Las variables y cabeceras guardadas nunca llegan aquí: solo sus nombres.
import type { HostStatus, McpApproval, McpServerInput, McpServerView, McpStatus, McpTransport } from "../shared/types";

const DELETE_ARM_MS = 4_000;

const APPROVAL_LABELS: Record<McpApproval, string> = {
  writes: "Al enviar o cambiar algo",
  always: "Siempre",
  never: "Nunca",
};

function make<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(text: string, className = "btn btn-small"): HTMLButtonElement {
  const b = make("button", `${className} interactive`, text);
  b.type = "button";
  return b;
}

function errorText(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  return raw.replace(/^Error invoking remote method '[^']+': (Error: )?/, "");
}

/** Parte una línea de comando respetando comillas dobles: `npx -y "C:\\Mis cosas\\x"` → 3 partes. */
export function splitCommandLine(line: string): string[] {
  const out: string[] = [];
  let current = "";
  let quoted = false;
  let has = false;
  for (const ch of line.trim()) {
    if (ch === '"') {
      quoted = !quoted;
      has = true;
    } else if (/\s/.test(ch) && !quoted) {
      if (has) out.push(current);
      current = "";
      has = false;
    } else {
      current += ch;
      has = true;
    }
  }
  if (has) out.push(current);
  return out;
}

function joinCommandLine(parts: readonly string[]): string {
  return parts.map((p) => (p === "" || /[\s"]/.test(p) ? `"${p.replace(/"/g, "")}"` : p)).join(" ");
}

/**
 * Líneas «CLAVE=valor» (o «Nombre: valor» para cabeceras). Una línea con solo la clave conserva el
 * valor guardado (null). Lanza Error si una línea no se entiende.
 */
function parseVars(text: string, sep: "=" | ":"): Record<string, string | null> {
  const out: Record<string, string | null> = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    const i = line.indexOf(sep);
    if (i < 0) {
      out[line] = null;
      continue;
    }
    const key = line.slice(0, i).trim();
    if (key === "") throw new Error(`No entiendo la línea «${line}».`);
    out[key] = line.slice(i + 1).trim();
  }
  return out;
}

function statusText(s: McpServerView): { text: string; kind: "ok" | "busy" | "bad" | "off" } {
  if (!s.enabled) return { text: "Desactivado", kind: "off" };
  const map: Record<McpStatus, { text: string; kind: "ok" | "busy" | "bad" | "off" }> = {
    connected: { text: `Conectado · ${s.tools.length} ${s.tools.length === 1 ? "herramienta" : "herramientas"}`, kind: "ok" },
    connecting: { text: "Conectando…", kind: "busy" },
    authorizing: { text: "Esperando el inicio de sesión en el navegador…", kind: "busy" },
    needs_auth: { text: "Falta iniciar sesión", kind: "bad" },
    error: { text: s.error ? `Error: ${s.error}` : "No pude conectar", kind: "bad" },
    off: { text: s.error ?? "Sin conectar (se conecta al usarlo)", kind: "off" },
  };
  return map[s.status];
}

/** Estado del servicio en el Lemo Host (solo si está copiado allí). */
function hostStatusText(s: McpServerView, hostName: string): { text: string; kind: "ok" | "busy" | "bad" | "off" } {
  const h = s.host;
  if (!h) return { text: `En ${hostName}: sin datos (el host no responde)`, kind: "off" };
  if (!s.enabled) return { text: `En ${hostName}: desactivado`, kind: "off" };
  switch (h.status) {
    case "connected":
      return { text: `En ${hostName}: conectado · ${h.tools} ${h.tools === 1 ? "herramienta" : "herramientas"}`, kind: "ok" };
    case "connecting":
      return { text: `En ${hostName}: conectando…`, kind: "busy" };
    case "needs_auth":
      return { text: `En ${hostName}: falta iniciar sesión`, kind: "bad" };
    case "error":
      return { text: `En ${hostName}: ${h.error ?? "no pude conectar"}`, kind: "bad" };
    default:
      return { text: `En ${hostName}: ${h.error ?? "se conecta al usarlo"}`, kind: "off" };
  }
}

interface FormState {
  id?: string;
  original?: McpServerView;
}

export class ConnectorsPanel {
  readonly el: HTMLElement;
  private readonly listEl: HTMLElement;
  private readonly statusEl: HTMLElement;
  private readonly addBtn: HTMLButtonElement;
  private readonly formEl: HTMLElement;
  private servers: McpServerView[] = [];
  private busy = new Set<string>();
  private openTools = new Set<string>();
  private armedDelete: string | null = null;
  private armTimer: number | null = null;
  private form: FormState | null = null;
  /** Nombre del Lemo Host emparejado, o null si no hay. */
  private hostName: string | null = null;

  // Controles del formulario de alta o cambio.
  private readonly nameInput: HTMLInputElement;
  private readonly typeSelect: HTMLSelectElement;
  private readonly urlField: HTMLElement;
  private readonly urlInput: HTMLInputElement;
  private readonly headersField: HTMLElement;
  private readonly headersInput: HTMLTextAreaElement;
  private readonly commandField: HTMLElement;
  private readonly commandInput: HTMLInputElement;
  private readonly cwdField: HTMLElement;
  private readonly cwdInput: HTMLInputElement;
  private readonly envField: HTMLElement;
  private readonly envInput: HTMLTextAreaElement;
  private readonly formTitle: HTMLElement;
  private readonly formSave: HTMLButtonElement;
  private readonly keepHint: HTMLElement;

  constructor() {
    this.el = make("div", "connectors-panel");
    const intro = make("div", "tasks-intro");
    intro.append(
      make("p", "tasks-lead", "Conecta Lemo con tus servicios"),
      make(
        "p",
        "hint",
        "Correo, calendario, documentos y otros servicios que ofrecen un servidor MCP. Lemo usa sus herramientas en las conversaciones nuevas y te pide permiso antes de enviar, borrar o cambiar algo.",
      ),
    );

    this.listEl = make("div", "tasks-list");
    this.listEl.setAttribute("role", "list");
    this.statusEl = make("p", "save-status");
    this.statusEl.setAttribute("aria-live", "polite");

    this.addBtn = button("Añadir servicio", "btn interactive");
    this.addBtn.addEventListener("click", () => this.openForm(null));

    // Formulario (alta y cambio).
    this.formEl = make("div", "connector-form");
    this.formEl.hidden = true;
    this.formTitle = make("p", "tasks-lead", "Nuevo servicio");

    this.nameInput = this.textInput("Gmail");
    this.nameInput.maxLength = 40;
    const nameField = this.field("Nombre", this.nameInput);

    this.typeSelect = document.createElement("select");
    this.typeSelect.add(new Option("Servidor remoto (URL)", "http"));
    this.typeSelect.add(new Option("Programa en este PC", "stdio"));
    this.typeSelect.addEventListener("change", () => this.syncType());
    const typeField = this.field("Cómo se conecta", this.typeSelect);

    this.urlInput = this.textInput("https://ejemplo.com/mcp");
    this.urlField = this.field("URL del servidor MCP", this.urlInput, "Si el servicio pide iniciar sesión, Lemo abrirá el navegador al pulsar «Conectar».");
    this.headersInput = this.textArea("Authorization: Bearer tu-clave");
    this.headersField = this.field("Cabeceras (opcional)", this.headersInput, "Una por línea, «Nombre: valor». Solo si el servicio te dio una clave en vez de inicio de sesión.");

    this.commandInput = this.textInput("npx -y nombre-del-servidor");
    this.commandField = this.field("Programa", this.commandInput, "La línea de comando que indica el servidor (necesita Node.js para npx o Python para uvx).");
    this.cwdInput = this.textInput("Opcional");
    this.cwdField = this.field("Carpeta de trabajo", this.cwdInput);
    this.envInput = this.textArea("API_KEY=tu-clave");
    this.envField = this.field("Variables de entorno (opcional)", this.envInput, "Una por línea, «NOMBRE=valor».");

    this.keepHint = make("p", "hint", "Las líneas con solo el nombre conservan el valor guardado.");

    const actions = make("div", "task-actions");
    this.formSave = button("Guardar y conectar", "btn btn-primary btn-small");
    this.formSave.addEventListener("click", () => void this.submitForm());
    const cancel = button("Cancelar", "btn btn-small btn-ghost");
    cancel.addEventListener("click", () => this.closeForm());
    actions.append(this.formSave, cancel);

    this.formEl.append(
      this.formTitle,
      nameField,
      typeField,
      this.urlField,
      this.headersField,
      this.commandField,
      this.cwdField,
      this.envField,
      this.keepHint,
      actions,
    );
    // Enter en un campo de una línea guarda este formulario (no el de Ajustes).
    this.formEl.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && e.target instanceof HTMLInputElement) {
        e.preventDefault();
        void this.submitForm();
      }
    });

    const security = make(
      "p",
      "hint",
      "Conecta solo servidores de confianza: un programa en este PC se ejecuta con tus permisos, y lo que devuelven (correos, páginas) puede intentar engañar a Lemo. Las claves se guardan cifradas en este equipo.",
    );

    this.el.append(intro, this.listEl, this.addBtn, this.formEl, this.statusEl, security);
    window.lemo.onMcpStatus((servers) => {
      this.servers = servers;
      this.render();
    });
    window.lemo.onHostStatus((st) => this.setHost(st));
    this.render();
  }

  /** Al abrir la pestaña: carga la lista actual. */
  async show(): Promise<void> {
    window.lemo
      .getHostStatus()
      .then((st) => this.setHost(st))
      .catch(() => undefined);
    try {
      this.servers = await window.lemo.mcpList();
      this.render();
    } catch (err) {
      this.setStatus(errorText(err), true);
    }
  }

  hide(): void {
    this.disarm();
  }

  private setHost(st: HostStatus): void {
    const name = st.state === "unpaired" ? null : (st.hostName ?? "el host");
    if (name === this.hostName) return;
    this.hostName = name;
    this.render();
  }

  // ---------- Lista ----------

  private render(): void {
    if (this.servers.length === 0) {
      const empty = make("div", "tasks-empty");
      empty.append(
        make("p", "tasks-empty-title", "Aún no hay servicios"),
        make("p", "hint", "Pulsa «Añadir servicio» y pega la URL o el programa del servidor MCP."),
      );
      this.listEl.replaceChildren(empty);
      return;
    }
    this.listEl.replaceChildren(...this.servers.map((s) => this.card(s)));
  }

  private card(s: McpServerView): HTMLElement {
    const busy = this.busy.has(s.id);
    const card = make("div", "task-card");
    card.setAttribute("role", "listitem");
    card.classList.toggle("is-off", !s.enabled);

    const head = make("div", "task-head");
    const title = make("p", "task-title", s.name);
    const toggle = make("label", "switch");
    toggle.title = s.enabled ? "Desactivar" : "Activar";
    const input = document.createElement("input");
    input.type = "checkbox";
    input.checked = s.enabled;
    input.disabled = busy;
    input.setAttribute("aria-label", `${s.enabled ? "Desactivar" : "Activar"} «${s.name}»`);
    input.addEventListener("change", () =>
      void this.mutate(s.id, async () => {
        this.servers = await window.lemo.mcpSetEnabled(s.id, input.checked);
      }),
    );
    toggle.append(input, make("span", "switch-track"));
    head.append(title, toggle);

    const where = make(
      "p",
      "task-line connector-where",
      s.transport === "http" ? (s.url ?? "") : joinCommandLine([s.command ?? "", ...(s.args ?? [])]),
    );
    const st = statusText(s);
    const status = make("p", `task-line connector-status is-${st.kind}`, st.text);
    status.setAttribute("aria-live", "polite");

    // Permisos.
    const approval = document.createElement("select");
    approval.className = "connector-approval";
    for (const value of Object.keys(APPROVAL_LABELS) as McpApproval[]) {
      approval.add(new Option(APPROVAL_LABELS[value], value));
    }
    approval.value = s.approval;
    approval.disabled = busy;
    approval.setAttribute("aria-label", `Cuándo pide permiso «${s.name}»`);
    approval.addEventListener("change", () =>
      void this.mutate(s.id, async () => {
        this.servers = await window.lemo.mcpSave({ ...this.baseInput(s), approval: approval.value as McpApproval });
      }),
    );
    const approvalRow = make("label", "connector-approval-row");
    approvalRow.append(make("span", "task-line", "Pedir permiso:"), approval);

    const actions = make("div", "task-actions");
    if (s.status === "authorizing") {
      const cancel = button("Cancelar inicio de sesión");
      cancel.addEventListener("click", () => window.lemo.mcpCancelAuth());
      actions.append(cancel);
    } else {
      const connectLabel = s.status === "connected" ? "Reconectar" : s.status === "needs_auth" ? "Iniciar sesión" : "Conectar";
      const connect = button(connectLabel, s.status === "needs_auth" ? "btn btn-small btn-primary" : "btn btn-small");
      connect.disabled = busy || s.status === "connecting";
      connect.addEventListener("click", () =>
        void this.mutate(s.id, async () => {
          this.servers = await window.lemo.mcpConnect(s.id);
          const now = this.servers.find((x) => x.id === s.id);
          if (now?.status === "connected") this.setStatus(`${s.name} conectado.`, false);
        }),
      );
      actions.append(connect);
    }
    const edit = button("Editar", "btn btn-small btn-ghost");
    edit.disabled = busy;
    edit.addEventListener("click", () => this.openForm(s));
    const armed = this.armedDelete === s.id;
    const del = button(armed ? "¿Quitar? Pulsa otra vez" : "Quitar", `btn btn-small${armed ? " btn-danger" : " btn-ghost"}`);
    del.disabled = busy;
    del.addEventListener("click", () => this.onDelete(s));
    actions.append(edit, del);
    if (s.signedIn) {
      const out = button("Cerrar sesión", "btn btn-small btn-ghost");
      out.disabled = busy;
      out.addEventListener("click", () =>
        void this.mutate(s.id, async () => {
          this.servers = await window.lemo.mcpSignOut(s.id);
          this.setStatus(`Sesión de ${s.name} cerrada.`, false);
        }),
      );
      actions.append(out);
    }
    const nodes: Node[] = [head, where, status];
    if (s.signedIn) nodes.push(make("p", "task-line", "Sesión iniciada"));
    nodes.push(approvalRow, actions);
    const hostRow = this.hostRow(s, busy);
    if (hostRow) nodes.push(...hostRow);

    if (s.tools.length > 0) {
      const open = this.openTools.has(s.id);
      const toolsBtn = button(`Ver herramientas (${s.tools.length})`, `btn btn-small btn-ghost task-history-btn${open ? " is-open" : ""}`);
      toolsBtn.setAttribute("aria-expanded", String(open));
      toolsBtn.addEventListener("click", () => {
        if (open) this.openTools.delete(s.id);
        else this.openTools.add(s.id);
        this.render();
      });
      actions.append(toolsBtn);
      if (open) {
        const list = make("ul", "connector-tools task-history");
        for (const t of s.tools) {
          const li = make("li");
          const name = make("span", "connector-tool-name", t.title ?? t.name);
          li.append(name);
          if (t.readOnly) li.append(make("span", "connector-tool-tag", "solo lectura"));
          if (t.description) li.title = t.description;
          list.append(li);
        }
        nodes.push(list);
      }
    }
    card.append(...nodes);
    return card;
  }

  /** Uso en el Lemo Host (tareas programadas): estado y botones. null si no hay host emparejado. */
  private hostRow(s: McpServerView, busy: boolean): Node[] | null {
    const host = this.hostName;
    if (!host) return null;
    const out: Node[] = [];
    const actions = make("div", "task-actions");
    if (!s.onHost) {
      const use = button(`Usar en las tareas de ${host}`, "btn btn-small btn-ghost");
      use.disabled = busy;
      use.title = "Las tareas programadas se ejecutan en el host: copia allí este servicio (cifrado).";
      use.addEventListener("click", () => void this.enableOnHost(s, host));
      actions.append(use);
    } else {
      const st = hostStatusText(s, host);
      const line = make("p", `task-line connector-status is-${st.kind}`, st.text);
      line.setAttribute("aria-live", "polite");
      out.push(line);
      if (s.host?.status === "needs_auth" || s.host?.status === "error") {
        const again = button(`Conectar en ${host}`, "btn btn-small btn-primary");
        again.disabled = busy;
        again.addEventListener("click", () => void this.enableOnHost(s, host));
        actions.append(again);
      }
      const remove = button(`Quitar de ${host}`, "btn btn-small btn-ghost");
      remove.disabled = busy;
      remove.addEventListener("click", () =>
        void this.mutate(s.id, async () => {
          this.servers = await window.lemo.mcpHostDisable(s.id);
          this.setStatus(`${s.name} ya no se usa en ${host}.`, false);
        }),
      );
      actions.append(remove);
    }
    out.push(actions);
    return out;
  }

  private enableOnHost(s: McpServerView, host: string): Promise<void> {
    return this.mutate(s.id, async () => {
      if (s.transport === "http") {
        this.setStatus(`Si ${s.name} pide iniciar sesión, se abrirá el navegador: esa sesión será la de ${host}.`, false);
      }
      this.servers = await window.lemo.mcpHostEnable(s.id);
      this.setStatus(`${s.name} copiado a ${host}: las tareas nuevas ya pueden usarlo.`, false);
    });
  }

  private onDelete(s: McpServerView): void {
    if (this.armedDelete !== s.id) {
      this.disarm();
      this.armedDelete = s.id;
      this.armTimer = window.setTimeout(() => {
        this.disarm();
        this.render();
      }, DELETE_ARM_MS);
      this.render();
      return;
    }
    this.disarm();
    void this.mutate(s.id, async () => {
      this.servers = await window.lemo.mcpRemove(s.id);
      this.openTools.delete(s.id);
      if (this.form?.id === s.id) this.closeForm();
      this.setStatus(`${s.name} quitado.`, false);
    });
  }

  private disarm(): void {
    if (this.armTimer !== null) window.clearTimeout(this.armTimer);
    this.armTimer = null;
    this.armedDelete = null;
  }

  private async mutate(id: string, op: () => Promise<void>): Promise<void> {
    if (this.busy.has(id)) return;
    this.busy.add(id);
    this.setStatus("", false);
    this.render();
    try {
      await op();
    } catch (err) {
      this.setStatus(errorText(err), true);
    } finally {
      this.busy.delete(id);
      this.render();
    }
  }

  /** Lo guardado de un servidor, para cambiar solo un campo (variables y cabeceras se conservan). */
  private baseInput(s: McpServerView): McpServerInput {
    const keep = (keys: string[]): Record<string, null> => Object.fromEntries(keys.map((k) => [k, null]));
    return {
      id: s.id,
      name: s.name,
      transport: s.transport,
      url: s.url,
      command: s.command,
      args: s.args,
      cwd: s.cwd,
      env: keep(s.envKeys),
      headers: keep(s.headerKeys),
      enabled: s.enabled,
      approval: s.approval,
    };
  }

  // ---------- Formulario ----------

  private openForm(s: McpServerView | null): void {
    this.form = s ? { id: s.id, original: s } : {};
    this.formTitle.textContent = s ? `Editar ${s.name}` : "Nuevo servicio";
    this.formSave.textContent = s ? "Guardar" : "Guardar y conectar";
    this.nameInput.value = s?.name ?? "";
    this.typeSelect.value = s?.transport ?? "http";
    this.urlInput.value = s?.url ?? "";
    this.headersInput.value = (s?.headerKeys ?? []).join("\n");
    this.commandInput.value = s?.command ? joinCommandLine([s.command, ...(s.args ?? [])]) : "";
    this.cwdInput.value = s?.cwd ?? "";
    this.envInput.value = (s?.envKeys ?? []).join("\n");
    this.keepHint.hidden = !s || (s.envKeys.length === 0 && s.headerKeys.length === 0);
    this.syncType();
    this.formEl.hidden = false;
    this.addBtn.hidden = true;
    this.formEl.scrollIntoView({ block: "nearest" });
    this.nameInput.focus({ preventScroll: true });
  }

  private closeForm(): void {
    this.form = null;
    this.formEl.hidden = true;
    this.addBtn.hidden = false;
  }

  private syncType(): void {
    const http = this.typeSelect.value === "http";
    this.urlField.hidden = !http;
    this.headersField.hidden = !http;
    this.commandField.hidden = http;
    this.cwdField.hidden = http;
    this.envField.hidden = http;
  }

  private async submitForm(): Promise<void> {
    const state = this.form;
    if (!state) return;
    const transport = this.typeSelect.value as McpTransport;
    let input: McpServerInput;
    try {
      input = { name: this.nameInput.value, transport };
      if (state.id) input.id = state.id;
      if (transport === "http") {
        input.url = this.urlInput.value.trim();
        input.headers = parseVars(this.headersInput.value, ":");
      } else {
        const parts = splitCommandLine(this.commandInput.value);
        if (parts.length === 0) throw new Error("Escribe el programa que inicia el servidor (por ejemplo npx).");
        input.command = parts[0];
        input.args = parts.slice(1);
        input.cwd = this.cwdInput.value.trim();
        input.env = parseVars(this.envInput.value, "=");
      }
    } catch (err) {
      this.setStatus(errorText(err), true);
      return;
    }
    this.formSave.disabled = true;
    this.setStatus("", false);
    try {
      this.servers = await window.lemo.mcpSave(input);
      const isNew = !state.id;
      this.closeForm();
      this.render();
      if (isNew) {
        // El nuevo es el último: se conecta (y abre el inicio de sesión si hace falta).
        const added = this.servers[this.servers.length - 1];
        if (added) {
          this.setStatus(`${added.name} guardado. Conectando…`, false);
          await this.mutate(added.id, async () => {
            this.servers = await window.lemo.mcpConnect(added.id);
            const now = this.servers.find((x) => x.id === added.id);
            if (now?.status === "connected") this.setStatus(`${added.name} conectado.`, false);
          });
        }
      } else {
        this.setStatus("Cambios guardados. Se aplican desde la próxima conversación.", false);
      }
    } catch (err) {
      this.setStatus(errorText(err), true);
    } finally {
      this.formSave.disabled = false;
    }
  }

  // ---------- Utilidades ----------

  private textInput(placeholder: string): HTMLInputElement {
    const input = document.createElement("input");
    input.type = "text";
    input.placeholder = placeholder;
    input.spellcheck = false;
    input.autocomplete = "off";
    return input;
  }

  private textArea(placeholder: string): HTMLTextAreaElement {
    const area = document.createElement("textarea");
    area.rows = 3;
    area.placeholder = placeholder;
    area.spellcheck = false;
    return area;
  }

  private field(label: string, control: HTMLElement, hint?: string): HTMLElement {
    const field = make("label", "field");
    field.append(make("span", "field-label", label), control);
    if (hint) field.append(make("p", "hint", hint));
    return field;
  }

  private setStatus(text: string, isError: boolean): void {
    this.statusEl.textContent = text;
    this.statusEl.classList.toggle("error", isError);
  }
}
