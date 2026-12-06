param(
    [string]$OutPath = ''
)

$ErrorActionPreference = 'Stop'

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$repoRoot = Split-Path -Parent (Split-Path -Parent $scriptDir)
$logoPng = Join-Path $repoRoot 'assets\logo\logo_64.png'
$iconPath = Join-Path $scriptDir 'penelope.ico'
$manifestPath = Join-Path $scriptDir 'app.manifest'
$sourceCs = Join-Path $scriptDir 'Program.cs'
if ([string]::IsNullOrWhiteSpace($OutPath)) {
    $OutPath = Join-Path $scriptDir 'Penelope Control Panel.exe'
}

$csc = 'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path -LiteralPath $csc)) {
    throw "csc.exe not found at $csc"
}

# wrap 64x64 png inside a standard single-image ico container
if (Test-Path -LiteralPath $logoPng) {
    $pngBytes = [System.IO.File]::ReadAllBytes($logoPng)
    $ms = New-Object System.IO.MemoryStream
    $bw = New-Object System.IO.BinaryWriter($ms)
    $bw.Write([UInt16]0)
    $bw.Write([UInt16]1)
    $bw.Write([UInt16]1)
    $bw.Write([Byte]64)
    $bw.Write([Byte]64)
    $bw.Write([Byte]0)
    $bw.Write([Byte]0)
    $bw.Write([UInt16]1)
    $bw.Write([UInt16]32)
    $bw.Write([UInt32]$pngBytes.Length)
    $bw.Write([UInt32]22)
    $bw.Write($pngBytes)
    $bw.Flush()
    [System.IO.File]::WriteAllBytes($iconPath, $ms.ToArray())
    $bw.Dispose()
    $ms.Dispose()
}

$outDir = Split-Path -Parent $OutPath
if (-not [string]::IsNullOrWhiteSpace($outDir) -and -not (Test-Path -LiteralPath $outDir)) {
    New-Item -ItemType Directory -Force -Path $outDir | Out-Null
}

$cscArgs = @(
    '/nologo',
    '/target:winexe',
    '/optimize+',
    '/warn:4',
    '/r:System.Windows.Forms.dll',
    '/r:System.Drawing.dll',
    '/r:System.Net.Http.dll',
    "/out:$OutPath"
)

if (Test-Path -LiteralPath $iconPath) {
    $cscArgs += "/win32icon:$iconPath"
}

if (Test-Path -LiteralPath $manifestPath) {
    $cscArgs += "/win32manifest:$manifestPath"
}

$cscArgs += $sourceCs

& $csc @cscArgs
if ($LASTEXITCODE -ne 0) {
    exit $LASTEXITCODE
}

$info = Get-Item -LiteralPath $OutPath
Write-Output ("Built: {0} ({1} KB)" -f $info.FullName, [math]::Round($info.Length / 1KB, 1))
