package app.lemo.android.ui

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.path
import androidx.compose.ui.unit.dp

/**
 * Iconos que no están en material-icons-core (la caché local no tiene el paquete extendido).
 * Se dibujan con trazos y rellenos sencillos en un viewport de 24x24.
 */
object LemoIcons {
    val Mic: ImageVector by lazy {
        icon("Mic") {
            path(fill = SolidColor(Color.Black)) {
                moveTo(9f, 5f)
                arcTo(3f, 3f, 0f, false, true, 15f, 5f)
                lineTo(15f, 11f)
                arcTo(3f, 3f, 0f, false, true, 9f, 11f)
                close()
            }
            path(stroke = SolidColor(Color.Black), strokeLineWidth = 2f, strokeLineCap = StrokeCap.Round) {
                moveTo(5f, 11f)
                arcTo(7f, 7f, 0f, false, false, 19f, 11f)
                moveTo(12f, 18f)
                lineTo(12f, 21f)
            }
        }
    }

    /** Clip de adjuntar. */
    val Attach: ImageVector by lazy {
        icon("Attach") {
            path(
                stroke = SolidColor(Color.Black),
                strokeLineWidth = 2f,
                strokeLineCap = StrokeCap.Round,
                strokeLineJoin = StrokeJoin.Round,
            ) {
                moveTo(20.5f, 11.5f)
                lineTo(12.4f, 19.6f)
                arcToRelative(5f, 5f, 0f, false, true, -7.1f, -7.1f)
                lineToRelative(8.5f, -8.5f)
                arcToRelative(3.3f, 3.3f, 0f, false, true, 4.7f, 4.7f)
                lineToRelative(-8.5f, 8.5f)
                arcToRelative(1.7f, 1.7f, 0f, false, true, -2.4f, -2.4f)
                lineToRelative(7.8f, -7.8f)
            }
        }
    }

    /** Bocadillo de una conversación. */
    val Chat: ImageVector by lazy {
        icon("Chat") {
            path(stroke = SolidColor(Color.Black), strokeLineWidth = 2f, strokeLineCap = StrokeCap.Round, strokeLineJoin = StrokeJoin.Round) {
                moveTo(8f, 4.5f)
                lineTo(16f, 4.5f)
                arcTo(4.5f, 4.5f, 0f, false, true, 20.5f, 9f)
                lineTo(20.5f, 12f)
                arcTo(4.5f, 4.5f, 0f, false, true, 16f, 16.5f)
                lineTo(11.5f, 16.5f)
                lineTo(7f, 20f)
                lineTo(7f, 16.4f)
                arcTo(4.5f, 4.5f, 0f, false, true, 3.5f, 12f)
                lineTo(3.5f, 9f)
                arcTo(4.5f, 4.5f, 0f, false, true, 8f, 4.5f)
                close()
            }
        }
    }

    val Stop: ImageVector by lazy {
        icon("Stop") {
            path(fill = SolidColor(Color.Black)) {
                moveTo(7f, 7f)
                lineTo(17f, 7f)
                lineTo(17f, 17f)
                lineTo(7f, 17f)
                close()
            }
        }
    }

    val VolumeUp: ImageVector by lazy {
        icon("VolumeUp") {
            path(fill = SolidColor(Color.Black)) {
                moveTo(3f, 9f)
                lineTo(7f, 9f)
                lineTo(12f, 5f)
                lineTo(12f, 19f)
                lineTo(7f, 15f)
                lineTo(3f, 15f)
                close()
            }
            path(stroke = SolidColor(Color.Black), strokeLineWidth = 2f, strokeLineCap = StrokeCap.Round) {
                moveTo(15.5f, 8.5f)
                arcTo(4f, 4f, 0f, false, true, 15.5f, 15.5f)
            }
        }
    }

    /** Monitor con su pie: la pantalla del portátil. */
    val Screen: ImageVector by lazy {
        icon("Screen") {
            path(stroke = SolidColor(Color.Black), strokeLineWidth = 2f, strokeLineCap = StrokeCap.Round, strokeLineJoin = StrokeJoin.Round) {
                moveTo(4.5f, 4f)
                lineTo(19.5f, 4f)
                arcToRelative(1.5f, 1.5f, 0f, false, true, 1.5f, 1.5f)
                lineTo(21f, 14.5f)
                arcToRelative(1.5f, 1.5f, 0f, false, true, -1.5f, 1.5f)
                lineTo(4.5f, 16f)
                arcToRelative(1.5f, 1.5f, 0f, false, true, -1.5f, -1.5f)
                lineTo(3f, 5.5f)
                arcToRelative(1.5f, 1.5f, 0f, false, true, 1.5f, -1.5f)
                close()
                moveTo(12f, 16f)
                lineTo(12f, 20f)
                moveTo(8f, 20f)
                lineTo(16f, 20f)
            }
        }
    }

    /** Documento con esquina doblada (tarjeta de archivo). */
    val File: ImageVector by lazy {
        icon("File") {
            path(stroke = SolidColor(Color.Black), strokeLineWidth = 1.8f, strokeLineCap = StrokeCap.Round) {
                moveTo(6f, 3f)
                lineTo(14f, 3f)
                lineTo(19f, 8f)
                lineTo(19f, 21f)
                lineTo(6f, 21f)
                close()
                moveTo(14f, 3f)
                lineTo(14f, 8f)
                lineTo(19f, 8f)
            }
        }
    }

    private fun icon(name: String, block: ImageVector.Builder.() -> Unit): ImageVector =
        ImageVector.Builder(
            name = name,
            defaultWidth = 24.dp,
            defaultHeight = 24.dp,
            viewportWidth = 24f,
            viewportHeight = 24f,
        ).apply(block).build()
}
