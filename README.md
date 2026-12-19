# Lemo 🤖

Asistente de IA que vive como un personaje flotante en tu escritorio de Windows: un robotito dentro de un pequeño monitor, con la cara azul en la pantalla. Le hablas, le pides ayuda con lo que sea, y puede **ver tu pantalla y usar el mouse y el teclado** (computer use de Claude) para hacer cosas por ti.

A diferencia de los asistentes de escritorio clásicos, aquí no hay una ventana principal: lo principal es el personaje. Cuando no lo usas durante 5 minutos se esconde con una animación, y vuelve a aparecer con un atajo.

Consulta la [hoja de ruta y sus comprobaciones](HOJA-DE-RUTA.md) para seguir el avance por versión.

## Selección automática de modelos

Desde 0.1.57 está activada por defecto. En **Ajustes → IA** puedes desactivarla para el PC. En **Ajustes → IA → Cerebro en el portátil** puedes cambiarla para el portátil emparejado. Guarda los cambios con el portátil conectado para sincronizarlos. La elección desde Android define el modelo principal del portátil.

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

En **Ajustes → IA** para el PC y **Ajustes → IA → Cerebro en el portátil** para el portátil puedes desactivar estos pasos, mantenerlos en el proveedor principal (predeterminado) o permitir también las conexiones admitidas por el selector de proveedores. Guardar con el portátil conectado sincroniza su permiso. Un modelo del mismo proveedor puede consumir cuota o generar cargos.

En un plan, el auxiliar recibe un objetivo breve y un solo recurso. Puede analizar un adjunto incluido (texto, imagen o PDF compatible), la parte mostrada por una lectura autorizada, una captura o zoom explícitos o una lista de controles visibles. El límite por recurso es de 18 000 caracteres para texto y 4 MB para adjuntos e imágenes. Se omiten los lotes de herramientas, la cámara y las capturas automáticas tras una acción. El límite de tres consultas auxiliares por turno incluye estos pasos.

El auxiliar puede proponer un gesto o el identificador de un control visible. El coordinador contrasta la propuesta, conserva las aprobaciones, actúa con las herramientas habituales y comprueba el resultado. Ante errores o falta de un modelo compatible, el principal sigue a cargo. Los filtros de rutas y texto no garantizan detectar secretos, especialmente dentro de imágenes o PDF. Al permitir otros proveedores, el contenido puede salir de la conexión original.

### Widgets en el chat desde 0.1.67 y Android 0.8.11

Lemo puede elegir y combinar hasta cuatro visualizaciones en una respuesta. Prueba «Compara mis gastos de enero a marzo en un gráfico y prepara una calculadora para cambiar mi presupuesto». Para excluirlas, pide texto plano.

Los mensajes utilizan bloques Markdown `lemo-widget` con JSON. El propio cliente dibuja líneas, barras, anillos, indicadores, tablas, listas de comprobación y calculadoras. Las calculadoras admiten hasta seis variables y aritmética básica. No se ejecutan scripts ni se cargan recursos de terceros. Los datos iniciales forman parte de la conversación. Los cambios que haces en los controles son temporales, se quedan en el dispositivo y se reinician al volver a abrir el chat.

En Windows puedes pulsar **Datos** para consultar la tabla de un gráfico y ordenar las columnas. En Android los valores aparecen junto al gráfico. La prueba `node scripts/test-widgets.mjs` genera una vista de ejemplo en `out/widgets.png`.

### Capturas, aprendizaje y subagentes desde 0.1.65

**Pantalla.** Lemo vuelve a observar el escritorio después de actuar. Si varias capturas de la misma petición tienen exactamente los mismos datos y formato, conserva una sola copia y sustituye las demás por referencias. Cuando la anterior sale del contexto, envía la copia completa disponible. Los adjuntos y las fotos de cámara quedan fuera. Esto reduce las imágenes duplicadas que recibe el modelo. El tráfico de captura del escritorio remoto se mantiene.

