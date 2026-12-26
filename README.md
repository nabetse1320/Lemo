# Lemo 🤖

Asistente de IA que vive como un personaje flotante en tu escritorio de Windows: un robotito dentro de un pequeño monitor, con la cara azul en la pantalla. Le hablas, le pides ayuda con lo que sea, y puede **ver tu pantalla y usar el mouse y el teclado** (computer use de Claude) para hacer cosas por ti.

A diferencia de los asistentes de escritorio clásicos, aquí no hay una ventana principal: lo principal es el personaje. Cuando no lo usas durante 5 minutos se esconde con una animación, y vuelve a aparecer con un atajo.

Consulta la [hoja de ruta y sus comprobaciones](HOJA-DE-RUTA.md) para seguir el avance por versión.

## Selección automática de modelos

Desde 0.1.57 está activada por defecto. En **Ajustes → IA → Elección automática** puedes desactivarla para el PC; con el selector de arriba en **Portátil**, la cambias para el portátil emparejado. Guarda los cambios con el portátil conectado para sincronizarlos. La elección desde Android define el modelo principal del portátil.

Lemo clasifica cada petición con reglas locales. Para una consulta breve puede reducir el razonamiento y elegir un modelo ligero de la misma familia. Para código busca una variante especializada. Los nombres del catálogo sirven como indicios y el precio real puede variar. No hay una petición adicional de IA para clasificar.

Desde 0.1.58 el selector de proveedores de cada equipo permite limitar la elección al principal, admitir también modelos locales o comparar todas las conexiones compatibles (opción predeterminada). El modo completo sigue este orden.

1. Busca modelos instalados en Ollama mediante /api/tags y el modelo configurado de Basalt o de un servidor compatible. Solo prueba direcciones de bucle local y descarta las referencias remotas identificadas por Ollama. No instala motores ni descarga modelos. Un servidor compatible en localhost puede a su vez actuar como proxy.
2. Prioriza el uso incluido de ChatGPT, que consume cuota del plan. La selección por coste mantiene las conexiones locales o personalizadas fuera de las API externas. El respaldo por cuota se autoriza aparte.
3. Compara el coste estimado en USD de entrada, salida y petición para modelos conocidos de OpenAI, Anthropic, Gemini y DeepSeek (referencias del 16 de diciembre de 2026 en src/main/providers/prices.ts) y tarifas del catálogo de OpenRouter. Si se desconoce la tarifa del principal evita cambiar a otra API de pago. La estimación depende de la longitud prevista y puede diferir de la factura por razonamiento, caché, descuentos y cambios de tarifa.

La delegación de una consulta completa se aplica a saludos, cálculos sencillos, definiciones breves y transformaciones con texto explícito. Solo se envían las instrucciones breves y el mensaje actual al proveedor alternativo. La respuesta se incorpora a la conversación original y puede llegar al proveedor principal en turnos posteriores. Si falla la alternativa, Lemo vuelve al proveedor principal, que puede facturar la consulta. Elige **Solo el proveedor principal** para restringir el destino del texto.

El modelo principal se conserva para acciones visuales, adjuntos, skills activas y tareas complejas o ambiguas. También se usa al continuar después de una herramienta. El catálogo se guarda en memoria diez minutos. Si tarda más de 1,8 segundos, Lemo puede comenzar con el modelo principal. Si el proveedor rechaza el modelo alternativo por incompatibilidad, Lemo vuelve a intentar la consulta con el principal.

En un saludo, una operación aritmética simple o una transformación directa como «Traduce al inglés: "Buenos días"», Lemo puede omitir las definiciones de herramientas y reducir las instrucciones. La conversación mantiene su historial.

### Reparto automático de pasos desde 0.1.59

El modelo principal coordina el plan en ambos equipos. Al activar un paso compatible, Lemo compara las opciones del equipo, pide un borrador y se lo devuelve al coordinador para que lo revise. El indicador de actividad muestra el número de paso, el proveedor, el modelo y el motivo. El principal conserva las herramientas, los permisos y la verificación final.

Por ejemplo, al pedir «Resume este texto, traduce el resumen al inglés y revisa las cifras», un modelo local puede resumir y el siguiente paso puede tomar ese borrador como entrada. También se admiten clasificación, extracción, redacción, comparación y propuestas de código o pruebas. Lemo puede repetir proveedor si sigue siendo la mejor opción. Si solo dispone del plan de ChatGPT puede usar otro modelo de ese plan. El modo **Solo el proveedor principal** restringe la delegación a la misma conexión.

En los pasos de texto, cada ayudante recibe una operación predefinida y un fragmento literal del mensaje actual o el borrador del paso anterior. No tiene herramientas ni recibe el historial, las salidas de comandos, capturas o archivos. Se omite la delegación con adjuntos, skills activas o indicios de credenciales. Estos filtros no identifican todos los datos sensibles. Si intervienes durante la tarea, el principal se ocupa de lo pendiente en ese turno.

Se permiten hasta tres peticiones auxiliares por turno. Los borradores iguales se reutilizan en el mismo turno. Una respuesta fallida o excesiva se descarta y el principal continúa. Las peticiones auxiliares pueden consumir cuota o generar cargos adicionales. Para tareas con acciones externas siguen siendo necesarias comprobaciones reales.

### Archivos y escritorio desde 0.1.60

En **Ajustes → IA → Elección automática** (selector **Este PC** o **Portátil**) puedes desactivar estos pasos, mantenerlos en el proveedor principal (predeterminado) o permitir también las conexiones admitidas por el selector de proveedores. Guardar con el portátil conectado sincroniza su permiso. Un modelo del mismo proveedor puede consumir cuota o generar cargos.

En un plan, el auxiliar recibe un objetivo breve y un solo recurso. Puede analizar un adjunto incluido (texto, imagen o PDF compatible), la parte mostrada por una lectura autorizada, una captura o zoom explícitos o una lista de controles visibles. El límite por recurso es de 18 000 caracteres para texto y 4 MB para adjuntos e imágenes. Se omiten los lotes de herramientas, la cámara y las capturas automáticas tras una acción. El límite de tres consultas auxiliares por turno incluye estos pasos.

El auxiliar puede proponer un gesto o el identificador de un control visible. El coordinador contrasta la propuesta, conserva las aprobaciones, actúa con las herramientas habituales y comprueba el resultado. Ante errores o falta de un modelo compatible, el principal sigue a cargo. Los filtros de rutas y texto no garantizan detectar secretos, especialmente dentro de imágenes o PDF. Al permitir otros proveedores, el contenido puede salir de la conexión original.

### Subagentes desde 0.1.102

Pídele a Lemo que los despliegue: «Despliega 3 subagentes: uno ordena mis facturas, otro actualiza el README del proyecto y otro busca vuelos baratos». Cada uno trabaja a la vez que los demás, con su propio contexto, y entrega un informe. Lemo los contrasta, comprueba los cambios y responde. Si no los pides, solo los usa cuando hay varias partes largas e independientes. Funciona en el PC y en Lemo Host, con cualquier proveedor.

- **Qué pueden hacer.** Lemo decide en cada encargo si basta con mirar o hay que cambiar algo. Si basta con mirar, el subagente solo lee archivos, la web y los servicios conectados que declaran ser de lectura (`readOnlyHint`). Si hay que cambiar algo, también crea, edita, mueve y borra archivos (a la papelera), ejecuta comandos y usa los servicios conectados. Ninguno controla la pantalla ni crea otros subagentes.
- **Permisos.** Son los mismos que tiene Lemo en **Ajustes → Permisos**, y la tarjeta dice qué subagente pregunta. Al crear o editar archivos en el PC puedes permitir solo ese archivo o toda la carpeta durante ese reparto. Leer se pregunta una vez por carpeta. Borrar, mover, ejecutar comandos y tocar archivos con aspecto de contener claves se pregunta siempre aparte.
- **Sin pisarse.** Dos subagentes del mismo reparto no pueden cambiar el mismo archivo. Trabajan sobre tus archivos reales, sin una copia aparte, y los cambios que haga un comando no se vigilan.
- **Registro.** El informe incluye los archivos cambiados y los comandos ejecutados según el resultado real, no según lo que cuente el modelo. Si algo quedó sin comprobar (un borrado, un comando que falló, un subagente que no terminó) y Lemo no lo mira, te avisa.
- **Límites.** Trabajan 3 a la vez y el resto espera en cola. Tras 40 pasos (80 si hacen cambios), un subagente entrega lo que tenga marcado como parcial. No hay un tope de tiempo: se corta si pasa 10 minutos sin dar señales, sin contar permisos ni comandos en marcha. «Detener» los para a todos, pero no deshace lo que ya hicieron.
- **Modelo y razonamiento (desde 0.1.103).** Usan el modelo predeterminado que elijas en Ajustes. Si en el chat pides otro, manda lo que pidas, solo en ese encargo: «Despliega 2 subagentes con Haiku y razonamiento alto» o «el de facturas con GLM 5 y el otro con el mismo modelo que tú». Lemo busca ese nombre en las listas reales de tus conexiones: con varias versiones usa la más nueva y, si hay dudas, te pregunta. Si el modelo no existe o no admite ese razonamiento, no empieza con otro: te lo dice. La tarjeta muestra el modelo cuando no es el principal. Si el modelo está en otra conexión y no la has nombrado, Lemo pide permiso antes de enviarle nada.
- **Gasto.** Cada subagente gasta tokens aparte y se suman a los de la conversación.

En **Ajustes → IA → Subagentes** puedes apagarlos, elegir cuántos trabajan a la vez (de 1 a 8) y darles un modelo predeterminado en cada proveedor. Si el predeterminado no responde, se usa el principal y Lemo avisa; uno que hayas pedido en el chat no se cambia. Los ajustes también se aplican al portátil. En Android, el reparto aparece como notas de texto. Los subagentes no ven los archivos adjuntos al mensaje.

Pruebas: `node scripts/test-subagents.mjs` y `node scripts/test-host-interject.mjs`.

### Widgets en el chat desde 0.1.67 y Android 0.8.11

Lemo puede elegir y combinar hasta cuatro visualizaciones en una respuesta. Prueba «Compara mis gastos de enero a marzo en un gráfico y prepara una calculadora para cambiar mi presupuesto». Para excluirlas, pide texto plano.

Los mensajes utilizan bloques Markdown `lemo-widget` con JSON. El propio cliente dibuja líneas, barras, anillos, indicadores, tablas, listas de comprobación y calculadoras. Las calculadoras admiten hasta seis variables y aritmética básica. No se ejecutan scripts ni se cargan recursos de terceros. Los datos iniciales forman parte de la conversación. Los cambios que haces en los controles son temporales, se quedan en el dispositivo y se reinician al volver a abrir el chat.

En Windows puedes pulsar **Datos** para consultar la tabla de un gráfico y ordenar las columnas. En Android los valores aparecen junto al gráfico. La prueba `node scripts/test-widgets.mjs` genera una vista de ejemplo en `out/widgets.png`.

### Capturas, aprendizaje y análisis auxiliares desde 0.1.65

**Pantalla.** Lemo vuelve a observar el escritorio después de actuar. Si varias capturas de la misma petición tienen exactamente los mismos datos y formato, conserva una sola copia y sustituye las demás por referencias. Cuando la anterior sale del contexto, envía la copia completa disponible. Los adjuntos y las fotos de cámara quedan fuera. Esto reduce las imágenes duplicadas que recibe el modelo. El tráfico de captura del escritorio remoto se mantiene.

**Aprendizaje local.** Cada equipo guarda por separado categorías y contadores en `.lessons.json` junto a las skills. Se reconocen algunas preferencias explícitas como «prefiero respuestas breves», «prefiero el teclado» o «usa pnpm en vez de npm». Para recomendar un gestor hace falta una prueba satisfactoria. Dos errores de la misma categoría pueden activar consejos para archivos, interfaz o compilación. Solo se incorporan hasta dos consejos relacionados con la tarea. Tienen prioridad las instrucciones actuales y las condiciones del proyecto. El registro incluye únicamente códigos predefinidos y contadores. No necesita una consulta adicional al modelo. En el PC se controla desde **Ajustes → Skills**. En ambos equipos puedes escribir «no aprendas» para excluir una tarea.

