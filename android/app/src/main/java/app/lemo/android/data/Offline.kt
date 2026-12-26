package app.lemo.android.data

/** Por qué no hay conexión, para avisar de que lo que se ve puede no estar al día. */
enum class Offline { NONE, NO_INTERNET, HOST_DOWN }

/** Mientras se reintenta se mantiene lo anterior: si no, el aviso parpadearía en cada intento. */
fun nextOffline(previous: Offline, link: LinkState): Offline = when (link) {
    LinkState.NoNetwork -> Offline.NO_INTERNET
    is LinkState.Retrying -> Offline.HOST_DOWN
    LinkState.Connecting -> previous
    LinkState.Live, LinkState.Stopped -> Offline.NONE
}
