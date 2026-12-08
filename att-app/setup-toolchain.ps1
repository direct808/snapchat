#Requires -Version 5
<#
  Тулчейн для att-app: JDK 17 + Android cmdline-tools + platform-tools +
  platforms;android-34 + build-tools;34.0.0 в %LOCALAPPDATA%\Android.
  (gradle/AGP не нужны — сборка через build.ps1: javac/d8/aapt2/apksigner.)

  Запуск:  powershell -ExecutionPolicy Bypass -File setup-toolchain.ps1
#>
$ErrorActionPreference = "Stop"
$A = "$env:LOCALAPPDATA\Android"
New-Item -ItemType Directory -Force -Path $A | Out-Null

# --- JDK 17 (Temurin) ---
if (-not (Test-Path "$A\jdk-17\bin\javac.exe")) {
    if (-not (Test-Path "$A\jdk17.zip")) {
        Write-Host "== скачиваю Temurin JDK 17 =="
        curl.exe -sSL -o "$A\jdk17.zip" "https://api.adoptium.net/v3/binary/latest/17/ga/windows/x64/jdk/hotspot/normal/eclipse"
    }
    Write-Host "== распаковываю JDK 17 =="
    if (Test-Path "$A\jdk-tmp") { Remove-Item "$A\jdk-tmp" -Recurse -Force }
    Expand-Archive "$A\jdk17.zip" -DestinationPath "$A\jdk-tmp" -Force
    $inner = Get-ChildItem "$A\jdk-tmp" -Directory | Select-Object -First 1
    Move-Item $inner.FullName "$A\jdk-17"
    Remove-Item "$A\jdk-tmp" -Recurse -Force
} else {
    Write-Host "== JDK 17 уже есть =="
}

# --- Android cmdline-tools ---
$sdk = "$A\Sdk"
if (-not (Test-Path "$sdk\cmdline-tools\latest\bin\sdkmanager.bat")) {
    if (-not (Test-Path "$A\cmdline-tools.zip")) {
        Write-Host "== скачиваю cmdline-tools =="
        curl.exe -sSL -o "$A\cmdline-tools.zip" "https://dl.google.com/android/repository/commandlinetools-win-11076708_latest.zip"
    }
    Write-Host "== распаковываю cmdline-tools =="
    if (Test-Path "$A\sdk-tmp") { Remove-Item "$A\sdk-tmp" -Recurse -Force }
    Expand-Archive "$A\cmdline-tools.zip" -DestinationPath "$A\sdk-tmp" -Force
    New-Item -ItemType Directory -Force -Path "$sdk\cmdline-tools" | Out-Null
    Move-Item "$A\sdk-tmp\cmdline-tools" "$sdk\cmdline-tools\latest"
    Remove-Item "$A\sdk-tmp" -Recurse -Force
} else {
    Write-Host "== cmdline-tools уже есть =="
}

# --- SDK-пакеты ---
$env:JAVA_HOME = "$A\jdk-17"
$sm = "$sdk\cmdline-tools\latest\bin\sdkmanager.bat"

$need = @()
if (-not (Test-Path "$sdk\platform-tools\adb.exe")) { $need += "platform-tools" }
if (-not (Test-Path "$sdk\platforms\android-34\android.jar")) { $need += "platforms;android-34" }
if (-not (Test-Path "$sdk\build-tools\34.0.0\aapt2.exe")) { $need += "build-tools;34.0.0" }

if ($need.Count -gt 0) {
    Write-Host "== лицензии =="
    $licenses = 1..12 | ForEach-Object { "y" }
    $licenses | & $sm --sdk_root=$sdk --licenses 2>&1 | Select-Object -Last 3 | Write-Host

    Write-Host "== пакеты: $($need -join ', ') =="
    & $sm --sdk_root=$sdk @need
    if ($LASTEXITCODE -ne 0) { throw "sdkmanager failed" }
} else {
    Write-Host "== SDK-пакеты уже установлены =="
}

Write-Host ""
Write-Host "JAVA_HOME = $env:JAVA_HOME"
Write-Host "SDK       = $sdk"
& "$sdk\platform-tools\adb.exe" version
