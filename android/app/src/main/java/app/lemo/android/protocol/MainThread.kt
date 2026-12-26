package app.lemo.android.protocol

import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlinx.serialization.Serializable

// Conversaciones sin fin (la principal, las de los bots y las de los grupos): un hilo que no se acaba, el mismo en el PC
// y en el móvil (ver src/shared/main-thread.ts). Puro, sin Android.

const val MAIN_ID = "principal"
/** Con quién se habla en ella, como en la de un bot. */
const val MAIN_TITLE = "Lemo"

/** GET /v1/agent/main (con `thread`, la de un bot o un grupo): días enteros, en orden. */
@Serializable
data class MainPage(
    val messages: List<SessionTurn> = emptyList(),
    val files: List<SessionFileEntry> = emptyList(),
    /** Hay días anteriores: se piden con `before` = este valor. */
    val older: String? = null,
    val updatedAt: Long = 0L,
)

/** El día cambia a las 4:00, para no partir una noche (como en el portátil). */
private const val DAY_STARTS_AT = 4L

private val SPANISH = Locale.forLanguageTag("es-CO")
private val LONG_DAY = DateTimeFormatter.ofPattern("EEEE, d 'de' MMMM", SPANISH)
private val LONG_DAY_YEAR = DateTimeFormatter.ofPattern("EEEE, d 'de' MMMM 'de' yyyy", SPANISH)

private fun dateOf(at: Long, zone: ZoneId): LocalDate =
    Instant.ofEpochMilli(at).atZone(zone).toLocalDateTime().minusHours(DAY_STARTS_AT).toLocalDate()

/** El día de una hora, como «20261224». */
fun dayOf(at: Long, zone: ZoneId = ZoneId.systemDefault()): String = DateTimeFormatter.BASIC_ISO_DATE.format(dateOf(at, zone))

/** «Hoy», «Ayer» o la fecha, con el año si no es el actual. */
fun dayLabel(day: String, now: Long, zone: ZoneId = ZoneId.systemDefault()): String {
    val date = runCatching { LocalDate.parse(day, DateTimeFormatter.BASIC_ISO_DATE) }.getOrNull() ?: return day
    val today = dateOf(now, zone)
    return when {
        date == today -> "Hoy"
        date == today.minusDays(1) -> "Ayer"
        date.year == today.year -> LONG_DAY.format(date)
        else -> LONG_DAY_YEAR.format(date)
    }
}

/** Un día del hilo con lo suyo. */
data class MainDay(val day: String, val messages: List<SessionTurn>, val files: List<SessionFileEntry>)

/** Reparte una página en días. Una respuesta que pasa de las 4:00 se queda en el día de su petición. */
fun mainDays(messages: List<SessionTurn>, files: List<SessionFileEntry>, zone: ZoneId = ZoneId.systemDefault()): List<MainDay> {
    val starts = ArrayList<Pair<String, Int>>()
    messages.forEachIndexed { i, turn ->
        val day = dayOf(turn.at, zone)
        // Un aviso también empieza día: no contesta a nada de antes.
        if (starts.isEmpty() || (day > starts.last().first && (turn.role == "user" || readNotice(turn) != null))) starts += day to i
    }
    return starts.mapIndexed { n, (day, from) ->
        val next = starts.getOrNull(n + 1)?.second
        val since = if (n == 0) Long.MIN_VALUE else messages[from].at
        val until = next?.let { messages[it].at } ?: Long.MAX_VALUE
        MainDay(day, messages.subList(from, next ?: messages.size), files.filter { it.at >= since && it.at < until })
    }
}
