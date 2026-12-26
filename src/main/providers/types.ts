// Contrato de los motores de conversación. Todos exponen la misma interfaz a main.
import type { ShowImage } from "../agent/show-image";
import type { AssistantEvent, ProviderId, RequestApproval, Session, SessionTurn, Settings } from "../../shared/types";
import type { IMemory } from "../memory/types";
import type { IHands } from "../hands/types";
import type { IBrowser } from "../browser/browser";
import type { ITasks } from "../tasks/tasks";
import type { NotifyFn } from "../tasks/tool";
import type { IScreenRouter } from "../screen/types";
import type { IMcp } from "../mcp/toolset";
import type { IExpressions } from "../expressions";
import type { IBoard } from "../board/board";
import type { ICamera } from "../camera";
import type { IPhone } from "../phone";
import type { IPc } from "../pc";
import type { EngineAttachment } from "./attachments";
import type { Interjection } from "./interject";
import type { HistoryReader } from "../context/history";
import type { CompleteFn } from "../context/compact";

/** Credenciales resueltas para una petición. */
export interface Credentials {
  /** Clave de API (Authorization: Bearer / x-api-key). */
  apiKey?: string;
  /** Token OAuth de acceso vigente (ChatGPT). Se usa como Bearer. */
  accessToken?: string;
}

