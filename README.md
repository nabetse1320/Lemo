# Lemo 🍋

Asistente de IA que vive como un personaje flotante en tu escritorio de Windows. Le hablas, le pides ayuda con lo que sea, y puede **ver tu pantalla y usar el mouse y el teclado** (computer use de Claude) para hacer cosas por ti.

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

La primera vez abre **Ajustes** y pega tu clave de API de Anthropic (se guarda cifrada con `safeStorage`). Si no pones clave, Lemo usa `ANTHROPIC_API_KEY` o el perfil de `ant auth login`.

## Cómo está hecho

- **Electron + TypeScript**, empaquetado con esbuild (`build.mjs`).
- **Ventana**: transparente, sin marco, siempre encima. Las zonas transparentes dejan pasar los clics. Con `setContentProtection` la ventana de Lemo no aparece en las capturas, así que la IA nunca se ve a sí misma.
- **IA**: Claude Opus 5.5 por defecto (configurable a Sonnet 5.5 o Haiku 5.5) con el toolset `computer_toolset_20260801`, streaming, pensamiento adaptativo y fallback del servidor ante rechazos.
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
  renderer/              personaje animado, chat y ajustes
resources/
  input-host.ps1         auxiliar SendInput
  icon.png               icono de la bandeja
```

## Limitaciones actuales

- Solo Windows (el auxiliar de entrada usa Win32) y solo la pantalla principal.
- Conversación por texto; la voz es solo de salida (lectura en voz alta opcional).
- Las conversaciones largas con muchas capturas se reinician solas para no crecer sin límite.
