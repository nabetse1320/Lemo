// Voces de Lemo (TTS en el propio equipo). En los ajustes conviven con las de Windows en `voiceName`:
// las de Lemo se guardan como "local:<id>" o "local:<id>#<hablante>".

const PREFIX = "local:";

export interface LocalVoiceRef {
  id: string;
  /** Hablante dentro de la voz (0 = el primero). */
  speaker: number;
}

export function localVoiceName(id: string, speaker = 0): string {
  return speaker > 0 ? `${PREFIX}${id}#${speaker}` : PREFIX + id;
}

/** La voz de Lemo a la que apunta `voiceName`, o null si es una de Windows (o la automática). */
export function parseLocalVoice(voiceName: string): LocalVoiceRef | null {
  const m = /^local:([A-Za-z0-9_-]{1,64})(?:#(\d{1,3}))?$/.exec(voiceName);
  return m ? { id: m[1]!, speaker: Number(m[2] ?? 0) } : null;
}

/** Una voz instalada en este equipo. */
export interface LocalVoice {
  id: string;
  name: string;
  /** Idioma o acento, para mostrar («es-MX»). */
  lang: string;
  /** Nombre de cada hablante; uno solo si la voz no tiene varios. */
  speakers: string[];
  bytes: number;
  /** La añadió el usuario desde un archivo (no viene del catálogo). */
  imported: boolean;
}

/** Una voz que Lemo sabe descargar. */
export interface CatalogVoice {
  id: string;
  name: string;
  detail: string;
  license: string;
  bytes: number;
  installed: boolean;
  /** Fracción descargada, o null si no se está descargando. */
  progress: number | null;
}

export interface LocalVoicesState {
  /** false si esta instalación no trae el motor de voz. */
  available: boolean;
  voices: LocalVoice[];
  catalog: CatalogVoice[];
}

/** Audio mono de una frase: el buffer de un Float32Array. */
export interface SpokenAudio {
  samples: ArrayBuffer;
  sampleRate: number;
}