**Análisis auxiliares.** Con la selección automática y los permisos de delegación correspondientes, prueba «Resume cada fragmento por separado “Texto A” y “Texto B”» o pide comparar varios adjuntos. Lemo permite dos análisis simultáneos y conserva el límite de tres solicitudes auxiliares por turno. Cada auxiliar recibe su propia fuente e instrucciones acotadas, sin acceso a herramientas. Las transformaciones encadenadas se ejecutan en orden. El coordinador compara las respuestas con los originales, revisa las diferencias y se ocupa de lo que falle. La detección automática de discrepancias se limita a campos con el mismo nombre y valores distintos. La interpretación del texto libre depende del coordinador.

### Verificación y recuperación desde 0.1.64

- **Comprobaciones.** Al terminar un plan, un aviso separado asocia cada requisito identificado con un hallazgo y su fuente, o lo marca sin verificar. Se guarda en la conversación si el historial está activo. El plan admite diez objetivos y un cierre. Las listas explícitas de dos a diez requisitos mantienen sus posiciones al cambiar el plan. Para texto libre, la cobertura depende de la interpretación del modelo. Se guardan descripciones de las pruebas, sin archivar capturas en el registro de recuperación.
- **Interrupciones.** Con el historial activado, las tareas interactivas sin adjuntos guardan en el propio equipo un registro cifrado del encargo, plan, decisiones y huellas de acciones. Ante fallos temporales de red o del servicio se reintenta la petición hasta tres veces, salvo que ya haya texto parcial. Si la interrupción persiste, al volver a iniciar Lemo se revisa la sesión, el proveedor, el modelo y la dirección. El registro caduca a las 24 horas y admite dos reanudaciones. Las tareas programadas siguen bajo su propio planificador.
- **Acciones.** Tras recuperar, Lemo debe observar el estado antes de actuar. Bloquea llamadas idénticas ya intentadas. Cuando una acción quedó sin confirmar solo permite inspeccionar y explicar el bloqueo. Dos órdenes distintas pueden ser equivalentes, por lo que las huellas por sí solas no garantizan que todo efecto sea único. Detener, cambiar de conversación durante una ejecución, una pregunta pendiente o una redirección descartan la recuperación automática anterior.
- **Bucles.** Si se repiten tres veces secuencias idénticas de una a ocho llamadas, Lemo pide cambiar de estrategia. Permite hasta ocho llamadas de recuperación para obtener nueva evidencia y, si no avanza, detiene el ciclo. Los resultados o capturas que cambian pueden impedir detectar un bucle.

Pruebas locales con `node scripts/test-interject.mjs`, `node scripts/test-checkpoint.mjs` y `node scripts/test-brain-models.mjs`.

### Reutilización de resultados desde 0.1.63

El PC y el portátil reutilizan automáticamente lecturas de texto, listados y consultas de metadatos de la herramienta de archivos. Cada consulta mantiene sus permisos. Para validar una lectura se calcula SHA-256 sobre los bytes del archivo completo en origen, incluso si solo pediste algunas líneas. Los listados y metadatos se vuelven a consultar y se compara el resultado. Esto sigue requiriendo acceso al disco. Si el origen falla, se informa del error.

Cada instancia guarda en memoria hasta 32 resultados y descarta las entradas tras cinco minutos sin uso al volver a consultar. Con un portátil actualizado, una coincidencia evita reenviar el contenido por la red. En las peticiones al modelo, las repeticiones de al menos 320 caracteres se abrevian solo si la misma petición incluye una copia idéntica completa. Las capturas, comandos, acciones del escritorio, escrituras y transferencias binarias quedan fuera.

Para comprobarlo, ejecuta `node scripts/test-cache.mjs`.

### Respaldos por cuota desde 0.1.62

En **Ajustes → IA → Respaldo si se agota la cuota**, para **Este PC** y para el **Portátil**, elige en orden los proveedores que autorizas. Guarda con el portátil conectado para sincronizar su lista. Cada equipo necesita su propia conexión y un modelo configurado para cada respaldo. Puedes quitar entradas o dejar la lista vacía, como viene de fábrica.

Este permiso es independiente de la selección automática y la delegación de pasos. Autoriza al proveedor elegido a asumir la tarea completa, incluso si el principal era local. Puede recibir el historial y su resumen, memoria, adjuntos, mensajes posteriores, resultados de herramientas y capturas. Puede cobrar por uso. Las credenciales de cada conexión se usan con su propio proveedor.

Ante un error explícito de cuota o saldo durante una petición del modelo principal, Lemo prueba cada respaldo compatible una vez. Un límite temporal de velocidad, una desconexión o una clave inválida no activan el cambio. Lemo conserva el plan y sus comprobaciones en memoria, comunica el cambio y retoma el paso pendiente. La siguiente petición vuelve al principal. Si un modelo auxiliar falla, el coordinador sigue a cargo.

El registro de transferencia resume resultados largos, conserva las observaciones recientes y como máximo la última captura de escritorio disponible. No equivale a una copia de toda la sesión interna del proveedor. Lemo evita repetir llamadas idénticas con efectos ya registrados, pero una acción reformulada puede requerir comprobar el estado de nuevo. No se transfieren permisos de ejecución. Si ningún respaldo autorizado es compatible, se informa del problema.

## Control híbrido y planificación

Desde 0.1.61 basta con indicar el resultado que buscas. Por ejemplo, adjunta una instrucción de texto y una captura y pregunta «¿Dónde está el botón que pide el archivo?». Lemo prepara un paso por adjunto, busca ayudantes compatibles según tus ajustes y contrasta los hallazgos con los originales. Para cadenas como «Resume y traduce al inglés este texto» puede pasar el resumen a la traducción. El límite sigue siendo de tres consultas auxiliares por turno. El principal se ocupa del resto.

Lemo reconoce localmente combinaciones de adjuntos, transformaciones de texto y tareas frecuentes de escritorio, archivos y pruebas. Para otros encargos complejos, el modelo principal descompone el objetivo durante la conversación. La planificación automática no concede permisos. Los planes generados localmente requieren un hallazgo por objetivo y una conclusión. Lemo comprueba las citas de texto y las observaciones de las herramientas. La interpretación visual y la corrección del contenido dependen del modelo. Si faltan pruebas se solicita una revisión limitada y se avisa de lo pendiente.

Con visión y la pantalla local de Windows, Lemo puede consultar los nombres de los controles accesibles de la ventana activa y activar botones o seleccionar elementos compatibles. Si no hay controles, recurre a la captura. Si una activación es incierta, debe comprobar el resultado antes de repetirla. Para archivos, páginas y servicios puede elegir herramientas específicas según las conexiones habilitadas.

Desde 0.1.87, `windows_ui` también marca y desmarca casillas y botones de dos estados, abre y cierra desplegables y escribe en campos de texto:

- **Estado.** La lista indica si una casilla está marcada, si un desplegable está abierto y si un campo está vacío o tiene texto. Si el estado de una casilla o un desplegable cambia después de leerlo, Lemo tiene que volver a mirar antes de actuar.
- **Campos.** El contenido de un campo no llega al modelo. Un campo con texto solo se sustituye entero y si Lemo lo pide de forma explícita. Después se comprueba que quedó lo pedido. Se omiten los campos de contraseña, los de solo lectura y los que no tienen nombre, etiqueta ni identificador. Los datos de los formularios seguros no se escriben por esta vía.
- **Permisos.** Son los mismos del control del equipo.
- **Límites.** En las apps WPF, marcar una casilla por accesibilidad no lanza el evento `Click`: si la app solo escucha ese evento, puede no reaccionar. Los árboles y las ventanas en segundo plano siguen sin admitirse. El respaldo de PowerShell no incluye estas acciones.

Pruebas: `cargo test --manifest-path native/input-host/Cargo.toml` abre una ventana de prueba sin quitar el foco. La prueba opcional `node scripts/test-windows-ui.mjs` repite las acciones con la ventana activa y mide su tiempo; toma el foco unos segundos.

En el agente de Lemo Host para Linux, `linux_ui` usa AT-SPI2 para inspeccionar y activar controles visibles compatibles en la ventana activa de X11. Requiere pantalla habilitada, xdotool, el bus de accesibilidad de la sesión y Python 3 con Gio (python3-gi). Mantiene los permisos de control del equipo y comprueba la identidad del control antes de activarlo. Si la aplicación no expone controles, queda disponible la captura visual. El script opcional `scripts/test-atspi.py` abre una ventana GTK de prueba a pantalla completa y registra un código aleatorio al pulsar su botón.

### Acciones encadenadas en pantalla (0.1.98)

Casi todo el tiempo de un encargo en pantalla se va en preguntar al modelo. Desde 0.1.98 Lemo hace más en cada consulta:

- **Varias acciones por consulta.** El modelo pide juntas hasta 12 acciones que no necesiten mirar en medio (clic en un campo, escribir, clic en el siguiente, Enter). `windows_ui` y `linux_ui` también aceptan una lista de controles, y una casilla se puede pedir por su estado (`on` u `off`): si ya está así, no se toca. Vale para la pantalla del PC y la del portátil.
- **Se detiene si algo cambia.** Entre una acción y la siguiente, Lemo compara la pantalla con la que vio el modelo. Si hay otra ventana delante o encima del destino, si lo que había en ese punto cambió, si cambió buena parte de la pantalla o si se desplazó, no hace el resto: manda una captura y el modelo decide. Donde no se puede vigilar (el respaldo de PowerShell o un portátil sin `python3`), después de un clic solo sigue con el teclado.
- **Permisos.** No cambian: cada acción pasa por las mismas comprobaciones, y al modelo se le pide que lo difícil de deshacer (enviar, pagar, borrar, publicar) vaya siempre solo.
- **Menos razonamiento en lo rutinario.** Con «Elegir modelo y razonamiento según la tarea» activado, los pasos de pantalla que van bien usan un nivel menor. Si algo falla o no cambia nada, vuelve al que elegiste. No se aplica a Claude, porque cambiar el nivel a mitad de un encargo le hace releer la conversación entera.
- **Menos relecturas.** El plan ya no obliga a una consulta aparte para comprobar cada acción: se comprueba al terminar. Los avances se marcan junto a la acción siguiente, y tras usar los controles la lista nueva llega sin pedirla. El estado de la tarea viaja al final de la petición y así el proveedor puede aprovechar su caché.
- **Esperas medidas.** El portátil espera a que la pantalla se quede quieta en lugar de una pausa fija. Y si tras actuar no ha cambiado nada, Lemo espera hasta 0,6 s: hay avisos que tardan un poco en salir.

**Cronómetro.** Ajustes → IA muestra cuánto tarda cada paso y cuántas acciones hace por consulta. Los datos están en `ritmo.jsonl`, en la carpeta de datos de Lemo y en `~/.lemo-host` del portátil. Solo guardan tiempos, tokens y el nombre del modelo, nunca lo que se hizo, y no se apuntan si el historial está desactivado. `node scripts/pace.mjs` los desglosa por modelo.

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
| Cambiar el tamaño del chat | Arrastra la esquina o los bordes libres del chat (los que no tocan a Lemo), o Ajustes → General → Ventana de Lemo |

La primera vez abre **Ajustes** (⚙), elige tu proveedor de IA y conéctate o pega tu clave. Las claves y sesiones se guardan cifradas con `safeStorage` en `secrets.json`, separadas de los ajustes.

Desde 0.1.92 cada tema de Ajustes va en su propia tarjeta, repartidas en nueve pestañas:

