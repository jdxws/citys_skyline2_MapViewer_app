$ErrorActionPreference = 'Stop'
$src = Join-Path $PSScriptRoot '..\skylens-desktop-source\app'
$dst = Join-Path $PSScriptRoot 'web'
if (-not (Test-Path (Join-Path $src 'index.html'))) {
    throw "Source web app not found: $src"
}
if (Test-Path $dst) {
    Remove-Item -Path $dst -Recurse -Force
}
Copy-Item -Path $src -Destination $dst -Recurse -Force

# Cities: Skylines II automatically indexes every *.mjs file inside a mod folder
# as a Cohtml in-game UIModuleAsset, which crashes the game's main-menu UI loader
# if browser ES modules keep the .mjs extension. Rename bundled web .mjs files to .js
# and update browser module specifiers (browsers determine ES modules via MIME + type="module").
$mjsFiles = Get-ChildItem -Path $dst -Recurse -File -Filter '*.mjs'
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
foreach ($f in $mjsFiles) {
    $newPath = [System.IO.Path]::ChangeExtension($f.FullName, '.js')
    Move-Item -Path $f.FullName -Destination $newPath -Force
}

$rewriteTargets = @(
    (Join-Path $dst 'index.html'),
    (Join-Path $dst 'insights.js')
) + (Get-ChildItem -Path (Join-Path $dst 'export') -File -Filter '*.js' | Select-Object -ExpandProperty FullName)

foreach ($target in $rewriteTargets) {
    if (-not (Test-Path $target)) { continue }
    $content = [System.IO.File]::ReadAllText($target, [System.Text.Encoding]::UTF8)
    $updated = [System.Text.RegularExpressions.Regex]::Replace(
        $content,
        '(\./(?:export/)?[A-Za-z0-9._-]+)\.mjs(?=[''"`])',
        '$1.js'
    )
    if ($updated -ne $content) {
        [System.IO.File]::WriteAllText($target, $updated, $utf8NoBom)
    }
}

$remaining = Get-ChildItem -Path $dst -Recurse -File -Filter '*.mjs'
if ($remaining.Count -gt 0) {
    throw "Unexpected .mjs files remain in mod web root: $($remaining.FullName -join ', ')"
}
Write-Host "Synced web assets from $src to $dst (converted $($mjsFiles.Count) .mjs files to .js for CS2 compatibility)"
