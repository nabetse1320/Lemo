import groovy.json.JsonSlurper

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.plugin.compose")
    id("org.jetbrains.kotlin.plugin.serialization")
}

android {
    namespace = "app.lemo.android"
    compileSdk = 36

    defaultConfig {
        applicationId = "app.lemo.android"
        minSdk = 26
        targetSdk = 36
        versionCode = 46
        versionName = "0.20.0"

        // Avisos por FCM: lo que haría el plugin google-services. El archivo se descarga de la consola de
        // Firebase y no va en Git; sin él la app compila igual y usa la conexión permanente.
        val firebase = file("google-services.json")
        if (firebase.exists()) {
            fun Any?.at(vararg path: Any): Any? = path.fold(this) { node, key ->
                if (key is Int) (node as List<*>)[key] else (node as Map<*, *>)[key]
            }
            val json: Any? = JsonSlurper().parse(firebase)
            val client = (json.at("client") as List<*>).first {
                it.at("client_info", "android_client_info", "package_name") == applicationId
            }
            resValue("string", "google_app_id", client.at("client_info", "mobilesdk_app_id").toString())
            resValue("string", "google_api_key", client.at("api_key", 0, "current_key").toString())
            resValue("string", "gcm_defaultSenderId", json.at("project_info", "project_number").toString())
            resValue("string", "project_id", json.at("project_info", "project_id").toString())
        }
    }

    // La release se firma con el certificado de depuración de esta máquina (~/.android/debug.keystore),
    // el mismo de los APK ya entregados: así se instala encima sin desinstalar ni volver a emparejar.
    // Otra clave: -Plemo.keystore=… (o la variable LEMO_KEYSTORE) y sus compañeras.
    signingConfigs {
        create("entrega") {
            val debug = getByName("debug")
            fun ajuste(propiedad: String, variable: String): String? =
                providers.gradleProperty(propiedad).orElse(providers.environmentVariable(variable))
                    .orNull?.takeIf { it.isNotBlank() }
            storeFile = ajuste("lemo.keystore", "LEMO_KEYSTORE")?.let { rootProject.file(it) } ?: debug.storeFile
            storePassword = ajuste("lemo.keystorePassword", "LEMO_KEYSTORE_PASSWORD") ?: debug.storePassword
            keyAlias = ajuste("lemo.keyAlias", "LEMO_KEY_ALIAS") ?: debug.keyAlias
            keyPassword = ajuste("lemo.keyPassword", "LEMO_KEY_PASSWORD") ?: debug.keyPassword
        }
    }

    buildTypes {
        release {
            // Sin depuración (el valor por defecto): la app guarda el token del portátil y controla
            // el teléfono. R8 quita el código y los recursos que no se usan.
            isMinifyEnabled = true
            isShrinkResources = true
            signingConfig = signingConfigs.getByName("entrega")
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    buildFeatures {
        compose = true
        resValues = true
    }

    testOptions {
        unitTests.isReturnDefaultValues = false
    }
}

// La caché local de Gradle (D:\Dev\Gradle) guarda algunas librerías solo en su variante concreta
// (-android / -jvm) y no con el módulo raíz que piden los POM. Estas sustituciones hacen que la
// compilación funcione con --offline usando exactamente lo que hay en caché.
configurations.all {
    exclude(group = "androidx.compose.material", module = "material-ripple")
    resolutionStrategy.dependencySubstitution {
        substitute(module("androidx.compose.material:material-ripple"))
            .using(module("androidx.compose.material:material-ripple-android:1.8.2"))
        substitute(module("com.squareup.okio:okio")).using(module("com.squareup.okio:okio-jvm:3.9.1"))
        substitute(module("androidx.tracing:tracing")).using(module("androidx.tracing:tracing-android:1.3.0"))
        // listenablefuture 1.0 no está en la caché y el stub vacío 9999.0 deja sin la clase
        // ListenableFuture (profileinstaller y concurrent-futures la usan: la app se cerraba al
        // abrir). Guava -android la trae de verdad.
        substitute(module("com.google.guava:listenablefuture"))
            .using(module("com.google.guava:guava:31.1-android"))
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.activity:activity-compose:1.11.0")

    implementation("androidx.compose.runtime:runtime-android:1.9.4")
    implementation("androidx.compose.ui:ui-android:1.9.0")
    implementation("androidx.compose.foundation:foundation-android:1.9.0")
    implementation("androidx.compose.material3:material3-android:1.3.2")
    implementation("androidx.compose.material:material-ripple-android:1.8.2")
    implementation("androidx.compose.material:material-icons-core-android:1.6.0")

    implementation("androidx.lifecycle:lifecycle-runtime-ktx-android:2.9.4")
    implementation("androidx.lifecycle:lifecycle-runtime-compose-android:2.9.4")
    implementation("androidx.lifecycle:lifecycle-viewmodel-compose-android:2.9.4")
    implementation("androidx.lifecycle:lifecycle-process:2.9.4")

    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    implementation("com.squareup.okhttp3:okhttp-sse:4.12.0")
    implementation("org.jetbrains.kotlinx:kotlinx-serialization-json:1.7.3")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0")
    // Escáner del QR de emparejamiento (trae zxing-core de forma transitiva).
    implementation("com.journeyapps:zxing-android-embedded:4.3.0")

    // Avisos por FCM (push/), sin Analytics.
    implementation("com.google.firebase:firebase-messaging:23.4.0")
    // Los servicios de Google traen fragment 1.0, que no se lleva bien con los permisos de activity-compose.
    implementation("androidx.fragment:fragment:1.8.9")

    testImplementation("junit:junit:4.13.2")
}
