import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    id("com.android.library")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "app.raygun.audio"
    compileSdk = 37

    defaultConfig {
        minSdk = 24
        consumerProguardFiles("consumer-rules.pro")
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_1_8
        targetCompatibility = JavaVersion.VERSION_1_8
    }

    // Plain JVM tests of the pure parts (OutputRoutingTest); Android's classes answer defaults.
    testOptions {
        unitTests.isReturnDefaultValues = true
    }
}

// The video player's effect shaders, the same files the desktop player loads (PlayerEffectsGl).
androidComponents {
    onVariants { variant ->
        variant.sources.assets?.addStaticSourceDirectory("../../../apps/raygun/src/video/effects/glsl")
    }
}

kotlin {
    compilerOptions {
        jvmTarget = JvmTarget.JVM_1_8
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.16.0")
    implementation("androidx.appcompat:appcompat:1.7.1")
    implementation("androidx.media3:media3-exoplayer:1.11.1")
    implementation("androidx.media3:media3-session:1.11.1")
    // The video player (M38): stock controls, HLS and DASH streams.
    implementation("androidx.media3:media3-ui:1.11.1")
    implementation("androidx.media3:media3-exoplayer-hls:1.11.1")
    implementation("androidx.media3:media3-exoplayer-dash:1.11.1")
    // Video exports re-encoded to H.264 and AAC with the phone's own encoders (VideoConvert).
    implementation("androidx.media3:media3-transformer:1.11.1")
    // The video player's picture effects (PlayerEffectsGl, through ExoPlayer.setVideoEffects).
    implementation("androidx.media3:media3-effect:1.11.1")
    // The websites browser's page bridge and site scripts (document-start scripts, web messages).
    implementation("androidx.webkit:webkit:1.14.0")
    implementation(project(":tauri-android"))
    // Tauri's own JSON mapper, for the commands Rust runs without the activity (DirectCalls);
    // tauri-android ships it at run time.
    compileOnly("com.fasterxml.jackson.core:jackson-databind:2.15.3")
    testImplementation("junit:junit:4.13.2")
    // The real one: unit tests only get empty stand-ins of Android's.
    testImplementation("org.json:json:20240303")
}