**Aprendizaje local.** Cada equipo guarda por separado categorías y contadores en `.lessons.json` junto a las skills. Se reconocen algunas preferencias explícitas como «prefiero respuestas breves», «prefiero el teclado» o «usa pnpm en vez de npm». Para recomendar un gestor hace falta una prueba satisfactoria. Dos errores de la misma categoría pueden activar consejos para archivos, interfaz o compilación. Solo se incorporan hasta dos consejos relacionados con la tarea. Tienen prioridad las instrucciones actuales y las condiciones del proyecto. El registro incluye únicamente códigos predefinidos y contadores. No necesita una consulta adicional al modelo. En el PC se controla desde **Ajustes → Skills**. En ambos equipos puedes escribir «no aprendas» para excluir una tarea.

**Subagentes.** Con la selección automática y los permisos de delegación correspondientes, prueba «Resume cada fragmento por separado “Texto A” y “Texto B”» o pide comparar varios adjuntos. Lemo permite dos análisis simultáneos y conserva el límite de tres solicitudes auxiliares por turno. Cada auxiliar recibe su propia fuente e instrucciones acotadas, sin acceso a herramientas. Las transformaciones encadenadas se ejecutan en orden. El coordinador compara las respuestas con los originales, revisa las diferencias y se ocupa de lo que falle. La detección automática de discrepancias se limita a campos con el mismo nombre y valores distintos. La interpretación del texto libre depende del coordinador.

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

En **Ajustes → IA → Respaldos por cuota del PC** y **Ajustes → Memoria → Cerebro en el portátil → Respaldos por cuota del portátil**, elige en orden los proveedores que autorizas. Guarda con el portátil conectado para sincronizar su lista. Cada equipo necesita su propia conexión y un modelo configurado para cada respaldo. Puedes quitar entradas o dejar la lista vacía, como viene de fábrica.

Este permiso es independiente de la selección automática y la delegación de pasos. Autoriza al proveedor elegido a asumir la tarea completa, incluso si el principal era local. Puede recibir el historial y su resumen, memoria, adjuntos, mensajes posteriores, resultados de herramientas y capturas. Puede cobrar por uso. Las credenciales de cada conexión se usan con su propio proveedor.

Ante un error explícito de cuota o saldo durante una petición del modelo principal, Lemo prueba cada respaldo compatible una vez. Un límite temporal de velocidad, una desconexión o una clave inválida no activan el cambio. Lemo conserva el plan y sus comprobaciones en memoria, comunica el cambio y retoma el paso pendiente. La siguiente petición vuelve al principal. Si un modelo auxiliar falla, el coordinador sigue a cargo.

El registro de transferencia resume resultados largos, conserva las observaciones recientes y como máximo la última captura de escritorio disponible. No equivale a una copia de toda la sesión interna del proveedor. Lemo evita repetir llamadas idénticas con efectos ya registrados, pero una acción reformulada puede requerir comprobar el estado de nuevo. No se transfieren permisos de ejecución. Si ningún respaldo autorizado es compatible, se informa del problema.

## Control híbrido y planificación

Desde 0.1.61 basta con indicar el resultado que buscas. Por ejemplo, adjunta una instrucción de texto y una captura y pregunta «¿Dónde está el botón que pide el archivo?». Lemo prepara un paso por adjunto, busca ayudantes compatibles según tus ajustes y contrasta los hallazgos con los originales. Para cadenas como «Resume y traduce al inglés este texto» puede pasar el resumen a la traducción. El límite sigue siendo de tres consultas auxiliares por turno. El principal se ocupa del resto.

Lemo reconoce localmente combinaciones de adjuntos, transformaciones de texto y tareas frecuentes de escritorio, archivos y pruebas. Para otros encargos complejos, el modelo principal descompone el objetivo durante la conversación. La planificación automática no concede permisos. Los planes generados localmente requieren un hallazgo por objetivo y una conclusión. Lemo comprueba las citas de texto y las observaciones de las herramientas. La interpretación visual y la corrección del contenido dependen del modelo. Si faltan pruebas se solicita una revisión limitada y se avisa de lo pendiente.

