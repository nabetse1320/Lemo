package app.lemo.android.protocol

import kotlinx.serialization.Serializable

// Avisos en una conversación sin fin: el resultado de un encargo o de una tarea, y lo que se escriben los bots, guardado
// como un mensaje normal con esta primera línea (ver src/shared/notices.ts). Puro, sin Android.

/** SENT: lo que se le escribió desde aquí a otro bot. MESSAGE: lo que escribió otro bot; sin `end` pide algo, con él contesta. */
enum class NoticeKind(val icon: String) { ERRAND("📋"), TASK("⏰"), SENT("📨"), MESSAGE("💬") }

data class Notice(
    val kind: NoticeKind,
    /** De un mensaje entre bots, el nombre del otro. */
    val title: String,
    /** Conversación con el detalle; null si no la hay. */
    val sessionId: String?,
    /** «terminado», «contestó», «sin terminar» o «detenido»; vacío en las tareas y en lo que se pide a un bot. */
    val end: String,
    val text: String,
) {
    /** Entre bots: no lo escribió el usuario ni quien contesta. */
    val talk: Boolean get() = kind == NoticeKind.SENT || kind == NoticeKind.MESSAGE

    /** «Para Finanzas», «De Finanzas» o el título. */
    val name: String
        get() = when {
            kind == NoticeKind.SENT -> "Para $title"
            kind == NoticeKind.MESSAGE && end.isEmpty() -> "De $title"
            else -> title
        }
}

/** La conversación donde trabaja un bot y el hilo de quien se lo pidió. En un encargo suyo, la del encargo y su propio hilo. */
@Serializable
data class BotWork(val thread: String, val from: String)

/** Un encargo que aún no ha terminado de contarse donde se pidió, o algo que un bot hace para otro. */
@Serializable
data class ErrandView(
    /** Id de su conversación. Si lo hace un bot, el de lo que se le pidió. */
    val id: String,
    val title: String = "",
    /** waiting, working, asking (espera al usuario) o done (su resultado está al llegar). */
    val state: String = "working",
    /** Qué hace ahora. */
    val label: String = "",
    val startedAt: Long = 0L,
    /** false: con el historial apagado no hay conversación que abrir. */
    val linked: Boolean = true,
    /** Solo si lo hace un bot. */
    val bot: BotWork? = null,
) {
    /** La conversación donde se ve. */
    val chat: String get() = bot?.thread ?: id

    /** Lo hace un bot en su hilo para otro. Si no, es un encargo, de la principal o de un bot. */
    val byBot: Boolean get() = bot != null && bot.thread != id
}

/** Lo que está en marcha para una conversación. Lo que no dice de quién es, es de la principal. */
fun errandsIn(chatId: String?, all: List<ErrandView>): List<ErrandView> = all.filter { (it.bot?.from ?: MAIN_ID) == chatId }

private val HEAD = Regex(
    "(📋|⏰|📨|💬) (?:\\[([^\\]\\n]{1,80})\\]\\(lemo://chat/([A-Za-z0-9_-]{1,64})\\)|\\*\\*([^*\\n]{1,80})\\*\\*)" +
        "(?: · (terminado|contestó|sin terminar|detenido))?\\n\\n([\\s\\S]+)",
)

/** El aviso que hay en un mensaje; null si es normal. Lo que pide otro bot ocupa el sitio de un mensaje del usuario. */
fun readNotice(turn: SessionTurn): Notice? {
    val kind = NoticeKind.entries.find { turn.text.startsWith(it.icon) } ?: return null
    if (turn.role == "user" && kind != NoticeKind.MESSAGE) return null
    val (_, linked, id, plain, end, text) = HEAD.matchEntire(turn.text)?.destructured ?: return null
    return Notice(
        kind = kind,
        title = linked.ifEmpty { plain },
        sessionId = id.ifEmpty { null },
        end = end,
        text = text,
    )
}

/** El título de un aviso en una línea. Cuando un hilo contesta tras hablar con otros, el portátil manda «💬 Finanzas». */
fun noticeToast(title: String): String =
    if (title.startsWith(NoticeKind.MESSAGE.icon)) "«${title.removePrefix(NoticeKind.MESSAGE.icon).trim()}» ya te contestó" else title

private val NOTE = Regex("^\\[(?:Encargo desde la conversación (?:principal|de [^\\n]*?)|Tarea programada «[^\\n]*?») · [^\\]\\n]{1,60}] [\\s\\S]*?\\n\\n(?=\\S)")

/** Lo que se pidió en un encargo o en una tarea, sin la nota de trabajo que lleva delante para el modelo. */
fun shownRequest(text: String): String = NOTE.replaceFirst(text, "")

/**
 * Lo que espera al usuario en una conversación. También lo de quienes trabajan para ella (en la principal, todos), para
 * poder contestar sin salir del hilo. Con cada cosa va quién lo pide (null si es de la propia conversación).
 */
fun <T> pendingFor(all: Collection<T>, chatId: String?, errands: List<ErrandView>, sessionOf: (T) -> String): List<Pair<T, String?>> =
    all.mapNotNull { item ->
        val session = sessionOf(item)
        when {
            chatId == null -> null
            session == chatId -> item to null
            else -> errands.find { it.chat == session && (chatId == MAIN_ID || it.bot?.from == chatId) }
                ?.let { item to "${if (it.byBot) "Bot" else "Encargo"} · ${it.title}" }
        }
    }
