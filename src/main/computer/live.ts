import type { NativeImage } from "electron";
import { setTimeout as delay } from "node:timers/promises";

// Sample on demand, keeping just the current full frame and a small visual fingerprint.
export async function stableFrame(capture: () => Promise<NativeImage>, signal: AbortSignal) {
  const start = performance.now();
  let previous: Buffer | undefined;
  let quiet = 0;
  for (let frames = 1; ; frames++) {
    signal.throwIfAborted();
    const image = await capture();
    signal.throwIfAborted();
    const elapsed = performance.now() - start;
    if (elapsed >= 420 || frames >= 8) return image;
    const pixels = image.resize({ width: 160, height: 90, quality: "good" }).toBitmap();
    if (previous && previous.length === pixels.length) {
      let changes = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        if (Math.abs(previous[i] - pixels[i]) + Math.abs(previous[i+1] - pixels[i+1]) +
            Math.abs(previous[i+2] - pixels[i+2]) > 36 && ++changes > 8) break;
      }
      quiet = changes <= 8 ? quiet + 1 : 0;
      if (quiet >= 2 && elapsed >= 120) return image;
    }
    previous = pixels;
    await delay(60, undefined, { signal });
  }
}
