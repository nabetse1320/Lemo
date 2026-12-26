# Lemo para Windows y ESP-Face

Esta guía es de la placa con pantalla (ESP32-D0WD de 4 MB). La placa solo táctil (ESP32-S3-N16R8; USB, Bluetooth o Wi-Fi) está en [README.md](README.md#sensor-táctil-esp32) y lleva otro firmware: no los intercambies.

## Elegir conexión en Lemo 0.1.49

En **Ajustes → General → ESP-Face** selecciona **Wi-Fi** o **Bluetooth**. El método cambia al instante, queda guardado y muestra solo sus opciones. La clave local es común. Al cambiar se cierra el enlace anterior, se detiene el dictado iniciado por el sensor y se descartan respuestas pendientes. La selección no cambia automáticamente si se pierde la conexión. El ESP32 admite un solo enlace autenticado de Lemo a la vez. La transición puede tardar unos segundos mientras vence la sesión anterior y Windows busca la placa.

- **Wi-Fi** conserva la IP y funciona como en la 0.1.48. Al actualizar una configuración antigua se selecciona este método.
- **Bluetooth LE** requiere el firmware con la característica GATT de Lemo. Activa Bluetooth en Windows y deja libre la conexión de la placa si el teléfono está usando ESP-Face. Lemo busca el primer dispositivo que anuncie el servicio de ESP-Face y verifica la misma clave local. Si ya estaba vinculado por Wi-Fi, basta con cambiar el selector. Si tienes varias placas, deja encendida solo la que quieras vincular. El PC necesita un adaptador BLE con rol central. No se usa un puerto COM virtual.
- **Primera vinculación por Bluetooth sin router**. Al arrancar, espera a que termine el intento de red, pulsa BOOT tres veces y escribe la clave local en Lemo. Si aparece el portal, BOOT muestra la clave local durante 90 segundos. Son distintas la clave del portal y la de vinculación.
- **Reconectar** reinicia el enlace seleccionado y conserva la clave si el campo está vacío. **Desvincular** olvida la clave y la IP de ambos métodos en este PC.
- El selector controla la conexión con Lemo. La placa mantiene la capacidad de anunciar BLE y de asociarse al router para volver a cambiar de método. Al autenticar Bluetooth, la placa cierra el socket UDP y el portal temporal. Al seleccionar Wi-Fi, Lemo termina su auxiliar BLE. Las radios de Windows y los ajustes del sistema permanecen intactos.

## Primer uso por Wi-Fi

1. Con la placa sin alimentación, conecta un sensor digital momentáneo activo en HIGH. Usa SIG en GPIO 27, VCC en 3V3 y GND común. Evita el modo con enclavamiento. La LCD usa DC 2, RST 4, CS 15, SCLK 18, MOSI 23 y luz 32. BOOT sigue en GPIO 0. Los comandos BLE de servo se descartan y ServoMotion.cpp queda excluido de compilación efectiva.
2. Alimenta por USB sin tocar el sensor. Si no hay red guardada o falla durante 25 s, la LCD muestra Lemo-ESP-Setup y su clave temporal. Desde el teléfono, conecta a esa red aunque indique que no tiene Internet. Abre http://192.168.4.1 y elige tu red de 2,4 GHz entre las sugerencias del campo de nombre o escribe su nombre exacto. Introduce la contraseña solo allí. La placa se reinicia al guardar. El teléfono puede ofrecer abrir el portal automáticamente. Si has reiniciado la placa, olvida la red temporal anterior y usa la nueva clave de la LCD. La pantalla indica si hay un teléfono conectado, si el servidor recibió una petición de página y los minutos restantes. El portal se cierra al pasar 10 minutos sin un teléfono conectado o 20 minutos desde su apertura. Reinicia para abrirlo otra vez si no logró conectar.
3. Con la placa conectada, pulsa **BOOT tres veces** rápidamente. La pantalla muestra la IP y cuatro grupos de ocho caracteres durante 180 s. Pulsa BOOT una vez para cerrar. No compartas ni fotografíes la clave.
4. En Lemo abre Ajustes → General → ESP-Face → Wi-Fi. Introduce la IP y los cuatro grupos en orden. Pulsa Vincular y espera la confirmación. Se guarda inmediatamente, incluso si el dispositivo está desconectado o la clave es incorrecta. El estado se actualiza cada segundo mientras la sección esté visible. Solo «Conectado» confirma una respuesta autenticada. Si aparece «Firma rechazada», vuelve a introducir los cuatro grupos desde la LCD. El aviso de rechazo es orientativo, lleva el identificador aleatorio de la consulta y nunca habilita el control. Desvincular elimina la copia local. Para invalidar claves anteriores pulsa BOOT siete veces seguidas y vuelve a vincular.
5. El PC puede usar Ethernet o Wi-Fi. Requiere IPv4 privada y acceso UDP al puerto 42727 del ESP32, sin aislamiento entre clientes. Evita redes de invitados, redirecciones de puertos y exposición a Internet. Si cambia la IP, repite la vinculación. Una reserva DHCP evita ese cambio. Solo se prevé un PC por placa.

## Uso y pruebas manuales

- Doble toque con menos de 350 ms entre toques. Muestra Lemo si estaba oculto o minimizado y lo esconde si estaba visible. La app permanece en la bandeja y la cara se duerme al ocultarla.
- Un toque con Lemo visible abre o cierra solo el chat. Si Lemo está oculto se ignora. Se esperan 350 ms para distinguir el gesto del doble toque. Al cerrar se aplica el mismo comportamiento que al pulsar sobre el personaje, incluido el fin de la llamada o del dictado en curso.
- Mantén el sensor al menos 650 ms y espera la indicación de escucha. Di una frase y suelta. Se añade lo reconocido al borrador y tú decides si enviarlo. Una llamada o un dictado manual en curso mantienen su control. Si el motor aún estaba iniciando, puede no haber texto. El motor de voz seleccionado en Lemo determina si el audio se procesa localmente o en un servicio externo. Para usar Whisper local, prepara el modelo en Ajustes → Voz.
- Verifica que el micrófono se cierre al soltar. Prueba también a desconectar la alimentación del ESP durante la escucha. El PC deja de renovar la sesión tras 1,3 s sin respuesta y el renderer tiene un segundo límite de 1,8 s. Cada pulsación admite unos 60 s como máximo. Los tiempos dependen de la planificación del sistema y del cierre del motor. Suelta y vuelve a pulsar tras reconectar. Al ocultar Lemo se puede descartar la frase pendiente.
- Oculta y muestra Lemo. Debe dormir al ocultarse, minimizar, bloquear el equipo o perder el enlace. En reposo visible permanece despierto. Pensar y trabajar usan Think, escuchar usa Surprised, hablar usa Talk y error usa Confused. Las expresiones visibles tienen prioridad salvo error. Happy, Thoughtful, Surprised, Shy y Wink tienen equivalentes. Relieved y expresiones sin nombre conocido usan Happy. Se transmiten identificadores, sin curvas SVG, sincronización fonética ni audio.
- Mantén BOOT cinco segundos para habilitar el emparejamiento de la app móvil. Comprueba la reconexión del teléfono y avisos. El portal tiene prioridad sobre la cara. Sin enlace al PC se permiten reacciones locales breves. El sueño y las expresiones de Lemo pueden ocultar animaciones BLE. Solo el canal autenticado de Lemo puede iniciar dictado, tanto en BLE como en Wi-Fi. Los comandos del teléfono no controlan el micrófono.

El reconocedor integrado de Windows puede cancelar la frase en curso al soltar y devolver texto vacío. Las frases que ya terminó se conservan. Para comprobar la última frase sin depender de la cancelación de WinRT, usa Whisper local. Los motores que procesan una frase antes de volver a abrir el micrófono pueden perder voz durante esa pausa.

## Seguridad y recuperación

La clave de enlace aleatoria de 128 bits se muestra solo en la placa y se guarda en Windows con safeStorage. Lemo consulta cada 180 ms. Ambos sentidos usan HMAC-SHA256 y desafíos aleatorios, con contadores independientes de toque simple y doble y el nivel sostenido del sensor. En BLE se firma con un prefijo propio en la clave para separar ambos protocolos. Se descartan respuestas duplicadas y se toma una nueva referencia tras el corte. El estado de la cara expira a los 1,6 s en el ESP. Los paquetes están autenticados pero su contenido no se cifra. El portal HTTP depende de la protección del punto de acceso. Quien tenga acceso físico puede leer o cambiar el enlace. NVS y la copia de la flash pueden contener secretos. Guarda el respaldo en privado.

Para cambiar la red, arranca fuera del alcance de la red anterior y espera el portal. Si falla el enlace, comprueba IP, clave, aislamiento, versión de Lemo y estado de la voz antes de modificar la red. Nunca hace falta usar COM durante el uso normal.

La placa comprobada es un ESP32-D0WD de 4 MB. El esquema huge_app conserva NVS en 0x9000 de tamaño 0x5000, reserva 3 MiB para una aplicación única, elimina la segunda ranura OTA y desplaza SPIFFS a 0x310000. No uses borrado total. Restaurar la imagen completa original en la misma placa a partir de 0x0 revierte también ajustes, redes y emparejamientos posteriores. Hazlo solo si decides perder los cambios posteriores y tras comprobar la identidad de la placa.

## Diagnóstico en la LCD

Durante el arranque la placa busca redes y después intenta conectarse hasta 25 segundos antes de abrir el portal. Espera a que termine antes de pulsar BOOT. Si falla, revisa el texto debajo de la dirección del portal.

- «Sin red guardada» indica que la placa no recuperó el nombre de la red.
- 201 indica que no encontró el punto de acceso. Comprueba la disponibilidad de 2,4 GHz y las mayúsculas, espacios y acentos del nombre.
- 202, 204 o 15 apuntan a la autenticación o al intercambio de claves. Por sí solos no demuestran que la clave sea incorrecta.
- 210 o 211 indican que no se encontró una red con seguridad compatible.
- «Sin IP (DHCP)» indica que el ESP32 se asoció pero no obtuvo IP a tiempo.

La lista de redes se actualiza en cada arranque. Se aplaza el inicio de Bluetooth durante el primer intento de conexión Wi-Fi. El diagnóstico de arranque por USB solo informa de estado, señal y códigos, sin imprimir nombre ni contraseña de red.

## Desarrollo

En Windows, build.mjs compila scripts/esp-ble.cs con .NET Framework de 64 bits y las bibliotecas WinRT del sistema. El ejecutable dist/esp-ble.exe viaja en el instalador. El auxiliar solo intercambia paquetes por GATT, sin recibir la clave. La característica de lectura y escritura es f47d1e03-7a4b-4c9a-9e2e-00facecafe01. Para probar el cambio de método, verifica que «Conectado» muestre el medio seleccionado, prueba los gestos y después vuelve al anterior sin reescribir la clave.

En Lemo ejecuta `npm run typecheck`, `npm run build` y `node scripts/test-esp-face.mjs`. En ESP-Face usa `.\.tools\arduino-cli\arduino-cli.exe compile --config-file .tools/lemo-arduino.yaml --fqbn esp32:esp32:esp32:PartitionScheme=huge_app --output-dir .tools/lemo-build .`. El núcleo probado es 3.3.10. LemoTouch.h incluye pruebas en compilación. La prueba UDP de PC usa un simulador local, sin activar el micrófono.
