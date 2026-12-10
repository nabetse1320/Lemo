// Transcripción de audio con la API de OpenAI (modelo OPENAI_TRANSCRIBE_MODEL). Nunca registra la clave.

import OpenAI, { APIConnectionError, APIError, toFile } from "openai";
import { OPENAI_TRANSCRIBE_MODEL } from "../../shared/types";

/** Límite de tamaño de la API de transcripción de OpenAI. */
const MAX_BYTES = 25 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 60_000;

/** Quita cualquier cosa con forma de clave antes de mostrar un mensaje de error. */
function scrub(text: string): string {
  return text.replace(/sk-[A-Za-z0-9_-]+/g, "[oculto]").slice(0, 160);
}

function mapError(err: unknown, signal?: AbortSignal): string {
  if (signal?.aborted) return "La transcripción se canceló.";
  if (err instanceof APIConnectionError) return "No pude conectar con OpenAI para transcribir.";
  if (err instanceof APIError) {
    if (err.status === 401) return "La clave de OpenAI no es válida.";
    if (err.status === 429) return "OpenAI rechazó la transcripción por límite de uso o saldo.";
  }
  const detail = err instanceof Error ? scrub(err.message) : "error desconocido";
  return `OpenAI no pudo transcribir el audio: ${detail}`;
}

/** Transcribe un WAV en español. Lanza Error con un mensaje en español. */
export async function transcribeWithOpenAI(apiKey: string, wav: Buffer, signal?: AbortSignal): Promise<string> {
  if (wav.byteLength > MAX_BYTES) {
    throw new Error("El audio supera el límite de 25 MB de OpenAI. Di frases más cortas.");
  }
  const client = new OpenAI({ apiKey, timeout: REQUEST_TIMEOUT_MS });
  try {
    const file = await toFile(wav, "audio.wav", { type: "audio/wav" });
    const result = await client.audio.transcriptions.create(
      {
        file,
        model: OPENAI_TRANSCRIBE_MODEL,
        language: "es",
        response_format: "json",
      },
      { signal },
    );
    return result.text.trim();
  } catch (err) {
    throw new Error(mapError(err, signal));
  }
}
