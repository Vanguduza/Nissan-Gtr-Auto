import java.security.MessageDigest
import java.util.HexFormat

plugins {
    id("com.android.library")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
    id("io.github.takahirom.roborazzi")
    id("com.google.dagger.hilt.android")
    id("com.google.devtools.ksp")
}

// Robolectric 4.12.2's default SDK provider maps API 26 and 34 to these
// exact pre-instrumented artifacts. Resolve them once through Gradle rather
// than issuing concurrent Maven requests from each screenshot test process.
// Keep the same SDK selection and render assertions; a missing JAR fails setup.
// Separate configurations prevent Gradle's normal version-conflict resolution
// from collapsing two SDK JAR versions of the same Maven module into one.
val robolectricSdk26 = configurations.create("robolectricSdk26") {
    isCanBeConsumed = false
    isCanBeResolved = true
    isTransitive = false
}
val robolectricSdk34 = configurations.create("robolectricSdk34") {
    isCanBeConsumed = false
    isCanBeResolved = true
    isTransitive = false
}
val robolectricSdkDirectory = layout.buildDirectory.dir("robolectric-sdk-jars")
val prepareRobolectricSdkJars = tasks.register<Sync>("prepareRobolectricSdkJars") {
    from(robolectricSdk26, robolectricSdk34)
    into(robolectricSdkDirectory)
}


// Pins independently retrieved from Maven Central's exact artifact SHA-512
// sidecars. Validate even cached files before permitting the offline resolver.
val verifyRobolectricSdkJars = tasks.register("verifyRobolectricSdkJars") {
    dependsOn(prepareRobolectricSdkJars)
    inputs.dir(robolectricSdkDirectory)
    doLast {
        val hashes = mapOf(
            "android-all-instrumented-8.0.0_r4-robolectric-r1-i6.jar" to
                "e6be21b904269ea9b18e30bc4347282c5fd40301e1f57ddc85b244e6794de5ba74ab4d71891de0ad1a382d065197bae50a319618241ae2d5c37a3925d5a83136",
            "android-all-instrumented-14-robolectric-10818077-i6.jar" to
                "4aa8638a7819b49f23056f17ca345e9411043a5603fed385c18e3d92855494115ea018b8a60140ea54e78e4c5dfd0c28333f26a15c06c6e3a362462d37e77ac5",
        )
        val directory = robolectricSdkDirectory.get().asFile
        check(directory.listFiles()?.map { it.name }?.toSet() == hashes.keys) { "Unexpected Robolectric SDK inventory" }
        for ((name, expected) in hashes) {
            val digest = MessageDigest.getInstance("SHA-512")
            directory.resolve(name).inputStream().buffered().use { stream ->
                val buffer = ByteArray(1024 * 1024)
                while (true) {
                    val count = stream.read(buffer)
                    if (count < 0) break
                    digest.update(buffer, 0, count)
                }
            }
            check(HexFormat.of().formatHex(digest.digest()) == expected) { "Robolectric SDK checksum mismatch: $name" }
        }
    }
}

android {
    namespace = "co.zw.nissangtr.pos.ui"
    compileSdk = 36

    defaultConfig {
        minSdk = 26
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    buildFeatures {
        compose = true
    }

    testOptions {
        unitTests {
            isIncludeAndroidResources = true
            all {
                it.dependsOn(verifyRobolectricSdkJars)
                it.systemProperty("robolectric.offline", "true")
                it.systemProperty("robolectric.dependency.dir", robolectricSdkDirectory.get().asFile.absolutePath)
            }
        }
    }
}

dependencies {
    add(robolectricSdk26.name, "org.robolectric:android-all-instrumented:8.0.0_r4-robolectric-r1-i6")
    add(robolectricSdk34.name, "org.robolectric:android-all-instrumented:14-robolectric-10818077-i6")

    implementation(project(":pos-design"))
    implementation(project(":feature:pos-domain"))
    implementation(project(":feature:pos-data"))

    // Hilt DI (ARCH-02)
    implementation("com.google.dagger:hilt-android:2.57.2")
    ksp("com.google.dagger:hilt-compiler:2.57.2")

    val composeBom = platform("androidx.compose:compose-bom:2024.06.00")
    implementation(composeBom)
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.ui:ui-unit")
    implementation("androidx.compose.ui:ui-graphics")
    implementation("androidx.compose.ui:ui-text")
    implementation("androidx.compose.foundation:foundation")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.ui:ui-tooling-preview")
    implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.8.3")
    implementation("androidx.lifecycle:lifecycle-viewmodel-compose:2.8.3")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.8.1")
    // QR for hosted provider checkout pages (the customer scans it to pay on their phone).
    implementation("com.google.zxing:core:3.5.3")

    debugImplementation("androidx.compose.ui:ui-tooling")
    debugImplementation("androidx.compose.ui:ui-test-manifest")

    testImplementation("org.jetbrains.kotlinx:kotlinx-serialization-json:1.6.3")
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.jetbrains.kotlinx:kotlinx-coroutines-test:1.8.1")
    testImplementation("androidx.compose.ui:ui-test-junit4")
    testImplementation("org.robolectric:robolectric:4.12.2")
    testImplementation("io.github.takahirom.roborazzi:roborazzi:1.26.0")
    testImplementation("io.github.takahirom.roborazzi:roborazzi-compose:1.26.0")
    testImplementation("io.github.takahirom.roborazzi:roborazzi-junit-rule:1.26.0")
}

// Typed Kotlin compiler options: compatible with Kotlin 2.2 and 2.3.
tasks.withType<org.jetbrains.kotlin.gradle.tasks.KotlinCompile>().configureEach {
    compilerOptions.jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17)
}
