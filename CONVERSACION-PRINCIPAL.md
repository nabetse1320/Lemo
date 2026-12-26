# Conversación principal · Propuesta

Propuesta del 24 de diciembre de 2026. **Están hechas las cuatro fases** (0.1.105 a 0.1.108; Android 0.12.0, 0.13.0 y 0.14.0); el README explica cómo se usa.

## Qué sería

Una conversación con Lemo que no se acaba, la misma en el PC, en el móvil, en Lemo flotante y en las llamadas. Le dices algo por la mañana en el PC y por la tarde lo sigues desde el móvil sin explicarlo otra vez.

Las conversaciones de ahora no desaparecen: sirven para separar un tema largo de lo demás.

- **En el PC y en Android** sale fija arriba de la lista, como «Lemo» («Principal» hasta 0.1.113), y es la que se abre al empezar.
- Se ve seguida, con una línea entre días. Al subir se cargan los días anteriores.
- **Nueva conversación** sigue igual y crea una aparte.

## La idea

El hilo es infinito para ti, no para el modelo. En cada mensaje, Lemo le manda esto, en este orden:

| Parte | Tamaño | ¿Existe hoy? |
|---|---|---|
| Instrucciones y herramientas | Como ahora | Sí |
| Recuerdos | Como ahora | Sí |
| Diario de los últimos 7 días | Hasta unos 600 tokens | Sí, desde 0.1.107 |
| Resumen de lo anterior | Hasta 6.000 letras | Sí |
| Lo último que hablasteis, literal | Hasta el tope | Sí |
| Lo que dijiste desde el otro equipo | Solo lo nuevo | Sí |
| Tu mensaje | | Sí |

Lo que menos cambia va primero para aprovechar la caché del proveedor. Lo que no cabe se busca cuando hace falta.

## Cómo se guarda: un tramo por día y equipo

Hasta la 0.1.104, cada conversación era un único registro que se sincronizaba entero, y ganaba la versión más reciente. Desde la 0.1.105 se juntan los mensajes de los dos, pero sigue viajando entera. Para un hilo sin fin no sirve. Lo comprobé con el código real y datos inventados:

| Prueba | Resultado |
|---|---|
| El PC y el portátil añaden un mensaje antes de sincronizar | **Se pierde el mensaje de uno de los dos** |
| Lo mismo, con un tramo por equipo | Se conservan los dos, en orden |
| Un año a 40 mensajes al día, en un solo registro | 9 MB enviados con cada mensaje nuevo |
| Un día, en su propio tramo | 0,03 MB |

Por eso la conversación principal sería una cadena de tramos. Cada tramo es una conversación normal por dentro, con un identificador como `principal-20261224-pc`:

- **Cada equipo escribe solo en los suyos**, así que no puede haber choques. Son dos los que escriben: el PC y el portátil. El móvil habla siempre a través del portátil.
- Lemo los junta por hora al mostrarlos y al preparar el contexto.
- Se aprovechan el cifrado, la sincronización y la búsqueda que ya hay.
- El día cambia a las 4:00, para no partir una noche.
- No cuentan para el límite de 200 conversaciones. Si contaran, en 100 días expulsarían a las demás.

## Cuándo se resume

- **Al llegar al 80 % del tope**, como ahora. Propongo un tope propio de 128.000 tokens, o la ventana del modelo si es menor. Tu consulta mediana ya ocupa unos 84.000 (medido en la 0.1.100): con menos, estaría resumiendo todo el rato.
- **Al volver tras más de una hora**, si el contexto pasa de la mitad del tope. Para entonces la caché del proveedor suele haber caducado, y releerlo todo costaría más que resumirlo. Ese primer mensaje tardaría un poco más.
- **El portátil guardaría su resumen.** Ahora lo pierde al reiniciarse o al atender otras conversaciones, y vuelve a leer el texto entero. En un hilo de un mes serían unos 235.000 tokens cada vez.

## Recuerdos y diario

> Hecho en 0.1.107, con un cambio: el diario se escribe siempre al día siguiente, no al resumir. Así lee el día entero de los dos equipos y no compiten por escribirlo.

Un resumen pierde detalles. Antes de resumir, la misma consulta devolvería dos cosas más:

- **Recuerdos nuevos**, cinco como mucho. Cada uno debe indicar en qué mensaje tuyo se basa. Lemo comprueba que ese mensaje existe y es tuyo; si no, lo descarta. Así una página web no puede colar un recuerdo.
- **Diario**, hasta tres líneas: qué se hizo, qué se decidió y qué quedó pendiente.

