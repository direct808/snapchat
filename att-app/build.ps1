#Requires -Version 5
<#
  Сборка att-oracle.apk без gradle: javac → d8 → aapt2 link → jar → zipalign → apksigner.
  Предусловие: JDK 17 + Android SDK (platform-tools, platforms;android-34, build-tools;34.0.0)
  в %LOCALAPPDATA%\Android (ставит setup-toolchain.ps1).

  Запуск:  powershell -ExecutionPolicy Bypass -File build.ps1
  Результат: att-app\att-oracle.apk
#>
param(
    [string]$SdkRoot = "$env:LOCALAPPDATA\Android\Sdk",
    [string]$JdkHome = "$env:LOCALAPPDATA\Android\jdk-17",
    [string]$BtVersion = "34.0.0",
    [string]$Platform = "android-34",
    [string]$Out = "$PSScriptRoot\att-oracle.apk"
)
$ErrorActionPreference = "Stop"

$bt = Join-Path $SdkRoot "build-tools\$BtVersion"
$androidJar = Join-Path $SdkRoot "platforms\$Platform\android.jar"
$src = Join-Path $PSScriptRoot "app\src\main"
$build = Join-Path $PSScriptRoot "build"

foreach ($p in @($JdkHome, $bt, $androidJar)) {
    if (-not (Test-Path $p)) { throw "не найдено: $p (запусти setup-toolchain.ps1)" }
}

if (Test-Path $build) { Remove-Item $build -Recurse -Force }
New-Item -ItemType Directory -Force -Path "$build\classes", "$build\stage" | Out-Null

Write-Host "== 1/6 javac =="
$javaFiles = Get-ChildItem -Recurse (Join-Path $src "java") -Filter *.java | ForEach-Object { $_.FullName }
& "$JdkHome\bin\javac.exe" -source 8 -target 8 -Xlint:-options -encoding UTF-8 `
    -bootclasspath $androidJar -d "$build\classes" $javaFiles
if ($LASTEXITCODE -ne 0) { throw "javac failed" }

Write-Host "== 2/6 d8 (dex) =="
$classFiles = Get-ChildItem -Recurse "$build\classes" -Filter *.class | ForEach-Object { $_.FullName }
& "$JdkHome\bin\java.exe" -cp "$bt\lib\d8.jar" com.android.tools.r8.D8 `
    --min-api 24 --lib $androidJar --output "$build" $classFiles
if ($LASTEXITCODE -ne 0) { throw "d8 failed" }
if (-not (Test-Path "$build\classes.dex")) { throw "classes.dex not produced" }

Write-Host "== 3/6 aapt2 link (manifest only) =="
& "$bt\aapt2.exe" link -o "$build\app.unsigned.apk" -I $androidJar `
    --manifest (Join-Path $src "AndroidManifest.xml") `
    --min-sdk-version 24 --target-sdk-version 34 `--version-code 1 --version-name 1.0
if ($LASTEXITCODE -ne 0) { throw "aapt2 link failed" }

Write-Host "== 4/6 pack dex + jni libs =="
$jniSrc = Join-Path $src "jniLibs"
if (Test-Path $jniSrc) {
    New-Item -ItemType Directory -Force -Path "$build\stage\lib" | Out-Null
    Copy-Item -Recurse (Join-Path $jniSrc "*") "$build\stage\lib\"
    Push-Location "$build\stage"
    & "$JdkHome\bin\jar.exe" uf0 "$build\app.unsigned.apk" -C "$build\stage" lib
    Pop-Location
    if ($LASTEXITCODE -ne 0) { throw "jar (jni) failed" }
}
& "$JdkHome\bin\jar.exe" uf0 "$build\app.unsigned.apk" -C "$build" classes.dex
if ($LASTEXITCODE -ne 0) { throw "jar (dex) failed" }

Write-Host "== 5/6 zipalign =="
& "$bt\zipalign.exe" -f 4 "$build\app.unsigned.apk" "$build\app.aligned.apk"
if ($LASTEXITCODE -ne 0) { throw "zipalign failed" }

Write-Host "== 6/6 sign =="
$ks = Join-Path $PSScriptRoot ".debug.keystore"
if (-not (Test-Path $ks)) {
    & "$JdkHome\bin\keytool.exe" -genkeypair -v -keystore $ks -storepass android `
        -alias androiddebugkey -keypass android -dname "CN=Android Debug,O=Android,C=US" `
        -keyalg RSA -keysize 2048 -validity 10000 | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "keytool failed" }
}
& "$JdkHome\bin\java.exe" -jar "$bt\lib\apksigner.jar" sign `
    --ks $ks --ks-pass pass:android --key-pass pass:android `
    --out $Out "$build\app.aligned.apk"
if ($LASTEXITCODE -ne 0) { throw "apksigner failed" }

& "$JdkHome\bin\java.exe" -jar "$bt\lib\apksigner.jar" verify $Out
if ($LASTEXITCODE -ne 0) { throw "apksigner verify failed" }

Write-Host ""
Write-Host "OK → $Out"
Write-Host "Установка:  adb install -r `"$Out`""
Write-Host "Запуск:     adb shell am start -n com.snap.attoracle/xaif.MainActivity"
