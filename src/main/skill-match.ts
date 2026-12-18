// Índice local. No usa las instrucciones, el historial ni el proveedor de IA.
export function clean(text: string): string {
  return text.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

const ignored = new Set((
  "que como para por con sin del los las una uno unas unos este esta estos estas eso esos esa entre desde sobre " +
  "puede puedes quiero necesito ayuda ayudame favor lemo usar usa utilizar utiliza cuando " +
  "todos todas algo tengo tienes permite sirve segun solo tambien mas muy tarea trabajo proyecto archivo archivos " +
  "the and for from with that this these those when what how can you please use using help need want all files file " +
  "skill skills usuario user"
).split(" "));

// Conceptos frecuentes en solicitudes breves y descripciones importadas en inglés.
const aliases = new Map<string, string>();
for (const group of [
  "revisar revisa revisame revises revision revisando revisemos revisalo auditar audita auditoria inspecciona verificar verifica comprobar comprueba review reviews check inspect audit",
  "codigo code source",
  "detectar detecta identificar identifica encuentra encontrar busca buscar detect find",
  "error errores fallo fallos bug bugs defectos problemas",
  "prueba pruebas test tests testing",
  "corregir corrige arregla arreglar soluciona solucionar repara reparar fix debug depurar depura",
  "crear hacer haz hazme crea creame crees generar genera generame prepara preparar elabora elaborar create generate build make",
  "resumir resume resumeme resumas resumen resumenes sintetiza sintesis summarize summary",
  "analizar analiza analisis analyzes analyze analysis",
  "traducir traduce traduccion traducciones translate translation",
  "informe informes reporte reportes report reports",
  "correo correos email emails mail gmail",
  "redactar redacta escribe escribir write compose draft",
  "imagen imagenes foto fotos image images photo photos",
  "presentacion presentaciones diapositiva diapositivas slides slideshow powerpoint pptx",
  "excel xlsx spreadsheet spreadsheets",
  "documento documentos documents document docx word",
  "factura facturas facturacion invoice invoices",
  "venta ventas sales",
  "cambio cambios changes diff",
  "repositorio repo repository",
  "calendario agenda calendar",
  "reunion reuniones meeting meetings",
  "disenar disena diseno design",
  "pagina paginas website sitio web",
  "database databases",
]) {
  const words = group.split(" ");
  for (const word of words) aliases.set(word, words[0]);
}

const actions = new Set("revisar detectar corregir crear resumir analizar traducir redactar disenar".split(" "));
function terms(text: string): Set<string> {
  const result = new Set<string>();
  for (const word of text.replace(/\bhojas? de calculo\b/g, "excel").replace(/\bbases? de datos\b/g, "database").split(" ")) {
    if (word.length < 3 || ignored.has(word) || /^\d+$/.test(word)) continue;
    result.add(aliases.get(word) ?? (word.length > 4 ? word.replace(/s$/, "") : word));
  }
  return result;
}

export function indexSkill(name: string, description: string) {
  const title = terms(clean(name));
  const all = new Set([...title, ...terms(clean(description))]);
  return { name, title, all };
}

type Profile = ReturnType<typeof indexSkill>;

/** Puntúa las pistas distintivas más que los verbos compartidos. Evita decisiones por orden de disco. */
function best(query: Set<string>, profiles: Profile[]): string | undefined {
  if (!query.size) return;
  const frequency = new Map<string, number>();
  for (const profile of profiles) {
    for (const term of profile.all) {
      if (query.has(term)) frequency.set(term, (frequency.get(term) ?? 0) + 1);
    }
  }
  const requestedActions = [...query].filter(t => actions.has(t));
  let winner: string | undefined;
  let high = 0, second = 0;
  for (const { name, title, all } of profiles) {
    let score = 0, topics = 0, matches = 0, titleHits = 0;
    for (const term of all) {
      const count = frequency.get(term);
      if (!count) continue;
      matches++;
      const inTitle = title.has(term);
      if (inTitle) titleHits++;
      if (actions.has(term)) {
        score += inTitle ? 1 : 0.75;
      } else {
        topics++;
        score += (inTitle ? 3 : 2) / Math.sqrt(count);
      }
    }
    // Un verbo solo nunca basta. Para una única pista exige nombre completo y una petición de acción.
    if (!topics) continue;
    if (matches < 2 && !(titleHits === 1 && title.size === 1 && requestedActions.length &&
        ![...all].some(t => actions.has(t)))) continue;
    if (titleHits && titleHits === title.size) score += 1;
    if (score > high) {
      second = high;
      high = score;
      winner = name;
    } else {
      second = Math.max(second, score);
    }
  }
  return high >= 2.5 && high - second >= 0.65 ? winner : undefined;
}

export function matchSkills(request: string, profiles: Profile[]): string[] {
  const query = clean(request);
  if (!query || /^(que es|que significa|para que sirve|what is|what are) /.test(query)) return [];
  // Solo combinar guías cuando hay encargos separados, cada uno con evidencia propia.
  const parts = request.split(/(?:[;\n]+|\s+(?:y luego|despues|después|luego|también|tambien|y|and then|and|then)\s+)/iu, 8);
  const winners = new Set<string>();
  for (const part of parts) {
    const words = clean(part);
    if (/^(no |sin |do not |dont )/.test(words)) continue;
    const winner = best(terms(words), profiles);
    if (winner) winners.add(winner);
    if (winners.size === 2) break;
  }
  if (!winners.size && parts.length > 1 && !/\b(no|sin|not|dont)\b/.test(query)) {
    const winner = best(terms(query), profiles);
    if (winner) winners.add(winner);
  }
  return [...winners];
}
