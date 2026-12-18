// Tarjeta de formulario seguro en el chat (herramienta secure_form, de este PC o del portátil). Los
// valores solo viven en los campos mientras la tarjeta está abierta y se mandan con submitSecureForm:
// no pasan por el chat, el historial ni el modelo. Al cerrarse, los campos se vacían.
import type { SecureFormField } from "../shared/host-protocol";

export interface SecureFormCard {
  id: string;
  title: string;
  reason?: string;
  site?: string;
  fields: SecureFormField[];
  deadline: number;
  source?: "host";
  sessionTitle?: string;
}

export interface SecureFormHooks {
  /** Envía (o, con null, cancela). false: no se pudo y la tarjeta sigue abierta. */
  submit(id: string, values: Record<string, string> | null): Promise<boolean>;
  /** Se abrió una tarjeta: el chat se abre y baja hasta ella. */
  onShow(): void;
}

function make<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

const LOCK_ICON =
  '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M12 2a5 5 0 0 0-5 5v3H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8a2 2 0 0 0-2-2h-1V7a5 5 0 0 0-5-5Zm-3 8V7a3 3 0 0 1 6 0v3H9Z"/></svg>';

/** Las tarjetas abiertas, una debajo de otra (normalmente solo hay una). */
export class SecureFormPanel {
  readonly el: HTMLElement;
  private readonly cards = new Map<string, { el: HTMLElement; card: SecureFormCard; clear: () => void; timer: number }>();

  constructor(private readonly hooks: SecureFormHooks) {
    this.el = make("div", "secure-forms");
    this.el.hidden = true;
  }

  get openCount(): number {
    return this.cards.size;
  }

  show(card: SecureFormCard): void {
    if (this.cards.has(card.id)) return;
    const { el, clear, focus } = this.build(card);
    const left = card.deadline - Date.now();
    const timer = window.setTimeout(() => this.close(card.id), Math.max(left, 1000));
    this.cards.set(card.id, { el, card, clear, timer });
    this.el.append(el);
    this.el.hidden = false;
    this.hooks.onShow();
    focus();
  }

  /** Se envió, canceló o caducó (aquí o en otro dispositivo). */
  close(id: string): void {
    const entry = this.cards.get(id);
    if (!entry) return;
    this.cards.delete(id);
    clearTimeout(entry.timer);
    entry.clear();
    entry.el.remove();
    this.el.hidden = this.cards.size === 0;
  }

  /** Al cambiar de conversación los de este PC ya no aplican (main los cierra); los del portátil siguen. */
  dropLocal(): void {
    for (const [id, entry] of [...this.cards]) if (entry.card.source !== "host") this.close(id);
  }

  private build(card: SecureFormCard): { el: HTMLElement; clear: () => void; focus: () => void } {
    const form = make("form", "secure-form interactive");
    form.autocomplete = "off";
    form.noValidate = true;

    const head = make("div", "secure-form-head");
    const badge = make("span", "secure-form-badge");
    badge.innerHTML = LOCK_ICON;
    badge.append(" Formulario seguro");
    head.append(badge);
    if (card.source === "host") {
      head.append(make("span", "secure-form-source", card.sessionTitle ? `En el portátil · ${card.sessionTitle}` : "En el portátil"));
    }
    form.append(head, make("h3", "secure-form-title", card.title));
    if (card.reason) form.append(make("p", "secure-form-reason", card.reason));
    if (card.site) form.append(make("p", "secure-form-site", `Dónde: ${card.site}`));

    const inputs: Array<{ field: SecureFormField; input: HTMLInputElement }> = [];
    for (const field of card.fields) {
      const row = make("label", "secure-field");
      row.append(make("span", "secure-field-label", field.label));
      const wrap = make("div", "secure-field-input");
      const input = make("input", "secure-input interactive");
      input.type = field.kind === "password" ? "password" : field.kind === "email" ? "email" : "text";
      input.name = `lemo-secure-${field.name}`;
      input.autocomplete = field.kind === "password" ? "new-password" : "off";
      input.spellcheck = false;
      input.maxLength = 512;
      if (field.kind === "code") input.inputMode = "numeric";
      wrap.append(input);
      if (field.kind === "password") {
        const toggle = make("button", "btn btn-ghost secure-toggle interactive", "Ver");
        toggle.type = "button";
        toggle.addEventListener("click", () => {
          const hidden = input.type === "password";
          input.type = hidden ? "text" : "password";
          toggle.textContent = hidden ? "Ocultar" : "Ver";
        });
        wrap.append(toggle);
      }
      row.append(
        wrap,
        make("span", "secure-field-note", field.secret ? "Lemo no lo ve: lo escribe por ti sin leerlo." : "Lemo verá este dato."),
      );
      form.append(row);
      inputs.push({ field, input });
    }

    const error = make("p", "secure-form-error");
    error.hidden = true;
    const actions = make("div", "approval-actions");
    const cancel = make("button", "btn btn-ghost interactive", "Cancelar");
    cancel.type = "button";
    const send = make("button", "btn interactive", "Enviar");
    send.type = "submit";
    actions.append(cancel, send);
    form.append(error, actions);

    const busy = (on: boolean): void => {
      send.disabled = cancel.disabled = on;
    };
    const finish = async (values: Record<string, string> | null): Promise<void> => {
      busy(true);
      error.hidden = true;
      const ok = await this.hooks.submit(card.id, values).catch(() => false);
      if (ok) {
        this.close(card.id);
        return;
      }
      busy(false);
      error.textContent = values === null ? "No se pudo cancelar. Vuelve a intentarlo." : "No se pudo enviar. Revisa los campos y vuelve a intentarlo.";
      error.hidden = false;
    };
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      const values: Record<string, string> = {};
      for (const { field, input } of inputs) values[field.name] = input.value;
      if (Object.values(values).every((v) => v === "")) {
        error.textContent = "Rellena al menos un campo, o pulsa Cancelar.";
        error.hidden = false;
        return;
      }
      void finish(values);
    });
    cancel.addEventListener("click", () => void finish(null));

    const clear = (): void => {
      for (const { input } of inputs) input.value = "";
    };
    return { el: form, clear, focus: () => inputs[0]?.input.focus() };
  }
}
