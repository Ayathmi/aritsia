plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("com.chaquo.python")
}

val includeAllAbis = (project.findProperty("abi")?.toString() ?: "") == "all"
val envBuildPython = System.getenv("CHAQUOPY_BUILD_PYTHON")?.takeIf { it.isNotBlank() }
val localBuildPythonWin = rootProject.file("../tmp/android-build-python/python/python.exe")
val localBuildPythonUnix = rootProject.file("../tmp/android-build-python/python/bin/python3")
val localPsdToolsWheel = rootProject.file("../tmp/android-wheels/psd_tools-1.27.0-py3-none-any.whl")

// Automatically sync versionName & versionCode from root package.json
val rootPkgFile = rootProject.file("../package.json")
val pkgVersion = if (rootPkgFile.exists()) {
    Regex("\"version\"\\s*:\\s*\"([^\"]+)\"").find(rootPkgFile.readText())?.groupValues?.get(1) ?: "1.0.12"
} else {
    "1.0.12"
}
val pkgParts = pkgVersion.split(".").map { it.filter(Char::isDigit).toIntOrNull() ?: 0 }
val computedVersionCode = (pkgParts.getOrElse(0) { 1 } * 10000) + (pkgParts.getOrElse(1) { 0 } * 100) + pkgParts.getOrElse(2) { 12 }

val releaseKeystorePath = System.getenv("ARITSIA_KEYSTORE_PATH")?.takeIf { it.isNotBlank() }
val hasReleaseSigning = releaseKeystorePath != null && file(releaseKeystorePath).exists()

android {
    namespace = "com.aritsia.client"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.aritsia.client"
        minSdk = 29
        targetSdk = 35
        versionCode = computedVersionCode
        versionName = pkgVersion

        ndk {
            if (includeAllAbis) {
                abiFilters += listOf("arm64-v8a", "x86_64")
            } else {
                // Physical modern Android devices (Oppo Pad Mini, Vivo X100s, etc.)
                abiFilters += listOf("arm64-v8a")
            }
        }
    }

    signingConfigs {
        if (hasReleaseSigning) {
            create("release") {
                storeFile = file(releaseKeystorePath!!)
                storePassword = System.getenv("ARITSIA_KEYSTORE_PASSWORD") ?: ""
                keyAlias = System.getenv("ARITSIA_KEY_ALIAS") ?: ""
                keyPassword = System.getenv("ARITSIA_KEY_PASSWORD") ?: ""
            }
        }
    }

    buildTypes {
        debug {
            isMinifyEnabled = false
            isDebuggable = true
        }
        release {
            isMinifyEnabled = false
            signingConfig = if (hasReleaseSigning) {
                signingConfigs.getByName("release")
            } else {
                // Fallback to debug keystore when CI release signing secrets are not yet configured
                // so the release APK remains directly installable on Android devices.
                signingConfigs.getByName("debug")
            }
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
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
        buildConfig = true
    }

    packaging {
        jniLibs {
            useLegacyPackaging = false
        }
    }
}

chaquopy {
    defaultConfig {
        version = "3.13"
        when {
            envBuildPython != null -> buildPython(envBuildPython)
            localBuildPythonWin.exists() -> buildPython(localBuildPythonWin.absolutePath)
            localBuildPythonUnix.exists() -> buildPython(localBuildPythonUnix.absolutePath)
            else -> buildPython("python3.13")
        }

        pip {
            // Note: psd-tools 1.27+ requires attrs, Pillow, numpy (scipy/aggdraw are optional extras).
            // Uses pure-Python RLE fallback wheel built by scripts/prepare-android-psd-tools.ps1.
            // Also bundles Office doc engines: python-docx, openpyxl, python-pptx, xlrd, olefile (+ lxml 5.3.0).
            install("attrs>=23.0.0")
            install("Pillow==11.0.0")
            install("numpy==1.26.2")
            install("lxml==5.3.0")
            install("python-docx>=1.1.2")
            install("openpyxl>=3.1.5")
            install("python-pptx>=1.0.2")
            install("xlrd>=2.0.1")
            install("olefile>=0.47")
            install("pypdf==6.20.0")
            if (localPsdToolsWheel.exists()) {
                install(localPsdToolsWheel.absolutePath)
            } else {
                install("psd-tools>=1.10.0")
            }
        }
    }
    sourceSets {
        getByName("main") {
            srcDir(rootProject.file("../python"))
        }
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("androidx.activity:activity-ktx:1.9.3")
    implementation("androidx.webkit:webkit:1.12.1")
    implementation("androidx.documentfile:documentfile:1.0.1")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
}
