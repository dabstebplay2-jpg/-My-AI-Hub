param(
    [string]$Executable = (Join-Path $PSScriptRoot '..\src-tauri\target\release\DabsteB.exe')
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$expectedIcon = [System.Drawing.Icon]::new((Join-Path $PSScriptRoot '..\src-tauri\icons\icon.ico'), 32, 32)
$actualIcon = [System.Drawing.Icon]::ExtractAssociatedIcon((Resolve-Path -LiteralPath $Executable).Path)
$expected = $expectedIcon.ToBitmap()
$actual = $actualIcon.ToBitmap()
try {
    if ($actual.Size -ne $expected.Size) { throw 'Embedded icon dimensions differ from the brand ICO.' }
    $differentPixels = 0
    for ($y = 0; $y -lt $actual.Height; $y++) {
        for ($x = 0; $x -lt $actual.Width; $x++) {
            if ($actual.GetPixel($x, $y).ToArgb() -ne $expected.GetPixel($x, $y).ToArgb()) { $differentPixels++ }
        }
    }
    if ($differentPixels -ne 0) { throw "Embedded Windows icon differs from the brand ICO: $differentPixels pixels." }
    Write-Output 'Windows executable icon matches the brand ICO.'
} finally {
    $actual.Dispose()
    $expected.Dispose()
    $actualIcon.Dispose()
    $expectedIcon.Dispose()
}