Con visión y la pantalla local de Windows, Lemo puede consultar los nombres de los controles accesibles de la ventana activa y activar botones o seleccionar elementos compatibles. Si no hay controles, recurre a la captura. Si una activación es incierta, debe comprobar el resultado antes de repetirla. Para archivos, páginas y servicios puede elegir herramientas específicas según las conexiones habilitadas.

En el agente de Lemo Host para Linux, `linux_ui` usa AT-SPI2 para inspeccionar y activar controles visibles compatibles en la ventana activa de X11. Requiere pantalla habilitada, xdotool, el bus de accesibilidad de la sesión y Python 3 con Gio (python3-gi). Mantiene los permisos de control del equipo y comprueba la identidad del control antes de activarlo. Si la aplicación no expone controles, queda disponible la captura visual. El script opcional `scripts/test-atspi.py` abre una ventana GTK de prueba a pantalla completa y registra un código aleatorio al pulsar su botón.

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
| Cambiar el tamaño del chat | Arrastra la esquina o los bordes libres del chat (los que no tocan a Lemo), o Ajustes → General → Tamaño del chat |

La primera vez abre **Ajustes** (⚙), elige tu proveedor de IA y conéctate o pega tu clave. Las claves y sesiones se guardan cifradas con `safeStorage` en `secrets.json`, separadas de los ajustes.

## Captura tras controlar Windows

Después de actuar sobre el PC, Lemo toma una ráfaga local de hasta ocho fotogramas de la pantalla principal. Compara miniaturas y termina cuando la imagen se estabiliza o alcanza el límite de tiempo. Solo envía al modelo la última imagen. Si falla la captura nativa, intenta la captura convencional. Las capturas explícitas, el zoom y la pantalla remota del portátil siguen usando sus métodos habituales.

La prueba opcional `node scripts/test-live.mjs` observa la pantalla principal y muestra tiempos de captura sin guardar imágenes.

## Escribirle mientras trabaja

No hace falta esperar a que Lemo termine: mientras trabaja puedes seguir escribiendo («mejor en azul», «para, eso no»). El mensaje aparece al final del chat como **En cola** y le llega en su siguiente paso, junto al resultado de lo que acaba de hacer, así que cambia de rumbo sin empezar de cero. Si ya estaba dando su respuesta final, lo lee justo al terminar, como un mensaje nuevo. Al pulsar detener, lo que estaba en cola no se envía y el texto vuelve a la caja de escribir. Por ahora funciona en el escritorio (también hablando en una llamada), no en las conversaciones del portátil y del móvil.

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

En **Ajustes → Skills → Aprender skills de tareas completadas** puedes desactivar la creación automática en este PC. Está activa por defecto. Para excluir una tarea escribe «no aprendas» al pedirla o mientras se está realizando. Desactivar la creación conserva las guías existentes y su selección automática. Para omitir también la selección escribe «sin skills».

Después de varios pasos satisfactorios con herramientas y señales de comprobación (por ejemplo, escribir y volver a leer un archivo), Lemo puede proponer una guía en la misma respuesta final. El modelo decide si merece la pena. Esta opción consume tokens cuando se ofrece y al redactar la guía, sin una segunda consulta dedicada al aprendizaje. Las conversaciones simples y las tareas que ya usan una guía no reciben esa herramienta.

La guía contiene nombre, descripción, entre dos y seis pasos y una comprobación final. Se guarda como texto local en `skills/<nombre>/SKILL.md` y puede activarse en futuras tareas. Lemo evita sobrescribir carpetas y compara las guías para reducir duplicados. Los filtros rechazan algunos indicios de secretos, rutas y datos de contacto, pero pueden fallar. Para trabajos confidenciales desactiva el aprendizaje. Puedes revisar **Aprendida · Ver pasos** y editar o retirar el archivo desde **Abrir carpeta**. El aprendizaje del host es independiente. Para desactivarlo allí se puede crear la carpeta vacía `skills/.learning-off` dentro de sus datos.

## Memoria

Lemo recuerda cosas sobre ti entre conversaciones: lo que le cuentas de ti, cómo prefieres que te ayude y lo que le pidas recordar ("recuerda que…"). Lo hace con una herramienta `memory` que funciona con todos los proveedores, y al empezar cada conversación recibe la lista de recuerdos. No guarda lo que ve en pantalla, ni contraseñas, claves o datos bancarios o de salud.

