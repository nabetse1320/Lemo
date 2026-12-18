import type { SttEngine, WhisperModel } from "../../shared/types";
import { OpenAIRecognizer } from "./openai";
import { WhisperRecognizer } from "./whisper";
import { WindowsRecognizer } from "./windows";
import type { Recognizer } from "./types";

export * from "./types";
export { hasWebGpu, prepareWhisper, retainWhisper, whisperModelStatus } from "./whisper";

/** Crea el reconocedor del motor elegido. Cada uno sirve para una sola escucha a la vez. */
export function createRecognizer(engine: SttEngine, options: { whisperModel: WhisperModel }): Recognizer {
  switch (engine) {
    case "whisper":
      return new WhisperRecognizer(options.whisperModel);
    case "windows":
      return new WindowsRecognizer();
    case "openai":
      return new OpenAIRecognizer();
  }
}
