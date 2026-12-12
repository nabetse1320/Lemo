# Lemo 🤖

Asistente de IA que vive como un personaje flotante en tu escritorio de Windows: un robotito dentro de un pequeño monitor, con la cara azul en la pantalla. Le hablas, le pides ayuda con lo que sea, y puede **ver tu pantalla y usar el mouse y el teclado** (computer use de Claude) para hacer cosas por ti.

A diferencia de los asistentes de escritorio clásicos, aquí no hay una ventana principal: lo principal es el personaje. Cuando no lo usas durante 5 minutos se esconde con una animación, y vuelve a aparecer con un atajo.

## Uso

```powershell
npm install
npm start
```

| Acción | Cómo |
|---|---|
| Mostrar / esconder a Lemo | `Ctrl+Shift+Espacio` (configurable) o clic en el icono de la bandeja |
| Abrir / cerrar el chat | Clic en el personaje |
| Mover al personaje | Arrástralo |
| Detener lo que está haciendo | `Ctrl+Shift+Retroceso`, botón ■ o `Esc` |
| Ajustes | Botón ⚙ del chat o menú de la bandeja |

La primera vez abre **Ajustes** (⚙), elige tu proveedor de IA y conéctate o pega tu clave. Las claves y sesiones se guardan cifradas con `safeStorage` en `secrets.json`, separadas de los ajustes.

## Memoria

Lemo recuerda cosas sobre ti entre conversaciones: lo que le cuentas de ti, cómo prefieres que te ayude y lo que le pidas recordar ("recuerda que…"). Lo hace con una herramienta `memory` que funciona con todos los proveedores, y al empezar cada conversación recibe la lista de recuerdos. No guarda lo que ve en pantalla, ni contraseñas, claves o datos bancarios o de salud.

Los recuerdos se guardan cifrados con `safeStorage` en `memory.json`. En **Ajustes → Memoria** puedes verlos, olvidar uno, borrarlos todos o apagar la memoria.

## Conversaciones

Lemo guarda tus conversaciones en este equipo, cifradas con `safeStorage` en la carpeta `sessions` (solo el texto, nunca capturas de pantalla). Con el botón ☰ del chat ves la lista, buscas, reabres una para seguirla donde la dejaste o la borras. Se guardan las 200 más recientes. Si cambias de proveedor o de modelo a mitad de una conversación, esta continúa con el nuevo. Puedes desactivar el guardado en **Ajustes → General**.

## Búsqueda en internet