Los recuerdos se guardan cifrados con `safeStorage` en `memory.json`. En **Ajustes → Memoria** puedes verlos, olvidar uno, borrarlos todos o apagar la memoria.

## Proveedores del portátil

En el PC, guarda las claves en **Ajustes → IA**. En **Ajustes → IA → Cerebro en el portátil**, pulsa **Guardar en el portátil todas las claves de este PC** o **Guardar clave de…** para cada proveedor. El portátil y el móvil solo ven los proveedores cuya clave está guardada en el portátil. ChatGPT tiene su propia sesión en el portátil. Puedes renovar o desconectar cada conexión por separado.

Elige proveedor, modelo y razonamiento del portátil en esa misma sección (**Usar en el portátil**) o en Android, en **IA del portátil**: las dos opciones cambian lo mismo. **Volver a usar el proveedor de este PC** deshace la elección y el portátil vuelve a seguir al proveedor del PC. El portátil recuerda la última selección móvil por proveedor y guarda las credenciales cifradas. El móvil recibe el listado sin las claves. Al actualizar se conserva la conexión anterior.

## Conversaciones

Lemo guarda el texto de tus conversaciones en SQLite, en `sessions/history.sqlite`. Cifra los mensajes con una clave protegida por `safeStorage` y migra las conversaciones que aún están en los archivos anteriores. Con el botón ☰ del chat ves la lista, buscas, reabres una para seguirla donde la dejaste o la borras. Se guardan las 200 conversaciones más recientes, sin límite de mensajes por conversación. Si cambias de proveedor o de modelo a mitad de una conversación, esta continúa con el nuevo. Puedes desactivar el guardado en **Ajustes → General**.

Al reabrir una conversación en el escritorio, Lemo carga los últimos 60 mensajes para mostrarlos. Espera a que escribas para preparar el contexto del modelo. Si hay un resumen guardado, usa ese resumen, los intercambios que se conservaron y los mensajes posteriores. El resumen queda cifrado en este equipo si activaste el historial y se borra con el chat.

Si vuelves en menos de 30 minutos a una de tus 3 últimas conversaciones, con el mismo proveedor, modelo y visión, Lemo retoma el contexto exacto que tenía el modelo: herramientas, resultados y capturas recientes incluidos. Así el modelo recuerda lo que hizo y el proveedor puede servir el historial desde su caché. Si no se cumple alguna condición, Lemo reconstruye el contexto a partir del texto guardado. Este contexto solo vive en memoria y se pierde al cerrar Lemo.

Si la conversación todavía no tiene resumen, el primer envío puede tardar más porque Lemo lee el texto anterior. Si alcanza el umbral de compactación, resume la parte antigua y conserva hasta tres intercambios recientes completos y la última pregunta pendiente según el espacio disponible. Los mensajes originales siguen en el historial.

Si falta un dato, puedes pedirle «Busca en esta conversación el nombre del archivo que elegimos». La herramienta `search_history` busca por palabras o frases en todo el texto guardado de ese chat y devuelve al modelo hasta cinco fragmentos por consulta.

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

## Lemo flotante en Android (y control del teléfono)

En el móvil, menú ⋮ → **Lemo flotante**. Ahí se enciende cada cosa por separado; nada se activa sola y cada interruptor explica el permiso que usa:

| Interruptor | Permiso de Android | Para qué |
|---|---|---|
| **Burbuja flotante** | «Mostrar sobre otras apps» (`SYSTEM_ALERT_WINDOW`), en un servicio en primer plano con aviso fijo | La cara de Lemo flota sobre cualquier app. Se arrastra y se pega al borde. Al tocarla abre un chat compacto, que también se arrastra desde su cabecera y tiene botones para minimizar, abrir la app y cerrar. Usa la misma conversación y la misma conexión con el portátil que la app. |
| **Ver la pantalla** | Captura de pantalla (MediaProjection), con el aviso propio del sistema | Lemo hace una captura solo cuando la IA la pide, la manda al modelo como imagen y no la guarda. El aviso fijo tiene **Dejar de ver**. |
| **Controlar el teléfono** | Servicio de accesibilidad «Lemo · Controlar el teléfono», que se activa en Ajustes → Accesibilidad | Tocar, mantener pulsado, deslizar, escribir en el campo con el foco, Atrás/Inicio/Recientes/notificaciones, abrir apps por su nombre y leer los elementos de la pantalla (nunca las contraseñas). |

