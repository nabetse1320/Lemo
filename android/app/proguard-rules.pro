# Reglas propias de R8 para la release. Las de Android y las librerías (kotlinx-serialization, OkHttp,
# coroutines, AndroidX…) ya vienen con ellas, y aapt2 conserva lo que nombran el manifiesto y los
# layouts; el resultado completo queda en build/outputs/mapping/release/configuration.txt.

# Números de línea para leer los errores con el mapping.txt de esa versión (retrace). El nombre del
# archivo se sustituye por «SourceFile»: el mapping lo recupera.
-keepattributes SourceFile,LineNumberTable
-renamesourcefileattribute SourceFile

# PhoneAgent manda e.javaClass.simpleName cuando falla una orden en el teléfono: sin esto llegaría
# «Falló en el teléfono (a1)». Solo conserva los nombres; lo que no se usa se sigue quitando.
-keepnames class * extends java.lang.Throwable
