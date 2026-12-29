import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

// 版本号默认值；CI 里 tag 构建用 -PversionName=x.y.z -PversionCode=n 覆盖
val versionNameOverride = providers.gradleProperty("versionName").orNull?.removePrefix("v")
val versionCodeOverride = providers.gradleProperty("versionCode").orNull?.toIntOrNull()

// release 签名：优先 keystore.properties（本地），其次环境变量（CI 密钥）
// 两者都没有时 release 退回 debug 签名，保证 CI 产物可直接安装
val keystoreProperties = Properties().apply {
    val file = rootProject.file("keystore.properties")
    if (file.exists()) file.inputStream().use { load(it) }
}

fun secretOrNull(envName: String, propName: String): String? =
    (System.getenv(envName) ?: keystoreProperties.getProperty(propName))?.takeIf { it.isNotBlank() }

val releaseStoreFile = secretOrNull("QBANK_KEYSTORE_FILE", "storeFile")
val hasReleaseKeystore = releaseStoreFile != null && file(releaseStoreFile).exists()

// 云备份凭证：两家网盘开放平台的应用信息（AppKey / SecretKey）。
// 与签名同一套取法——keystore.properties 或环境变量，都不进版本库。
// 留空也能用：App 内「云备份 → 应用凭证」可以手填，换密钥不必重新编译。
val baiduAppKey = secretOrNull("QBANK_BAIDU_APPKEY", "baiduAppKey") ?: ""
val baiduSecretKey = secretOrNull("QBANK_BAIDU_SECRETKEY", "baiduSecretKey") ?: ""
val tianyiAppKey = secretOrNull("QBANK_TIANYI_APPKEY", "tianyiAppKey") ?: ""
val tianyiAppSecret = secretOrNull("QBANK_TIANYI_APPSECRET", "tianyiAppSecret") ?: ""
if (!hasReleaseKeystore) {
    logger.lifecycle("未找到 release 签名密钥（keystore.properties 或 QBANK_KEYSTORE_* 环境变量），release 构建将使用 debug 签名")
}

android {
    namespace = "com.lytree.qbank"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.lytree.qbank"
        minSdk = 24
        targetSdk = 35
        versionCode = versionCodeOverride ?: 179
        versionName = versionNameOverride ?: "1.12.4"
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"

        // 云端凭证编进 BuildConfig；空串表示未配置，运行时回落到 App 内手填的值
        buildConfigField("String", "BAIDU_APP_KEY", "\"$baiduAppKey\"")
        buildConfigField("String", "BAIDU_SECRET_KEY", "\"$baiduSecretKey\"")
        buildConfigField("String", "TIANYI_APP_KEY", "\"$tianyiAppKey\"")
        buildConfigField("String", "TIANYI_APP_SECRET", "\"$tianyiAppSecret\"")
    }

    testOptions {
        animationsDisabled = true
        unitTests.isIncludeAndroidResources = true
        unitTests.all { test ->
            test.systemProperty("qbank.workspaceRoot", rootProject.projectDir.absolutePath)
            // Robolectric 默认 repo1 在 CI 共享出口发生 HTTP 429；使用 Maven Central 官方规范主机。
            test.systemProperty("robolectric.dependency.repo.url",
                providers.systemProperty("robolectric.dependency.repo.url").orElse("https://repo.maven.apache.org/maven2").get())
        }
    }

    // 静态检查：CI 里跑 `lintDebug`，error 直接让构建失败，warning 用 baseline 冻结。
    // baseline 只装「当前接受的技术债」，之后新引入的问题会照常报出来 —— 这样才能当门禁用，
    // 而不是每次都刷 300 多条历史警告、谁都不看。
    // 新增问题确认要暂时接受时，跑 `./gradlew updateLintBaseline` 并提交 lint-baseline.xml。
    lint {
        baseline = file("lint-baseline.xml")
        abortOnError = true
        checkDependencies = false
        htmlReport = true
        textReport = true
    }

    signingConfigs {
        if (hasReleaseKeystore) {
            create("release") {
                storeFile = file(releaseStoreFile!!)
                storePassword = secretOrNull("QBANK_KEYSTORE_PASSWORD", "storePassword")
                keyAlias = secretOrNull("QBANK_KEY_ALIAS", "keyAlias")
                keyPassword = secretOrNull("QBANK_KEY_PASSWORD", "keyPassword")
            }
        }
    }

    buildTypes {
        release {
            // R8：压缩 + 混淆 + 资源裁剪。keep 规则只保留真正被反射访问的成员，见 proguard-rules.pro
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            signingConfig = if (hasReleaseKeystore) {
                signingConfigs.getByName("release")
            } else {
                signingConfigs.getByName("debug")
            }
        }
        debug {
            isMinifyEnabled = false
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_21
        targetCompatibility = JavaVersion.VERSION_21
        // ReviewScheduler 用 java.time 做本地时区到期计算；minSdk 24 需要脱糖才能运行。
        isCoreLibraryDesugaringEnabled = true
    }

    kotlinOptions {
        jvmTarget = "21"
    }

    // 政治页只使用导图，大纲库仍供 Web 和服务端使用。
    sourceSets["main"].assets.srcDir("../assets/shared")
    // P0 visual feasibility fixture is instrumented-test-only (never in production APK).
    sourceSets["androidTest"].assets.srcDir("../tools/experiments/visual-review-p0/assets")
    androidResources.ignoreAssetsPatterns.addAll(listOf("recite_library.json", "recite_common.json", "recite_mindmap.json"))

    buildFeatures {
        viewBinding = true
        buildConfig = true
    }

    packaging {
        resources.excludes += setOf("META-INF/*.kotlin_module", "META-INF/DEPENDENCIES")
    }
}

dependencies {
    coreLibraryDesugaring("com.android.tools:desugar_jdk_libs:2.1.5")
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("com.google.android.material:material:1.12.0")
    implementation("androidx.constraintlayout:constraintlayout:2.1.4")
    implementation("androidx.recyclerview:recyclerview:1.3.2")
    implementation("androidx.swiperefreshlayout:swiperefreshlayout:1.1.0")
    implementation("androidx.viewpager2:viewpager2:1.1.0")
    implementation("androidx.activity:activity-ktx:1.9.3")
    implementation("androidx.fragment:fragment-ktx:1.8.5")
    implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.8.7")
    implementation("androidx.lifecycle:lifecycle-viewmodel-ktx:2.8.7")
    implementation("androidx.documentfile:documentfile:1.0.1")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0")

    // 原生公式渲染（shiroha-quiz 同款 RaTeX）：TeX → ReplacementSpan，纯本地排版，不依赖 WebView
    implementation("io.github.erweixin:ratex-android:0.1.15")

    // 服务端 RaTeX 生成的 SVG 在端上二次显示：纯路径解码，不执行脚本，不用 WebView
    implementation("com.caverock:androidsvg-aar:1.4")

    // Excel 解析（XlsxReader）走 XmlPullParserFactory，JVM 侧需要 kxml2 提供实现；
    // 导入器核心逻辑不碰 Android API，用 JVM 单元测试跑最快
    testImplementation("junit:junit:4.13.2")
    testImplementation("net.sf.kxml:kxml2:2.3.0")
    testImplementation("org.json:json:20240303")
    testImplementation("org.robolectric:robolectric:4.14.1")

    androidTestImplementation("androidx.test.ext:junit:1.2.1")
    androidTestImplementation("androidx.test:runner:1.6.2")
    androidTestImplementation("androidx.test:rules:1.6.1")
    androidTestImplementation("androidx.test.uiautomator:uiautomator:2.3.0")
}