Las acciones las decide el cerebro del portátil con la herramienta `phone` (`src/main/phone.ts`), que funciona con los tres motores y solo se ofrece con modelos con visión. El host la reenvía al móvil con el evento `phone_request` del flujo `/v1/agent/events`. El móvil la ejecuta y responde con `POST /v1/agent/phone/result`. Mientras Lemo flotante está encendido, el móvil avisa cada 30 s de lo que hay activado (`POST /v1/agent/phone/status`). Si no ha avisado en 75 s, el host considera que el control está apagado y la IA le explica al usuario cómo encenderlo.

La primera acción que cambia algo en cada petición (tocar, deslizar, escribir, pulsar un botón o abrir una app) pide permiso en el chat, igual que las acciones del portátil. Esto respeta «Pedir permiso» de los ajustes. Mirar (`screenshot`, `ui_tree`) y esperar no lo piden. Mientras Lemo usa el teléfono, el chat se recoge en la burbuja para no tapar la app ni quitarle el foco, y aparece un botón rojo **Detener**, también en el aviso fijo. Tras cada acción, Lemo recibe una captura nueva si «Ver la pantalla» está encendido.

Hace falta Lemo Host con la herramienta `phone`. Con un host anterior, el móvil avisa de que hay que actualizarlo.

Con el chat flotante abierto, al tocar fuera de él la app de detrás recupera el foco, el teclado y el gesto Atrás (desde 0.8.15). Antes el chat se quedaba con ellos. Al tocar el chat otra vez, este recupera el foco. Atrás con el chat enfocado lo minimiza. Mientras Lemo toca la pantalla o hace una captura, la ventana flotante pasa a ser del todo transparente, además de no tocable. Así Android 12+ no bloquea los toques que la atraviesan.

## Pedirle cosas al PC desde el portátil (o el móvil)

En el PC, **Ajustes → General → Avisos → Aceptar encargos del portátil** (apagado por defecto) deja que el Lemo del portátil le encargue tareas al Lemo de Windows con la herramienta `ask_pc` (`src/main/pc.ts`). Así puedes pedir desde el móvil «abre el Excel de ventas en mi PC» o «¿qué tengo abierto en el PC?». El cerebro del portátil le manda el encargo al PC. El PC lo hace en una conversación nueva, con todas sus herramientas, y devuelve su respuesta final y, si se pide, una captura de su pantalla.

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

En **Ajustes → Voz** activas la lectura en voz alta de las respuestas, eliges la voz (cualquiera de las instaladas en Windows, en español o en otros idiomas) y ajustas la velocidad y el tono, con un botón para probarla antes de guardar. El enlace "Añadir voces en Windows" abre la configuración de voz del sistema para instalar más; aparecen en Lemo al volver a abrir Ajustes.

Cuando Lemo escribe algo antes de ponerse a trabajar («Reviso la carpeta…») y luego sigue («Encontré 3 archivos»), cada mensaje sale en su propia burbuja y se lee en cuanto termina, sin esperar al final de la tarea; el siguiente suena cuando acaba el anterior. En una llamada pasa igual, y «Interrumpir» calla también los mensajes que faltaban de esa respuesta.

El botón del altavoz en la cabecera del chat silencia a Lemo: mientras está tachado no lee ninguna respuesta (salvo en una llamada), hasta que lo vuelvas a pulsar. Es el mismo ajuste que **Ajustes → Voz**. Si la ventana es estrecha, la cabecera recorta el proveedor y el modelo (al pasar el ratón se ven completos) y los botones siguen visibles.

