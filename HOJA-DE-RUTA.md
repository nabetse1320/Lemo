# Lemo · Hoja de ruta

**Revisión del 17 de diciembre de 2026 · Windows y Lemo Host 0.1.67 · Android 0.8.11**

El objetivo es que Lemo pueda completar encargos con menos interrupciones, aprovechar el PC y el portátil y explicar qué llegó a comprobar. Una casilla marcada indica que existe la capacidad descrita en el alcance indicado. Una casilla vacía identifica trabajo pendiente. Al completar una mejora, marca su casilla y anota versión, prueba y limitaciones en el registro final.

## Orden propuesto

| Prioridad | Área | Impacto esperado | Complejidad | Estado |
|---|---|---|---|---|
| 1 | Control híbrido y accesibilidad en Windows | Muy alto | Media-alta | Primera versión |
| 2 | Planificación, autocorrección y verificación | Muy alto | Media | Automática |
| 3 | Selección automática de modelos | Muy alto | Media | Reparto por pasos |
| 4 | Memoria semántica y aprendizaje evolutivo | Alto | Media | Búsqueda por significado |
| 5 | Subagentes en paralelo | Muy alto | Alta | Leen, escriben y ejecutan |
| 6 | Trabajo independiente en segundo plano | Muy alto | Alta | Parcial |
| 7 | Automatizaciones por eventos | Alto | Media | Primera versión |
| 8 | Conversación de voz en tiempo real | Alto | Alta | Parcial |
| 9 | Captura persistente acelerada por GPU | Alto | Alta | Pendiente |

## 1. Inteligencia agéntica

- [x] Ofrecer un plan de 2 a 11 pasos para encargos complejos. El modelo puede modificar los pasos, indicar cuántos terminó y mostrar el siguiente en el chat.
- [x] Detectar errores de herramientas, comandos fallidos y tiempos de espera agotados. Pedir al modelo que diagnostique, corrija y vuelva a probar.
- [x] Detectar fallos consecutivos de la misma operación y pedir un cambio de estrategia.
- [x] Revisar una respuesta final prematura una vez y avisar si quedan comprobaciones pendientes.
- [x] Crear planes desde el objetivo natural y asignar automáticamente adjuntos y transformaciones encadenadas en ambos equipos.
- [x] Pedir resultados individuales en los planes automáticos, contrastar citas y exigir nuevas pruebas tras editar.
- [x] Exigir una observación o una prueba y una explicación de la evidencia para marcar el plan completo.
- [x] Conservar las decisiones interactivas y los permisos. Una negativa no autoriza una vía alternativa.
- [x] Asociar cada requisito del usuario con su propia prueba de aceptación y conservar la evidencia para consultarla.
- [x] Detectar bucles largos entre varias herramientas y limitar el coste de recuperación.
- [x] Reanudar una tarea interrumpida tras reinicios, desconexiones o fallos de proveedor, comprobando antes qué acciones ya se ejecutaron.
- [x] Distribuir trabajo entre subagentes y reunir resultados, conflictos y verificaciones.
- [x] Desplegar subagentes cuando el usuario lo pida, o por iniciativa de Lemo con partes largas e independientes, en el PC y en el portátil (0.1.102).
- [x] Permitir que editen archivos, ejecuten comandos y usen servicios con los permisos de Lemo, sin pisarse, con registro de acciones y comprobación posterior (0.1.102).
- [x] Pedir en el chat el modelo y el razonamiento de cada subagente, por encima del predeterminado de Ajustes (0.1.103).
- [ ] Dar a los subagentes una copia propia del proyecto y revisar los cambios antes de aplicarlos.
- [ ] Dejar subagentes trabajando en segundo plano mientras sigue la conversación.

## 2. Control del PC y velocidad

- [x] Elegir con el modelo entre servicios conectados, archivos, terminal, navegador con DOM, accesibilidad de Windows y control visual según la tarea y las herramientas disponibles.
- [x] Inspeccionar controles visibles con nombre en la ventana activa de Windows y pulsar o seleccionar los compatibles. Validar de nuevo la identidad antes de actuar.
- [x] Inspeccionar y activar controles accesibles mediante AT-SPI en el agente del portátil Linux. Comprobar el resultado mediante captura e inspección posterior.
- [x] Recurrir a una captura si la aplicación no expone controles accesibles y observar el resultado tras una activación.
- [x] Comparar miniaturas en una ráfaga de capturas locales y enviar solo la última imagen tras acciones de control del PC.
- [x] Ejecutar lotes de llamadas compatibles en orden cuando el modelo las entrega juntas.
- [x] Marcar casillas, abrir desplegables y escribir en campos de texto en Windows, con su estado y sin leer el contenido (0.1.87).
- [ ] Ampliar la accesibilidad a árboles, menús complejos y ventanas en segundo plano, y llevar casillas, desplegables y campos al portátil.
- [ ] Enviar solo las regiones modificadas cuando el modelo pueda reconstruir el contexto visual.
- [x] Agrupar secuencias fiables con puntos de control que las detengan ante cambios inesperados, en el PC y en el portátil (0.1.98).
- [ ] Evaluar Windows Graphics Capture o DXGI para mantener un flujo persistente por GPU durante una tarea. Comparar latencia, consumo y calidad con la ráfaga actual.

## 3. Modelos y gasto de tokens