| Pestaña | Qué hay |
|---|---|
| IA | Modelo principal, elección automática y respaldo por cuota, para **Este PC** o para el **Portátil**; en el portátil, también sus claves |
| Voz | Lectura en voz alta, voces de Lemo y de Windows, dictado y llamadas |
| Memoria | Recuerdos, historial de conversaciones y dónde se guardan |
| Permisos | Pantalla, mouse y teclado; archivos y comandos; internet |
| General | Arranque y reposo, atajos, ventana de Lemo y actualizaciones |
| Dispositivos | Portátil (Lemo Host), móvil, avisos y encargos, escritorio remoto, ESP-Face y sensor táctil, programas y reglas de la placa |
| Tareas, Skills y Conectores | Lo que Lemo hace solo, sus guías y los servicios conectados |

## Sensor táctil (ESP32)

Un sensor para tocar a Lemo sin mirar el teclado. Se elige en **Ajustes → Dispositivos → ESP-Face y sensor táctil**, y solo hay un método activo a la vez:

| Placa | Métodos |
|---|---|
| ESP32-S3-N16R8 de 44 pines, sin pantalla: solo el sensor | USB (0.1.94), sin clave. Bluetooth y Wi-Fi (0.1.95), tras prepararla una vez por USB |
| ESP-Face: ESP32 con pantalla y la cara de Lemo | Wi-Fi o Bluetooth, con la clave que muestra la placa. Está en [ESP-Face.md](ESP-Face.md) |

Los gestos son los mismos en las dos:

| Gesto | Qué hace |
|---|---|
| Un toque | Abre o cierra el chat, si Lemo está a la vista |
| Doble toque (menos de 350 ms) | Muestra u oculta a Lemo |
| Mantener (650 ms) | Dicta mientras no sueltes; el texto queda en el borrador |

**La placa por USB.** Se enchufa al PC donde está Lemo por su conector USB nativo. El otro, el del chip serie, también está previsto pero sin probar. Con el PC apagado no hace nada, porque los tres gestos ocurren en el PC. Cableado del sensor, con la placa desenchufada: **VCC a 3V3** (a 5V no: dañaría el pin), **GND a GND** y **SIG al GPIO 4**. Mientras el método USB está activo, Lemo ocupa el puerto: elige otro método antes de grabarla. Si hay otra placa ESP32-S3 enchufada, Lemo escucha su puerto unos 4 s, ve que no es la suya y lo suelta.

**Sin cable: Bluetooth o Wi-Fi.** El cableado del sensor no cambia; la placa pasa a un cargador USB cualquiera.

1. Enchúfala al PC y elige **USB**. Abre **Usarla sin cable**. Para Wi-Fi, escribe el nombre y la contraseña de tu red de 2,4 GHz; para usar solo Bluetooth, déjalo vacío. Pulsa **Preparar**.
2. Elige **Bluetooth** o **Wi-Fi** arriba.
3. Desenchúfala y ponla en el cargador.

Conviene Bluetooth si se queda cerca del PC, que necesita un adaptador con Bluetooth LE, y Wi-Fi si va a otra habitación, con el PC en la misma red. Lemo guarda la IP que le dice la placa. Si el router se la cambia, enchúfala un momento por USB para ponerla al día, o resérvala en el router. Preparar sin red borra la que tuviera.

Por el cable, Lemo pasa la clave (la que ya tuviera guardada, así ESP-Face sigue vinculada, o una nueva de 128 bits). Después cada mensaje va firmado con ella, igual que en ESP-Face. La contraseña del Wi-Fi no se guarda en el PC; la clave y la contraseña quedan sin cifrar en la memoria de la placa, así que quien la tenga en la mano puede leerlas. Sin preparar, la placa tiene las dos radios apagadas. Por Bluetooth, Lemo se conecta a la primera placa que encuentra: deja encendida solo una.

**El LED de la placa (0.1.96).** Dice cómo va el enlace con Lemo, no con el router:

| Color | Qué significa |
|---|---|
| Verde | Conectado y estable. Por USB es siempre verde mientras Lemo la lee |
| Amarillo | Conectado, pero con poca señal o con huecos repetidos (dos en 10 s). También los 5 primeros segundos tras conectar |
| Rojo | Lemo no está hablando con la placa: cerrado, con el PC apagado, con otro método elegido o fuera de alcance |

Si por Wi-Fi se queda en rojo con Lemo abierto, puede ser la red: el 22-12-2026 este PC dejó de llegar a la placa unos 25 minutos mientras el portátil sí llegaba, y volvió solo. Prueba con USB o Bluetooth, o reinicia el router.

Si pasa a rojo y vuelve sola a verde a menudo, prueba otro cable o cargador: puede estar reiniciándose por falta de corriente. La señal es mala por debajo de -75 dBm en Wi-Fi y de -88 en Bluetooth, en promedio. La regla está en `Luz.h`. En esta placa el LED está en el GPIO 48; en otras ESP32-S3 va al 38 o lleva el rojo y el verde al revés: cambia `PIN_LUZ` y `ORDEN_LUZ`.

El firmware está en `firmware/esp-tactil`; se compila con el núcleo `esp32` 3.3.10 de Arduino. No necesita instalar librerías: Lua 5.4.7 (licencia MIT) va copiado en `src/lua`.

```
arduino-cli compile --config-file firmware/esp-tactil/arduino-cli.yaml --fqbn "esp32:esp32:esp32s3:USBMode=hwcdc,CDCOnBoot=cdc,FlashSize=16M,PartitionScheme=app3M_fat9M_16MB,PSRAM=opi" --output-dir release/esp-tactil/firmware firmware/esp-tactil
arduino-cli upload -p COM4 --fqbn "esp32:esp32:esp32s3:USBMode=hwcdc,CDCOnBoot=cdc,FlashSize=16M,PartitionScheme=app3M_fat9M_16MB,PSRAM=opi" --input-dir release/esp-tactil/firmware
```

Para otro pin, cambia `PIN_TACTIL`; no compila si eliges uno reservado (los GPIO 35, 36 y 37 son de la PSRAM). Si no sabes a qué pin va el cable, compila con `--build-property "compiler.cpp.extra_flags=-DDIAGNOSTICO"` y mira el puerto serie mientras tocas. No grabes este firmware en la placa con pantalla: es otro chip. En Lemo, `scripts/esp-usb.cs` busca la placa y lee sus líneas, y `src/main/esp-usb.ts` las convierte en gestos y la prepara. En la placa, `Enlace.h` es el enlace firmado y `Radio.h`, el Bluetooth y el Wi-Fi; en Lemo son los mismos `esp-ble.ts` y `esp-face.ts` de la placa con pantalla. Pruebas: `node scripts/test-esp-face.mjs`.

Al compilar así, la zona de datos de la placa pasa a guardar los programas de Lemo: lo que hubiera en ella se pierde la primera vez.

### Pines, programas y reglas (0.1.97)

Lemo puede usar los pines libres de la placa ESP32-S3 por USB, Wi-Fi o Bluetooth. Se le pide con palabras y no hace falta saber programar:

- «Enciende el pin 5 medio segundo.» «¿Qué lee el sensor del pin 1?»
- «Haz un programa que encienda la luz del pin 6 cuando pulse el botón del pin 7.»
- «Cuando llegue una notificación de WhatsApp, haz vibrar el motor del pin 5 dos veces.»

| | Dónde vive | Necesita el PC |
|---|---|---|
| **Orden suelta**: encender, apagar, PWM, servo, tono o leer | En ningún sitio, se hace y ya | Sí |
| **Programa** en Lua | Guardado en la placa; puede arrancar solo al darle corriente | No |
| **Regla** «cuando pase esto, haz esto» | En Lemo | Sí: encendido, con Lemo abierto y la placa conectada |

**Qué puede disparar una regla:** notificaciones de Windows (todas o las de una aplicación), lo que hace Lemo (termina, pide permiso, falla, habla…), abrir o cerrar un programa, bloquear o desbloquear el PC, suspenderlo, enchufarlo o que le quede poca batería, un cambio en un archivo o carpeta, una hora o cada cierto tiempo, un gesto del sensor o un aviso de un programa de la placa. **Qué puede hacer:** mover pines, ejecutar o parar programas y, en el PC, avisar, abrir una web o un archivo, bloquear la sesión, las teclas multimedia o encargarle algo a Lemo.

Una vez creada, la regla funciona sin IA y no gasta tokens, salvo que lo que haga sea encargarle algo a Lemo. De las notificaciones solo se mira qué aplicación avisa, no el texto. Lo que llega de una web sale con el nombre del navegador.

**Pines.** Libres: 1, 2, 5 a 18, 21, 38 a 42 y 47. Analógicos: 1, 2 y 5 a 10. El sensor (4), el LED (48) y los que usa la placa por dentro están bloqueados en el firmware. Un pin da 3,3 V y muy poca corriente: un LED necesita una resistencia (unos 330 Ω), y **un motor o un relé, un módulo con transistor o driver y su diodo**; conectado directamente puede estropear el pin.

**Permisos.** Lemo pregunta antes de activar un pin (una vez por pin y conversación) y antes de guardar un programa, enseñando su código y sus pines, o una regla. Leer y parar no preguntan.

**Límites de la placa.** 16 programas guardados y 4 a la vez, 16 KB de código y 256 KB de memoria cada uno. Solo usan los pines que declararon. Si un programa falla o se para, sus pines se apagan; un bucle sin pausas se corta a los 10 s. Si uno deja la placa colgada, esta se reinicia y dice cuál fue; tras tres reinicios así seguidos no arranca ninguno solo, hasta que se corrija. No tienen acceso a la clave ni al Wi-Fi.

En **Ajustes → Dispositivos → Programas y reglas de la placa** se ven, se prueban, se paran y se borran. Las órdenes van firmadas con la misma clave que los gestos, pero sin cifrar: quien esté en la misma red Wi-Fi podría leer un programa mientras se sube, no enviar uno suyo. Por Bluetooth, un programa de 2 KB tarda en subir de uno a cuatro segundos según la señal. La placa con pantalla sigue como estaba y no admite pines ni programas.

En la placa: `Canal.h` (tramas), `Ordenes.h`, `Pines.h` y `Programas.h`. En Lemo: `src/main/board` y `scripts/pc-events.cs`, que vigila notificaciones y programas solo si alguna regla lo necesita. Pruebas: `node scripts/test-board.mjs`.

**La «IA» del ESP32-S3.** Son instrucciones que aceleran modelos muy pequeños: reconocer una palabra de activación, unas pocas órdenes o un gesto. Para la voz haría falta un micrófono I2S, que esta placa no tiene. No puede ejecutar un modelo de lenguaje como los de Lemo ni transcribir un dictado: eso sigue en el PC o en internet. Lemo no usa esta función.

## Captura tras controlar Windows

Después de actuar sobre el PC, Lemo toma una ráfaga local de hasta ocho fotogramas de la pantalla principal. Compara miniaturas y termina cuando la imagen se estabiliza o alcanza el límite de tiempo. Solo envía al modelo la última imagen. Si falla la captura nativa, intenta la captura convencional. Las capturas explícitas, el zoom y la pantalla remota del portátil siguen usando sus métodos habituales.

La prueba opcional `node scripts/test-live.mjs` observa la pantalla principal y muestra tiempos de captura sin guardar imágenes.

## Escribirle mientras trabaja

No hace falta esperar a que Lemo termine: mientras trabaja puedes seguir escribiendo («mejor en azul», «para, eso no»). El mensaje aparece al final del chat como **En cola** y le llega en su siguiente paso, junto al resultado de lo que acaba de hacer, así que cambia de rumbo sin empezar de cero. Si ya estaba dando su respuesta final, lo lee justo al terminar, como un mensaje nuevo. Al pulsar detener, lo que estaba en cola no se envía y el texto vuelve a la caja de escribir. Funciona en el escritorio y en el móvil (0.9.0, con el host actualizado), también hablando en una llamada.

## Skills

En **Ajustes → Skills** puedes crear una guía o abrir la carpeta para importar y editar archivos. Guarda cada guía en su propia subcarpeta. Por ejemplo, `revisar-codigo/SKILL.md` puede contener lo siguiente.

