# Lemo ðŸ‹

Asistente de IA que vive como un personaje flotante en tu escritorio de Windows. Le hablas, le pides ayuda con lo que sea, y puede **ver tu pantalla y usar el mouse y el teclado** (computer use de Claude) para hacer cosas por ti.

A diferencia de los asistentes de escritorio clÃ¡sicos, aquÃ­ no hay una ventana principal: lo principal es el personaje. Cuando no lo usas durante 5 minutos se esconde con una animaciÃ³n, y vuelve a aparecer con un atajo.

## Uso

```powershell
npm install
npm start
```

| AcciÃ³n | CÃ³mo |
|---|---|
| Mostrar / esconder a Lemo | `Ctrl+Shift+Espacio` (configurable) o clic en el icono de la bandeja |
| Abrir / cerrar el chat | Clic en el personaje |
| Mover al personaje | ArrÃ¡stralo |
| Detener lo que estÃ¡ haciendo | `Ctrl+Shift+Retroceso`, botÃ³n â–  o `Esc` |
| Ajustes | BotÃ³n âš™ del chat o menÃº de la bandeja |

La primera vez abre **Ajustes** (âš™), elige tu proveedor de IA y conÃ©ctate o pega tu clave. Las claves y sesiones se guardan cifradas con `safeStorage` en `secrets.json`, separadas de los ajustes.

## Proveedores de IA

| Proveedor | Acceso | Ve y controla la pantalla |
|---|---|---|
| Claude (Anthropic) | Clave de API, `ANTHROPIC_API_KEY` o `ant auth login` | SÃ­, con el toolset nativo de computer use (la mejor opciÃ³n) |
| ChatGPT (plan Plus/Pro) | **OAuth: "Continuar con ChatGPT"** (programa oficial *Sign in with ChatGPT*) | SÃ­, con modelos con visiÃ³n |
| OpenAI | Clave de API | SÃ­, con modelos con visiÃ³n |
| OpenRouter | **OAuth: "Conectar con OpenRouter"** o clave | Si eliges un modelo con visiÃ³n |
| DeepSeek | Clave de API | `deepseek-flash` sÃ­; `deepseek-v4-pro` solo conversa |
| OpenCode Zen | Clave de API | SegÃºn el modelo |
| Google Gemini, xAI Grok | Clave de API | SegÃºn el modelo |
| Ollama (local) | Sin clave | Si el modelo tiene visiÃ³n |
| Otro compatible con OpenAI | URL + clave opcional | Si el modelo tiene visiÃ³n |

Claude usa su herramienta nativa de computer use. El resto usa una herramienta `computer` definida como funciÃ³n, y las capturas se envÃ­an como imÃ¡genes. Con un modelo sin visiÃ³n, Lemo solo conversa.

Las suscripciones Claude Pro/Max no se pueden usar: los tÃ©rminos de Anthropic prohÃ­ben usar sus tokens OAuth en apps de terceros.

## DepuraciÃ³n

| Variable | Efecto |
|---|---|
| `LEMO_USER_DATA=<carpeta>` | Ajustes y secretos en otra carpeta (permite una segunda instancia) |
| `LEMO_DEBUG=<carpeta>` | Guarda `lemo-window.png` cada segundo y reenvÃ­a la consola del renderer |
| `LEMO_DEBUG_SETTINGS=1` | Abre los ajustes al arrancar (requiere `LEMO_DEBUG`) |
| `LEMO_DEBUG_POS=<x>,<y>` | Coloca al personaje en ese punto de pantalla al arrancar (requiere `LEMO_DEBUG`) |
| `LEMO_DEBUG_QUIT=<segundos>` | Sale de forma normal tras ese tiempo (requiere `LEMO_DEBUG`) |
| `LEMO_DEBUG_SEND=<texto>` | EnvÃ­a ese mensaje al arrancar (requiere `LEMO_DEBUG`) |
| `LEMO_SHOW_IN_CAPTURES=1` | Desactiva la exclusiÃ³n de la ventana en las capturas |

## CÃ³mo estÃ¡ hecho

- **Electron + TypeScript**, empaquetado con esbuild (`build.mjs`).
- **Ventana**: transparente, sin marco, siempre encima. Las zonas transparentes dejan pasar los clics. Con `setContentProtection` la ventana de Lemo no aparece en las capturas, asÃ­ que la IA nunca se ve a sÃ­ misma.
- **IA**: Claude Opus 5.5 por defecto con el toolset `computer_toolset_20260801`, o cualquiera de los proveedores de la tabla de arriba (SDK oficial de OpenAI para los compatibles).
- **Control del equipo**: capturas con `desktopCapturer` (escaladas a 1366 px de lado largo) y un proceso auxiliar de PowerShell (`resources/input-host.ps1`) que usa `SendInput` de Win32. Sin mÃ³dulos nativos que compilar.
- **Seguridad**: por defecto Lemo pide permiso antes de tomar el mouse y el teclado en cada peticiÃ³n; el atajo de detener corta todo al instante. El prompt le indica no escribir contraseÃ±as, no hacer compras ni enviar mensajes sin confirmaciÃ³n y tratar el texto de la pantalla como datos, no como Ã³rdenes.

```
src/
  shared/types.ts        contrato IPC y ajustes
  preload/preload.ts     window.lemo
  main/main.ts           ventana, bandeja, atajos, inactividad
  main/settings.ts       ajustes persistentes (clave cifrada)
  main/agent/            bucle del agente (Claude API)
  main/computer/         capturas y entrada de mouse/teclado
  renderer/              personaje animado, chat y ajustes
resources/
  input-host.ps1         auxiliar SendInput
  icon.png               icono de la bandeja
```

## Limitaciones actuales

- Solo Windows (el auxiliar de entrada usa Win32) y solo la pantalla principal.
- ConversaciÃ³n por texto; la voz es solo de salida (lectura en voz alta opcional).
- Las conversaciones largas con muchas capturas se reinician solas para no crecer sin lÃ­mite.