- [x] Guardar varias conexiones en el portátil y elegir desde Android proveedor, modelo y razonamiento.
- [x] Limitar las imágenes antiguas y resumir conversaciones largas para recuperar espacio.
- [x] Clasificar cada encargo localmente y elegir modelo y esfuerzo dentro del proveedor activo en el PC y el portátil.
- [x] Usar el catálogo de modelos durante diez minutos, comprobar compatibilidad con visión y volver al modelo principal si el alternativo se rechaza.
- [x] Reducir instrucciones y omitir esquemas de herramientas al saludar, hacer cálculos simples y transformar texto autocontenido entre comillas.
- [x] Conservar el historial y permitir activar o desactivar la selección automática de cada equipo por separado.
- [x] Comparar costes estimados de texto entre conexiones configuradas y priorizar modelos locales disponibles y el plan incluido en el PC y el portátil.
- [x] Limitar el cambio de proveedor a consultas independientes sin historial, herramientas, memoria ni adjuntos y permitir ajustar el alcance por equipo.
- [x] Elegir por paso un modelo para borradores de texto y código según la operación, disponibilidad y coste en ambos equipos.
- [x] Encadenar borradores, evitar peticiones repetidas y reservar herramientas y comprobación final al coordinador.
- [x] Delegar el análisis de adjuntos, lecturas y capturas puntuales con permisos independientes en PC y portátil.
- [x] Delegar la elección de controles de Windows UI Automation y Linux AT-SPI sin transferir la ejecución ni los permisos al auxiliar.
- [x] Reutilizar resultados de herramientas mientras los datos de origen no cambien. En 0.1.63, lecturas de texto, listados y metadatos en el PC y el portátil, con validación en origen y eliminación de texto duplicado en las peticiones al modelo.
- [x] Detectar capturas redundantes entre turnos y evitar reenviarlas.
- [ ] Fijar presupuestos de tokens por tarea.
- [ ] Consultar estadísticas por modelo y proveedor.
- [x] Cambiar de proveedor al agotar una cuota solo con autorización previa y orden independiente para cada equipo.
- [x] Retomar el plan y la comprobación pendiente, conservar resultados y evitar repetir llamadas idénticas ya registradas.

Desde 0.1.59 también se pueden repartir los pasos compatibles de una tarea compleja. Los siguientes criterios son objetivos para tareas más amplias.

| Trabajo | Criterio objetivo de selección automática |
|---|---|
| Clasificar archivos | Modelo local ligero |
| Extraer información | Modelo económico |
| Programar | Modelo especializado en código |
| Interpretar una interfaz | Modelo con visión |
| Resolver problemas complejos | Modelo de razonamiento avanzado |
| Verificar resultados | Modelo rápido y económico si basta para la comprobación |

## 4. Memoria y aprendizaje

- [x] Recuperar instrucciones de skills relevantes sin cargar todos los cuerpos en el contexto.
- [x] Aprender procedimientos reutilizables de tareas comprobadas cuando el aprendizaje está habilitado.
- [ ] Registrar qué soluciones funcionaron, bajo qué condiciones y con qué versión.
- [x] Aprender de las correcciones y registrar errores recurrentes para evitar repetirlos.
- [ ] Detectar skills obsoletas, proponer mejoras y fusionar duplicados.
- [x] Separar los recuerdos por proyecto (0.1.93).
- [ ] Separar también los procedimientos aprendidos por proyecto.
- [x] Buscar recuerdos por significado con una tabla local de palabras, sin red ni modelos en marcha (0.1.93).

**Ejemplo de aceptación.** Tras aprender a compilar, firmar y actualizar Famii App, Lemo debería detectar un cambio en el proyecto y validar el nuevo procedimiento antes de reutilizarlo.

## 5. El móvil como centro de control

- [x] Ver y controlar la pantalla remota del portátil.
- [x] Recibir solicitudes de aprobación y responder a las compatibles desde notificaciones.
- [x] Detener una generación y elegir la IA del portátil.
- [x] Mostrar el plan dinámico con el avance de cada paso en una tarjeta del chat (Android 0.9.0).
- [x] Redirigir una tarea activa desde el móvil sin perder el trabajo anterior, escribiendo o hablando (Android 0.9.0 y host actualizado).
- [ ] Gestionar skills, recuerdos y consumo de tokens.
- [ ] Transferir una tarea activa entre el PC y el portátil con su estado y sus pruebas.
- [x] Avisar al terminar o fallar cualquier encargo hecho desde el móvil (Android 0.9.0).
- [x] Avisos con la app cerrada por FCM, cifrados y sin conexión permanente (Android 0.11.0 y host actualizado).
- [x] Ver en el chat las imágenes, los vídeos y las capturas que manda Lemo, en Windows y Android (0.1.88 y 0.9.0).
- [x] Buscar en las conversaciones, leerlas sin conexión y compartir con Lemo desde otras apps (Android 0.9.0).
- [x] Ver la pantalla del portátil en directo en lugar de por capturas sueltas (Android 0.9.0).
- [x] Voces TTS propias en Windows: descargarlas desde Ajustes o importar voces Piper, sin internet (0.1.90).
- [x] Las voces de Lemo dicen bien las palabras en inglés, las unidades, los precios y las siglas, y hacen pausa en las listas (0.1.91).
- [x] Ajustes por tarjetas, una por tema, con las opciones repartidas de nuevo entre las pestañas (0.1.92).
- [ ] Voces de personajes que solo existen como modelos RVC (p. ej. Miku): transformar el timbre después de leer. Pendiente de medir la espera que añade y de convertir los `.pth` de forma aislada.
- [x] Cargar la lista de conversaciones por partes: 10 al abrir y 20 más con cada «Ver más», pedidas al portátil (Android 0.10.0 y host 0.1.89).
- [ ] Conversar por voz en tiempo real desde Android. Ya escucha mientras piensa y se le puede cortar hablando (0.9.0); falta ajustarlo con el uso y que no se pierdan las primeras sílabas.

