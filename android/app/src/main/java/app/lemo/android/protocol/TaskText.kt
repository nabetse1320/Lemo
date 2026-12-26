package app.lemo.android.protocol

import java.util.Calendar

// Textos de las tareas, con el mismo wording que src/renderer/tasks-panel.ts del escritorio.
// Puros (sin Android): se prueban en la JVM.

private val WEEKDAYS_PLURAL = listOf("domingos", "lunes", "martes", "miércoles", "jueves", "viernes", "sábados")
private val WEEKDAYS_SHORT = listOf("dom", "lun", "mar", "mié", "jue", "vie", "sáb")
private val ONCE_AT = Regex("""(\d{4})-(\d{2})-(\d{2})T(\d{2}:\d{2})""")
private const val DAY_MS = 86_400_000L

/** Horario en español: «Una vez, el 12/12 a las 08:00», «Cada día a las 08:00», «Cada 30 min»… */
fun TaskSchedule.describe(): String {
    return when (kind) {
        "once" -> {
            val m = at?.let { ONCE_AT.matchEntire(it) }
            if (m != null) {
                "Una vez, el ${m.groupValues[3]}/${m.groupValues[2]} a las ${m.groupValues[4]}"
            } else {
                "Una vez"
            }
        }
        "daily" -> describeDaily(time.orEmpty(), days.orEmpty().sorted())
        "interval" -> describeInterval(minutes ?: return UNKNOWN_SCHEDULE)
        "watch" -> describeWatch()?.replaceFirstChar { it.uppercase() } ?: UNKNOWN_SCHEDULE
        else -> UNKNOWN_SCHEDULE
    }
}

private const val UNKNOWN_SCHEDULE = "Horario no reconocido"

/** Cada cuánto mira una vigilancia: «cada 15 min». */
fun TaskSchedule.describeEvery(): String? = minutes?.let { describeInterval(it).replaceFirstChar(Char::lowercase) }

/** Lo que se vigila, corto: el sitio, el nombre del archivo o de la carpeta, o el proceso. */
private fun watchName(watch: String, target: String): String = when (watch) {
    "web" -> target.substringAfter("://").substringBefore('?').substringBefore('#').removePrefix("www.").trimEnd('/')
    "process" -> if (target.isNotEmpty() && target.all { it.isDigit() }) "el proceso $target" else "«$target»"
    else -> target.split('/', '\\').lastOrNull { it.isNotEmpty() } ?: target
}

/** «cuando cambie ejemplo.com»: igual que src/shared/watch-text.ts del escritorio. */
private fun TaskSchedule.describeWatch(): String? {
    val kind = watch ?: return null
    val name = watchName(kind, target ?: return null)
    val wanted = text?.takeIf { it.isNotBlank() }
    return when (kind) {
        "web" -> when (event) {
            "down" -> "cuando deje de funcionar $name"
            "up" -> "cuando vuelva a funcionar $name"
            "appears" -> "cuando aparezca «${wanted.orEmpty()}» en $name"
            "disappears" -> "cuando desaparezca «${wanted.orEmpty()}» de $name"
            else -> if (wanted != null) "cuando cambie «$wanted» en $name" else "cuando cambie $name"
        }
        "folder" -> if (wanted != null) "cuando llegue un archivo «$wanted» a $name" else "cuando llegue un archivo a $name"
        "file" -> when (event) {
            "appears" -> if (wanted != null) "cuando salga «$wanted» en $name" else "cuando exista $name"
            "disappears" -> "cuando desaparezca $name"
            else -> "cuando cambie $name"
        }
        "process" -> "cuando termine $name"
        else -> null
    }
}

private fun describeDaily(time: String, days: List<Int>): String {
    // Sin días o con los siete: cada día.
    if (days.isEmpty() || days.size >= 7) return "Cada día a las $time"
    if (days == listOf(1, 2, 3, 4, 5)) return "De lunes a viernes a las $time"
    if (days == listOf(0, 6)) return "Sábados y domingos a las $time"
    val names = days.map { WEEKDAYS_PLURAL.getOrElse(it) { "?" } }
    val list = if (names.size == 1) {
        names[0]
    } else {
        names.dropLast(1).joinToString(", ") + " y " + names.last()
    }
    return "Los $list a las $time"
}

private fun describeInterval(m: Int): String = when {
    m % 1440 == 0 -> if (m == 1440) "Cada día" else "Cada ${m / 1440} días"
    m % 60 == 0 -> if (m == 60) "Cada hora" else "Cada ${m / 60} h"
    else -> "Cada $m min"
}

/**
 * Hora relativa a hoy, como en el escritorio: «hoy 08:00», «mañana 08:00», «ayer 08:00» o
 * «lun 14/12 08:00». Usa la zona horaria del móvil (el escritorio usa la del PC).
 */
fun relativeWhen(epochMs: Long, nowMs: Long): String {
    val d = Calendar.getInstance().apply { timeInMillis = epochMs }
    val time = "${pad2(d.get(Calendar.HOUR_OF_DAY))}:${pad2(d.get(Calendar.MINUTE))}"
    val diff = Math.round((dayStart(epochMs) - dayStart(nowMs)).toDouble() / DAY_MS)
    return when (diff) {
        0L -> "hoy $time"
        1L -> "mañana $time"
        -1L -> "ayer $time"
        else -> {
            val weekday = WEEKDAYS_SHORT[d.get(Calendar.DAY_OF_WEEK) - 1]
            "$weekday ${pad2(d.get(Calendar.DAY_OF_MONTH))}/${pad2(d.get(Calendar.MONTH) + 1)} $time"
        }
    }
}

/** Medianoche local del día de `ms`. */
private fun dayStart(ms: Long): Long = Calendar.getInstance().apply {
    timeInMillis = ms
    set(Calendar.HOUR_OF_DAY, 0)
    set(Calendar.MINUTE, 0)
    set(Calendar.SECOND, 0)
    set(Calendar.MILLISECOND, 0)
}.timeInMillis

private fun pad2(n: Int): String = n.toString().padStart(2, '0')