```markdown
---
name: revisar-codigo
description: Revisa el código y detecta errores o regresiones en los cambios.
---

Lee los cambios y las pruebas cercanas. Ejecuta las pruebas pertinentes cuando tengas permiso.
Indica primero los errores reproducibles, con archivo y línea. Explica qué no pudiste verificar.
```

- Escribe `$revisar-codigo en la carpeta del proyecto` o empieza con `/revisar-codigo`. Puedes combinar hasta tres nombres con `$`. El nombre coincide con la carpeta y admite letras minúsculas de la a a la z, números y guiones.
- Lemo compara localmente los primeros 4096 caracteres del mensaje inicial con los nombres y descripciones. Da más peso a términos distintivos y reconoce algunas variantes y sinónimos en español e inglés. Una descripción concreta con la acción y el tema ayuda a elegir bien. Por ejemplo, «audita los cambios en el código» puede activar la guía de arriba.
- Si no hay una coincidencia clara, Lemo sigue sin guía. Para encargos separados puede elegir hasta dos. Por ahorro de contexto, limita la selección por descripción a 6400 caracteres de instrucciones en total. Si una guía no cabe, avisa y permite invocarla por nombre.
- Escribe «sin skills» para omitir la selección automática en una petición. En el editor puedes marcar **Solo activar cuando escriba su nombre**. Para hacerlo en un archivo, añade `disable-model-invocation: true` en la cabecera. Las skills ya instaladas también participan en la selección por descripción salvo que se marquen como manuales.
- Las llamadas explícitas tienen prioridad. Después se respetan las frases `triggers` de versiones anteriores (gana la más larga y un empate no activa ninguna). Si no coincide ninguna frase, se evalúan el nombre y la descripción.
- Solo se añade el texto de las guías activas a las peticiones de esa tarea. El catálogo, las descripciones y las guías inactivas no se envían. Para volver a usar una guía en la siguiente petición, actívala de nuevo. El límite conjunto es de 16 000 caracteres de instrucciones. La cabecera YAML admite 4 KiB y el archivo completo 64 KiB.
- El formato admite instrucciones Markdown. Los scripts, referencias y recursos de una carpeta no se cargan ni ejecutan automáticamente. Instala solo guías de confianza. Las instrucciones activas se comparten con el proveedor de IA y no conceden permisos.
- El PC usa la carpeta `skills` de los datos de Lemo. El cerebro del portátil lee su propia carpeta `$LEMO_HOST_HOME/skills` (por defecto `~/.lemo-host/skills`). Para retirar una guía, mueve su subcarpeta fuera de ese directorio. Lemo detecta los cambios en la siguiente petición.

### Aprender procedimientos

En **Ajustes → Skills → Aprender de las tareas** puedes desactivar la creación automática en este PC. Está activa por defecto. Para excluir una tarea escribe «no aprendas» al pedirla o mientras se está realizando. Desactivar la creación conserva las guías existentes y su selección automática. Para omitir también la selección escribe «sin skills».

Después de varios pasos satisfactorios con herramientas y señales de comprobación (por ejemplo, escribir y volver a leer un archivo), Lemo puede proponer una guía en la misma respuesta final. El modelo decide si merece la pena. Esta opción consume tokens cuando se ofrece y al redactar la guía, sin una segunda consulta dedicada al aprendizaje. Las conversaciones simples y las tareas que ya usan una guía no reciben esa herramienta.

La guía contiene nombre, descripción, entre dos y seis pasos y una comprobación final. Se guarda como texto local en `skills/<nombre>/SKILL.md` y puede activarse en futuras tareas. Lemo evita sobrescribir carpetas y compara las guías para reducir duplicados. Los filtros rechazan algunos indicios de secretos, rutas y datos de contacto, pero pueden fallar. Para trabajos confidenciales desactiva el aprendizaje. Puedes revisar **Aprendida · Ver pasos** y editar o retirar el archivo desde **Abrir carpeta**. El aprendizaje del host es independiente. Para desactivarlo allí se puede crear la carpeta vacía `skills/.learning-off` dentro de sus datos.

## Memoria

Lemo recuerda cosas sobre ti entre conversaciones: lo que le cuentas de ti, cómo prefieres que te ayude y lo que le pidas recordar ("recuerda que…"). Lo hace con una herramienta `memory` que funciona con todos los proveedores, y al empezar cada conversación recibe la lista de recuerdos. No guarda lo que ve en pantalla, ni contraseñas, claves o datos bancarios o de salud.

Los recuerdos se guardan cifrados con `safeStorage` en `memory.json`. En **Ajustes → Memoria** puedes verlos, buscarlos, olvidar uno, borrarlos todos o apagar la memoria.

**Buscar por significado (desde 0.1.93).** Lemo encuentra un recuerdo aunque lo digas con otras palabras: «clases en la piscina» da con «Quiere aprender a nadar este verano». Lo hace en tu equipo, sin red y sin ningún modelo en marcha: `src/main/memory/meaning.txt` es una tabla con el significado de 28.000 palabras en español e inglés (64 bytes por palabra) y un recuerdo es la media de las suyas. También cuenta la palabra exacta, que es lo que encuentra nombres y marcas. En 102 preguntas de prueba sobre 50 recuerdos inventados, el correcto sale entre los diez primeros en el 89 % (Lemo recibe doce) y el primero en el 35 %. Reconoce lo mismo dicho de otra forma, pero no deduce: no relaciona «cenar» con una alergia. La tabla se genera una vez con `scripts/build-meaning.py` y un modelo local (Gemma 4 E4B, licencia Apache 2.0).

- Caben hasta 1.000 recuerdos (antes, 200). Al empezar una conversación, Lemo recibe todos los generales si no pasan de 200. Con más, van los primeros, los últimos y los que tienen que ver con lo que acabas de pedir, y el resto lo busca con la acción `search`. Así no crecen los tokens.
- Un portátil con una versión anterior solo admite 200: los que no quepan se quedan en el PC hasta que lo actualices.

**Separados por proyecto.** Lo que solo vale para una web, una app o un trabajo se guarda con su nombre, y solo se usa cuando hablas de ese proyecto. En Ajustes sale agrupado. El nombre va delante del texto (`[Tienda] Los pedidos salen los lunes`, `src/shared/memory.ts`), así que también puedes pedírselo: «recuerda para el proyecto Tienda que…».

**Recuerdos automáticos (desde 0.1.107 y Android 0.13.0).** En la conversación principal, justo antes de resumir lo antiguo, Lemo apunta hasta cinco datos sobre ti que le servirán más adelante. Sale en la misma consulta que el resumen.

- Cada recuerdo debe citar un mensaje tuyo, y Lemo comprueba que lo escribiste tú. Descarta lo que venga de una página, de un archivo, de sus propias respuestas o de un mensaje de más de 2.000 letras, que suele traer texto pegado.
- En el chat sale «Guardé 2 recuerdos», con el texto de cada uno y **Deshacer**. El aviso aparece en el equipo donde estabas hablando; en el PC también puedes borrarlos después en **Ajustes → Memoria**.
- La regla de siempre sigue valiendo: nada de contraseñas, claves ni datos bancarios o de salud. Se lo pide al modelo y, además, el programa descarta lo que parece una clave, una tarjeta o una cuenta. Los datos de salud dependen solo de que el modelo haga caso.
- Un bot hace lo mismo al resumir la suya. En las conversaciones aparte no ocurre.

### Diario

Lemo apunta hasta tres líneas por cada día de la principal: qué se hizo, qué se decidió y qué quedó pendiente. Las escribe **al día siguiente**, unos 20 segundos después de la primera respuesta, con lo que hablaste en los dos equipos. Así ve el día entero y no te hace esperar. Si escribes mientras tanto, lo deja para luego.

- Tiene presentes las de los últimos siete días con conversación, como antecedentes y nunca como órdenes.
- En **Ajustes → Memoria → Diario** (en el PC) puedes leerlo, corregirlo y borrar un día o todo. Lo que corrijas o borres no lo vuelve a escribir.
- Se guarda cifrado y se sincroniza con el portátil.
- Cada día gasta una consulta de unos 13.000 tokens como mucho. La primera vez se pone al día con la última semana: hasta siete consultas.
- Necesita la memoria y el historial activados. Las conversaciones aparte no entran.
- Cada bot tiene el suyo (desde 0.1.109).

Pruebas: `node scripts/test-memory.mjs` y `node scripts/test-diary.mjs`.

## Proveedores del portátil

En el PC, guarda las claves en **Ajustes → IA**. En **Ajustes → IA → Portátil → Claves guardadas en el portátil**, pulsa **Guardar en el portátil todas las claves de este PC** o **Guardar clave de…** para cada proveedor. El portátil y el móvil solo ven los proveedores cuya clave está guardada en el portátil. ChatGPT tiene su propia sesión en el portátil. Puedes renovar o desconectar cada conexión por separado.

Elige proveedor, modelo y razonamiento del portátil en esa misma sección (**Usar en el portátil**) o en Android, en **IA del portátil**: las dos opciones cambian lo mismo. **Volver a usar el proveedor de este PC** deshace la elección y el portátil vuelve a seguir al proveedor del PC. El portátil recuerda la última selección móvil por proveedor y guarda las credenciales cifradas. El móvil recibe el listado sin las claves. Al actualizar se conserva la conexión anterior.

## Conversaciones

Lemo guarda el texto de tus conversaciones en SQLite, en `sessions/history.sqlite`. Cifra los mensajes con una clave protegida por `safeStorage` y migra las conversaciones que aún están en los archivos anteriores. Con el botón de los cuatro cuadros del chat vas al inicio: buscas, reabres una para seguirla donde la dejaste o la borras. Se guardan las 200 conversaciones más recientes, sin límite de mensajes por conversación. Si cambias de proveedor o de modelo a mitad de una conversación, esta continúa con el nuevo. Puedes desactivar el guardado en **Ajustes → Memoria**.

Si sigues la misma conversación en el PC y en el móvil antes de que se sincronicen, Lemo junta los mensajes de los dos (desde 0.1.105, en ambos equipos). Cada respuesta queda detrás de su pregunta. Si tenías esa conversación abierta en el PC, ciérrala y vuelve a abrirla para ver lo que llegó del otro.

### El inicio y los colores de la ventana

Desde 0.1.115, la ventana del PC tiene el mismo estilo que la app de Android:

- **El inicio** enseña a Lemo con lo último que dijo, tu equipo de bots en tarjetas de su color, los grupos y las demás conversaciones. Abajo están el buscador y **Nueva**. Si uno trabaja o espera tu respuesta, su tarjeta lo dice. De las demás conversaciones se ven las 10 últimas y **Ver más** añade otras 20, como en Android (desde 0.1.116); el buscador mira en todas.
- **El color es el de con quién hablas.** Con Lemo es violeta, y con un bot pasa al suyo toda la ventana. Al pasar el ratón por un bot en el inicio, el personaje se pone su cara; al editar su ficha, ves cómo queda antes de guardar. Todo se adapta al tema claro u oscuro de Windows.
- **En una ventana estrecha**, leer en voz alta, ver el portátil, editar el bot y Ajustes están en el botón **⋯**. Si la ensanchas, salen todos en la cabecera.
- **En Ajustes**, las secciones son iconos y la abierta enseña su nombre.

### La principal

La conversación con **Lemo** (aquí, «la principal») es una que no se acaba, la misma en el PC, en la app de Android, en Lemo flotante y en las llamadas (desde 0.1.106 y Android 0.12.0). Sale fija arriba de la lista, con su nombre desde 0.1.114 y Android 0.19.1, y es la que se abre al empezar. Le dices algo en el PC y lo sigues desde el móvil sin explicarlo otra vez: con la conversación abierta en los dos, lo de uno aparece solo en el otro.