Mientras lee aparece una barra encima de la caja de escribir con **Saltar**, que pasa al siguiente mensaje (o calla si no hay más), y **Silenciar**, que deja de leer y apaga la lectura (se vuelve a encender en Ajustes → Voz). En Android, la misma barra sale en el chat y en Lemo flotante mientras se leen las respuestas, y cada mensaje de una respuesta va en su propia burbuja.

Mientras lee, Lemo mueve la boca al ritmo de cada palabra: las voces de Windows avisan cuándo empieza cada una y la boca toma la forma de sus vocales y consonantes (abierta en la "a", redonda en la "o", cerrada en la "m"...). Si una voz no da esos avisos, la boca se mueve de forma genérica.

## Dictado y llamadas

- **Dictado:** el botón del micrófono, junto a enviar, escribe en el cuadro lo que dices. Para al pulsarlo otra vez, al enviar, con Escape o tras unos segundos de silencio. No envía el mensaje por su cuenta.
- **Llamada:** el botón del teléfono, en la cabecera, abre una conversación hablada. Lemo te escucha y envía lo que dices. Responde en voz alta con frases breves y vuelve a escucharte. Mientras piensa o trabaja también te escucha: lo que digas le llega en su siguiente paso, como un mensaje escrito **En cola**. Con Whisper u OpenAI puedes interrumpirla mientras habla (distingue su propia voz por los altavoces); con el reconocedor de Windows no te oye mientras habla, y "Interrumpir" la calla. Si le pides colgar («cuelga», «ya está, adiós»), se despide y cuelga ella. "Colgar", Escape o el atajo de detener también terminan la llamada, y termina tras un minuto de silencio sin que esté trabajando.
- **Llamada en Android (0.8.15):** el botón del teléfono de la cabecera del chat, o de Lemo flotante, abre la misma conversación hablada con el cerebro del portátil. Usa el reconocedor de voz del móvil y lee las respuestas aunque la lectura esté apagada. Mientras Lemo piensa, habla o espera un permiso no escucha, porque el reconocedor oiría su voz por el altavoz. Para cortarle pulsa **Interrumpir**. Si le pides colgar, se despide y cuelga (`end_call`, con el campo `voiceCall` de `POST /v1/agent/send`). **Colgar**, detener a Lemo o cambiar de conversación también cuelgan, y la llamada termina tras unos 8 intentos seguidos sin oír nada. Con la burbuja minimizada, la burbuja muestra el estado y **Colgar**. Hace falta el host actualizado.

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
- **Ventana**: transparente, sin marco, siempre encima. Las zonas transparentes dejan pasar los clics. Con `setContentProtection` la ventana de Lemo no aparece en las capturas, así que la IA nunca se ve a sí misma (se puede desactivar en Ajustes → General → «Mostrar Lemo en capturas y grabaciones de pantalla»).
- **IA**: Claude Opus 5.5 por defecto con el toolset `computer_toolset_20260801`, o cualquiera de los proveedores de la tabla de arriba (SDK oficial de OpenAI para los compatibles).
- **Control del equipo**: un helper nativo en Rust (`native/input-host`, `lemo-input.exe`) que captura la pantalla con Windows.Graphics.Capture (GDI si no está disponible o con `LEMO_CAPTURE=gdi`; escalada a 1366 px de lado largo), mueve el mouse y escribe con `SendInput` de Win32, y con `--ui` lista o activa controles por UI Automation. Habla por stdin/stdout con el mismo protocolo JSON que los auxiliares de PowerShell (`resources/input-host.ps1` y `windows-ui.ps1`), que siguen como respaldo si el exe no está (o con `LEMO_INPUT_HOST=ps`). Si el helper falla, la captura vuelve a `desktopCapturer`.
- **Compilar el helper**: `npm run release` lo compila con `cargo` y comprueba que responde antes de cambiar la versión; si no hay Rust, se detiene (instálalo con `winget install Rustlang.Rustup`, toolchain `stable-x86_64-pc-windows-gnu`) o usa `npm run release -- --sin-nativo`. En desarrollo: `cargo build --release --manifest-path native/input-host/Cargo.toml`.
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
