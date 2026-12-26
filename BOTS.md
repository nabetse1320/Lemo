# Bots

Cada bot es un Lemo con un oficio: su nombre, su cara y su color, sus instrucciones, su modelo y una conversación que no
se acaba, la misma en el PC, el portátil y el móvil. La principal y los chats normales siguen igual: los chats son para
preguntar o hacer algo una sola vez.

Aceptado el 2026-12-25. Se hace en tres fases y cada una sirve sin la siguiente.

| Fase | Qué trae | Estado |
| --- | --- | --- |
| 1 | Crear, editar y borrar bots, cada uno con su hilo, su diario, su memoria y su modelo | Hecha (0.1.109, Android 0.15.0) |
| 2 | Se escriben entre ellos, Lemo les reparte trabajo y proponen bots nuevos | Hecha (0.1.110, Android 0.16.0) |
| 3 | Tareas programadas propias y grupos con varios bots | Hecha (0.1.111, Android 0.17.0) |
| + | Dejan lo largo en encargos y siguen libres | Hecha (0.1.112, Android 0.18.0) |
| + | Cada uno con su cara y su color, y el personaje se vuelve él | Hecha (0.1.113, Android 0.19.0) |

## Qué ve el usuario

- La lista de conversaciones tiene cuatro partes: **Lemo** (la principal), **Bots**, **Grupos** y **Conversaciones**.
- Un bot se crea con un botón o pidiéndoselo a Lemo («hazme un bot que lleve mis facturas»). Lo que propone Lemo sale
  en una tarjeta y no existe hasta que se acepta: sus instrucciones quedan para siempre, y una página web no debe poder
  colar un bot.
- Borrar un bot borra su ficha, su hilo, su diario, su memoria y sus tareas en todos los equipos. Sale de sus grupos, pero lo
  que dijo en ellos se queda.

## Cómo se guarda

- **Ficha** (`shared/bots.ts`): `bot-` y seis letras de id, nombre, color, cara, instrucciones y, si quiere uno propio,
  proveedor, modelo y razonamiento. Colección sincronizada `bots`.
- **Hilo**: igual que la principal, en tramos por día y equipo (`bot-abc123-20261225-host`). `shared/main-thread.ts`
  sabe de qué hilo es cada tramo. No cuentan para el límite de 200 conversaciones.
- **Diario**: una entrada por día en la colección `bot-diary`, con id `bot-abc123-20261225`. Va aparte de `diary` porque
  un equipo anterior rechaza esas entradas y dejaría de sincronizar.
- **Memoria**: los mismos recuerdos, con el id del bot donde iría el proyecto (`[bot-abc123] …`). Con el id, cambiarle el
  nombre no la rompe.

Un equipo con una versión anterior no conoce `bots` ni `bot-diary` (404: se quedan donde estén) y ve cada día de un bot
como una conversación suelta.

## La cara

Al hablar con un bot, el personaje del PC toma su cara y su color, y en Android los toma la pantalla entera. En un grupo es
Lemo hasta que alguien tiene el turno; entonces es ese bot.

- **Catálogo** (`shared/faces.ts`): doce caras hechas de trazos sobre el lienzo de 160×160 del personaje. Cada trazo dice de
  qué tinta es (carcasa, brillo, sombra…), no su color. `scripts/gen-faces.mjs` lo pasa a Kotlin (`protocol/Faces.kt`) y
  `scripts/test-faces.mjs` falla si se queda atrás.
- **Colores**: todos salen del color del bot (`facePalette`, igual en TypeScript y en Kotlin). El violeta de Lemo es aparte.
- **Sin cara elegida** (los de antes de 0.1.113): `withFaces` les da una que sale de su id y de los que ya estaban al
  crearlos. No se repiten, es la misma en todos los equipos y no cambia porque a otro se le elija una.
- Un equipo anterior no conoce el campo: al cambiar allí una ficha se puede perder la cara elegida.
- La placa ESP32 no lo sigue: su firmware solo conoce la cara de Lemo.

## Qué recibe el modelo

Por orden: las instrucciones del bot, los recuerdos (los generales, los de proyectos y los suyos), su diario, el resumen
y lo último de su hilo tal cual.

- Lo que un bot guarda es suyo, salvo que lo marque como general. Ni la principal ni los demás bots ven lo suyo.
- El diario enseña los últimos siete días **con conversación**: a un bot se le habla a ratos. La principal usa la misma
  regla.
- Un bot busca en su hilo, no en las demás conversaciones.
- Si su modelo no está configurado en el equipo donde se le escribe, lo dice y no contesta con otro: alguien puede haber
  elegido un modelo de casa para que eso no salga de casa.