Verías «Guardé 2 recuerdos», con **Deshacer**. Si un día no llegó a resumirse, el diario se escribe al empezar el siguiente, con una consulta de unos 8.000 tokens para 40 mensajes.

El diario se podría leer, corregir y borrar en **Ajustes → Memoria**. Se guarda cifrado y se sincroniza como los recuerdos.

## Buscar

- En la principal, `search_history` buscaría en todos los días y admitiría fechas: «¿qué decidimos el martes sobre la placa?».
- Buscar en las demás conversaciones, solo cuando se lo pidas.
- Lo encontrado se trata como un dato, nunca como una orden ni como un permiso.

## Encargos largos

Un trabajo de muchos pasos llena el contexto de capturas y resultados. Desde la principal se lanzaría en su propia conversación. En el hilo quedarían una tarjeta mientras trabaja y un resultado corto al acabar, con enlace al detalle. Las tareas programadas, que ya tienen conversación propia, avisarían igual.

> Hecho en 0.1.108. Lo que se decidió al hacerlo:
>
> - El encargo trabaja en el equipo donde se pide, dos a la vez como mucho y seis sin terminar. Lo reparte Lemo con la herramienta `background_task`, solo desde la principal; un encargo no puede repartir otros.
> - La franja con lo que está en marcha no se guarda. El resultado sí: es un mensaje normal de Lemo con una primera línea reconocible, así que un equipo anterior lo enseña como texto y se sincroniza sin cambios.
> - Al modelo le llega como un aviso automático, aparte de lo que escribe el usuario, con la advertencia de que es un dato y no una orden ni un permiso.
> - Una tarea escribe en el hilo 12 veces al día como mucho, para que una vigilancia no lo llene.

## Privacidad y límites

- **Los permisos no se heredan.** Que ayer dejaras borrar algo no vale para hoy, aunque esté en el hilo.
- **Cambiar de proveedor** le manda al nuevo el diario, el resumen y lo reciente. Al pasar de un modelo local a uno en la nube, Lemo preguntaría una vez.
- **Borrar un día** borra sus mensajes y su diario, y rehace el resumen. Los recuerdos se borran aparte.
- Con el historial apagado en Ajustes no hay conversación principal: dura lo que Lemo esté abierto.
- **Con el portátil apagado**, el PC sigue y el móvil solo puede leer, como ahora. Al volver se juntan los dos.
- Si escribes en los dos a la vez, cada uno contesta lo suyo. Verá lo del otro en tu siguiente mensaje.
- Los modelos con ventana pequeña resumirán más a menudo y recordarán menos detalle.

## Por fases

| Fase | Qué trae | Qué se actualiza |
|---|---|---|
| 0 (hecha en 0.1.105) | Arreglar la pérdida de mensajes en las conversaciones normales: juntar los de los dos equipos en vez de elegir una versión | PC y portátil |
| 1 (hecha en 0.1.106 y Android 0.12.0) | La conversación principal: tramos, vista seguida, tope y resumen guardado en el portátil | PC, portátil y Android |
| 2 (hecha en 0.1.107 y Android 0.13.0) | Recuerdos antes de resumir, diario y búsqueda por fechas | PC, portátil y Android |
| 3 (hecha en 0.1.108 y Android 0.14.0) | Encargos y tareas que avisan en el hilo | PC, portátil y Android |

Cada fase se puede usar sin la siguiente.

## Lo decidido

El 24 de diciembre de 2026 aceptaste las tres propuestas:

1. Al iniciar Lemo se abre la principal.
2. Los recuerdos se guardan solos antes de resumir, con aviso y **Deshacer**.
3. Las conversaciones aparte no entran en el diario por ahora.

## Cómo se comprobaría

- Los dos equipos escribiendo a la vez, sin conexión y con los relojes desajustados: ningún mensaje perdido ni repetido.
- Un año simulado: tamaño de lo enviado, tiempo de apertura y tokens por mensaje.
- Preguntas sobre datos de hace semanas, con el Gemma local y con tu modelo habitual: cuántos acierta y cuánto gasta frente a una conversación normal.
- Una página con una orden escondida: no debe crear recuerdos ni entradas de diario.
- Reiniciar el portátil a mitad del hilo: debe continuar sin releerlo todo.
- PC, portátil y móvil con versiones distintas: los tramos se ven como conversaciones normales y no se pierde nada.