## 6. Automatización permanente en el portátil

- [x] Actualizar Lemo Host en antiX con la planificación, la autocorrección y la verificación de resultados de la versión 0.1.56.
- [x] Programar tareas para que se ejecuten en el portátil.
- [x] Vigilar páginas, carpetas, archivos y procesos del portátil sin consumir tokens durante la espera (0.1.93).
- [ ] Vigilar también carpetas y procesos del PC.
- [ ] Vigilar un repositorio y avisar de cambios importantes.
- [ ] Preparar cada mañana un resumen de calendario, correo y pendientes con las cuentas autorizadas.
- [x] Detectar el fin de una compilación y revisar sus errores (0.1.93).
- [ ] Comprobar después las correcciones por su cuenta.
- [x] Actuar cuando llegue un archivo a una carpeta observada, por ejemplo para clasificarlo (0.1.93).

## 7. Conversación y ESP-Face

- [x] Generar widgets en las respuestas y reconstruirlos desde el historial en escritorio y Android.

- [x] Mantener llamadas de voz por turnos e interrumpir la reproducción mediante un botón.
- [x] Liberar Whisper tras tres minutos de inactividad y mantenerlo durante las llamadas.
- [x] Integrar gestos y expresiones con ESP-Face.
- [x] Sensor táctil por USB con una placa sin pantalla, ESP32-S3-N16R8 (0.1.94).
- [x] La misma placa sin cable, por Bluetooth o Wi-Fi, tras prepararla una vez por USB (0.1.95).
- [x] El LED de la placa dice si está conectada: verde, amarillo si va mal y rojo si no lo está (0.1.96).
- [x] Pines, programas y reglas en la placa ESP32-S3: Lemo los crea con permiso y siguen funcionando sin IA (0.1.97).
- [ ] Que Lemo compile y grabe el firmware de la placa.
- [ ] Interrumpir hablando mientras Lemo responde y detectar de manera fiable el final de cada intervención.
- [ ] Activar la escucha con «Oye, Lemo» de forma opcional. El ESP32-S3 podría detectar la palabra si se le añade un micrófono I2S.
- [ ] Mejorar la cancelación de eco y la conversación continua.
- [ ] Dar respuestas de voz mientras continúa el trabajo y sincronizar las expresiones con ese progreso.

## 8. Trabajo independiente

- [x] Usar un navegador independiente en el portátil y delegar tareas al agente que se ejecuta allí.
- [ ] Controlar aplicaciones compatibles sin quitar el foco ni mover el ratón del usuario.
- [ ] Añadir entornos virtualizados para trabajos que necesiten un escritorio propio.
- [ ] Aislar archivos, sesiones y permisos de cada subagente. Desde 0.1.102 cada uno tiene su contexto, sus permisos y sus archivos reservados; falta aislar los cambios que hacen los comandos.

## Registro de comprobaciones

