# Lemo · Hoja de ruta

**Revisión del 17 de diciembre de 2026 · Windows y Lemo Host 0.1.67 · Android 0.8.11**

El objetivo es que Lemo pueda completar encargos con menos interrupciones, aprovechar el PC y el portátil y explicar qué llegó a comprobar. Una casilla marcada indica que existe la capacidad descrita en el alcance indicado. Una casilla vacía identifica trabajo pendiente. Al completar una mejora, marca su casilla y anota versión, prueba y limitaciones en el registro final.

## Orden propuesto

| Prioridad | Área | Impacto esperado | Complejidad | Estado |
|---|---|---|---|---|
| 1 | Control híbrido y accesibilidad en Windows | Muy alto | Media-alta | Primera versión |
| 2 | Planificación, autocorrección y verificación | Muy alto | Media | Automática |
| 3 | Selección automática de modelos | Muy alto | Media | Reparto por pasos |
| 4 | Memoria semántica y aprendizaje evolutivo | Alto | Media | Parcial |
| 5 | Subagentes en paralelo | Muy alto | Alta | Análisis independientes |
| 6 | Trabajo independiente en segundo plano | Muy alto | Alta | Parcial |
| 7 | Automatizaciones por eventos | Alto | Media | Pendiente |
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

## 2. Control del PC y velocidad

- [x] Elegir con el modelo entre servicios conectados, archivos, terminal, navegador con DOM, accesibilidad de Windows y control visual según la tarea y las herramientas disponibles.
- [x] Inspeccionar controles visibles con nombre en la ventana activa de Windows y pulsar o seleccionar los compatibles. Validar de nuevo la identidad antes de actuar.
- [x] Inspeccionar y activar controles accesibles mediante AT-SPI en el agente del portátil Linux. Comprobar el resultado mediante captura e inspección posterior.
- [x] Recurrir a una captura si la aplicación no expone controles accesibles y observar el resultado tras una activación.
- [x] Comparar miniaturas en una ráfaga de capturas locales y enviar solo la última imagen tras acciones de control del PC.
- [x] Ejecutar lotes de llamadas compatibles en orden cuando el modelo las entrega juntas.
- [ ] Ampliar la accesibilidad a edición de campos, árboles, menús complejos y ventanas en segundo plano.
- [ ] Enviar solo las regiones modificadas cuando el modelo pueda reconstruir el contexto visual.
- [ ] Agrupar secuencias fiables con puntos de control que las detengan ante cambios inesperados.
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
- [ ] Separar recuerdos y procedimientos por proyecto.
- [ ] Incorporar búsqueda semántica mediante embeddings locales.

**Ejemplo de aceptación.** Tras aprender a compilar, firmar y actualizar Famii App, Lemo debería detectar un cambio en el proyecto y validar el nuevo procedimiento antes de reutilizarlo.

## 5. El móvil como centro de control

- [x] Ver y controlar la pantalla remota del portátil.
- [x] Recibir solicitudes de aprobación y responder a las compatibles desde notificaciones.
- [x] Detener una generación y elegir la IA del portátil.
- [ ] Mostrar el plan dinámico con el avance de cada paso en una vista móvil propia.
- [ ] Redirigir una tarea activa desde el móvil sin perder el trabajo anterior.
- [ ] Gestionar skills, recuerdos y consumo de tokens.
- [ ] Transferir una tarea activa entre el PC y el portátil con su estado y sus pruebas.
- [ ] Permitir notificaciones de finalización para cualquier encargo.
- [ ] Conversar por voz en tiempo real desde Android.

## 6. Automatización permanente en el portátil

- [x] Actualizar Lemo Host en antiX con la planificación, la autocorrección y la verificación de resultados de la versión 0.1.56.
- [x] Programar tareas para que se ejecuten en el portátil.
- [ ] Observar eventos locales con reglas que no consuman tokens durante la espera.
- [ ] Vigilar un repositorio y avisar de cambios importantes.
- [ ] Preparar cada mañana un resumen de calendario, correo y pendientes con las cuentas autorizadas.
- [ ] Detectar el fin de una compilación, revisar errores y comprobar las correcciones.
- [ ] Clasificar archivos cuando lleguen a una carpeta observada.

## 7. Conversación y ESP-Face

- [x] Generar widgets en las respuestas y reconstruirlos desde el historial en escritorio y Android.

- [x] Mantener llamadas de voz por turnos e interrumpir la reproducción mediante un botón.
- [x] Liberar Whisper tras tres minutos de inactividad y mantenerlo durante las llamadas.
- [x] Integrar gestos y expresiones con ESP-Face.
- [ ] Interrumpir hablando mientras Lemo responde y detectar de manera fiable el final de cada intervención.
- [ ] Activar la escucha con «Oye, Lemo» de forma opcional.
- [ ] Mejorar la cancelación de eco y la conversación continua.
- [ ] Dar respuestas de voz mientras continúa el trabajo y sincronizar las expresiones con ese progreso.

## 8. Trabajo independiente

- [x] Usar un navegador independiente en el portátil y delegar tareas al agente que se ejecuta allí.
- [ ] Controlar aplicaciones compatibles sin quitar el foco ni mover el ratón del usuario.
- [ ] Añadir entornos virtualizados para trabajos que necesiten un escritorio propio.
- [ ] Aislar archivos, sesiones y permisos de cada subagente.

## Registro de comprobaciones

| Versión | Comprobación | Alcance y límites |
|---|---|---|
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