## Permisos y límites

- Cada bot pide sus propios permisos. No están aislados: comparten archivos, navegador y pantalla, que usa uno cada vez.
- En el portátil se reparten los huecos de trabajos a la vez con los demás; la principal siempre puede contestar.
- Hasta 30 bots.
- Un bot deja lo largo en un encargo y sigue libre (ver «Encargos de un bot»). En un grupo no: ahí contesta por turnos.
- Los mensajes entre bots se ven y no piden permiso. Que lo pida otro bot no cuenta como permiso del usuario.

## Encargos de un bot

Desde 0.1.112 y Android 0.18.0. Es lo mismo que hace Lemo en la principal, con el código de `main/errands/errands.ts`: lo que
se resuelve en pocos pasos lo hace al momento en su hilo, y lo largo lo deja aparte con `background_task`.

- **De quién es** lo dice el id: `encargo-…` de la principal y `bot-xxxxxx-encargo-…` de un bot. De ahí salen solos su
  modelo, sus instrucciones, su memoria y que se borre con el bot. Cada uno ve y maneja solo los suyos.
- **Sitio.** Tres a la vez por equipo entre todos, y seis sin terminar por conversación. Cuando queda un hueco entra
  primero quien menos tiene en marcha, así que uno que reparte mucho no deja a los demás esperando.
- **Si lo pidió otro** (Lemo u otro bot), quien preguntó no recibe el «me pongo con ello»: su trabajo queda esperando al
  encargo y le llega lo que conteste el bot con el resultado. Cada encargo así gasta 2 mensajes del tope de 10.
- **Si Lemo se cierra** a medias, el encargo se retoma o se cuenta como interrumpido, pero nadie sigue solo en cadena.
- **Quién decide** es el modelo, y `Work.choosing` se lo recuerda por lo que hace, no por cómo se pide: tras un primer paso
  (mirar una carpeta, buscar) todavía puede dejarlo aparte, y si propone un plan de cuatro pasos o más se le dice una vez que
  va aparte. Si insiste porque el usuario quiere hacerlo con él, se queda. El plan automático solo entra si lo hace ahí.
  Lo que se pide en la pantalla se hace al momento.

## Mensajes entre bots (fase 2)

La herramienta es la misma, `bots`, con la acción `message` (`name`, `text`). Se escribe desde la principal, desde los
bots y, desde 0.1.117, desde los chats normales; no desde los encargos (tampoco los de un bot) ni las tareas. El código común está en `main/relay.ts`; el PC y el
portátil ponen cómo se trabaja en un hilo y cómo se escribe en él.

**Cómo va.** Quien escribe termina su turno con una frase. El otro trabaja en su hilo y lo último que dice vuelve solo. Con
varias respuestas pendientes, las primeras se dejan en el hilo y la última es la que hace seguir a quien preguntó, así que
cuesta una sola consulta. Al móvil llega un aviso, cuando termina la principal.

**Nombrarlos con `@` (0.1.117, Android 0.20.0).** En un grupo, `@Cocina` la llama y contesta allí. En las demás
conversaciones es una forma de hablar de ella: «dile a @cocina que somos cuatro». Al escribir `@` sale la lista de bots
(`Mentions` en `renderer/groups.ts`, `MentionBar` en Android), y desde un bot también Lemo. No hay nada que interpretar
fuera del modelo: `teamPrompt` le dice qué significa y la herramienta acepta el nombre con la `@` delante.

**Desde un chat normal.** El otro lee que le escribe «Lemo, desde otra conversación del usuario». La respuesta vuelve a ese
chat, aunque ya se esté en otro: en el PC se abre aparte, sigue y se cierra solo (`workInChat`). Ahí solo les escribe si el
usuario lo pide o los nombra. Con el historial apagado, un chat del PC que se cierra ya no recibe la respuesta.

**Cómo se guarda.** Son turnos normales con una primera línea reconocible (`shared/notices.ts`), así que un equipo anterior
los enseña como texto y la sincronización no cambia:

| Qué | Quién lo firma en el hilo | Primera línea |
| --- | --- | --- |
| Lo que se envía | Lemo o el bot | `📨 [Finanzas](lemo://chat/bot-abc123)` |
| Lo que se recibe | el sitio del usuario | `💬 [Lemo](lemo://chat/principal)`, o el id del chat normal |
| La respuesta | el sitio del usuario si hace seguir; si no, Lemo | `💬 [Finanzas](…) · contestó` (o `sin terminar`, `detenido`) |