export interface EngineDeps {
  /**
   * Formularios seguros (herramienta secure_form, ver secure-form.ts). Los motores la ofrecen con o
   * sin visión y ejecutan sus llamadas con secureForm.request (sin aprobación ni contar como fallo).
   */
  secureForm?: import("../secure-form").ISecureForm;
  progress?: () => import("./quota").TurnProgress | undefined;
  quotaFailure?: (error:unknown) => void;
  /** Guarda los tiempos de cada paso (ver agent/pace.ts). */
  pace?: (row: import("../agent/pace").PaceRow) => void;
  configuredProvider?: (id: ProviderId) => boolean;
  modelCatalog?: (s: Settings) => Promise<import("../../shared/types").ModelInfo[]>;
  linuxUI?: EngineDeps["windowsUI"];
  /** Sin key lista los controles; con key actúa sobre uno; con write pone texto en un campo (solo Windows). */
  windowsUI?: (key: string | undefined, signal: AbortSignal, write?: import("../agent/work").FieldWrite) => Promise<import("../agent/work").DesktopResult>;
  skillOptOut?: () => AbortSignal;
  skills?: Pick<import("../skills").SkillLibrary, "resolve" | "learningEnabled" | "learn"> & Partial<Pick<import("../skills").SkillLibrary,"lessons"|"saveLessons">>;
  /** Solo el texto visible de la conversación en curso. */
  history?: HistoryReader;
  getSummary?: () => string | undefined;
  saveCheckpoint?: (summary: string, previous?: SessionTurn[]) => void;
  /** Hilo sin fin (la principal o un bot): lo hablado en el otro equipo que el motor aún no tiene. Pedirlo lo da por leído. */
  news?: () => SessionTurn[];
  /** Es un hilo que no se acaba: la conversación principal o la de un bot. */
  longThread?: () => boolean;
  /** Diario del hilo: los últimos días o los pedidos («20261224»). Vacío fuera de uno. */
  diary?: (from?: string, to?: string) => string;
  /** Las demás conversaciones guardadas, para buscar en ellas desde la principal si el usuario lo pide. */
  otherSessions?: () => Iterable<Session>;
  /** En la conversación de un bot, su trabajo (shared/bots.ts). Va en las instrucciones, antes que los recuerdos. */
  persona?: () => string;
  /** Crear bots (herramienta bots, ver main/bots.ts). La ofrecen como los encargos. */
  bots?: import("../bots").IBots;
  getSettings: () => Settings;
  /**
   * Control de la pantalla: el router reparte entre este PC y el host emparejado (IComputer +
   * reset/promptSection/runSwitch/targetLabel/isLocal, ver screen/types.ts). Los motores llaman a
   * reset() al empezar cada conversación, ofrecen use_screen junto a computer y no llaman a
   * onWorkingChange salvo que la pantalla actual sea la local.
   */
  computer: IScreenRouter;
  emit: (e: AssistantEvent) => void;
  /** Pide permiso al usuario para usar mouse/teclado. Resuelve true/false. */
  requestApproval: RequestApproval;
  /** true al empezar la primera acción de entrada de una petición; false al terminar la petición. */
  onWorkingChange?: (working: boolean) => void;
  /**
   * Credenciales del proveedor. Para ChatGPT refresca el token si caducó.
   * Lanza Error (mensaje en español) si no hay forma de autenticarse.
   */
  getCredentials: (provider: ProviderId) => Promise<Credentials>;
  /**
   * Memoria a largo plazo. Los motores, al empezar cada conversación (historial vacío), toman
   * memoryPromptSection(memory.list()) si settings.memory está activo y lo añaden al prompt de
   * sistema durante toda la conversación (no se recalcula en cada petición, para no invalidar la
   * caché). Con la memoria activa ofrecen la herramienta "memory" (ver memory/tool.ts) aunque el
   * modelo no tenga visión, y ejecutan sus llamadas con runMemoryCall.
   */
  memory: IMemory;
  /**
   * Clave de Tavily guardada, o undefined. Búsqueda web: los motores fijan al empezar cada
   * conversación (y en loadHistory) si está activa, con settings.webSearch, y no la cambian hasta
   * reset(). Con webSearchMode(provider) === "native" usan la herramienta del proveedor; con
   * "tavily" ofrecen la herramienta propia de search/tavily.ts solo si hay clave. Añaden
   * WEB_SEARCH_PROMPT al prompt de sistema cuando la búsqueda queda activa.
   */
  getSearchKey: () => string | undefined;
  /**
   * Manos de Lemo: herramientas `files` y `run_command` (ver hands/types.ts, contrato del módulo).
   * Los motores, al empezar cada conversación (y en loadHistory), fijan si están activas con
   * hands.isEnabled() y, si lo están, toman hands.promptSection() una vez para el prompt de sistema
   * (no se recalcula durante la conversación, para no invalidar la caché). Las ofrecen con o sin
   * visión y ejecutan sus llamadas con hands.run. No pasan por la aprobación de computer use ni
   * cuentan para sus fallos.
   */
  hands: IHands;
  /** Manda al chat una imagen que el modelo ya recibió (herramienta show_image). */
  showImage?: ShowImage;
  /**
   * Navegador del Lemo Host (herramienta browser, ver browser/browser.ts). Los motores, al empezar
   * cada conversación (y en loadHistory), fijan si está activo con browser.isAvailable() (hay host
   * emparejado) y, si lo está, toman browser.promptSection() una vez para el prompt de sistema. Lo
   * ofrecen con o sin visión (es texto) y ejecutan sus llamadas con browser.run. Como las manos, no
   * cuentan para la aprobación ni para los fallos del computer use. Opcional: sin él, no se ofrece.
   */
  browser?: IBrowser;
  /**
   * Tareas programadas (herramienta scheduled_tasks, ver tasks/tool.ts). Los motores, al empezar cada
   * conversación (y en loadHistory), fijan si está activa con tasks.isAvailable() y toman la sección
   * de prompt una vez. Opcional: sin él, no se ofrece. Las llamadas se ejecutan con runTasksTool.
   */
  tasks?: ITasks;
  /**
   * Avisos al móvil (herramienta notify_user). Solo lo define el cerebro del host, con la conversación
   * de cada petición; sin él, la herramienta no se ofrece. Lo fijan los motores como tasks.
   */
  notify?: NotifyFn;
  /**
   * Encargos (herramienta background_task, ver errands/errands.ts): trabajos largos en una conversación aparte. Solo
   * se ofrece en la conversación principal, que es donde isAvailable() lo permite. Lo fijan los motores como tasks.
   */
  errands?: import("../errands/errands").IErrands;
  /**
   * Servicios conectados por MCP (ver mcp/toolset.ts, contrato de McpToolset). Los motores, al empezar
   * cada conversación (y tras loadHistory, en la siguiente petición), toman `await mcp.toolset()` una
   * vez y ofrecen sus herramientas durante toda la conversación. Opcional: sin él (cerebro del host),
   * no se ofrecen.
   */
  mcp?: IMcp;
  /**
   * Expresiones de la cara (herramienta face_expressions, ver expressions.ts). Los motores la ofrecen
   * siempre que exista (es texto) y añaden expressions.promptSection() al prompt de sistema en cada
   * petición (solo cambia al crear o borrar expresiones). Se ejecuta con expressions.run, sin
   * aprobación ni captura. Opcional: sin él (cerebro del host), no se ofrece.
   */
  expressions?: IExpressions;
  /**
   * Llamada de voz de la ventana (herramienta end_call, ver voice-call.ts). Los motores la ofrecen
   * siempre que exista; sin llamada en curso, la herramienta responde con un error. Sin aprobación ni
   * captura. Opcional: sin él (cerebro del host), no se ofrece.
   */
  voiceCall?: import("../voice-call").IVoiceCall;
  /**
   * Cámara del PC (herramienta camera, ver camera.ts). Los motores la ofrecen solo con visión y
   * ejecutan sus llamadas con camera.run, sin la aprobación de computer use ni contar como fallo; la
   * foto vuelve al modelo como imagen. Opcional: sin él (cerebro del host), no se ofrece.
   */
  camera?: ICamera;
  /**
   * Placa ESP32 vinculada a este PC (herramienta esp32_board, ver board/tool.ts). Los motores la ofrecen
   * con o sin visión mientras board.isAvailable(), y ejecutan sus llamadas con board.run, que pide su propio
   * permiso. Opcional: sin él (cerebro del host), no se ofrece.
   */
  board?: IBoard;
  /**
   * Teléfono del usuario (herramienta phone, ver phone.ts). Solo lo define el cerebro del host. Los
   * motores la ofrecen solo con visión y ejecutan sus llamadas con phone.run, que pide su propio
   * permiso; no cuenta para la aprobación ni los fallos del computer use. La captura vuelve como imagen.
   */
  phone?: IPhone;
  /**
   * Lemo del PC de Windows (herramienta ask_pc, ver pc.ts). Solo lo define el cerebro del host, y solo
   * mientras el PC está conectado y acepta encargos. pc.run pide su propio permiso.
   */
  pc?: IPc;
  /**
   * Mensajes que el usuario escribió mientras el motor trabajaba (ver interject.ts). Los motores los
   * recogen tras cada lote de resultados de herramientas (si no se detuvo) y los añaden al historial
   * junto a esos resultados, con interjectionPrompt y sus adjuntos. Quien los entrega avisa a la UI.
   * Opcional: sin él (cerebro del host), no se recogen.
   */
  takeInterjections?: () => Interjection[];
  /**
   * Subagentes (herramienta subagents, ver agent/subagents.ts). Los pone el router; los
   * motores la ofrecen con o sin visión mientras subagents.isAvailable() y ejecutan sus llamadas con
   * subagents.run. No cuenta para la aprobación ni los fallos del computer use.
   */
  subagents?: import("../agent/subagents").ISubagents;
  /**
   * Este motor es un subagente: usa el prompt de worker y solo las herramientas de workerTools, sin
   * plan, preguntas al usuario ni delegación. Las demás capacidades de EngineDeps no se le pasan.
   */
  worker?: import("../agent/subagents").Worker;
}