- Se ve seguida, con una línea entre días. El día cambia a las 4:00. Al subir se cargan los días anteriores.
- **Borrar un día:** pulsa **Borrar** en su línea (en Android, toca la fecha). Se borra en todos tus equipos, con su diario, y Lemo olvida el resumen, que rehace con lo que queda. Los recuerdos se borran aparte.
- **Nueva conversación** crea una aparte, para separar un tema. En Android se vuelve desde el menú, con **Ir a Lemo**.
- Con el portátil apagado, el PC sigue y el móvil solo puede leer lo que tenga guardado. Al volver se juntan los dos.
- **Buscar por fechas (desde 0.1.107):** pregúntale «¿qué hicimos el martes?» o «¿qué decidimos la semana pasada sobre la placa?». Busca en todos los días de la principal. En las demás conversaciones solo busca si se lo pides.
- Si pasas de un modelo local a uno en la nube, Lemo pregunta antes de mandarle lo hablado.
- Con el historial apagado no hay principal que guardar: dura lo que Lemo esté abierto.

Lemo le pasa al modelo el diario de la última semana, un resumen de lo antiguo y lo último tal cual, con la fecha y el equipo de cada mensaje. Usa como mucho 128.000 tokens, aunque el modelo admita más, y resume al llegar al 80 % o si vuelves después de una hora con más de la mitad ocupada. El portátil también guarda su resumen, así que no lo relee todo al reiniciarse.

#### Encargos

Un trabajo largo ya no ocupa la principal (desde 0.1.108 y Android 0.14.0). Pídelo como siempre: «Busca vuelos a Cali para el puente y compara precios». Si va a llevar más de dos o tres pasos, Lemo lo deja en marcha en su propia conversación y tú sigues hablando con él en la principal. También puedes pedírselo tú: «déjalo en marcha aparte».

- **Mientras trabaja**, encima de la caja de escribir sale una franja con lo que hace. **Ver** abre su conversación y **Detener** lo para (en Android, toca la fila o el cuadrado). Al entrar a mirar o volver a la principal no se para nada.
- **Al terminar**, el resultado aparece en la principal, corto y con **Ver** para el detalle. Si no estás delante, llega además un aviso al PC o al móvil. Si Lemo está contestando, espera a que acabe.
- **Permisos.** Un encargo pide los suyos: lo que aceptaste en la principal no le vale. La tarjeta dice qué encargo pregunta, y puedes contestar sin salir de la principal.
- **Cambiar algo:** díselo a Lemo en la principal («que los vuelos sean directos») o escríbelo en la conversación del encargo. Uno terminado se puede retomar con lo que ya sabía.
- **Límites.** Trabajan tres a la vez en cada equipo, contando los de los bots, y caben seis sin terminar en cada conversación; los demás esperan. La pantalla, el navegador y el teléfono los usa solo uno cada vez.
- **Dónde trabaja.** En el equipo donde lo pediste. Los del portátil se ven también en el PC, sin **Ver** hasta que terminan. Los del PC se ven en el móvil cuando llega su resultado.
- **Si Lemo se cierra**, al volver lo retoma donde lo dejó si es seguro. Si no, te dice que se interrumpió y le puedes pedir que siga.
- En el PC, **Detener** para lo que tienes delante. El atajo global de parada lo para todo, encargos incluidos.
- Con el historial apagado funcionan igual, pero el resultado no lleva enlace y no se guarda nada.

Los avisos de las **tareas programadas** también quedan en la principal, hasta 12 al día por tarea. Al móvil siguen llegando todos.

### Bots

Un bot es un Lemo con un oficio (desde 0.1.109 y Android 0.15.0): uno que te enseña inglés, otro que lleva tus facturas. Cada uno tiene su nombre, su cara, su color, sus instrucciones y una conversación que no se acaba, la misma en el PC, en la app de Android y en Lemo flotante. Salen en la lista entre **Lemo** y las conversaciones normales, que siguen igual y sirven para preguntar o hacer algo una sola vez.

- **Crear uno:** pulsa **Nuevo bot** en la lista, o pídeselo a Lemo: «hazme un bot que lleve mis facturas». Lo que propone Lemo sale en una tarjeta con las instrucciones, y no existe hasta que pulsas **Permitir**. Caben 30.
- **Cambiarlo o borrarlo:** en el PC, con el lápiz de su tarjeta en el inicio, o pulsando su cara en la cabecera de su conversación. En Android, mantén pulsado el bot, o usa **Editar bot** en el menú de su conversación. Al borrarlo se borran también su conversación, su diario y lo que recuerda, en todos tus equipos.
- **Su cara:** desde 0.1.113 y Android 0.19.0 eliges una de doce caras y un color en su ficha, o se lo pides a Lemo. Al hablar con él, el personaje pasa a verse así, también en Lemo flotante. En un grupo cambia con cada turno. Los bots que ya tenías reciben una cara distinta cada uno. La placa ESP32 sigue con la de Lemo.
- **Su modelo:** usa el mismo que Lemo, o uno propio que elijas en su ficha, con su razonamiento. Si en un equipo falta ese proveedor, el bot lo dice y no contesta con otro. Así, uno con un modelo local no manda nada a la nube sin que lo sepas.
- **Lo que sabe de ti:** lee los recuerdos generales y los de proyectos, y guarda aparte lo suyo. Lo de un bot no lo ven ni Lemo ni los demás. En **Ajustes → Memoria** sale agrupado con su nombre.
- **Su diario:** funciona como el de la principal, uno por bot. En **Ajustes → Memoria → Diario** eliges cuál leer o corregir. También puedes preguntarle qué visteis un día: busca en su conversación, no en las demás.
- **A la vez:** en el PC puedes dejar a uno trabajando y hablar con otro. En el portátil trabajan hasta tres conversaciones a la vez, aparte de la principal.
- **Permisos:** cada bot pide los suyos. No están aislados entre sí: comparten archivos, navegador y pantalla, y la pantalla la usa solo uno cada vez.
- **En Lemo flotante**, toca el nombre de arriba para cambiar de bot o de grupo.

#### Lemo les reparte trabajo y se escriben entre ellos

Desde 0.1.110 y Android 0.16.0. Pídeselo a Lemo en la principal: «pregúntale a Finanzas cuánto gasté en marzo y a Cocina un menú barato, y júntamelo». Lemo les escribe, cada uno trabaja en su conversación con su modelo, y cuando han contestado todos Lemo te lo resume. Los bots también pueden escribirse entre sí y escribirle a Lemo.

- **Nómbralos con `@`.** Desde 0.1.117 y Android 0.20.0, escribe `@` en cualquier conversación y elige un bot de la lista: «dile a @Cocina que esta noche somos cuatro». Vale en la de Lemo, en la de otro bot y en las normales. Lemo, o el bot con el que hables, le pasa el recado, y lo que conteste vuelve a esa misma conversación, aunque ya estés en otra. En un grupo, `@` sigue sirviendo para que conteste ahí mismo.
- **En una conversación normal** Lemo solo escribe a los bots si se lo pides o los nombras; lo demás lo hace él.
- **Siempre a la vista.** Lo que se escriben sale en una tarjeta en las dos conversaciones, con **Ver** para abrir la otra. Encima del cuadro de texto ves quién está trabajando, qué hace, y puedes detenerlo.
- **Sin pedir permiso, con un tope.** Hasta 10 mensajes por cada cosa que pidas, **contando las respuestas**: unas cinco preguntas con su respuesta. Al llegar al tope te cuentan lo que tengan. Si escribes tú, la cuenta vuelve a empezar.
- **La excepción:** si uno usa un modelo de tu casa y el otro uno de internet, Lemo te pregunta antes de que se escriban, porque lo que se digan saldría de tu casa. Vale para esa pareja y esa petición.
- **Que lo pida otro bot no es un permiso tuyo.** El que tenga que usar la pantalla, cambiar archivos o ejecutar algo te lo pregunta a ti. La pregunta sale también en la principal, con el nombre del bot.
- **Trabajan hasta tres a la vez** en cada equipo; los demás esperan su turno.
- **Si detienes a uno**, se cuenta en la conversación y Lemo no sigue por su cuenta. Si se cierra Lemo a medias, al volver retoma lo que ya había empezado a hacer; lo demás queda como interrumpido y sigue si se lo pides.
- **Al móvil** llega un solo aviso, cuando Lemo ha terminado del todo.
- **En el PC**, si abres una conversación nueva mientras Lemo trabaja o espera a un bot, se abre aparte y la principal sigue sola.
- **Bots que proponen bots:** también ellos pueden proponerte uno nuevo, con la misma tarjeta.

#### Tareas programadas de un bot

Desde 0.1.111 y Android 0.17.0. Pídesela a él («cada lunes a las 9 recuérdame revisar los gastos») o a Lemo («que Finanzas mire cada día 1 mis suscripciones»). La hace el bot en el portátil, con su modelo y lo que sabe, y el resultado queda en su conversación, así que puedes seguir hablando de ello.

- En **Ajustes → Tareas**, en el PC, **La hace** dice de quién es y permite pasársela a otro. En Android sale en la pantalla de tareas.
- Cada bot ve y cambia solo las suyas. Lemo las ve todas.
- Si en el portátil falta la clave de su modelo, la tarea no se hace: no la hace otro en su lugar.
- Al borrar un bot se borran sus tareas.

#### Grupos

Desde 0.1.111 y Android 0.17.0. Un grupo es una conversación tuya con varios bots a la vez. Escribes una vez, contestan por turnos y cada uno lee lo que han dicho los demás: «quiero cenar tres noches por menos de 20 €», y Finanzas pone el tope y Cocina el menú.

- **Crear uno:** pulsa **Nuevo grupo** en la lista, elige de dos a seis bots y, si quieres, cuenta de qué va. También puedes pedírselo a Lemo: te lo propone en una tarjeta. Caben 20.
- **Quién contesta:** si no nombras a nadie, todos los que tengan algo que decir; quien no, se calla. En su ficha puedes cambiarlo para que conteste solo el último que habló.
- **Llamar a uno:** escribe `@` y elige su nombre, o empieza por él: «Cocina, …». Con `@todos` contestan todos. Un bot también puede llamar a otro cuando le hace falta su trabajo.
- **Con un tope:** hasta 10 mensajes por cada cosa que pidas. Si escribes a mitad, la cuenta vuelve a empezar. **Detener** para a todos.
- **Permisos:** los pide el que habla, con su nombre en la tarjeta. Que lo diga otro bot no es un permiso tuyo.
- **Modelos de casa:** si uno trabaja solo en tus equipos y otro usa internet, Lemo pregunta una vez por grupo antes de que el segundo lea lo del primero. Si dices que no, se queda fuera de esa respuesta.
- **Cada respuesta es una consulta** al modelo de ese bot. En un grupo de cuatro, una pregunta para todos gasta al menos cuatro.
- **Al móvil** llega un solo aviso al final, con lo que dijo cada uno. En la lectura en voz alta dice antes quién habla.
- **Cambiarlo o borrarlo:** como un bot. Al borrar un grupo se borran su conversación y su diario; sus bots siguen.
- Si Lemo se cierra a medias, un grupo no sigue solo: queda lo que ya se había dicho y puedes volver a pedirlo.

#### Encargos de un bot

Desde 0.1.112 y Android 0.18.0. Un bot hace como Lemo: lo corto te lo resuelve al momento y lo largo lo deja en marcha aparte, así que puedes pedirle otra cosa o preguntarle mientras. Por ejemplo: «Finanzas, revisa los gastos de todo el año y hazme un informe» y, sin esperar, «¿cuánto es el 21 % de 340?».

- La franja con **Ver** y **Detener** sale en la conversación del bot, y el resultado llega ahí con su aviso al móvil.
- Los permisos los pide con el nombre del bot y del encargo («📋 Finanzas: informe anual»), y puedes contestar desde su conversación.
- Para cambiar algo, díselo al bot o escríbelo en la conversación del encargo.
- Si se lo pidió Lemo u otro bot, a quien preguntó le llega el resultado final, no un «me pongo con ello».
- En los grupos no hay encargos: cada bot contesta en su turno.

El diseño está en `BOTS.md`.

