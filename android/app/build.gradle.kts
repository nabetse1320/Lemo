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
        versionCode = 22
        versionName = "0.8.13"
    }

    buildTypes {
        release {
            isMinifyEnabled = false
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    buildFeatures {
        compose = true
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

    testImplementation("junit:junit:4.13.2")
}
