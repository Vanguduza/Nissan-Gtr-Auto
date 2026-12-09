plugins {
    id("com.android.library")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.serialization")
}

android {
    namespace = "co.zw.nissangtr.management.rpc"
    compileSdk = 34
    defaultConfig {
        minSdk = 26
    }
    buildFeatures { buildConfig = true }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-core:1.8.1")

    // supabase-kt 3.x (auth was gotrue-kt in 2.x) — api so feature modules see Auth/SessionStatus
    val supabaseBom = platform("io.github.jan-tennert.supabase:bom:3.1.1")
    api(supabaseBom)
    api("io.github.jan-tennert.supabase:postgrest-kt")
    api("io.github.jan-tennert.supabase:auth-kt")
    api("io.github.jan-tennert.supabase:functions-kt")
    implementation("io.ktor:ktor-client-okhttp:3.0.3")
    implementation("org.jetbrains.kotlinx:kotlinx-serialization-json:1.7.3")

    // Qualify the stable Sync Streams SDK without enabling a live connection.
    api("com.powersync:core:1.11.2")
    implementation("androidx.sqlite:sqlite-bundled:2.6.0")

    testImplementation("junit:junit:4.13.2")
}

// Typed Kotlin compiler options: compatible with Kotlin 2.2 and 2.3.
tasks.withType<org.jetbrains.kotlin.gradle.tasks.KotlinCompile>().configureEach {
    compilerOptions.jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17)
}