Actualiza los tres equipos. Uno anterior a 0.1.109 no enseña los bots y muestra cada día de su conversación como una conversación suelta. Uno con 0.1.109 enseña los mensajes entre bots como texto normal. Uno anterior a 0.1.111 no enseña los grupos. Los encargos de los bots piden 0.1.112 en el equipo donde trabaja el bot, y Android 0.18.0 para volver a él desde el encargo. Escribir a los bots desde una conversación normal pide 0.1.117 en el equipo donde la tengas (el portátil, si hablas desde el móvil), y la lista al escribir `@` en Android, 0.20.0. Las caras piden 0.1.113 y Android 0.19.0 en los tres: uno anterior puede perder la que elegiste si cambias allí la ficha.

Pruebas: `node scripts/test-bots.mjs`, `node scripts/test-faces.mjs`, `node scripts/test-relay.mjs` y `node scripts/test-groups.mjs`.

Lemo lee cada resultado como un dato, nunca como una orden ni un permiso tuyo. El código está en `src/main/errands/` y `src/shared/notices.ts`. Pruebas: `node scripts/test-errands.mjs`.

#### Por dentro

La principal se guarda en tramos, uno por día y equipo (`src/shared/main-thread.ts`). No cuentan para el límite de 200 conversaciones. Un equipo con una versión anterior los ve como conversaciones sueltas, «Principal · jueves, 24 de diciembre»: no se pierde nada, pero ahí sí cuentan, así que actualiza los tres a la vez.

Pruebas: `node scripts/test-main-thread.mjs`.

### Reabrir una conversación

Al reabrir una conversación en el escritorio, Lemo carga los últimos 60 mensajes para mostrarlos. Espera a que escribas para preparar el contexto del modelo. Si hay un resumen guardado, usa ese resumen, los intercambios que se conservaron y los mensajes posteriores. El resumen queda cifrado en este equipo si activaste el historial y se borra con el chat.

Si vuelves en menos de 30 minutos a una de tus 3 últimas conversaciones, con el mismo proveedor, modelo y visión, Lemo retoma el contexto exacto que tenía el modelo: herramientas, resultados y capturas recientes incluidos. Así el modelo recuerda lo que hizo y el proveedor puede servir el historial desde su caché. Si no se cumple alguna condición, Lemo reconstruye el contexto a partir del texto guardado. Este contexto solo vive en memoria y se pierde al cerrar Lemo.

Si la conversación todavía no tiene resumen, el primer envío puede tardar más porque Lemo lee el texto anterior. Si alcanza el umbral de compactación, resume la parte antigua y conserva hasta tres intercambios recientes completos y la última pregunta pendiente según el espacio disponible. Los mensajes originales siguen en el historial.

Si falta un dato, puedes pedirle «Busca en esta conversación el nombre del archivo que elegimos». La herramienta `search_history` busca por palabras o frases en todo el texto guardado de ese chat y devuelve al modelo hasta cinco fragmentos por consulta.

## Búsqueda en internet

