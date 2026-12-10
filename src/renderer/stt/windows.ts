import { SttError, type ListenOptions, type Recognizer } from "./types";
import type { SttEngine, WindowsListenResult } from "../../shared/types";

/**
 * Reconocedor de Windows (WinRT, en un proceso auxiliar de PowerShell del proceso principal).
 * Windows decide cuándo termina la frase, así que endSilenceMs y los demás tiempos no se usan.
 */
export class WindowsRecognizer implements Recognizer {
  readonly engine: SttEngine = "windows";
  private busy = false;
  private aborting = false;

  async listenOnce(options: ListenOptions): Promise<string> {
    if (this.busy) throw new SttError("busy", "Ya estoy escuchando.");
    this.busy = true;
    this.aborting = false;
    try {
      options.onState?.("listening");
      const result = await window.lemo.windowsListen();
      return this.resultText(result);
    } catch (err) {
      if (err instanceof SttError) throw err;
      throw new SttError("other", stripInvokePrefix(err));
    } finally {
      this.busy = false;
    }
  }

  stop(): void {
    if (this.busy) window.lemo.windowsStopListening();
  }

  abort(): void {
    if (!this.busy) return;
    this.aborting = true;
    window.lemo.windowsStopListening();
  }

  dispose(): void {
    this.abort();
  }

  private resultText(result: WindowsListenResult): string {
    switch (result.status) {
      case "ok":
        return result.text.trim();
      case "silence":
        return "";
      case "cancelled":
        // stop() conserva lo entendido hasta el corte; abort() lo descarta.
        return this.aborting ? "" : result.text.trim();
      case "privacy":
        throw new SttError(
          "privacy",
          result.message ?? 'Activa "Reconocimiento de voz en línea" en la configuración de privacidad de Windows.',
        );
      case "unavailable":
        throw new SttError("unavailable", result.message ?? "El reconocimiento de voz de Windows no está disponible.");
      case "error":
        throw new SttError("other", result.message ?? "Fallo en el reconocimiento de voz de Windows.");
    }
  }
}

function stripInvokePrefix(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  return raw.replace(/^Error invoking remote method '[^']*': (?:Error: )?/, "").trim();
}
