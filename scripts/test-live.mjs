// Opt-in local display test. No files or network requests containing screen data.
import { buildSync } from "esbuild";
import electron from "electron";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const dir = mkdtempSync(join(tmpdir(), "lemo-live-"));
try {
  const outfile = join(dir, "test.cjs");
  buildSync({ platform: "node", bundle: true, external: ["electron"], outfile,
    stdin: { resolveDir: process.cwd(), contents: `
      import { app, desktopCapturer, screen, nativeImage } from "electron";
      import { Computer } from "./src/main/computer/computer";
      import { stableFrame } from "./src/main/computer/live";
      import assert from "node:assert/strict";
      app.on("window-all-closed", () => {});
      app.whenReady().then(async () => {
        app.getAppPath = () => process.cwd();
        const computer = new Computer();
        try {
          await computer.host.request({ cmd: "ping" });
          const original = computer.host.request.bind(computer.host);
          let frames = 0;
          computer.host.request = async cmd => { const r = await original(cmd); if (r.jpeg) frames++; return r; };
          for (let i=0; i<3; i++) {
            frames = 0;
            const start = Date.now();
            const shot = await computer.afterInput(new AbortController().signal);
            assert(frames > 0 && nativeImage.createFromBuffer(Buffer.from(shot.data, "base64")).getSize().width === shot.width);
            console.log(frames, "fotogramas nativos en", Date.now()-start, "ms");
          }
        } finally { computer.dispose(); }
        const capture = async () => {
          const sources = await desktopCapturer.getSources({types:["screen"],thumbnailSize:{width:1366,height:768}});
          return sources.find(s => s.display_id === String(screen.getPrimaryDisplay().id)).thumbnail;
        };
        for (let i=0; i<3; i++) {
          let count = 0;
          const start = Date.now();
          const frame = await stableFrame(() => {count++; return capture()}, new AbortController().signal);
          assert(!frame.isEmpty() && frame.toJPEG(80).length);
          console.log(count, "muestras en", Date.now()-start, "ms");
        }
        const cancel = new AbortController();
        const pending = stableFrame(capture, cancel.signal);
        cancel.abort();
        await assert.rejects(pending, {name:"AbortError"});
        const dark = nativeImage.createFromBitmap(Buffer.alloc(160*90*4), {width:160,height:90});
        const light = nativeImage.createFromBitmap(Buffer.alloc(160*90*4,255), {width:160,height:90});
        let calls = 0;
        assert.equal(await stableFrame(async () => ++calls < 3 ? dark : light, new AbortController().signal),light);
        assert.equal(calls,5);
        app.exit(0);
      }).catch(e => { console.error(e.message); app.exit(1); });
    ` } });
  const result = spawnSync(electron, ["--user-data-dir="+dir, outfile], { stdio:"inherit", timeout:15000, windowsHide:true });
  process.exitCode = result.status ?? 1;
} finally {
  rmSync(dir, { recursive:true, force:true, maxRetries:4 });
}
