pluginManagement {
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}

dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        mavenCentral()
    }
}

rootProject.name = "gtr-android-management"
include(":app")
include(":core:rpc")
include(":core:sync-cache")
include(":feature:auth")
include(":feature:kiosk")
include(":feature:pos")
include(":feature:warehouse")
include(":feature:dispatch")
include(":feature:hr")
include(":feature:chat")
include(":feature:procurement")
include(":feature:credit")
include(":feature:fleet")

// Shared GTR Material3 theme (packages/ui brand-tokens.json)
include(":android-ui")
project(":android-ui").projectDir =
    file("../../packages/android-ui")

// POS Clean Rebuild Architecture Modules (§10.1)
include(":pos-design")
project(":pos-design").projectDir =
    file("../../packages/pos-design")
include(":feature:pos-domain")
include(":feature:pos-data")
include(":feature:pos-ui")
include(":benchmark")

// Bridge-First — consume only; impl lives under bridges/
// location-tracker intentionally NOT included — driver GPS producer is
// apps/android-delivery only. Management is staff view/subscribe.
include(":card-terminal")
project(":card-terminal").projectDir =
    file("../../bridges/android/card-terminal")
include(":qr-scanner")
project(":qr-scanner").projectDir =
    file("../../bridges/android/qr-scanner")
include(":escpos-printer")
project(":escpos-printer").projectDir =
    file("../../bridges/android/escpos-printer")
// HR onboarding profile photo (CameraX) — Bridge-First; Compose wizard in :feature:hr.
include(":biometric-photo")
project(":biometric-photo").projectDir =
    file("../../bridges/android/biometric-photo")
