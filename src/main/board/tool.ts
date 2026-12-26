// Herramienta esp32_board: lo que el modelo puede hacer con la placa ESP32 conectada a este PC.
// La ejecuta board.ts. La guía larga (funciones de Lua y reglas) solo se manda si la pide, para no gastar tokens.
import { FREE_PINS } from "./rule";

export const BOARD_TOOL_NAME = "esp32_board";

export const BOARD_TOOL_DESCRIPTION =
  "Placa ESP32-S3 del usuario, conectada a este PC por USB, Wi-Fi o Bluetooth. Úsala para manejar sus pines (encender, leer, PWM, servo, " +
  "tono), para guardar en ella programas en Lua que siguen funcionando con el PC apagado, y para crear reglas «cuando pase esto en el PC, " +
  "en Lemo o en la placa, haz esto otro» (p. ej. vibrar cuando llegue una notificación de WhatsApp), que se cumplen solas sin gastar tokens. " +
  "Empieza por `status` si no conoces su estado. Antes de escribir un programa o una regla, pide `guide`. Encender algo, guardar o " +
  "ejecutar un programa y crear una regla pide permiso al usuario; leer y parar, no. Si no sabes a qué pin está conectado algo, pregúntalo. " +
  "Un motor, un relé o una tira de luces nunca va directo a un pin: hace falta un módulo o un transistor con diodo.";

export const BOARD_TOOL_PARAMETERS = {
  type: "object",
  properties: {
    action: {
      type: "string",
      enum: [
        "status", "guide", "pin_write", "pin_pwm", "pin_servo", "pin_tone", "pin_mode", "pin_read",
        "program_save", "program_run", "program_stop", "program_show", "program_output", "program_autostart", "program_delete", "event_send",
        "rule_save", "rule_toggle", "rule_test", "rule_delete",
      ],
      description:
        "status: conexión, pines, programas y reglas. guide: cómo escribir programas y reglas. program_output: lo que imprimió un programa y su error. " +
        "event_send: manda un suceso a los programas que corren. rule_test: hace ahora lo que hace la regla.",
    },
    pin: { type: "integer", description: `Número de GPIO. Libres: ${FREE_PINS.join(", ")}. Analógicos: 1, 2 y del 5 al 10.` },
    on: { type: "boolean", description: "pin_write: encender o apagar. program_autostart y rule_toggle: activar o no." },
    percent: { type: "number", description: "pin_pwm: de 0 a 100." },
    hz: { type: "integer", description: "pin_pwm (1000 si falta) y pin_tone." },
    ms: { type: "integer", description: "pin_write, pin_pwm y pin_tone: se apaga solo al pasar este tiempo. Úsalo con motores." },
    times: { type: "integer", description: "Con ms: cuántas veces se repite (1 a 20)." },
    gap_ms: { type: "integer", description: "Con times: pausa entre una y otra (150 si falta)." },
    degrees: { type: "number", description: "pin_servo: de 0 a 180." },
    mode: { type: "string", enum: ["output", "input", "pullup", "pulldown", "off"], description: "pin_mode." },
    analog: { type: "boolean", description: "pin_read: true para leer milivoltios." },
    name: { type: "string", description: "Nombre del programa o de la regla: minúsculas, números y guiones, máximo 24." },
    description: { type: "string", description: "program_save: qué hace, en una frase para el usuario." },
    code: { type: "string", description: "program_save: el código Lua (máximo 16 KB)." },
    pins: { type: "array", items: { type: "integer" }, description: "program_save: todos los pines que usa. La placa no le deja tocar otros." },
    autostart: { type: "boolean", description: "program_save: true para que arranque solo al encender la placa." },
    seconds: { type: "integer", description: "program_save: tiempo máximo de cada ejecución. 0 o sin poner: sin límite." },
    data: { description: "program_run (llega como `arg`) y event_send: texto, número u objeto pequeño." },
    event: { type: "string", description: "event_send: nombre del suceso." },
    when: { type: "object", description: "rule_save: cuándo. Ver guide.", additionalProperties: true },
    do: { type: "array", items: { type: "object", additionalProperties: true }, description: "rule_save: qué hacer. Ver guide." },
    cooldown: { type: "number", description: "rule_save: segundos mínimos entre una vez y la siguiente." },
  },
  required: ["action"],
  additionalProperties: false,
} as const;

