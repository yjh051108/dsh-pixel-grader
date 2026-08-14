# install-tesseract.ps1 — 一键直装本地 OCR（tesseract 便携版 + 中文语言包）
# 零依赖：下载 NSIS 安装包 → 7-Zip 静默解压（无需管理员）→ 下载 tessdata_fast 语言包
# 产物：C:\clip-tools\tesseract\（tesseract.exe + DLL + tessdata\chi_sim/eng/osd）
# 用法：powershell -ExecutionPolicy Bypass -File scripts\install-tesseract.ps1
$ErrorActionPreference = 'Stop'
$dest = 'C:\clip-tools\tesseract'
$dl = 'C:\clip-tools\ocr-dl'
$7zDir = 'C:\clip-tools\7z'

New-Item -ItemType Directory -Path $dl -Force | Out-Null

Write-Host '[1/4] 下载 tesseract 5.4.0 安装包…'
$setup = Join-Path $dl 'tesseract-setup.exe'
if (-not (Test-Path $setup)) {
  Invoke-WebRequest -Uri 'https://github.com/UB-Mannheim/tesseract/releases/download/v5.4.0.20240606/tesseract-ocr-w64-setup-5.4.0.20240606.exe' -OutFile $setup -UseBasicParsing
}

Write-Host '[2/4] 准备 7-Zip（解 NSIS 包用）…'
if (-not (Test-Path (Join-Path $7zDir '7z.exe'))) {
  $s = Join-Path $dl '7z-inst.exe'
  if (-not (Test-Path $s)) {
    Invoke-WebRequest -Uri 'https://www.7-zip.org/a/7z2409-x64.exe' -OutFile $s -UseBasicParsing
  }
  & $s '/S' "/D=$7zDir" | Out-Null
}
if (-not (Test-Path (Join-Path $7zDir '7z.exe'))) { throw '7-Zip 静默安装失败' }

Write-Host '[3/4] 解压 tesseract（免管理员）…'
& (Join-Path $7zDir '7z.exe') x $setup "-o$dest" -y | Out-Null

Write-Host '[4/4] 下载中文语言包（tessdata_fast）…'
Invoke-WebRequest -Uri 'https://github.com/tesseract-ocr/tessdata_fast/raw/main/chi_sim.traineddata' -OutFile (Join-Path $dest 'tessdata\chi_sim.traineddata') -UseBasicParsing

& (Join-Path $dest 'tesseract.exe') --version | Select-Object -First 1
& (Join-Path $dest 'tesseract.exe') --list-langs
Write-Host 'OK: tesseract 就绪（含 chi_sim/eng）→ pixel_ocr 可直接使用'
