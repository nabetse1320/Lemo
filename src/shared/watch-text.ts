// Las vigilancias en palabras, para la herramienta de la IA y para el panel de tareas. El móvil tiene la
// misma versión en TaskText.kt.
import type { WatchSchedule } from "./host-protocol";

/** Lo que se vigila, corto: el sitio, el nombre del archivo o de la carpeta, o el proceso. */
export function watchName(s: WatchSchedule): string {
  if (s.watch === "web") {
    try {
      const url = new URL(s.target);
      return `${url.host.replace(/^www\./, "")}${url.pathname.replace(/\/+$/, "")}`;
    } catch {
      return s.target;
    }
  }
  if (s.watch === "process") return /^\d+$/.test(s.target) ? `el proceso ${s.target}` : `«${s.target}»`;
  return s.target.split(/[\\/]/).filter(Boolean).pop() ?? s.target;
}

/** «cuando cambie ejemplo.com», «cuando llegue un archivo *.pdf a Descargas»… */
export function watchText(s: WatchSchedule): string {
  const name = watchName(s);
  switch (s.watch) {
    case "web":
      if (s.when === "down") return `cuando deje de funcionar ${name}`;
      if (s.when === "up") return `cuando vuelva a funcionar ${name}`;
      if (s.when === "appears") return `cuando aparezca «${s.text ?? ""}» en ${name}`;
      if (s.when === "disappears") return `cuando desaparezca «${s.text ?? ""}» de ${name}`;
      return s.text ? `cuando cambie «${s.text}» en ${name}` : `cuando cambie ${name}`;
    case "folder":
      return s.text ? `cuando llegue un archivo «${s.text}» a ${name}` : `cuando llegue un archivo a ${name}`;
    case "file":
      if (s.when === "appears") return s.text ? `cuando salga «${s.text}» en ${name}` : `cuando exista ${name}`;
      if (s.when === "disappears") return `cuando desaparezca ${name}`;
      return `cuando cambie ${name}`;
    case "process":
      return `cuando termine ${name}`;
  }
}
