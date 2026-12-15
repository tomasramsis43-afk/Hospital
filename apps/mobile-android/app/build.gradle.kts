plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.android)
    alias(libs.plugins.kotlin.compose)
    alias(libs.plugins.kotlin.serialization)
}

android {
    namespace = "com.hospital.staff"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.hospital.staff"
        minSdk = 26
        targetSdk = 35
        versionCode = 1
        versionName = "1.0.0"
        // The address of the hospital server the app offers first. Staff can change it on the first screen.
        buildConfigField("String", "DEFAULT_SERVER_URL", "\"${project.findProperty("hospitalServerUrl") ?: ""}\"")
    }

    signingConfigs {
        // A release build is signed with the hospital's key when these four properties are given
        // (in ~/.gradle/gradle.properties or with -P); otherwise it is left unsigned.
        val storeFile = project.findProperty("hospitalStoreFile") as String?
        if (storeFile != null) {
            create("release") {
                this.storeFile = file(storeFile)
                storePassword = project.findProperty("hospitalStorePassword") as String?
                keyAlias = project.findProperty("hospitalKeyAlias") as String?
                keyPassword = project.findProperty("hospitalKeyPassword") as String?
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            signingConfigs.findByName("release")?.let { signingConfig = it }
        }
        debug {
            applicationIdSuffix = ".debug"
            versionNameSuffix = "-debug"
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
    buildFeatures {
        compose = true
        buildConfig = true
    }
    androidResources {
        generateLocaleConfig = true
    }
    testOptions {
        unitTests.isReturnDefaultValues = true
        unitTests.isIncludeAndroidResources = true
        unitTests.all { test ->
            // Screenshot tour of the real screens against a running hospital server (see README):
            // ./gradlew testDebugUnitTest --tests '*ScreenTour*' -PscreenshotServer=http://localhost:3000
            (project.findProperty("screenshotServer") as String?)?.let { test.systemProperty("hospital.screenshotServer", it) }
            (project.findProperty("screenshotPassword") as String?)?.let { test.systemProperty("hospital.screenshotPassword", it) }
            // Optional Maven mirror for the Android runtime Robolectric downloads at test time.
            (project.findProperty("robolectricRepo") as String?)?.let { test.systemProperty("robolectric.dependency.repo.url", it) }
            test.systemProperty("roborazzi.test.record", "true")
            test.systemProperty("hospital.screenshotDir", rootProject.file("docs/screenshots").absolutePath)
        }
    }
    packaging {
        resources.excludes += "/META-INF/{AL2.0,LGPL2.1}"
    }
}

dependencies {
    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.appcompat)
    implementation(libs.androidx.lifecycle.runtime.ktx)
    implementation(libs.androidx.lifecycle.runtime.compose)
    implementation(libs.androidx.lifecycle.viewmodel.compose)
    implementation(libs.androidx.lifecycle.process)
    implementation(libs.androidx.activity.compose)
    implementation(platform(libs.compose.bom))
    implementation(libs.compose.ui)
    implementation(libs.compose.ui.graphics)
    implementation(libs.compose.ui.tooling.preview)
    implementation(libs.compose.material3)
    implementation(libs.compose.material.icons)
    implementation(libs.navigation.compose)
    implementation(libs.kotlinx.serialization.json)
    implementation(libs.kotlinx.coroutines.android)
    implementation(libs.retrofit)
    implementation(libs.retrofit.kotlinx.serialization)
    implementation(libs.okhttp)
    implementation(libs.androidx.security.crypto)
    implementation(libs.androidx.biometric)
    implementation(libs.androidx.work.runtime)
    implementation(libs.camera.camera2)
    implementation(libs.camera.lifecycle)
    implementation(libs.camera.view)
    implementation(libs.mlkit.barcode)
    debugImplementation(libs.compose.ui.tooling)

    testImplementation(libs.junit)
    testImplementation(libs.kotlinx.coroutines.test)
    testImplementation(libs.okhttp.mockwebserver)
    testImplementation(libs.robolectric)
    testImplementation(libs.roborazzi)
    testImplementation(libs.roborazzi.compose)
    testImplementation(libs.androidx.test.core)
    testImplementation(platform(libs.compose.bom))
    testImplementation(libs.compose.ui.test.junit4)
    debugImplementation(libs.compose.ui.test.manifest)
}