/** Interfaz común de todos los motores (y del router que los elige). */
export interface IAssistant {
  readonly busy: boolean;
  /** Nunca lanza: los problemas se notifican con emit({type:"error"}). Siempre termina con message_done y estado idle. */
  /**
   * `attachments`: archivos que adjuntó el usuario (ver providers/attachments.ts). El motor los pasa
   * por prepareAttachments con su proveedor, modelo y visión, emite un notice por cada aviso, manda
   * al modelo los incluidos y añade la nota al texto. `text` sigue siendo el objetivo de la petición.
   */
  send(text: string, attachments?: readonly EngineAttachment[]): Promise<void>;
  stop(): void;
  /** Limpia el historial (detiene antes si está ocupado) y emite conversation_reset. */
  reset(reason?: string): void;
  /**
   * Sustituye la conversación por una guardada, en silencio (sin emitir conversation_reset):
   * detiene lo que esté en curso, limpia el historial y lo rellena con normalizeTurns(turns) como
   * mensajes de texto (usuario/asistente). Si la memoria está activa, fija la sección de memoria
   * de esta conversación igual que al empezar una nueva, porque el historial ya no estará vacío.
   */
  loadHistory(turns: readonly SessionTurn[]): void;
  /** Consulta suelta al modelo, sin herramientas y sin tocar la conversación. Lanza si falla. */
  ask: CompleteFn;
}