export const BOARD_GUIDE = `PROGRAMAS (Lua 5.4, números de 32 bits)
Funciones de la placa:
- pinMode(pin, "output"|"input"|"pullup"|"pulldown"|"off")
- digitalWrite(pin, 0|1); digitalRead(pin) da 0 o 1 (en Lua el 0 cuenta como verdadero: compara con == 1)
- analogRead(pin) da milivoltios (pines 1, 2 y 5 a 10; máximo unos 3100)
- pwm(pin, porcentaje[, hz]); servo(pin, grados); tone(pin, hz[, ms]), con hz 0 calla
- pulse(pin, microsegundos): pulso corto; pulseIn(pin, nivel[, límite_us]): duración en µs, 0 si no llega (HC-SR04)
- i2c(sda, scl[, hz]); i2cScan(); i2cWrite(dirección, byte, …) da true o false; i2cRead(dirección, n) da una tabla o nil
- sleep(ms); millis(); print(…) (se lee con program_output)
- wait([nombre][, ms]): espera un suceso y da nombre, dato; nil si se acaba el tiempo. Con nombre, descarta los demás
- emit(nombre[, dato]): avisa al PC (texto de hasta 64 bytes, número o verdadero/falso); solo hace algo si hay una regla «board»
- touched(): si se está tocando el sensor. Sus gestos llegan a wait() como touch, double, hold y release
- arg: el dato con el que se ejecutó (nil si no hay)
No hay load, os, io, require, coroutine ni debug. Un bucle sin sleep() ni wait() se corta a los 10 s. 256 KB de memoria por programa, 4 a la vez y 16 guardados.
Al acabar bien, los pines se quedan como estén; si falla o se para, lo que encendió se apaga. Dos programas no comparten pin.
Ejemplo, un botón entre el pin 7 y GND que avisa al PC:
pinMode(7, "pullup")
while true do
  if digitalRead(7) == 0 then emit("boton") while digitalRead(7) == 0 do sleep(20) end end
  sleep(20)
end
Tras guardarlo, ejecútalo y mira program_output y status para comprobar que va bien.

REGLAS: rule_save con name, when, do (de 1 a 8 acciones, en orden) y cooldown. Guardar con un nombre que ya existe la cambia.
when, uno de:
- {type:"notification", app?:"WhatsApp"}: notificación de Windows de esa aplicación (parte del nombre), o cualquiera. Lo que llega de una web sale con el nombre del navegador. No se puede filtrar por el texto
- {type:"lemo", state:"done"|"approval"|"error"|"talking"|"listening"|"thinking"|"working"|"idle"}: done es que terminó de responder; approval, que pide permiso
- {type:"program", name:"spotify", change:"opened"|"closed"}: nombre del .exe
- {type:"pc", event:"lock"|"unlock"|"suspend"|"resume"|"plugged"|"unplugged"|"battery_low", below?:20}
- {type:"file", path:"C:\\\\ruta\\\\completa", change:"created"|"changed"|"deleted"|"any"}: archivo o carpeta (sin subcarpetas)
- {type:"time", at:"08:30", days?:[1,2,3,4,5]} (1 es lunes) o {type:"every", minutes:30}
- {type:"board", event:"boton", program?:"nombre"}: un emit() de un programa, o un gesto del sensor: touch, double, hold
do, en la placa:
- {type:"pulse", pin, ms, percent?, times?, gap_ms?}: enciende un rato y se apaga solo. Es lo indicado para vibrar o pitar
- {type:"write", pin, on} · {type:"pwm", pin, percent} · {type:"servo", pin, degrees} · {type:"tone", pin, hz, ms, times?, gap_ms?}
- {type:"run", program, data?} · {type:"stop", program} · {type:"event", event, data?} (sin data, el programa recibe los datos del suceso, p. ej. {app="WhatsApp"})
do, en el PC:
- {type:"notify", text} · {type:"open", target:"https://… o C:\\\\…"} · {type:"lock"} · {type:"media", key:"play_pause"|"next"|"previous"|"stop"|"mute"|"volume_down"|"volume_up"}
- {type:"lemo", text}: te hace un encargo a ti; gasta tokens cada vez, como mucho uno por minuto. Úsalo solo si lo piden
Las reglas del PC necesitan el PC encendido, Lemo abierto y la placa conectada. Si algo debe funcionar sin PC, hazlo con un programa.`;
