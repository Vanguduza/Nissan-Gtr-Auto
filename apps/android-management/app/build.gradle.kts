import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
}

fun localProp(name: String): String {
    val local = Properties()
    val f = rootProject.file("local.properties")
    if (f.exists()) {
        f.inputStream().use { local.load(it) }
    }
    return local.getProperty(name)
        ?: (project.findProperty(name) as? String)
        ?: System.getenv(name)
        ?: if (name == "rpc.forceFake") System.getenv("RPC_FORCE_FAKE").orEmpty() else ""
}

android {
    namespace = "co.zw.nissangtr.management"
    compileSdk = 36

    defaultConfig {
        // Flavors override applicationId (L1: tablet ≠ phone).
        applicationId = "co.zw.nissangtr.management"
        minSdk = 26
        targetSdk = 36
        versionCode = 1
        versionName = "0.1.0-scaffold"
        // Placeholders — set via local.properties / CI; never commit real keys.
        // Blank by default. Only set the explicit enrolled HTTPS sync origin.
        val syncOrigin = localProp("GTR_SYNC_PUBLIC_URL").trim()
        require(syncOrigin.isEmpty() || (syncOrigin.matches(Regex("https://[a-z0-9-]+[.]nissangtrauto[.]co[.]zw")) &&
            syncOrigin != "https://api.nissangtrauto.co.zw")) { "Invalid management sync origin" }
        buildConfigField("String", "GTR_SYNC_PUBLIC_URL", "\"$syncOrigin\"")
        buildConfigField("String", "SUPABASE_URL", "\"${localProp("SUPABASE_URL")}\"")
        buildConfigField("String", "SUPABASE_ANON_KEY", "\"${localProp("SUPABASE_ANON_KEY")}\"")
        buildConfigField(
            "boolean",
            "RPC_FORCE_FAKE",
            localProp("rpc.forceFake").equals("true", ignoreCase = true).toString(),
        )
        buildConfigField(
            "String",
            "DELIVERY_SUPPORT_PHONE",
            "\"${localProp("DELIVERY_SUPPORT_PHONE")}\"",
        )
    }

    flavorDimensions += "formFactor"
    productFlavors {
        create("phone") {
            dimension = "formFactor"
            // Portable management — keep historic package id (no DO / Lock Task).
            applicationId = "co.zw.nissangtr.management"
            buildConfigField("boolean", "IS_TABLET_KIOSK", "false")
            resValue("string", "app_name", "GTR Management")
        }
        create("tablet") {
            dimension = "formFactor"
            applicationId = "co.zw.nissangtr.management.tablet"
            buildConfigField("boolean", "IS_TABLET_KIOSK", "true")
            resValue("string", "app_name", "GTR POS Kiosk")
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro",
            )
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    buildFeatures {
        compose = true
        buildConfig = true
    }
}

val verifyCanonicalPosLineage by tasks.registering(Exec::class) {
    group = "verification"
    description = "Refuse POS APK/AAB builds from stale or superseded repository lineage."
    val repoRoot = rootProject.projectDir.parentFile.parentFile
    workingDir(repoRoot)
    val isWindows = System.getProperty("os.name").lowercase().contains("windows")
    if (isWindows) {
        commandLine("py", "-3", "scripts/project_truth_guard.py", "release-check", "--app", "pos-android")
    } else {
        commandLine("python3", "scripts/project_truth_guard.py", "release-check", "--app", "pos-android")
    }
}

tasks.configureEach {
    if (name.startsWith("assemble", ignoreCase = true) || name.startsWith("bundle", ignoreCase = true)) {
        dependsOn(verifyCanonicalPosLineage)
    }
}

dependencies {
    implementation("org.jetbrains.kotlinx:kotlinx-serialization-json:1.7.3")
    implementation(project(":core:rpc"))
    implementation(project(":core:sync-cache"))
    implementation(project(":android-ui"))
    implementation(project(":feature:auth"))
    implementation(project(":feature:kiosk"))
    implementation(project(":feature:pos"))
    implementation(project(":feature:pos-domain"))
    implementation(project(":feature:pos-data"))
    implementation(project(":feature:pos-ui"))
    implementation(project(":pos-design"))
    implementation(project(":feature:warehouse"))
    implementation(project(":feature:dispatch"))
    implementation(project(":feature:hr"))
    implementation(project(":feature:chat"))
    implementation(project(":feature:procurement"))
    implementation(project(":feature:credit"))
    implementation(project(":feature:fleet"))
    implementation(project(":qr-scanner"))
    implementation(project(":card-terminal"))
    implementation(project(":escpos-printer"))
    implementation(project(":biometric-photo"))

    val composeBom = platform("androidx.compose:compose-bom:2024.06.00")
    implementation(composeBom)
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.material:material-icons-extended")
    implementation("androidx.compose.ui:ui-tooling-preview")
    implementation("androidx.activity:activity-compose:1.9.0")
    implementation("androidx.lifecycle:lifecycle-viewmodel-compose:2.8.3")
    implementation("androidx.lifecycle:lifecycle-runtime-compose:2.8.3")
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.datastore:datastore-preferences:1.1.1")
    debugImplementation("androidx.compose.ui:ui-tooling")
    testImplementation("junit:junit:4.13.2")
}

// Shared, fail-closed signing/configuration gate for every production variant.
extra["androidReleaseApp"] = "management-android"
apply(from = rootProject.file("../../scripts/android-release.gradle"))

// Typed Kotlin compiler options: compatible with Kotlin 2.2 and 2.3.
tasks.withType<org.jetbrains.kotlin.gradle.tasks.KotlinCompile>().configureEach {
    compilerOptions.jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17)
}
