// Maps xdotool-style key names ("ctrl+shift+s", "Return", "alt+Tab") to Windows
// virtual-key codes. Characters without a direct key are returned as { char } and
// resolved later with VkKeyScan by computer.ts.

/** Virtual key; `ext` marks an extended key (KEYEVENTF_EXTENDEDKEY). */
export interface KeyCode {
  vk: number;
  ext: boolean;
}

/** A parsed key: either a direct virtual key or a character to resolve with VkKeyScan. */
export type KeySpec = KeyCode | { char: string };

const KEY_GROUPS: ReadonlyArray<readonly [readonly string[], KeyCode]> = [
  [["ctrl", "control", "ctrl_l"], { vk: 0x11, ext: false }],
  [["ctrl_r"], { vk: 0xa3, ext: true }],
  [["shift", "shift_l"], { vk: 0x10, ext: false }],
  [["shift_r"], { vk: 0xa1, ext: false }],
  [["alt", "alt_l"], { vk: 0x12, ext: false }],
  [["alt_r"], { vk: 0xa5, ext: true }],
  [["super", "win", "windows", "cmd", "meta", "super_l"], { vk: 0x5b, ext: true }],
  [["super_r"], { vk: 0x5c, ext: true }],
  [["return", "enter", "kp_enter"], { vk: 0x0d, ext: false }],
  [["tab"], { vk: 0x09, ext: false }],
  [["escape", "esc"], { vk: 0x1b, ext: false }],
  [["backspace"], { vk: 0x08, ext: false }],
  [["delete", "del"], { vk: 0x2e, ext: true }],
  [["insert"], { vk: 0x2d, ext: true }],
  [["home"], { vk: 0x24, ext: true }],
  [["end"], { vk: 0x23, ext: true }],
  [["page_up", "prior", "pageup"], { vk: 0x21, ext: true }],
  [["page_down", "next", "pagedown"], { vk: 0x22, ext: true }],
  [["up"], { vk: 0x26, ext: true }],
  [["down"], { vk: 0x28, ext: true }],
  [["left"], { vk: 0x25, ext: true }],
  [["right"], { vk: 0x27, ext: true }],
  [["space"], { vk: 0x20, ext: false }],
  [["caps_lock"], { vk: 0x14, ext: false }],
  [["print"], { vk: 0x2c, ext: false }],
  [["menu"], { vk: 0x5d, ext: true }],
  [["pause"], { vk: 0x13, ext: false }],
  [["num_lock"], { vk: 0x90, ext: false }],
];

const NAMED_KEYS = new Map<string, KeyCode>();
for (const [names, key] of KEY_GROUPS) {
  for (const name of names) {
    NAMED_KEYS.set(name, key);
  }
}

/** xdotool punctuation names and the character they produce. */
const PUNCTUATION = new Map<string, string>([
  ["minus", "-"],
  ["equal", "="],
  ["comma", ","],
  ["period", "."],
  ["slash", "/"],
  ["backslash", "\\"],
  ["semicolon", ";"],
  ["apostrophe", "'"],
  ["grave", "`"],
  ["bracketleft", "["],
  ["bracketright", "]"],
  ["plus", "+"],
]);

function resolveName(name: string): KeySpec {
  if (name.length === 1) {
    // Lowercase letters and digits map to fixed virtual keys; anything else (including
    // uppercase letters, which need Shift) is resolved as a character later.
    if (name >= "a" && name <= "z") {
      return { vk: 0x41 + (name.charCodeAt(0) - 97), ext: false };
    }
    if (name >= "0" && name <= "9") {
      return { vk: 0x30 + (name.charCodeAt(0) - 48), ext: false };
    }
    return { char: name };
  }

  const lower = name.toLowerCase();
  const named = NAMED_KEYS.get(lower);
  if (named) {
    return { vk: named.vk, ext: named.ext };
  }
  const punctuation = PUNCTUATION.get(lower);
  if (punctuation !== undefined) {
    return { char: punctuation };
  }
  const fKey = /^f(\d{1,2})$/.exec(lower);
  if (fKey) {
    const n = Number(fKey[1]);
    if (n >= 1 && n <= 24) {
      return { vk: 0x70 + n - 1, ext: false };
    }
  }
  throw new Error(`Tecla desconocida: ${name}`);
}

/**
 * Parses a combo such as "ctrl+shift+s" into key specs in press order.
 * A lone "+" is the plus key, and a trailing "++" ends with the plus key ("ctrl++").
 */
export function parseCombo(text: string): KeySpec[] {
  const trimmed = text.trim();
  let names: string[];
  if (trimmed === "+") {
    names = ["+"];
  } else if (trimmed.endsWith("++")) {
    const head = trimmed.slice(0, -2);
    names = [...(head ? head.split("+") : []), "+"];
  } else {
    names = trimmed.split("+");
  }

  return names.map((raw) => {
    const name = raw.trim();
    if (name === "") {
      throw new Error(`Tecla desconocida: ${text}`);
    }
    return resolveName(name);
  });
}