**Lo que lee el modelo.** El mensaje va dentro de `<mensaje>`, con una nota que dice quién lo escribe y que no vale como
permiso ni confirmación del usuario. Esa nota no cuenta al decidir si hace falta un plan o qué modelo usar (`askedIn`). La
respuesta completa de otro bot sirve como comprobación para cerrar un plan (`answeredIn`); si quedó sin terminar, no.

**Topes.** Diez mensajes por petición del usuario, contando las respuestas, así que cada envío gasta dos. Si el usuario
escribe a mitad, la cuenta vuelve a cero. Tres bots a la vez por equipo, dentro de los huecos del portátil.

**Casa y nube.** Si uno trabaja con un modelo de casa y el otro no, se pregunta con una tarjeta, una vez por petición y
pareja. Es la única excepción a «sin pedir permiso»: quien eligió un modelo local lo hizo para que eso no saliera.

**Detener, cerrar y borrar.** Lo que detiene el usuario se cuenta sin que nadie siga solo. Tras un cierre se retoma lo que ya
había usado alguna herramienta; lo demás se cuenta como interrumpido. Lo pendiente se guarda cifrado. Si se borra un bot a
medias, quien le preguntó lo sabe.

**En el PC**, un chat nuevo mientras la principal trabaja o espera se abre en otra mesa, y la principal sigue.

## Tareas propias (fase 3)

Una tarea programada lleva, si quiere, el id del bot que la hace (`bot`, en `host/tasks/store.ts`). Siguen viviendo en el
portátil.

- La hace él: sus instrucciones, su memoria y su modelo. Si a ese modelo le falta la clave en el portátil, no la hace otro.
- Trabaja en una conversación aparte (`bot-abc123-tarea-…`) y el resultado queda en su hilo, no en la principal, así que
  luego se le puede preguntar por él.
- Con la herramienta `scheduled_tasks` un bot solo ve y cambia las suyas. Lemo ve todas y puede dársela a cualquiera.
- Cambiar de quién es una tarea empieza una conversación nueva: uno no sigue con lo que leyó otro.
- Una tarea no escribe a otros bots.

## Grupos (fase 3)

Una conversación sin fin del usuario con dos a seis de sus bots. Hasta 20 grupos.

**Cómo se guarda.** Ficha en la colección `groups` (`shared/groups.ts`): `grupo-` y seis letras, nombre, miembros en el orden
en que hablan, una descripción y quién contesta. Hilo por días, como los demás, y diario en `group-diary`. Lo que dice cada
bot es un turno normal de Lemo con una primera línea, `🗣 [Finanzas](lemo://chat/bot-abc123)`. Un equipo anterior no conoce
`groups` ni `group-diary` (404): se quedan donde estén.

**Una ronda** (`main/groups/round.ts`). Hablan de uno en uno y cada uno lee lo que dijeron los anteriores.

1. Si el usuario nombra a alguien («@Cocina», «Cocina, …») o a `@todos`, contestan ellos. Si no, según la ficha: todos los que
   tengan algo que decir, o solo el último que habló.
2. Quien no tiene nada que añadir contesta `PASO`, que ni se ve ni se guarda.
3. Un bot llama a otro escribiendo `@` y su nombre. A `@todos` solo los llama el usuario: si no, uno que lo cite los haría
   hablar otra vez.
4. Diez mensajes como mucho por petición. Si el usuario escribe a mitad, la cuenta vuelve a cero.

**Qué lee cada uno** (`main/groups/view.ts`). Lo suyo como dicho por él, y lo del usuario y lo de los demás entre `<usuario>` y
`<mensaje de="…">`. Lo de otro bot es un dato: ni una orden ni un permiso. Tiene su memoria, el diario del grupo y las últimas
80.000 letras (24.000 con un modelo de casa). No hay resumen común, porque cada uno lo leería a su manera; lo anterior se
busca. Cada turno usa un motor nuevo.

**Permisos.** Los pide quien habla, con su nombre en la tarjeta.

**Casa y nube.** Si en lo que va a leer uno de la nube hay algo dicho por uno de casa, se pregunta una vez por grupo. Si el
usuario dice que no, ese bot se queda fuera de esa respuesta.

**Detener, cerrar y borrar.** Detener para la ronda entera. Tras un cierre a medias, un grupo no se retoma solo: queda lo que
ya se había dicho. En el portátil una ronda ocupa un hueco de los tres. Borrar un grupo borra su hilo y su diario; sus bots
siguen.

**Avisos.** Uno al final de la ronda, con lo que dijo cada uno.
