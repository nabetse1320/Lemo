// Iconos de trazo de 2 px en 24×24, y el botón redondo de volver que comparten las vistas.
const stroke = (inner: string): string =>
  `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${inner}</svg>`;

export const BACK_ICON = stroke('<path d="m14.5 5.5-6.5 6.5 6.5 6.5"/>');
export const EDIT_ICON = stroke('<path d="M16.2 4.6a2.2 2.2 0 0 1 3.2 3.2L8.6 18.6 4 20l1.4-4.6z"/>');
export const PLUS_ICON = stroke('<path d="M12 5v14M5 12h14"/>');
export const SEARCH_ICON = stroke('<circle cx="10.8" cy="10.8" r="6.3"/><path d="m15.6 15.6 4.6 4.6"/>');
export const HOME_ICON = stroke('<rect x="4" y="4" width="7" height="7" rx="2.2"/><rect x="13" y="4" width="7" height="7" rx="2.2"/><rect x="4" y="13" width="7" height="7" rx="2.2"/><rect x="13" y="13" width="7" height="7" rx="2.2"/>');
export const MORE_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="currentColor"><circle cx="5.5" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="18.5" cy="12" r="1.8"/></svg>';

export const TAB_ICONS = {
  ia: stroke('<path d="M12 3.5l1.9 5.1 5.1 1.9-5.1 1.9L12 17.5l-1.9-5.1L5 10.5l5.1-1.9z"/><path d="M18.5 16v4M16.5 18h4"/>'),
  voice: stroke('<path d="M4 10v4M8 7v10M12 4v16M16 7.5v9M20 10v4"/>'),
  memory: stroke('<path d="M6.5 4h11A1.5 1.5 0 0 1 19 5.5V20l-7-4.2L5 20V5.5A1.5 1.5 0 0 1 6.5 4z"/>'),
  permissions: stroke('<path d="M12 3.5 5 6v5.5c0 4.3 2.9 7.3 7 9 4.1-1.7 7-4.7 7-9V6z"/><path d="m9 11.8 2.2 2.2 3.9-4.2"/>'),
  general: stroke('<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2.2"/><circle cx="9" cy="17" r="2.2"/>'),
  devices: stroke('<rect x="3" y="5" width="13" height="10" rx="2"/><path d="M6.5 19h6"/><rect x="17" y="10" width="4.5" height="9" rx="1.4"/>'),
  tasks: stroke('<circle cx="12" cy="12.5" r="8"/><path d="M12 8v4.7l3 1.9"/>'),
  skills: stroke('<path d="M13 3 5 13.5h6L10 21l8.5-11h-6z"/>'),
  connectors: stroke('<path d="M9 3.5V8M15 3.5V8M6.5 8h11v3.5a5.5 5.5 0 0 1-11 0zM12 17v3.5"/>'),
} as const;

export function iconEl(svg: string, className = "icon"): HTMLSpanElement {
  const el = document.createElement("span");
  el.className = className;
  el.innerHTML = svg;
  return el;
}

export function backButton(label: string, run: () => void): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "icon-btn back-btn interactive";
  btn.innerHTML = BACK_ICON;
  btn.title = label;
  btn.setAttribute("aria-label", label);
  btn.addEventListener("click", run);
  return btn;
}
