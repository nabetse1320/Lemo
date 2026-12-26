package app.lemo.android.protocol

import kotlinx.serialization.Serializable

// Bots: cada uno se dedica a una cosa y tiene su propia conversación sin fin, la misma en el PC y en
// el móvil (ver src/shared/bots.ts). Puro, sin Android.

const val MAX_BOT_NAME = 40
const val MAX_BOT_INSTRUCTIONS = 6000

val BOT_COLORS = listOf("#3b82f6", "#0d9488", "#16a34a", "#ca8a04", "#ea580c", "#dc2626", "#db2777", "#7c3aed")

/** Razonamiento que se puede fijar en un bot. */
val BOT_EFFORTS = listOf("low", "medium", "high", "xhigh", "max")

@Serializable
data class Bot(
    /** Vacío: uno nuevo, sin guardar. */
    val id: String = "",
    val name: String = "",
    val color: String = "",
    /** Una de FACES. Sin elegir, la que le toca por su id (faceFor). */
    val face: String? = null,
    val instructions: String = "",
    /** Sin proveedor, trabaja con el mismo modelo que Lemo. */
    val provider: String? = null,
    val model: String? = null,
    val vision: Boolean? = null,
    val effort: String? = null,
    val createdAt: Long = 0L,
    val updatedAt: Long = 0L,
)

/** Un bot y cómo va su conversación. */
@Serializable
data class BotEntry(val bot: Bot, val session: SessionSummary)

/** GET /v1/agent/bots: del último con el que se habló al que más tiempo lleva. */
@Serializable
data class AgentBotsResponse(
    val items: List<BotEntry> = emptyList(),
    /** null: el portátil es anterior a los grupos. */
    val groups: List<GroupEntry>? = null,
)

private val BOT_ID = Regex("bot-[a-z0-9]{6}")

fun isBotId(id: String?): Boolean = id != null && BOT_ID.matches(id)

private val APART_CHAT = Regex("(bot-[a-z0-9]{6})-(?:tarea-[a-z0-9]{10}|encargo-[a-z0-9]{1,12}-[a-z0-9]{6})")

/** De qué bot es una conversación: la suya o una que él lleva aparte. */
fun botIn(id: String?): String? = if (isBotId(id)) id else id?.let { APART_CHAT.matchEntire(it)?.groupValues?.get(1) }

/** Conversación sin fin: la principal, la de un bot o la de un grupo. */
fun isThread(id: String?): Boolean = id == MAIN_ID || isBotId(id) || isGroupId(id)

/** Conversación normal: ni sin fin, ni un encargo, ni lo que un bot lleva aparte. */
fun isPlainChat(id: String?): Boolean = id != null && !isThread(id) && botIn(id) == null && !id.startsWith("encargo-")

/** Por dónde volver con «Atrás» al abrir `to` desde un enlace de `from`, a la que se llegó por `trail`. */
fun trailTo(to: String, from: String?, trail: List<String>): List<String> =
    (if (from != null && (isThread(from) || isPlainChat(from))) trail + from else trail).takeWhile { it != to }

/** El color menos usado, para uno nuevo. */
fun freeBotColor(bots: List<Bot>): String = BOT_COLORS.minBy { color -> bots.count { it.color == color } }

/** Pone al día la conversación de un bot en la lista. */
fun List<BotEntry>.withSession(session: SessionSummary): List<BotEntry> =
    map { if (it.bot.id == session.id && session.updatedAt >= it.session.updatedAt) it.copy(session = session) else it }
        .sortedByDescending { it.session.updatedAt }