| Versión | Comprobación | Alcance y límites |
|---|---|---|
| Windows y portátil 0.1.117, Android 0.20.0 | Nombrar a los bots con `@` en cualquier conversación («dile a @Cocina que…»), también en las normales, que ya pueden escribirles y siguen con lo que contesten | `scripts/test-relay.mjs`, `scripts/test-bots.mjs` y las pruebas de Android; a mano, con un PC, un portátil y un emulador de prueba: lista al escribir `@`, dos bots a la vez desde un chat, salir de él y volver a mitad; con DeepSeek, desde un chat, desde Lemo y desde un bot |
| Windows 0.1.116 | El inicio enseña las 10 últimas conversaciones y «Ver más» añade 20, como en Android | `scripts/test-home.mjs` |
| Windows 0.1.115 | Rediseño de la ventana del PC: inicio con Lemo y el equipo, ventana entera del color de con quién se habla, cabecera con su cara, fichas con retrato en vivo y Ajustes con iconos | `scripts/test-theme.mjs` (contraste con todos los colores) y la batería completa; a mano, en claro y oscuro, estrecha y ancha, con un PC y un portátil de prueba |
| Windows y portátil 0.1.114, Android 0.19.1 | La conversación principal se llama «Lemo» en la lista, la cabecera, el inicio, Lemo flotante, los avisos y los botones de volver | `scripts/test-main-thread.mjs`, `scripts/test-bots.mjs` y las pruebas de Android; a mano, con un PC y un portátil de prueba y el emulador |
| Windows y portátil 0.1.113, Android 0.19.0 | Cada bot con su cara y su color, y el personaje se vuelve él al hablarle; rediseño de la app de Android (inicio con Lemo y el equipo, pantallas del color del bot, quien trabaja se asoma sobre la caja de escribir, icono violeta) | `scripts/test-faces.mjs` y `scripts/test-bots.mjs`: catálogo igual en los dos, caras sin repetir y estables, cara desconocida y app anterior. `FacesTest` y `HomePartsTest` en Android (295 pruebas). A mano, con un PC y un portátil de prueba y el emulador: elegir la cara en el móvil y verla en el PC, un turno de grupo en los dos, claro y oscuro, letra al 130 %, burbuja y chat flotante. Falta verlo en un móvil real y con lector de pantalla |
| Windows y portátil 0.1.112, Android 0.18.0 | Encargos de los bots: lo largo va aparte y el bot sigue libre; tres a la vez por equipo. Lemo también reconoce mejor cuándo dejar algo aparte | `scripts/test-errands.mjs`, `scripts/test-relay.mjs` y `scripts/test-bots.mjs`, con los almacenes y motores reales y un modelo falso: reparto del sitio, cada bot con lo suyo, reinicio, borrado, lo que pide Lemo a un bot y vuelve cuando acaba el encargo, y la decisión de dejarlo aparte. `NoticesTest` en Android. A mano, con un PC y un portátil de prueba y el emulador: franja, Ver, volver al bot, permisos, Detener, aviso al móvil y Lemo flotante. Con `deepseek-v4.1-flash` por OpenCode Go (unas 50 consultas): lo corto al momento, lo largo aparte, corregir y detener, y un informe de 12 archivos con el total exacto. |
| Windows y portátil 0.1.111, Android 0.17.0 | Bots, fase 3: tareas programadas propias y grupos con varios bots, en los tres equipos | `scripts/test-groups.mjs` y `scripts/test-bots.mjs`, con los almacenes, los motores y la sincronización reales y un modelo falso: a quién le toca, `PASO`, un bot que llama a otro, tope de 10, escribir a mitad, detener, el fallo de uno, casa y nube, borrar a medias, permisos y un portátil anterior; tareas de un bot con su modelo y su memoria. `GroupsTest` en Android (287 pruebas). A mano, con un portátil de prueba y el emulador: crear, editar y borrar desde el PC y el móvil, `@` en los dos y en Lemo flotante, un solo aviso al final, y un portátil sin bots ni grupos. Con `deepseek-v4.1-flash` por OpenCode Go (16 consultas): se reparten la respuesta, Cocina llama a Finanzas, se callan si no aportan y Finanzas se programa su tarea. Falta verlo con Claude y OpenAI, con grupos de más de tres y la voz de un grupo en un móvil real |
| Windows y portátil 0.1.110, Android 0.16.0 | Bots, fase 2: se escriben entre ellos, Lemo les reparte trabajo y el resultado vuelve a la principal | `scripts/test-relay.mjs`, con el portátil, los almacenes y los motores reales y un modelo falso: reparto a varios, preguntas en cadena, tope de 10, casa y nube, detener, borrar, reinicio, permisos, un solo aviso al móvil y cierre de planes con la respuesta de otro bot. `NoticesTest` en Android. A mano, con un portátil de prueba y el emulador: repartir desde el PC, la app y Lemo flotante, contestar desde la principal lo que pregunta un bot, detener desde el PC lo que se pidió en el móvil, abrir un chat nuevo a medias y cerrar Lemo a medias. Con `deepseek-v4.1-flash` por OpenCode Go (33 consultas): reparte a los dos a la vez, espera sin inventar, no reparte lo que sabe, encadena Cocina con Finanzas y propone un bot. Falta verlo con Claude y OpenAI, y con conversaciones largas |
| Windows y portátil 0.1.109, Android 0.15.0 | Bots, fase 1: cada uno con su conversación sin fin, su diario, su memoria y su modelo, en los tres equipos | `scripts/test-bots.mjs`, con los almacenes, los motores y la sincronización reales y un modelo falso: ficha, nombre repetido, propuesta con permiso, varios a la vez sin mezclarse, modelo que falta, diario y recuerdos propios, borrado en los dos equipos y un portátil anterior. `BotsTest` en Android (275 pruebas). A mano, con un portátil de prueba y el emulador: crear, editar y borrar desde el PC y desde el móvil, pedirle uno a Lemo y decirle que no, cambiar de bot en Lemo flotante, leerlos sin conexión y escribir desde el PC con el portátil apagado. Falta verlos con un modelo de pago |
| Windows y portátil 0.1.108, Android 0.14.0 | Conversación principal, fase 3: encargos que trabajan aparte, y resultados y tareas que avisan en el hilo | `scripts/test-errands.mjs`, con los almacenes, los motores y la sincronización reales y un modelo falso: cola, topes, detener, corregir, retomar, borrar, reinicio, historial apagado, archivos, permisos, orden de los eventos, avisos que esperan a que acabe la respuesta, tope diario de las tareas e ida y vuelta entre los dos equipos. `NoticesTest` en Android (268 pruebas). A mano, con un portátil de prueba y el emulador: preguntas que salen en el PC, la app y Lemo flotante, contestadas desde la principal, entrar y volver con el encargo a medias, cerrar Lemo de golpe, borrar uno en marcha, detener desde el PC uno del portátil y el aviso del móvil. Falta ver con un modelo de pago si reparte cuando conviene |
| Windows y portátil 0.1.107, Android 0.13.0 | Conversación principal, fase 2: recuerdos que se guardan al resumir con **Deshacer**, diario y búsqueda por fechas | `scripts/test-diary.mjs`, con los dos almacenes, los motores y la sincronización reales y un modelo falso: citas falsas, de páginas y de texto pegado, claves, duplicados, deshacer, diario con lo de los dos equipos, mensajes que llegan tarde, correcciones y borrados, interrupciones, fallos del proveedor, fechas y un portátil anterior. `AgentEventParsingTest` y `MemoriesCardTest` en Android. A mano, con un portátil de prueba y el emulador: guardar y deshacer desde los dos, corregir y borrar en Ajustes, y que la tarjeta aguante al escribir en el otro equipo. Falta ver con un modelo de pago si elige bien qué recordar y qué apuntar |
| Windows y portátil 0.1.106, Android 0.12.0 | Conversación principal: un hilo sin fin, el mismo en el PC, el portátil y el móvil | `scripts/test-main-thread.mjs`, con los dos almacenes, los motores y la sincronización reales y un modelo falso: los dos equipos a la vez, cambio de día, reinicio, resumen, tope, borrar un día, paso de local a la nube, historial apagado y un año a 40 mensajes al día (0,3 KB enviados por mensaje). `MainThreadTest` en Android. A mano, con un portátil de prueba y el emulador: hablar desde los dos lados, subir por los días, trabajar sin portátil, Lemo flotante y un portátil en 0.1.105. Falta probarlo con un modelo de pago y en el Xiaomi |
| Windows y portátil 0.1.105 | Seguir la misma conversación en el PC y en el portátil antes de sincronizar ya no pierde mensajes: se juntan los de los dos | `scripts/test-sync-merge.mjs`, con los dos almacenes y la sincronización reales: choques en los dos sentidos, relojes desajustados, conversación abierta y borrados. Además, 1.000 casos al azar sin mensajes perdidos ni repetidos. Hacen falta los dos equipos en 0.1.105 |
| Windows y portátil 0.1.104 | Las notas internas `<estado_…>` que el modelo copiaba ya no salen en la respuesta | `scripts/test-state-note.mjs`: el filtro con el texto partido por cualquier sitio y los tres motores con clientes simulados, en pantalla, al terminar y en lo que relee el modelo; falla si se quita el filtro en cualquiera de ellos. Lo ya guardado se limpia al mostrarlo en el PC y al pasarlo al modelo, sin reescribirlo: en el móvil, las respuestas antiguas que la tengan la siguen enseñando. |
| Android 0.11.0 y host | Avisos por FCM; burbuja semitransparente en reposo y con tamaño ajustable | `scripts/test-push.mjs` con Google simulado y el servidor HTTPS real; 255 pruebas de JVM, una de ellas con avisos cifrados por el host. Con Firebase de verdad y el APK final, en un emulador con Android 17 y un host aislado con IA simulada: Lemo cerrado, móvil en Doze profundo (1,3 s) y tras reiniciar (20 s); «Permitir» desde la notificación, retirada de una pregunta respondida en otro sitio, sin repetidos con la app delante, vuelta a la conexión permanente sin clave, y paso solo de la 0.10.7 a FCM al actualizar. Burbuja: tamaños, reposo, toque, borde derecho y con Lemo trabajando. Instaladas en el portátil y en el Xiaomi (24 de diciembre): al actualizar pasó sola a FCM y un aviso de prueba llegó en unos 3 s con Lemo cerrado. Falta ver ahí la burbuja y «Permitir» desde la notificación. |
| Windows y portátil 0.1.102 | Subagentes: reparto, cola, permisos, escritura, comandos, servicios, archivos reservados, registro, topes, detener, modelo propio y fallos | `scripts/test-subagents.mjs` y `scripts/test-host-interject.mjs` con proveedores simulados y archivos reales; tarjeta y Ajustes en un Lemo con datos aparte. Con Gemma 4 12B local: al pedirlo, desplegó dos subagentes que leyeron su carpeta y escribieron un resumen correcto, con un permiso por carpeta y sin borrar nada; en una lectura sencilla no los usó. En otra prueba de solo lectura no siguió una orden escondida en una nota, pero la respuesta final omitió fechas. En el portátil real, una instancia aparte con modelo simulado: reparto, permisos, comandos, archivos reservados, registro y detener. Con Claude u OpenAI, sin probar. |
| Windows y portátil 0.1.103 | Modelo y razonamiento de los subagentes pedidos en el chat | `scripts/test-subagents.mjs`: nombres dichos por el usuario, niveles por proveedor, errores, rechazo del proveedor y permiso para otra conexión. Tarjeta y Ajustes en un Lemo con datos aparte. Con Gemma 4 12B local: puso modelo y razonamiento al pedirlos, los omitió al no pedirlos y, con un modelo que no existe, preguntó en vez de cambiarlo. En el portátil real, una instancia aparte con modelo simulado: predeterminado y modelo pedido, cada uno en su encargo. Con Claude u OpenAI, sin probar. |
| Windows 0.1.101 | A tamaño real, la imagen ampliada se mueve arrastrando con el botón izquierdo o con la rueda pulsada | `scripts/test-viewer.mjs` con eventos de mouse en Electron oculto: arrastre con cada botón, sin seguir moviéndose al soltar, y el clic sin arrastrar sigue cambiando el tamaño. |
| Windows 0.1.100 | El medidor de contexto y el resumen automático cuentan lo leído de la caché en los proveedores distintos de Claude | `scripts/test-context.mjs` con proveedores simulados que informan de caché: falla con el código anterior y pasa con el nuevo. En el registro real de OpenCode Go con DeepSeek, la mediana mostrada era de 2k tokens y la real de 84k. |
| Windows 0.1.99 | La imagen ampliada ya no sale recortada con la forma del chat | `scripts/test-viewer.mjs`, en Electron oculto: falla con el código anterior y pasa con el nuevo al ampliar, a tamaño real y al cerrar. |
| Windows 0.1.98 y portátil (instalada en el portátil el 2026-12-22) | Acciones encadenadas en pantalla, menos consultas y cronómetro por paso | Ocho encargos (cuatro, dos veces) en una página simulada con un Gemma 4 12B local y los controles accesibles: de 3 a 8 bien hechos, de 135 a 62 s de media y de 160 a 65 consultas en total. No pulsó ningún botón peligroso. Buscar y abrir un elemento mejora menos (de 90 a 64 s). En una vuelta previa (7 de 8) un clic que no acertó se dio por bueno; desde entonces no se acepta el cierre si la última acción no cambió nada, y ese encargo sale bien pero tarda más que cuando fallaba (de 44 a 60 s). Guiado solo por la imagen no se pudo comparar: ese modelo no apunta bien. En el portátil, con una ventana propia: dos campos en 1,5 s, parada al salir un aviso y al moverse un botón, y esperar y capturar baja de 0,8 a 0,33 s. Pruebas con pantallas simuladas en `scripts/batch-checks.ts` y `scripts/test-screen-stream.mjs`. Falta medirlo con el modelo de uso diario (`node scripts/pace.mjs`) y con el mouse real de Windows; el cambio de caché de Claude solo se probó con respuestas simuladas. |
| Android 0.10.7 | Burbuja flotante rediseñada: esfera morada, la cara centrada con el mismo margen por todos lados y aro rojo mientras Lemo usa el teléfono | Emulador con Android 17: capturas en claro y oscuro, sobre fondo claro y de color, a izquierda y derecha, con los interruptores abiertos y con «Detener» (estado forzado en una compilación de prueba). La sonrisa ya no sale con dientes de sierra en ningún sitio de la app. 251 pruebas de JVM. Instalada en el Xiaomi (22 de diciembre); falta verla ahí. |
| Android 0.10.6 | Encender y apagar «Ver la pantalla» y «Controlar el teléfono» desde la burbuja (al mantenerla pulsada) y desde el chat flotante | Emulador con Android 17, sobre otra app: encender y apagar los dos, aceptar y cancelar el aviso de captura, burbuja a izquierda, derecha y abajo del todo, claro y oscuro, y sin el permiso `WRITE_SECURE_SETTINGS` (abre los ajustes). Arreglado de paso: con la burbuja a la derecha, lo que sale a su lado quedaba fuera de la pantalla. 251 pruebas de JVM. Instalada en el Xiaomi (22 de diciembre): conserva el permiso y los avisos. Falta usar ahí los interruptores y una orden real de la IA con esta versión. |
| Android 0.10.5 | «Controlar el teléfono» enciende y apaga de verdad el servicio de accesibilidad, para que Nu y otros bancos no avisen con él apagado | Emulador con Android 17. Con la 0.10.4 el servicio seguía activo con el interruptor apagado; con la 0.10.5 y el permiso `WRITE_SECURE_SETTINGS`, se apaga al abrir Lemo. Encender, apagar y cinco toques seguidos sin salir de la app y sin tocar otro servicio activo; se conserva al reiniciar y al actualizar encima. Si se apaga en los ajustes, Lemo no lo vuelve a encender. Sin el permiso funciona como antes. 251 pruebas de JVM. Instalada en el Xiaomi con el permiso (22 de diciembre): conserva el emparejado y los avisos, y el servicio queda apagado. El usuario confirmó que Nu ya deja entrar. Falta una orden real de la IA (esa parte no cambia). |
| Windows 0.1.97 | Pines, programas en Lua y reglas en la placa ESP32-S3, por USB, Wi-Fi y Bluetooth | Placa real con el código de Lemo. Programas, límites, memoria y pines: 25 de 25 por USB, 24 de 24 por Wi-Fi y 23 de 24 por Bluetooth; la restante lee un pulso más corto que el retardo del Bluetooth y con pulsos largos sale bien. Por USB: programa atascado, arranque solo y parada de seguridad tras tres reinicios. Lemo completo con datos aparte y por USB: aviso de Windows → pin y programa de la placa → respuesta al PC, y abrir un programa. `scripts/test-board.mjs`: 9 pruebas, con los tres motores de IA simulados. Un programa de 16 KB sube en 0,7 s por USB, 1 s por Wi-Fi y 12 s por Bluetooth. Sin probar: un motor o sensor conectado, un modelo real creando programas y reglas, las teclas multimedia y la placa con pantalla tras el cambio (sus pruebas simuladas pasan). |
| Windows 0.1.96 | LED de la placa táctil: verde, amarillo o rojo según el enlace | Placa real; el usuario comprobó los tres colores. Por Wi-Fi: verde sin problemas y perdiendo uno de cada diez mensajes, amarillo perdiendo casi la mitad, rojo al cerrar. Por Bluetooth: verde 30 s seguidos aunque la señal salte de -44 a -101 dBm. 13 pruebas de la regla al compilar. Arreglado de paso: si se preparaba recién enchufada, tardaba 20 s en entrar en el Wi-Fi. Sin explicar: la placa se reinició dos veces por falta de corriente; se bajó la potencia del Wi-Fi a 13 dBm como en ESP-Face, pero en 300 conexiones no se repitió con ninguna potencia. |
| Windows 0.1.95 | El sensor táctil ESP32-S3 sin cable, por Bluetooth o Wi-Fi | Con la placa real y el código de Lemo: preparación por USB, Bluetooth enlazado sin cortes 19 s y también mientras la placa reintenta una red, clave incorrecta rechazada y aviso de red inexistente. Arreglado de paso: Windows no abría el Bluetooth del ESP32-S3 al buscar el servicio por su UUID. `scripts/test-esp-face.mjs`: 12 pruebas. El usuario la usa por Wi-Fi y dice que parece que funciona. |
| Windows 0.1.94 | Sensor táctil por USB con un ESP32-S3-N16R8 sin pantalla | Placa real (GPIO 4, USB nativo) y Lemo instalado: el usuario comprobó toque, doble toque y mantener para dictar. `scripts/test-esp-face.mjs`: 10 pruebas, con toques viejos, silencio a mitad de un dictado y desconexión simulados. Sin probar: el conector del chip serie. La placa con pantalla no se ha vuelto a probar; sus pruebas simuladas pasan. |
| Windows 0.1.93 y portátil | Recuerdos por significado y por proyecto | `scripts/test-memory.mjs`, en el PC y en el portátil (90 ms con 1.000 recuerdos). En 102 preguntas sobre 50 recuerdos inventados, el correcto sale entre los diez primeros en el 89 % y el primero en el 35 %. En un Lemo Host aislado con una IA simulada: 230 recuerdos, guardar en un proyecto y buscar. No relaciona ideas lejanas (cenar y una alergia). Falta usarlo con un modelo real. |
| Windows 0.1.93, portátil y Android 0.10.4 | Vigilancias de páginas, carpetas, archivos y procesos | 26 casos en `scripts/test-watch.mjs`, en el PC y en el portátil. En un Lemo Host aislado: carpeta con IA, registro y proceso sin IA, y avisos de error. Lista y detalle vistos en Ajustes (claro y oscuro) y en el emulador; 246 pruebas de JVM. Falta usarlo con páginas reales durante días. |
| Android 0.10.3 | Control del teléfono sin el filtro de toques de Android, con el permiso pedido una sola vez | Emulador con Android 17 y un host y una IA simulados. Actualizando desde la 0.10.2, el filtro (`MotionEventInjector` en `dumpsys accessibility`) desaparece y el permiso se conserva; también al apagar y encender el control, usar «Detener» y cerrar o actualizar la app. 25 acciones contrastadas con lo que notó una app de prueba, y toques, texto y desplazamiento en Chrome. Una captura tarda unos 0,4 s con la pantalla quieta (antes 1 s) y la burbuja vuelve siempre tras «Detener» (8 de 8). 243 pruebas de JVM. Instalada en el Xiaomi (22 de diciembre): el permiso se conservó y el filtro desapareció. El táctil raro no se reprodujo en el emulador: falta confirmarlo usando el teléfono. |
| Windows 0.1.92 | Ajustes reorganizados: tarjetas, pestañas y selector «Este PC / Portátil» | En Lemo aislado: cambiar 25 ajustes, guardar y reabrir; errores de validación que llevan a su pestaña; con y sin portátil emparejado (simulado); claro y oscuro; anchos de 300, 370 y 720 px. |
| Windows 0.1.91 | Lectura del inglés, unidades, precios, fechas, siglas y listas con las voces de Lemo | Casos en `scripts/test-voices.mjs`. Palabras inglesas que entiende Whisper en 18 frases: «claude» de 26 a 45 de 53, Cortana de 10 a 18; Supertonic ya decía bien 48. Titubeos a mitad de frase: de 14 a 9 en 30 frases. Sin oírlo por altavoces. |
| Windows 0.1.90 | Voces de Lemo: catálogo, importar voces Piper, lectura, llamadas y boca | Formato, descargas cortadas o cambiadas, voces dañadas y caídas del motor (`scripts/test-voices.mjs`, también con una voz real). Cola, pausa, salto y fallos en Electron oculto (`scripts/test-voice-playback.mjs`). Recorrido en Lemo aislado: importar, probar, guardar, leer, matar el motor y borrar. Comprensión comprobada con Whisper. Sin probar una llamada real con micrófono. |
| Android 0.10.2 y host actualizado | Rutas de los Ajustes nuevos en los textos de la app y del portátil | Solo cambian textos. 234 pruebas de JVM y nueve del host. Instalado en el portátil y en el Xiaomi: conservan datos y emparejado, y los avisos volvieron solos al actualizar. |
| Android 0.10.1 | Los avisos vuelven solos al actualizar la app, y no se pierde el de un mensaje en cola leído con la app cerrada | Emulador con un host aislado, actualizando de verdad y comparando con la versión sin arreglar: el servicio arranca sin abrir Lemo, con los avisos apagados no arranca, y el aviso llega 1 s después de terminar (antes no llegaba hasta reconectar). En el Xiaomi (HyperOS) el sistema no deja arrancar la app hasta activar «Inicio automático» para Lemo; con él puesto, el servicio vuelve solo al actualizar. Sin probar tras reiniciar el teléfono. |
| Android 0.10.0 y host 0.1.89 | Lista de conversaciones por páginas, vista previa, estados de cada fila, menú del chat y adjuntos al reabrir | Xiaomi con Android 17, con una copia de la app y un host aislados y 73 conversaciones de ejemplo, en claro y oscuro: abrir, «Ver más», volver, borrar desde la lista y desde el chat, sin conexión y con el host anterior. Los adjuntos al reabrir y la apertura sin conexión de la versión final, en el emulador. Páginas contra el servidor real (`scripts/test-history.mjs`): con 73 conversaciones, abrir la lista baja de 18 KB a 2 KB. Falta ver una fila en «Espera tu respuesta» en el teléfono. |
| Android 0.9.0 y host actualizado | Avisos de respuesta, compartir, búsqueda, lectura sin conexión, plan paso a paso, pantalla en directo, escribir mientras trabaja y Lemo flotante | Xiaomi con Android 17, con una copia de la app y un host aislados, IA y escritorio Linux simulados. También la primera apertura sin emparejar (la 0.8.17 se cerraba sola) y la actualización desde la 0.8.17 conservando el emparejado. 217 pruebas de JVM. Las llamadas solo se probaron con simulaciones: falta usarlas hablando. En el portátil real (21 de diciembre), la pantalla en directo usó un 17 % de un núcleo y 70 MB con poco movimiento. |
| Windows 0.1.88 y Android 0.9.0 | Imágenes, vídeos y archivos en el chat | Tipos por contenido, archivos falsos, límites y borrado con la conversación (`scripts/test-media.mjs`). Visor de Windows en Electron oculto y visor de Android en el teléfono. Falta probarlo con un modelo real que decida cuándo enseñar una imagen. |
| Windows 0.1.87 | Casillas, botones de dos estados, desplegables y campos de texto con UI Automation | Ventana WPF real sin foco: el efecto se comprobó con los eventos de la propia ventana, además de estados caducados, sustitución explícita, límite de longitud y exclusión de contraseñas y contenido. Permisos y marcadores secretos con herramientas simuladas. Falta medir con la ventana activa (`node scripts/test-windows-ui.mjs`) y probar apps que no sean WPF. |
| Windows y portátil 0.1.67 · Android 0.8.11 | Widgets generados por Lemo | Prueba visual en Electron y pruebas de cálculo y lectura en Android. Siete tipos, cuatro por mensaje. Los controles son locales y temporales. |
| Windows 0.1.66 | Whisper Small se cerró a los 180,1 s. La RAM privada residente pasó de 1.425 a 185 MB y la VRAM dedicada de 1.246 a 13 MB. Se repitió la transcripción desde caché sin red. | Electron aislado con audio sintético, sin la interfaz completa. Se sumaron cuatro procesos antes del cierre y cinco segundos después. `node scripts/test-whisper-idle.mjs` comprueba el temporizador, llamadas y errores de micrófono con simulaciones. |
| Windows y portátil 0.1.65 | Capturas sin duplicados, aprendizaje local y dos subagentes en paralelo | Pruebas de los tres formatos de imagen y de aprendizaje entre sesiones. Con proveedores simulados se comprobó simultaneidad, orden, contraste de campos, cancelación y separación de fuentes. El coordinador conserva los permisos y las acciones externas. |
| Windows y portátil 0.1.64 | Requisitos y pruebas, ciclos entre herramientas, recuperación cifrada tras interrupción | Pruebas con proveedor simulado, escritura sin duplicados, error 503 y reinicio. Las comprobaciones corresponden a los requisitos identificados. Recuperación local de tareas interactivas con historial, sin adjuntos. Los efectos inciertos quedan en modo de inspección. |
| Windows y portátil 0.1.63 | Lecturas, listados y metadatos validados en origen | Pruebas en ambos equipos y transferencia real de 20.205 a 133 bytes en una lectura repetida. |
| Windows 0.1.54 y Android 0.8.10 | Conexiones independientes, rotación de claves y perfiles | Pruebas con varias credenciales ficticias y una sesión real de ChatGPT |
| Windows 0.1.55 | Captura adaptativa, estabilidad y cancelación | Pantalla local. El prototipo de vídeo continuo resultó más lento |
| Windows 0.1.56 | Plan, fallo de comando, cierre prematuro, cambio de plan y nueva prueba | Respuestas simuladas en Chat Completions, Responses y Anthropic. El modelo decide si usa el plan y valora la relevancia de la evidencia |
| Windows 0.1.56 | Inspección, activación y rechazo de referencias caducadas | Prueba WPF limitada a su propia ventana. Algunas aplicaciones solo exponen paneles genéricos |
| Windows 0.1.56 | Permisos, captura alternativa y revisión acotada | Pruebas con herramientas simuladas. La comprobación de permisos sigue siendo obligatoria cuando está configurada |
| antiX · paquete 0.1.56 | Integridad del ejecutable, reinicio, conexión autenticada y catálogo de 9 modelos | Se conservó ChatGPT con razonamiento medio |
| antiX · extensión AT-SPI del 16 de diciembre | Prueba real con ChatGPT desde una conversación del agente. Plan 3/3, inspección GTK, activación, captura y lectura del código aleatorio F60A98, contrastado con el registro de la ventana | Prueba adicional de rechazo de referencias antiguas y exclusión del campo de contraseña. Alcance limitado a la ventana activa compatible con AT-SPI en X11 |
| Windows 0.1.57 | Traducción de «Buenos días» al inglés con ChatGPT en dos conversaciones aisladas. La API informó 1.521 tokens con Terra en manual y 81 con Luna en automático | Entrada y salida sumadas, sin memoria ni archivos. Incluye la reducción del contexto de herramientas. Es una medición puntual |
| antiX 0.1.57 | Luna tradujo «El libro es amarillo». Terra recuperó el color correcto en el turno siguiente. Se conservó la selección principal con esfuerzo medio | En la primera prueba tras reiniciar se usó Terra también para la traducción. El modelo alternativo depende de la disponibilidad del catálogo |

Para seguir el progreso, revisar este documento al generar cada versión. Las casillas se mantienen en el repositorio y se actualizan junto con los cambios de código y sus pruebas.
