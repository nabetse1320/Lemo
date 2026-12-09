// One-shot HTTP server on loopback that receives an OAuth redirect.
import http from "node:http";
import type { AddressInfo } from "node:net";

export interface LoopbackOptions {
  /** Loopback addresses to bind, e.g. ["127.0.0.1"] or ["127.0.0.1", "::1"]. All share one port. */
  hosts: string[];
  /** Port to try first; if busy, a random port is used. */
  preferredPort?: number;
  /** Path that receives the callback. Other paths get 404. */
  path: string;
  signal: AbortSignal;
  timeoutMs: number;
}

export interface Loopback {
  port: number;
  /** Resolves with the query params of the callback. Rejects on timeout, abort or close(). */
  waitForCallback(): Promise<URLSearchParams>;
  /** Closes every server. Pending waitForCallback() rejects if it has not resolved yet. */
  close(): void;
}

const ALLOWED_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);
const TEXT_HEADERS = { "content-type": "text/plain; charset=utf-8" } as const;
const HTML_HEADERS = {
  "content-type": "text/html; charset=utf-8",
  "cache-control": "no-store",
  connection: "close",
} as const;

const OK_PAGE = page("Listo. Ya puedes volver a Lemo.");
const ERROR_PAGE = page("No se completó el inicio de sesión.");

function page(message: string): string {
  return `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Lemo</title></head>` +
    `<body style="font-family:system-ui,sans-serif;text-align:center;margin-top:20vh">` +
    `<p style="font-size:1.25rem">${message}</p></body></html>`;
}

function listen(server: http.Server, port: number, host: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const onError = (err: Error): void => {
      server.off("listening", onListening);
      reject(err);
    };
    const onListening = (): void => {
      server.off("error", onError);
      resolve((server.address() as AddressInfo).port);
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(port, host);
  });
}

/** Starts the callback server. Resolves once bound; the callback is awaited with waitForCallback(). */
export async function startLoopback(opts: LoopbackOptions): Promise<Loopback> {
  if (opts.hosts.length === 0) throw new Error("No hay dirección de loopback para el inicio de sesión.");
  if (opts.signal.aborted) throw new Error("Inicio de sesión cancelado.");

  const servers: http.Server[] = [];
  let done = false;
  let handled = false;
  let settle!: (params: URLSearchParams) => void;
  let fail!: (err: Error) => void;
  const callback = new Promise<URLSearchParams>((resolve, reject) => {
    settle = resolve;
    fail = reject;
  });
  // Avoid an unhandled rejection when nobody awaits waitForCallback().
  callback.catch(() => undefined);

  let timer: NodeJS.Timeout | undefined;
  const onAbort = (): void => finish(new Error("Inicio de sesión cancelado."));

  const cleanup = (): void => {
    clearTimeout(timer);
    opts.signal.removeEventListener("abort", onAbort);
    // Stop accepting; in-flight responses (the "Listo" page) still finish.
    for (const server of servers) {
      server.close();
      server.closeIdleConnections();
    }
  };

  const finish = (err: Error | undefined, params?: URLSearchParams): void => {
    if (done) return;
    done = true;
    if (err || !params) fail(err ?? new Error("Inicio de sesión cancelado."));
    else settle(params);
    cleanup();
  };

  const onRequest = (req: http.IncomingMessage, res: http.ServerResponse): void => {
    // Reject Host headers that are not loopback names (DNS rebinding guard).
    const hostname = (req.headers.host ?? "").replace(/:\d+$/, "");
    if (!ALLOWED_HOSTS.has(hostname)) {
      res.writeHead(403, TEXT_HEADERS);
      res.end("Host no permitido.");
      return;
    }
    let url: URL;
    try {
      url = new URL(req.url ?? "/", "http://localhost");
    } catch {
      res.writeHead(400, TEXT_HEADERS);
      res.end("Solicitud no válida.");
      return;
    }
    if (url.pathname !== opts.path) {
      res.writeHead(404, TEXT_HEADERS);
      res.end("No encontrado.");
      return;
    }
    if (handled || done) {
      res.writeHead(410, TEXT_HEADERS);
      res.end("Este inicio de sesión ya terminó.");
      return;
    }
    handled = true;
    const params = url.searchParams;
    const body = params.has("error") ? ERROR_PAGE : OK_PAGE;
    res.writeHead(200, HTML_HEADERS);
    res.end(body);
    finish(undefined, params);
  };

  // First host: preferred port, falling back to a random port if busy.
  const [firstHost, ...otherHosts] = opts.hosts as [string, ...string[]];
  let port: number;
  let firstServer = http.createServer(onRequest);
  try {
    port = await listen(firstServer, opts.preferredPort ?? 0, firstHost);
  } catch (err) {
    if (opts.preferredPort === undefined) {
      throw new Error(`No pude abrir el servidor local del inicio de sesión: ${describe(err)}`);
    }
    firstServer = http.createServer(onRequest);
    try {
      port = await listen(firstServer, 0, firstHost);
    } catch (retryErr) {
      throw new Error(`No pude abrir el servidor local del inicio de sesión: ${describe(retryErr)}`);
    }
  }
  servers.push(firstServer);

  // Other hosts share the same port; failures (e.g. no IPv6) are ignored.
  for (const host of otherHosts) {
    const server = http.createServer(onRequest);
    try {
      await listen(server, port, host);
      servers.push(server);
    } catch {
      // Host not available on this machine: serve on the others.
    }
  }

  if (opts.signal.aborted) {
    cleanup();
    throw new Error("Inicio de sesión cancelado.");
  }
  opts.signal.addEventListener("abort", onAbort, { once: true });
  timer = setTimeout(() => finish(new Error("El inicio de sesión tardó demasiado.")), opts.timeoutMs);

  return {
    port,
    waitForCallback: () => callback,
    close: () => {
      if (!done) {
        done = true;
        fail(new Error("Inicio de sesión cancelado."));
      }
      cleanup();
    },
  };
}

function describe(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
