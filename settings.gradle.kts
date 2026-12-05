// 仓库顺序原则：国内镜像优先，但「Google 镜像必须排在第一位」。
//
// 踩过的坑：maven.aliyun.com/repository/gradle-plugin 只代理 Gradle Plugin Portal，
// 不含 Google 的构件（com.android.tools:* 在它上面是 404），且该镜像偶发 502。
// 一旦它排在首位并返回 5xx，Gradle 会把这个仓库在本次构建内直接标记为 disabled，
// 之后所有构件解析连锁失败——报错却指向毫不相干的 kotlin-reflect。
// 所以：google 镜像打头，gradle-plugin 压到最后只作 Plugin Portal 的兜底。

pluginManagement {
    repositories {
        // AGP 及其所有 com.android.tools:* 都只有 Google 系仓库才有。
        // 必须加 content 过滤：否则 Gradle 会拿这个镜像去请求 Maven Central 的构件，
        // 它返回 404/502（如 com.sun.istack:istack-commons），5xx 还会让 Gradle
        // 在本次构建内禁用该仓库，导致后续连 Google 构件一起解析失败。
        maven {
            url = uri("https://maven.aliyun.com/repository/google")
            content {
                includeGroupByRegex("com\\.android(\\..*)?")
                includeGroupByRegex("com\\.google\\.android\\..*")
                includeGroupByRegex("androidx\\..*")
                includeGroupByRegex("com\\.google\\.testing\\.platform")
            }
        }
        // kotlin plugin marker、kotlin-reflect、jaxb 等在 Maven Central
        maven {
            url = uri("https://maven.aliyun.com/repository/public")
            content {
                excludeGroupByRegex("com\\.android(\\..*)?")
                excludeGroupByRegex("androidx\\..*")
            }
        }
        maven { url = uri("https://mirrors.cloud.tencent.com/nexus/repository/maven-public/") }
        google()
        mavenCentral()
        // 只兜底 Plugin Portal 独有的插件，放最后，出问题也不影响主流程
        maven { url = uri("https://maven.aliyun.com/repository/gradle-plugin") }
        gradlePluginPortal()
    }
}

dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.PREFER_SETTINGS)
    repositories {
        maven {
            url = uri("https://maven.aliyun.com/repository/google")
            content {
                includeGroupByRegex("com\\.android(\\..*)?")
                includeGroupByRegex("com\\.google\\.android\\..*")
                includeGroupByRegex("androidx\\..*")
                includeGroupByRegex("com\\.google\\.testing\\.platform")
            }
        }
        maven {
            url = uri("https://maven.aliyun.com/repository/public")
            content {
                excludeGroupByRegex("com\\.android(\\..*)?")
                excludeGroupByRegex("androidx\\..*")
            }
        }
        maven { url = uri("https://mirrors.cloud.tencent.com/nexus/repository/maven-public/") }
        google()
        mavenCentral()
    }
}

rootProject.name = "QBank"
include(":app")
