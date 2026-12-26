package app.lemo.android.ui

import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.ZonedDateTime
import java.time.format.DateTimeFormatter
import java.time.temporal.ChronoUnit
import java.util.Locale

// Fechas de la lista de conversaciones: el título de cada grupo y la hora corta de cada fila.

private val SPANISH = Locale.forLanguageTag("es-CO")
private val HOUR = DateTimeFormatter.ofPattern("HH:mm", SPANISH)
private val WEEKDAY = DateTimeFormatter.ofPattern("EEEE", SPANISH)
private val DAY = DateTimeFormatter.ofPattern("d MMM", SPANISH)
private val MONTH = DateTimeFormatter.ofPattern("LLLL", SPANISH)

private fun at(millis: Long, zone: ZoneId): ZonedDateTime = Instant.ofEpochMilli(millis).atZone(zone)

/** Días de calendario que han pasado (0 = hoy; también si el reloj del portátil va adelantado). */
private fun daysAgo(day: LocalDate, today: LocalDate): Long = ChronoUnit.DAYS.between(day, today).coerceAtLeast(0)

/** «Hoy», «Ayer», «Últimos 7 días», el mes («Noviembre») o, si es de otro año, «Noviembre de 2025». */
fun dateGroup(millis: Long, now: Long, zone: ZoneId = ZoneId.systemDefault()): String {
    if (millis <= 0L) return "Sin fecha"
    val day = at(millis, zone).toLocalDate()
    val today = at(now, zone).toLocalDate()
    return when (daysAgo(day, today)) {
        0L -> "Hoy"
        1L -> "Ayer"
        in 2L..6L -> "Últimos 7 días"
        else -> {
            val month = MONTH.format(day).replaceFirstChar { it.uppercase(SPANISH) }
            if (day.year == today.year) month else "$month de ${day.year}"
        }
    }
}

/** Dentro de su grupo: «ahora», «5 min», «15:20», «lunes» o «14 nov». */
fun rowTime(millis: Long, now: Long, zone: ZoneId = ZoneId.systemDefault()): String {
    if (millis <= 0L) return ""
    val time = at(millis, zone)
    val days = daysAgo(time.toLocalDate(), at(now, zone).toLocalDate())
    val minutes = (now - millis) / 60_000
    return when {
        minutes < 1 -> "ahora"
        minutes < 60 -> "$minutes min"
        days <= 1 -> HOUR.format(time)
        days <= 6 -> WEEKDAY.format(time)
        else -> DAY.format(time).replace(".", "")
    }
}
