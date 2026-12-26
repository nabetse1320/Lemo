package app.lemo.android.protocol

import java.text.Normalizer
import kotlinx.serialization.Serializable

// Grupos: una conversación sin fin con varios bots, la misma en el PC y en el móvil (ver
// src/shared/groups.ts). Puro, sin Android.

const val MIN_MEMBERS = 2
const val MAX_MEMBERS = 6
const val MAX_GROUP_NAME = 40
const val MAX_GROUP_INSTRUCTIONS = 3000

/** Sin nombrar a nadie: contestan todos los que tengan algo que decir, o solo el último que habló. */
const val REPLIES_ALL = "all"
const val REPLIES_NAMED = "named"

@Serializable
data class Group(
    /** Vacío: uno nuevo, sin guardar. */
    val id: String = "",
    val name: String = "",
    /** Ids de sus bots, en el orden en que hablan. */
    val members: List<String> = emptyList(),
    /** De qué va. Puede estar vacío. */
    val instructions: String = "",
    val replies: String = REPLIES_ALL,
    val createdAt: Long = 0L,
    val updatedAt: Long = 0L,
)

/** Un grupo y cómo va su conversación. */
@Serializable
data class GroupEntry(val group: Group, val session: SessionSummary)

private val GROUP_ID = Regex("grupo-[a-z0-9]{6}")

fun isGroupId(id: String?): Boolean = id != null && GROUP_ID.matches(id)

/** Los que siguen existiendo, en su orden. */
fun Group.membersOf(bots: List<Bot>): List<Bot> = members.mapNotNull { id -> bots.find { it.id == id } }

/** «Ana, Luis y Eva». */
fun joinNames(bots: List<Bot>): String =
    if (bots.size < 2) bots.joinToString { it.name } else bots.dropLast(1).joinToString { it.name } + " y " + bots.last().name

/** Pone al día la conversación de un grupo en la lista. */
@JvmName("groupsWithSession")
fun List<GroupEntry>.withSession(session: SessionSummary): List<GroupEntry> =
    map { if (it.group.id == session.id && session.updatedAt >= it.session.updatedAt) it.copy(session = session) else it }
        .sortedByDescending { it.session.updatedAt }

/** Quién dice algo en un grupo. El bot puede haberse borrado. */
data class Who(val id: String, val name: String)

private val SPEAKER = Regex("^🗣 \\[([^\\]\\n]{1,80})\\]\\(lemo://chat/(bot-[a-z0-9]{6})\\)\\n\\n")

/** Quién dijo un mensaje guardado de un grupo y qué dijo, sin la línea que lo dice. */
fun readSpeaker(text: String): Pair<Who?, String> {
    val head = SPEAKER.find(text) ?: return null to text
    return Who(head.groupValues[2], head.groupValues[1]) to text.substring(head.range.last + 1)
}

/** «Finanzas: …», para un aviso o la lista. */
fun withSpeakerName(text: String): String {
    val (who, said) = readSpeaker(text)
    return if (who == null) text else "${who.name}: $said"
}

/** Los nombres que casan con la @ que se está escribiendo; `from` es donde empieza el nombre. */
data class Mention(val from: Int, val names: List<String>) {
    /** El texto con el nombre completo y dónde queda el cursor. */
    fun complete(text: String, caret: Int, name: String): Pair<String, Int> {
        val start = text.substring(0, from) + name + " "
        return start + text.substring(caret).removePrefix(" ") to start.length
    }
}

const val EVERYONE = "todos"

private val MARKS = Regex("\\p{M}+")
private val TYPING = Regex("(?:^|[^\\p{L}\\p{N}])@([\\p{L}\\p{N}][\\p{L}\\p{N} ]{0,39}|)$")

private fun plain(text: String): String = MARKS.replace(Normalizer.normalize(text, Normalizer.Form.NFD), "").lowercase()

/** `also`: otro nombre que se puede poner, además de los de esos bots. */
fun mentionAt(text: String, caret: Int, bots: List<Bot>, also: String? = null): Mention? {
    val typed = (TYPING.find(text.take(caret)) ?: return null).groupValues[1]
    val start = plain(typed)
    val names = (bots.map { it.name } + listOfNotNull(also)).filter { plain(it).startsWith(start) && plain(it) != start }
    return if (names.isEmpty()) null else Mention(caret - typed.length, names)
}