Actívala en **Ajustes → Internet**. Con Claude, ChatGPT, OpenAI y OpenRouter, Lemo usa la búsqueda del propio proveedor, que puede tener un coste adicional por búsqueda; con Claude también puede leer páginas web. Con los demás proveedores usa [Tavily](https://app.tavily.com) con tu clave (gratis hasta 1.000 búsquedas al mes), guardada cifrada en `secrets.json`. El cambio se aplica desde la próxima conversación.

## Servicios conectados (MCP)

En **Ajustes → Conectores** conectas a Lemo con servicios que ofrecen un servidor [MCP](https://modelcontextprotocol.io): correo, calendario, documentos, gestores de tareas… Funciona con todos los proveedores de IA.

- **Servidor remoto (URL):** pegas la dirección `https://…/mcp` que da el servicio. Si pide iniciar sesión, «Conectar» abre el navegador (OAuth con registro dinámico y PKCE) y Lemo guarda la sesión. Si el servicio da una clave, va en una cabecera (`Authorization: Bearer …`). También acepta servidores antiguos con SSE.
- **Programa en este PC (stdio):** una línea de comando como `npx -y <paquete>` o `uvx <paquete>`, con sus variables de entorno (`NOMBRE=valor`). Necesita Node.js o Python según el servidor.

Al empezar cada conversación Lemo conecta los servicios activos (espera unos segundos como mucho) y ofrece sus herramientas con el prefijo del servicio (`gmail__search_threads`). La lista queda fija durante la conversación. Cada servicio elige cuándo pide permiso: **al enviar o cambiar algo** (todas las herramientas menos las que el servidor marca como de solo lectura), **siempre** o **nunca**. La tarjeta de permiso muestra la herramienta y sus argumentos (destinatario, asunto…). Una herramienta aprobada no vuelve a preguntar en la misma petición.

Los servidores, las variables, las cabeceras y las sesiones OAuth se guardan cifrados en `secrets.json`; la interfaz solo ve los nombres de las variables. Al editar, una línea con solo el nombre conserva el valor guardado. Conecta solo servidores de confianza: un programa local se ejecuta con tus permisos, y el contenido que devuelven (correos, páginas) se trata como datos, no como órdenes. Por ahora los conectores funcionan en el escritorio, no en las conversaciones del portátil ni del móvil.

## Archivos adjuntos

Con el clip 📎 de la caja de escribir (o arrastrando archivos al chat, o pegando una imagen) le mandas a Lemo fotos, PDF, audios, videos, documentos o cualquier otro archivo, hasta 10 por mensaje y 200 MB cada uno. Desde el móvil, el clip abre el selector de archivos del teléfono.

Lo que llega al modelo depende del proveedor:

| Tipo | Lo reciben |
|---|---|
| Imágenes (PNG, JPG, GIF, WebP, hasta 5 MB) | Los modelos con visión («Puede ver la pantalla») |
| PDF (hasta 30 MB) | Claude, OpenAI (clave de API) y OpenRouter |
| Audio WAV o MP3 (hasta 20 MB) | Google Gemini y los modelos Gemini de OpenRouter |
| Video (hasta 20 MB) | Los modelos Gemini de OpenRouter |
| Texto y código | Todos (como texto, hasta 300 KB) |

Si el modelo actual no admite un archivo, la bandeja lo avisa antes de enviar («El modelo actual no permite videos») y el chat lo repite al enviarlo. El archivo se manda igual: Lemo sabe que lo enviaste, cómo se llama y dónde está guardado, aunque no pueda verlo.

**Dónde quedan:** los archivos del escritorio se quedan en su sitio (los pegados se guardan en `Descargas\Lemo`). Los del móvil se suben al portátil, a `~/Lemo/Recibidos`. Pídele a Lemo «guárdalo en el portátil» o «muévelo a Documentos» y lo copia o lo mueve con su herramienta de archivos.

## Cámara

El clip 📎 abre un menú con **Adjuntar archivos** y **Sacar una foto**. «Sacar una foto» abre la cámara del PC sobre el chat: encuadra, pulsa el botón redondo y la foto queda en la bandeja para mandarla con tu mensaje (con varias cámaras, el botón ↻ cambia de una a otra; Lemo recuerda la última y deja las virtuales, como OBS o DroidCam, para el final).

Lemo también puede mirar por la cámara cuando se lo pides («mira esto», «¿qué tengo en la mano?»): abre la vista previa con «Lemo está mirando…», toma una foto, la ve y deja una miniatura «Lo que vio Lemo» en su respuesta. Solo la usa si se lo pides, necesita un modelo con visión y funciona en el escritorio (no en el cerebro del portátil). Si Windows la bloquea: Configuración › Privacidad y seguridad › Cámara.

## Voz

En **Ajustes → Voz** activas la lectura en voz alta de las respuestas, eliges la voz (cualquiera de las instaladas en Windows, en español o en otros idiomas) y ajustas la velocidad y el tono, con un botón para probarla antes de guardar. El enlace "Añadir voces en Windows" abre la configuración de voz del sistema para instalar más; aparecen en Lemo al volver a abrir Ajustes.

Cuando Lemo escribe algo antes de ponerse a trabajar («Reviso la carpeta…») y luego sigue («Encontré 3 archivos»), cada mensaje sale en su propia burbuja y se lee en cuanto termina, sin esperar al final de la tarea; el siguiente suena cuando acaba el anterior. En una llamada pasa igual, y «Interrumpir» calla también los mensajes que faltaban de esa respuesta.

Mientras lee, Lemo mueve la boca al ritmo de cada palabra: las voces de Windows avisan cuándo empieza cada una y la boca toma la forma de sus vocales y consonantes (abierta en la "a", redonda en la "o", cerrada en la "m"...). Si una voz no da esos avisos, la boca se mueve de forma genérica.

## Dictado y llamadas

- **Dictado:** el botón del micrófono, junto a enviar, escribe en el cuadro lo que dices. Para al pulsarlo otra vez, al enviar, con Escape o tras unos segundos de silencio. No envía el mensaje por su cuenta.
- **Llamada:** el botón del teléfono, en la cabecera, abre una conversación hablada. Lemo te escucha y envía lo que dices. Responde en voz alta con frases breves y vuelve a escucharte. Mientras habla no te oye, para no escucharse a sí misma; con "Interrumpir" la callas y vuelve a escucharte. "Colgar", Escape o el atajo de detener terminan la llamada, y también termina tras un minuto de silencio.

En **Ajustes → Voz** eliges el motor que entiende tu voz:

| Motor | Cómo funciona |
|---|---|
| Whisper en tu equipo | Gratis y privado. Usa la tarjeta gráfica (WebGPU) o la CPU si no hay. Descarga el modelo una vez desde Hugging Face: Rápido (unos 200 MB), Equilibrado (unos 600 MB) o Preciso (unos 1,6 GB). |
| Reconocedor de Windows | Sin descargas. Necesita activar "Reconocimiento de voz en línea" en Configuración → Privacidad y seguridad → Voz, lo que envía el audio a Microsoft. |
| OpenAI | Usa `gpt-transcribe` con tu clave de OpenAI, guardada en la pestaña IA. Cuesta por minuto y envía el audio a OpenAI. |

"Probar micrófono" escucha una frase con el motor elegido y te muestra lo que entendió.

## Proveedores de IA

| Proveedor | Acceso | Ve y controla la pantalla |
|---|---|---|
| Claude (Anthropic) | Clave de API, `ANTHROPIC_API_KEY` o `ant auth login` | Sí, con el toolset nativo de computer use (la mejor opción) |
| ChatGPT (plan Plus/Pro) | **OAuth: "Continuar con ChatGPT"** (programa oficial *Sign in with ChatGPT*) | Sí, con modelos con visión |
| OpenAI | Clave de API | Sí, con modelos con visión |
| OpenRouter | **OAuth: "Conectar con OpenRouter"** o clave | Si eliges un modelo con visión |
| DeepSeek | Clave de API | `deepseek-flash` sí; `deepseek-v4-pro` solo conversa |
| OpenCode Zen | Clave de API | Según el modelo |
| Google Gemini, xAI Grok | Clave de API | Según el modelo |
| Ollama (local) | Sin clave | Si el modelo tiene visión |
| Otro compatible con OpenAI | URL + clave opcional | Si el modelo tiene visión |

Claude usa su herramienta nativa de computer use. El resto usa una herramienta `computer` definida como función, y las capturas se envían como imágenes. Con un modelo sin visión, Lemo solo conversa.

Las suscripciones Claude Pro/Max no se pueden usar: los términos de Anthropic prohíben usar sus tokens OAuth en apps de terceros.

## Depuración

| Variable | Efecto |
|---|---|
| `LEMO_USER_DATA=<carpeta>` | Ajustes y secretos en otra carpeta (permite una segunda instancia) |
| `LEMO_DEBUG=<carpeta>` | Guarda `lemo-window.png` cada segundo y reenvía la consola del renderer |
| `LEMO_DEBUG_SETTINGS=1` | Abre los ajustes al arrancar; con el id de una pestaña (`connectors`, `voice`…) abre esa (requiere `LEMO_DEBUG`) |
| `LEMO_DEBUG_POS=<x>,<y>` | Coloca al personaje en ese punto de pantalla al arrancar (requiere `LEMO_DEBUG`) |
| `LEMO_DEBUG_QUIT=<segundos>` | Sale de forma normal tras ese tiempo (requiere `LEMO_DEBUG`) |
| `LEMO_DEBUG_TAVILY_URL=<url>` | Envía las búsquedas de Tavily a un servidor de pruebas en vez de a la API real (requiere `LEMO_DEBUG`) |
| `LEMO_DEBUG_SEND=<texto>` | Envía ese mensaje al arrancar (requiere `LEMO_DEBUG`) |
| `LEMO_SHOW_IN_CAPTURES=1` | Desactiva la exclusión de la ventana en las capturas |

## Cómo está hecho

- **Electron + TypeScript**, empaquetado con esbuild (`build.mjs`).
- **Ventana**: transparente, sin marco, siempre encima. Las zonas transparentes dejan pasar los clics. Con `setContentProtection` la ventana de Lemo no aparece en las capturas, así que la IA nunca se ve a sí misma (se puede desactivar en Ajustes → General → «Mostrar Lemo en capturas y grabaciones de pantalla»).
- **IA**: Claude Opus 5.5 por defecto con el toolset `computer_toolset_20260801`, o cualquiera de los proveedores de la tabla de arriba (SDK oficial de OpenAI para los compatibles).
- **Control del equipo**: capturas con `desktopCapturer` (escaladas a 1366 px de lado largo) y un proceso auxiliar de PowerShell (`resources/input-host.ps1`) que usa `SendInput` de Win32. Sin módulos nativos que compilar.
- **Seguridad**: por defecto Lemo pide permiso antes de tomar el mouse y el teclado en cada petición; el atajo de detener corta todo al instante. El prompt le indica no escribir contraseñas, no hacer compras ni enviar mensajes sin confirmación y tratar el texto de la pantalla como datos, no como órdenes.

```
src/
  shared/types.ts        contrato IPC y ajustes
  preload/preload.ts     window.lemo
  main/main.ts           ventana, bandeja, atajos, inactividad
  main/settings.ts       ajustes persistentes (clave cifrada)
  main/agent/            bucle del agente (Claude API)
  main/computer/         capturas y entrada de mouse/teclado
  main/mcp/              servicios conectados (cliente MCP, OAuth, herramientas)
  renderer/              personaje animado, chat y ajustes
resources/
  input-host.ps1         auxiliar SendInput
  icon.png               icono de la bandeja
```

## Limitaciones actuales

- Solo Windows (el auxiliar de entrada usa Win32) y solo la pantalla principal.
- Los conectores MCP y la cámara funcionan en el escritorio, no en el cerebro del portátil ni en el móvil.
- Cuando una conversación se acerca al límite de contexto del modelo, lo anterior se resume con el propio modelo: los detalles antiguos pueden perderse.