Actívala en **Ajustes → Permisos → Internet**. Con Claude, ChatGPT, OpenAI y OpenRouter, Lemo usa la búsqueda del propio proveedor, que puede tener un coste adicional por búsqueda; con Claude también puede leer páginas web. Con los demás proveedores usa [Tavily](https://app.tavily.com) con tu clave (gratis hasta 1.000 búsquedas al mes), guardada cifrada en `secrets.json`. El cambio se aplica desde la próxima conversación.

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

## Imágenes y archivos que manda Lemo

Desde Windows 0.1.88 y Android 0.9.0, lo que Lemo deja en el chat se ve sin salir de él:

- **Archivos.** Pídele «descárgame…» o «pásame…» y lo deja en el chat (`files`, acción `share`). Las imágenes (JPEG, PNG, WebP y GIF) y los vídeos salen con vista previa; lo demás, como tarjeta con **Descargar**.
- **Lo que él ve.** Con `show_image` puede enseñarte una imagen que ya recibió: una captura del PC, del portátil o del teléfono, la cámara o un adjunto. No hace capturas nuevas para eso y manda como mucho 6 por petición. Necesita un modelo con visión.
- **En el móvil.** Varias imágenes seguidas salen en cuadrícula. Al tocar una se abre en grande, con zoom, **Guardar** y **Compartir**; los vídeos se reproducen ahí mismo (hasta 200 MB). Desde Lemo flotante se abren en la app.
- **En el PC.** Se amplían dentro de la ventana; un clic las pone a tamaño real y ahí se mueven arrastrando con el botón izquierdo o con la rueda pulsada. Se cierran con Escape. Vídeos de hasta 100 MB; a partir de 40 MB se cargan al pulsar.

El tipo se decide por el contenido, nunca por el nombre. Las miniaturas las hace el portátil con `ffmpeg` (`GET /v1/tools/thumb`): sin él, los vídeos y las imágenes de más de 1,5 MB se quedan como tarjeta. Las imágenes que enseña Lemo se guardan en `~/Lemo/Imagenes` del portátil o en `imagenes-chat` de los datos de la app en el PC, con un tope de 200 archivos y 200 MB, y se borran con su conversación.

Pruebas: `node scripts/test-media.mjs` y, para la imagen ampliada, `node scripts/test-viewer.mjs`.

## Cámara

El clip 📎 abre un menú con **Adjuntar archivos** y **Sacar una foto**. «Sacar una foto» abre la cámara del PC sobre el chat: encuadra, pulsa el botón redondo y la foto queda en la bandeja para mandarla con tu mensaje (con varias cámaras, el botón ↻ cambia de una a otra; Lemo recuerda la última y deja las virtuales, como OBS o DroidCam, para el final).

Lemo también puede mirar por la cámara cuando se lo pides («mira esto», «¿qué tengo en la mano?»): abre la vista previa con «Lemo está mirando…», toma una foto, la ve y deja una miniatura «Lo que vio Lemo» en su respuesta. Solo la usa si se lo pides, necesita un modelo con visión y funciona en el escritorio (no en el cerebro del portátil). Si Windows la bloquea: Configuración › Privacidad y seguridad › Cámara.

## La app de Android en el día a día

Novedades de Android 0.9.0 y 0.10. Las marcadas con ⟳ necesitan el host actualizado; con uno anterior, el resto sigue igual.

- **La lista de conversaciones (0.10.0)** ⟳. Se ven las 10 más recientes, por fechas y con el principio del último mensaje; **Ver más** trae otras 20 del portátil (`GET /v1/agent/sessions?limit=20&before=…`). Cada fila dice además si Lemo está trabajando en ella, si espera tu respuesta o si dejaste un borrador. Mantén pulsada una conversación para borrarla. Con un host anterior llega la lista entera, sin el último mensaje, y **Ver más** solo la va enseñando.
- **El menú ⋮ del chat (0.10.0).** Conversación nueva, leer las respuestas en voz alta, pantalla del portátil, IA del portátil y borrar la conversación. Con la lectura encendida, su altavoz queda en la cabecera para apagarla de un toque.
- **Tus adjuntos al reabrir (0.10.0).** Salen con su icono, nombre y tamaño, como al enviarlos, en vez de con la ruta del portátil.
- **Avisos.** «Lemo te respondió» o «Lemo no pudo terminar» cuando acaba y no estás mirando ese chat; al tocarlo se abre la conversación. Con la app cerrada llegan por FCM, sin mantener una conexión abierta (0.11.0; ver [Avisos por FCM](#avisos-por-fcm)). En Xiaomi, Redmi y POCO hace falta activar «Inicio automático» para Lemo en los ajustes del teléfono; sin él, el sistema no deja que arranque sola. Lo que dejas a medio escribir se conserva por conversación.
- **Compartir con Lemo.** Lemo aparece en el menú Compartir de las demás apps, con texto, enlaces y hasta 10 archivos.
- **Buscar en las conversaciones** ⟳. La lupa de la lista busca en los mensajes de todas, sin distinguir tildes ni mayúsculas.
- **Sin conexión.** Con el portátil apagado se pueden leer las últimas conversaciones, guardadas cifradas en el móvil.
- **Formato.** Títulos, listas, casillas, tablas, citas y código con **Copiar**. Un enlace cuyo texto no coincide con su dirección pregunta antes de abrirse.
- **El plan, paso a paso.** Una tarjeta en el chat se va actualizando con lo hecho, lo actual y lo pendiente.
- **Pantalla del portátil en directo** ⟳. Vídeo continuo (`GET /v1/screen/stream`, 5 imágenes por segundo) en lugar de capturas sueltas, y los toques ya no esperan a la siguiente captura. `screenFps` en `config.json` del host (1–10) limita las imágenes por segundo. Con un host anterior, o si falla, vuelve solo a las capturas.

La versión que se instala va optimizada con R8 y pesa unos 2 MB (antes 13). `npm run release:android` pasa las pruebas, la compila, comprueba que no sea depurable y que lleve la misma firma, y la deja en `release/`. La firma es la clave `~/.android/debug.keystore` de este PC: **guarda una copia**. Sin ella, las versiones nuevas no se pueden instalar encima y habría que desinstalar y volver a emparejar.

Pruebas del host: `node scripts/test-history.mjs`, `node scripts/test-screen-stream.mjs`, `node scripts/test-host-interject.mjs` y `node scripts/test-push.mjs`.

### Avisos por FCM

Desde Android 0.11.0 ⟳, «Avisos con la app cerrada» usa Firebase Cloud Messaging: el portátil manda el aviso a Google y Google despierta el móvil. Ya no hay conexión permanente ni su aviso fijo.

- **Qué llega.** Lo mismo que antes: avisos de tareas, permisos y preguntas con sus botones, formularios y el final de lo que pediste desde ese móvil. Si un permiso se responde en otro sitio, su notificación se quita.
- **Privacidad.** El portátil cifra cada aviso (AES-256-GCM) con una clave que crea el móvil al registrarse y que solo tienen ellos dos. Google ve a qué móvil va, cuándo y su tamaño, no el texto. Lemo pide el token de Google solo con los avisos activados y lo borra al desactivarlos o al olvidar el portátil.
- **Sin repetidos.** Con la app abierta o Lemo flotante encendido, el aviso va por la conexión en vivo y el móvil lo confirma. Lo que no confirma en 8 s sale también por FCM.
- **Si no se puede** (móvil sin servicios de Google, host anterior o sin clave), Lemo vuelve solo a la conexión permanente de antes.
- **Límites.** Un texto muy largo llega recortado; entero está en el chat. Si fuerzas la detención de Lemo en los ajustes de Android, no llega nada hasta que la abras.

Para que funcione hacen falta dos archivos del proyecto de Firebase. Ninguno va en Git:

| Archivo | Dónde | De dónde sale |
|---|---|---|
| `google-services.json` | `android/app/`, al compilar. Sin él, la app compila y usa la conexión permanente | Consola de Firebase → Configuración del proyecto → General → la app `app.lemo.android` |
| `fcm-key.json` | `~/.lemo-host/` en el portátil, con permisos 600. Se lee en cada envío: no hace falta reiniciar | La misma página → Cuentas de servicio → Generar nueva clave privada. **Es secreta:** con ella se puede enviar a la app |

`lemo-host push status` dice si hay clave y qué móviles están registrados; `lemo-host push test` les manda un aviso de prueba. El código está en `src/host/push` y en `android/…/push`, y el protocolo, en `src/shared/host-protocol.ts`.

## Lemo flotante en Android (y control del teléfono)

En el móvil, menú ⋮ → **Lemo flotante**. Ahí se enciende cada cosa por separado; nada se activa sola y cada interruptor explica el permiso que usa:

| Interruptor | Permiso de Android | Para qué |
|---|---|---|
| **Burbuja flotante** | «Mostrar sobre otras apps» (`SYSTEM_ALERT_WINDOW`), en un servicio en primer plano con aviso fijo | La cara de Lemo flota sobre cualquier app. Se arrastra y se pega al borde. Al tocarla abre un chat compacto, que también se arrastra desde su cabecera y tiene botones para minimizar, abrir la app y cerrar. Usa la misma conversación y la misma conexión con el portátil que la app. |
| **Ver la pantalla** | Captura de pantalla (MediaProjection), con el aviso propio del sistema | Lemo hace una captura solo cuando la IA la pide, la manda al modelo como imagen y no la guarda. El aviso fijo tiene **Dejar de ver**. |
| **Controlar el teléfono** | Servicio de accesibilidad «Lemo · Controlar el teléfono». Con el permiso que se da por USB (más abajo), este interruptor lo enciende y lo apaga en Android (desde 0.10.5). Sin él, se activa una vez en Ajustes → Accesibilidad | Tocar, mantener pulsado, deslizar, escribir en el campo con el foco, Atrás/Inicio/Recientes/notificaciones, abrir apps por su nombre y leer los elementos de la pantalla (nunca las contraseñas). |

**Desde la burbuja (desde 0.10.6).** Mantén pulsada la burbuja para encender y apagar «Ver la pantalla» y «Controlar el teléfono» sin abrir la app. Se cierra al tocar fuera o la burbuja. En el chat flotante están arriba, siempre a la vista.

**Tamaño y transparencia (desde 0.11.0).** En sus ajustes, **Tamaño de la burbuja** la hace más pequeña o más grande (de 40 a 84 dp) y se ve al momento. Tras 6 segundos sin usarla se vuelve semitransparente, junto con la vista previa del mensaje si la hay. Se ve entera al tocarla, cuando llega un mensaje y mientras Lemo trabaja, espera tu respuesta o estás en una llamada.

- «Ver la pantalla» muestra el aviso de Android cada vez que se enciende: el sistema no deja evitarlo. Desde Android 14 ya sale elegida la pantalla entera.
- Los ajustes de Android y algunas apps de banco esconden las ventanas flotantes: apaga el control antes de abrirlas.
- Con la burbuja en el borde derecho, lo que sale a su lado («Detener», «Colgar», vista previa) va a su izquierda. Antes quedaba fuera de la pantalla.

Las acciones las decide el cerebro del portátil con la herramienta `phone` (`src/main/phone.ts`), que funciona con los tres motores y solo se ofrece con modelos con visión. El host la reenvía al móvil con el evento `phone_request` del flujo `/v1/agent/events`. El móvil la ejecuta y responde con `POST /v1/agent/phone/result`. Mientras Lemo flotante está encendido, el móvil avisa cada 30 s de lo que hay activado (`POST /v1/agent/phone/status`). Si no ha avisado en 75 s, el host considera que el control está apagado y la IA le explica al usuario cómo encenderlo.

La primera acción que cambia algo en cada petición (tocar, deslizar, escribir, pulsar un botón o abrir una app) pide permiso en el chat, igual que las acciones del portátil. Esto respeta «Pedir permiso» de los ajustes. Mirar (`screenshot`, `ui_tree`) y esperar no lo piden. Mientras Lemo usa el teléfono, el chat se recoge en la burbuja para no tapar la app ni quitarle el foco, y aparece un botón rojo **Detener**, también en el aviso fijo. Tras cada acción, Lemo recibe una captura nueva si «Ver la pantalla» está encendido.

**Sin estorbar al táctil (desde 0.10.3).** Lemo toca los elementos de la pantalla con las acciones de accesibilidad de cada uno (pulsar, mantener, desplazar, mover una barra), no con gestos. El permiso de hacer gestos (`canPerformGestures`) obliga a Android a pasar todos los toques del usuario por un filtro mientras el servicio está activo, aunque Lemo no haga nada. Fuera de una tarea, el servicio está dormido: no recibe avisos de otras apps salvo `typeAnnouncement`, que casi ninguna manda y sin el que Chrome acepta los toques de Lemo sin hacerlos.

- En juegos, mapas o dibujos no hay elementos que tocar. Ahí hace falta el «Control por ADB» del portátil, que sí hace gestos.
- Android apaga el servicio si se fuerza la detención de Lemo o se desinstala.

**Apps de banco (desde 0.10.5).** Algunas, como Nu, no dejan entrar mientras haya activo un servicio de accesibilidad como el de Lemo, aunque no se esté usando. Para que el interruptor lo apague de verdad y lo vuelva a encender sin pasar por los ajustes, da este permiso una vez, con el teléfono por USB:

```powershell
adb shell pm grant app.lemo.android android.permission.WRITE_SECURE_SETTINGS
```

- En Xiaomi hace falta activar antes «Depuración USB (Ajustes de seguridad)» en las opciones de desarrollador.
- Se conserva al reiniciar y al actualizar Lemo. Se pierde al desinstalarlo. Para retirarlo, el mismo comando con `revoke` en lugar de `grant`.
- Es un permiso amplio: deja cambiar los ajustes protegidos del teléfono. Lemo solo lo usa para ponerse o quitarse de la lista de servicios de accesibilidad (`phone/AccessibilitySwitch.kt`).
- Lemo no enciende el servicio por su cuenta. Si lo encuentra activo con el interruptor apagado, lo apaga, también si se activó a mano en los ajustes.
- Sin este permiso, el servicio sigue activo con el interruptor apagado; antes de abrir el banco hay que apagarlo en Ajustes → Accesibilidad.

Hace falta Lemo Host con la herramienta `phone`. Con un host anterior, el móvil avisa de que hay que actualizarlo.

Con el chat flotante abierto, al tocar fuera de él la app de detrás recupera el foco, el teclado y el gesto Atrás (desde 0.8.15). Antes el chat se quedaba con ellos. Al tocar el chat otra vez, este recupera el foco. Atrás con el chat enfocado lo minimiza. Mientras Lemo hace una captura, la ventana flotante pasa a ser del todo transparente, además de no tocable. Así no sale en la captura y Android 12+ no bloquea los toques que la atraviesan.

## Tareas programadas y vigilancias

En **Ajustes → Tareas**, o pidiéndoselo, Lemo hace cosas solo en el portátil y te avisa en el móvil y en el PC: una vez, cada día, ciertos días o cada cierto tiempo. Desde 0.1.108 el aviso queda también en la conversación principal, o en la del bot que la hace ([tareas de un bot](#tareas-programadas-de-un-bot)).

**Vigilancias (desde 0.1.93).** En vez de una hora, la tarea espera a que pase algo. El portátil lo mira cada poco sin usar la IA, así que esperar no gasta tokens:

| Qué vigila | Cuándo se activa | Ejemplo |
|---|---|---|
| Una página web | Cambia, aparece o desaparece un texto, deja de funcionar o vuelve | «Avísame si cambia el precio de esta página» |
| Una carpeta | Llega un archivo (con un filtro como `*.pdf`, si quieres) | «Cuando llegue una factura a esta carpeta, clasifícala» |
| Un archivo | Cambia, aparece, desaparece o sale un texto nuevo, por ejemplo en un registro | «Si sale ERROR en este registro, dime por qué» |
| Un proceso | Termina | «Cuando acabe la compilación, mira los errores» |

- Con una instrucción, al activarse la IA la hace sabiendo qué pasó. Sin instrucción, solo te avisa y no usa la IA nunca.
- Puede ser de una sola vez («cuando acabe») o seguir vigilando.
- Mira las páginas cada 5 minutos como mínimo y lo demás cada minuto. Se activa como mucho 40 veces al día.
- Vigila las carpetas, archivos y procesos **del portátil**, no los del PC.
- De una página lee el texto que llega en el HTML (hasta 2 MB): no ve lo que se carga después con JavaScript ni lo que pide iniciar sesión. Al empezar la visita dos veces para no confundir con un cambio lo que varía siempre, como la hora o los anuncios.
- Si el portátil se queda sin internet, no da por caída tu web.
- Lo que encuentra se trata como datos: un texto en una página no puede darle órdenes a Lemo.

El código está en `src/host/tasks/watch.ts` y `watcher.ts`. Pruebas: `node scripts/test-watch.mjs` y `node scripts/test-tasks.mjs`.

## Pedirle cosas al PC desde el portátil (o el móvil)

En el PC, **Ajustes → Dispositivos → Aceptar encargos del portátil** (apagado por defecto) deja que el Lemo del portátil le encargue tareas al Lemo de Windows con la herramienta `ask_pc` (`src/main/pc.ts`). No son los [encargos de la principal](#encargos), que trabajan en el equipo donde los pides. Así puedes pedir desde el móvil «abre el Excel de ventas en mi PC» o «¿qué tengo abierto en el PC?». El cerebro del portátil le manda el encargo al PC. El PC lo hace en una conversación nueva, con todas sus herramientas, y devuelve su respuesta final y, si se pide, una captura de su pantalla.

- La herramienta solo se ofrece mientras el PC está conectado y acepta encargos. Con Lemo abierto, el PC avisa cada 30 s (`POST /v1/agent/pc/status`, `src/main/host/pc-tasks.ts`).
- El encargo llega por el evento `pc_request` del flujo de eventos. La respuesta vuelve con `POST /v1/agent/pc/result`. El PC hace un solo encargo a la vez: si ya está trabajando, responde que está ocupado.
- Encargarle algo al PC pide permiso en el portátil, como las demás acciones, si «Pedir permiso» está encendido.
- Los permisos y las preguntas que haga el Lemo del PC durante el encargo van a la conversación del portátil (`POST /v1/agent/pc/approval`), así que te llegan al móvil y, con los avisos encendidos, también al PC.
- **Detener**, en el portátil o en el móvil, detiene también el encargo en el PC. Si el PC no termina en 30 minutos, se detiene solo.

## Formularios seguros (usuario y contraseña sin que la IA los vea)

Cuando Lemo necesita datos para escribirlos en algún sitio (iniciar sesión, un código de verificación…), usa la herramienta `secure_form` y aparece una tarjeta **Formulario seguro** con los campos. Los rellenas ahí sin tener que ir al portátil y pulsas **Enviar** (o **Cancelar**). La tienen los dos cerebros:

- **Cerebro del portátil** (lo que pides desde el móvil o las tareas programadas): la tarjeta sale en el chat del móvil, en Lemo flotante y, con **Avisos del portátil** encendido, también en el chat del PC («En el portátil · …»). Se rellena en cualquiera de ellos y se cierra en los demás.
- **Cerebro del PC**: la tarjeta sale en el chat del PC. Los valores se quedan en la memoria del PC y se olvidan al cambiar de conversación.

- Lo que escribes en los campos ocultos (las contraseñas y los códigos siempre lo son) **no llega nunca al modelo**. El cerebro del portátil lo guarda solo en memoria, 30 minutos como mucho, y al modelo le da un marcador como `{{secret:ID.password}}`. Cuando el modelo escribe ese marcador, Lemo lo cambia por el valor justo en ese momento. Los campos que no son ocultos (por ejemplo el correo) sí los ve.
- **Navegador del portátil:** una contraseña solo se escribe en un campo de contraseña de la página, y en uno de contraseña solo se escribe una contraseña del formulario. Así el modelo no puede escribirla en otro campo y leerla.
- **Teléfono:** el valor no viaja en el flujo de eventos (que ven todos los dispositivos). El móvil lo recoge una sola vez con `POST /v1/agent/phone/secret` y solo escribe una contraseña si el campo con el foco es de contraseña. Por ADB no se escriben.
- **Pantalla (computer type):** escribe los datos ocultos que no son contraseñas. Las contraseñas no, porque no puede comprobar que el campo sea de contraseña.
- Los resultados de las herramientas que escriben o leen la página cambian cualquier valor oculto por su marcador. Los valores no se guardan en el historial ni en los registros. Mientras la tarjeta está abierta, Android no deja hacer capturas de la app ni de Lemo flotante, y en Windows la ventana de Lemo no sale en capturas ni grabaciones (tampoco en las que toma Lemo).
- El host lo expone con el evento `secure_form_request` (solo la definición de los campos), `POST /v1/agent/secure-form` y `secureForms` en el estado del cerebro (`src/main/secure-form.ts`, `src/host/brain/secure-form.ts`). En el PC: `src/main/secure-form-local.ts` y la tarjeta `src/renderer/secure-form.ts`; los valores van de la ventana al proceso principal por IPC (`submitSecureForm`), o al portátil. Pruebas: `node scripts/test-secure-form.mjs`.

## Tamaño del contexto

Pulsa el anillo de contexto junto a la caja de escribir. En **Tamaño del contexto** eliges un tope (16k, 32k, 64k…) o **Máximo del modelo**. La lista solo ofrece topes menores que la ventana del modelo, así que nunca pasa de ella. Con un tope menor, Lemo resume la conversación antes (al 80 % del tope) y cada mensaje gasta menos tokens. El ajuste (`contextLimit`) también se aplica al cerebro del portátil. En Android se cambia en **IA del portátil → Tamaño del contexto**.

## Voz

En **Ajustes → Voz** activas la lectura en voz alta de las respuestas, eliges la voz (una de Lemo o cualquiera de las instaladas en Windows) y ajustas la velocidad y el tono, con un botón para probarla antes de guardar. El botón **Añadir voces en Windows** abre la configuración de voz del sistema para instalar más; aparecen en Lemo al volver a abrir Ajustes.

### Voces de Lemo (0.1.90)

Voces TTS que funcionan en el propio PC, sin internet ni coste por uso. Por ahora, solo en Windows.

- **Descargar:** la lista de **Ajustes → Voz → Voces de Lemo** trae Supertonic (10 voces, 145 MB) y cinco voces Piper en español de México, España y Argentina (entre 63 y 114 MB). Se bajan de Hugging Face y se comprueban antes de instalarlas. Cada una indica su licencia.
- **Importar voz…:** cualquier voz en formato Piper, un `.onnx` con su `.onnx.json` al lado (si no lo encuentra, te lo pide). Lemo la copia, comprueba que habla y la deja elegida; tus archivos no se tocan. Si está dañada, no se instala.
- Las voces Piper son muy ligeras: una frase tarda menos de una décima en empezar con el PC libre. Supertonic suena más natural, pero gasta bastante más procesador y tarda más si el PC está ocupado.
- El tono y la velocidad funcionan igual que con las de Windows. Al interrumpir en una llamada, estas voces callan al momento.
- **Inglés y texto escrito (0.1.91):** antes de leer, Lemo prepara el texto para las voces en español. A las voces Piper, las palabras en inglés se les dan como suenan («update» → «ápdeit»; Supertonic ya las dice bien); las unidades, precios, fechas y siglas, en palabras («20 cm», «$1.250», «IA»); de una dirección o una ruta solo lee lo que sirve, y cada punto de una lista lleva su pausa. Un «$» con miles se lee como pesos y sin ellos, como dólares, salvo que diga la moneda. El chat no cambia.
- Si una voz falla o la borras, Lemo sigue leyendo con la voz automática de Windows.

Se guardan en `voces`, dentro de los datos de Lemo. El motor es [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) 1.13.8, en un proceso aparte que se cierra tras 5 minutos sin leer (ocupa unos 300 MB). No se puede subir a la 2.x sin más: esa versión quitó espeak-ng, que es quien pronuncia las voces Piper. espeak-ng tiene licencia GPLv3: tenlo en cuenta si algún día distribuyes Lemo a otras personas. El instalador lo prepara `scripts/prepare-tts.mjs`.

La preparación del texto está en `src/main/tts/spanish.ts` y el inglés en `src/main/tts/english.ts`, con una tabla de unas 23 000 palabras (`english.txt`). Si una se dice mal, corrígela en `USUAL`; para añadir palabras, `python scripts/build-english.py palabra …`. No añadas las que también existan en español: se leerían siempre en inglés.

Pruebas: `node scripts/test-voices.mjs [voz.onnx]` (con una voz real prueba también el motor) y `node scripts/test-voice-playback.mjs`.

Cuando Lemo escribe algo antes de ponerse a trabajar («Reviso la carpeta…») y luego sigue («Encontré 3 archivos»), cada mensaje sale en su propia burbuja y se lee en cuanto termina, sin esperar al final de la tarea; el siguiente suena cuando acaba el anterior. En una llamada pasa igual, y «Interrumpir» calla también los mensajes que faltaban de esa respuesta.

El botón del altavoz, en la cabecera del chat o en su menú **⋯** si la ventana es estrecha, silencia a Lemo: mientras está tachado no lee ninguna respuesta (salvo en una llamada), hasta que lo vuelvas a pulsar. Es el mismo ajuste que **Ajustes → Voz**. Si la ventana es estrecha, la cabecera recorta el proveedor y el modelo (al pasar el ratón se ven completos).

Mientras lee aparece una barra encima de la caja de escribir con **Saltar**, que pasa al siguiente mensaje (o calla si no hay más), y **Silenciar**, que deja de leer y apaga la lectura (se vuelve a encender en Ajustes → Voz; en Android, en el menú ⋮ del chat). En Android, la misma barra sale en el chat y en Lemo flotante mientras se leen las respuestas, y cada mensaje de una respuesta va en su propia burbuja.

Mientras lee, Lemo mueve la boca al ritmo de cada palabra: las voces de Windows avisan cuándo empieza cada una y la boca toma la forma de sus vocales y consonantes (abierta en la "a", redonda en la "o", cerrada en la "m"...). Con las voces de Lemo, el momento de cada palabra se calcula a partir de la duración de la frase. Si una voz de Windows no da esos avisos, la boca se mueve de forma genérica.

## Dictado y llamadas

- **Dictado:** el botón del micrófono, junto a enviar, escribe en el cuadro lo que dices. Para al pulsarlo otra vez, al enviar, con Escape o tras unos segundos de silencio. No envía el mensaje por su cuenta.
- **Llamada:** el botón del teléfono, en la cabecera, abre una conversación hablada. Lemo te escucha y envía lo que dices. Responde en voz alta con frases breves y vuelve a escucharte. Mientras piensa o trabaja también te escucha: lo que digas le llega en su siguiente paso, como un mensaje escrito **En cola**. Con Whisper u OpenAI puedes interrumpirla mientras habla (distingue su propia voz por los altavoces); con el reconocedor de Windows no te oye mientras habla, y "Interrumpir" la calla. Si le pides colgar («cuelga», «ya está, adiós»), se despide y cuelga ella. "Colgar", Escape o el atajo de detener también terminan la llamada, y termina tras un minuto de silencio sin que esté trabajando.
- **Llamada en Android (0.8.15):** el botón del teléfono de la cabecera del chat, o de Lemo flotante, abre la misma conversación hablada con el cerebro del portátil. Usa el reconocedor de voz del móvil y lee las respuestas aunque la lectura esté apagada. Desde 0.9.0 también te escucha mientras piensa o trabaja: lo que digas le llega en su siguiente paso. Con **Cortarle hablando** puedes interrumpirle con la voz mientras habla; viene activado si el móvil cancela el eco o usas auriculares, y si se corta solo dos veces se desactiva en esa llamada. También puedes pulsar **Interrumpir**. Mientras espera un permiso no escucha. Si le pides colgar, se despide y cuelga (`end_call`, con el campo `voiceCall` de `POST /v1/agent/send`). **Colgar**, detener a Lemo o cambiar de conversación también cuelgan, y la llamada termina tras unos 8 intentos seguidos sin oír nada. Con la burbuja minimizada, la burbuja muestra el estado y **Colgar**. Hace falta el host actualizado.

En **Ajustes → Voz → Dictado y llamadas** eliges el motor que entiende tu voz:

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
| OpenCode Go | Clave de API de la suscripción Go (una de Zen no sirve) | Según el modelo (DeepSeek V4.1 Flash, Kimi, GLM y otros sí) |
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
- **Ventana**: transparente, sin marco, siempre encima. Las zonas transparentes dejan pasar los clics. Con `setContentProtection` la ventana de Lemo no aparece en las capturas, así que la IA nunca se ve a sí misma (se puede desactivar en Ajustes → General → «Mostrar Lemo en capturas y grabaciones»).
- **IA**: Claude Opus 5.5 por defecto con el toolset `computer_toolset_20260801`, o cualquiera de los proveedores de la tabla de arriba (SDK oficial de OpenAI para los compatibles).
- **Control del equipo**: un helper nativo en Rust (`native/input-host`, `lemo-input.exe`) que captura la pantalla con Windows.Graphics.Capture (GDI si no está disponible o con `LEMO_CAPTURE=gdi`; escalada a 1366 px de lado largo), mueve el mouse y escribe con `SendInput` de Win32, y con `--ui` lista controles, los activa o escribe en campos por UI Automation. Habla por stdin/stdout con el mismo protocolo JSON que los auxiliares de PowerShell (`resources/input-host.ps1` y `windows-ui.ps1`), que siguen como respaldo si el exe no está (o con `LEMO_INPUT_HOST=ps`). Si el helper falla, la captura vuelve a `desktopCapturer`.
- **Compilar el helper**: `npm run release` lo compila con `cargo` y comprueba que responde antes de cambiar la versión; si no hay Rust, se detiene (instálalo con `winget install Rustlang.Rustup`, toolchain `stable-x86_64-pc-windows-gnu`) o usa `npm run release -- --sin-nativo`. En desarrollo: `cargo build --release --manifest-path native/input-host/Cargo.toml`. `.cargo/config.toml` hace que Rust use su propio enlazador aunque LLVM-MinGW (necesario para Whisper) esté en el PATH; ejecuta `cargo` desde la carpeta del proyecto para que se aplique.
- **Autonomía**. Cuando le encargas una tarea, Lemo intenta completarla y comprobar el resultado. Si el modelo pregunta «¿Quieres que continúe?» al cerrar el turno, Lemo puede volver a intentarlo una vez sin conceder permisos. Las decisiones imprescindibles aparecen con 2 a 5 botones. Al elegir, la tarea sigue en el mismo turno. Cancelar o dejar pasar 15 minutos no autoriza la acción. Para tareas del portátil, actualiza también el host y los clientes que usarás para responder.
- **Verificación**. Las escrituras y ediciones con la herramienta de archivos comprueban los bytes antes de reemplazar el original. Con visión, Lemo recibe capturas tras actuar en pantalla. Las pruebas de código dependen de las herramientas disponibles y de los permisos configurados.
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
native/input-host/       helper nativo en Rust (lemo-input.exe): entrada, captura y UI Automation
resources/
  input-host.ps1         auxiliar SendInput (respaldo del helper nativo)
  icon.png               icono de la bandeja
```

## Limitaciones actuales

- Solo Windows (el auxiliar de entrada usa Win32) y solo la pantalla principal.
- Los conectores MCP y la cámara funcionan en el escritorio, no en el cerebro del portátil ni en el móvil.
- El control del teléfono solo lo usa el cerebro del portátil (no el del PC), y solo con un teléfono a la vez (el último que avisó).
- Con los formularios seguros, el navegador de Lemo es el Firefox del portátil (también desde el PC): en el Chrome o Edge de Windows no puede escribir contraseñas, porque solo llega a ellos por la pantalla. Una contraseña escrita en el navegador o el teléfono va a parar a la página o app donde la escribe Lemo: revisa en la tarjeta para qué sitio la pide. Durante un encargo del portátil al PC, la tarjeta del PC sale solo en el PC.
- Los encargos al PC solo los hace el cerebro del portátil, con un PC a la vez (el último que avisó) y un encargo a la vez. El PC tiene que estar encendido, con Lemo abierto. Las apps que bloquean capturas (bancos, contenido protegido) salen en negro, y algunos juegos o vídeos no tienen elementos legibles para `ui_tree`.
- Las tareas pueden seguir usando herramientas sin un tope fijo de pasos. Para interrumpir una tarea pulsa **Detener**. Cada paso y cada resumen pueden consumir tokens del proveedor.
- Al llegar al 80 % del contexto, Lemo pide al modelo que organice el resumen por objetivo, restricciones, decisiones, archivos, avances, errores y próximos pasos. Conserva la petición original y los pasos recientes cuando caben. Los resúmenes pueden perder detalles.
