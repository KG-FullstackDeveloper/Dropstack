$ErrorActionPreference = 'Stop'
$projectRoot = (Get-Location).Path
if ((Split-Path $projectRoot -Leaf) -eq 'client') { $projectRoot = Split-Path $projectRoot -Parent }
$target = Join-Path $projectRoot 'client\src\pages\admin\AdvancedSettings.tsx'
if (-not (Test-Path -LiteralPath $target)) { throw "Cannot find $target. Run from custom-ecommerce or its client folder." }
$content = [System.IO.File]::ReadAllText($target)
if ($content -match '(?m)^\s*Businesses\s*:') { Write-Host 'Already fixed. No changes needed.' -ForegroundColor Green; exit 0 }
$pattern = '(?ms)^  Integrations:\s*\{\s*title:\s*"Integrations",\s*description:\s*"Configure connected services\.",\s*icon:\s*<Database size=\{20\} /> ,?\s*\},'
$match = [regex]::Match($content, $pattern)
if (-not $match.Success) {
  $pattern = '(?ms)^  Integrations:\s*\{\s*title:\s*"Integrations",\s*description:\s*"Configure connected services\.",\s*icon:\s*<Database size=\{20\} />\s*,?\s*\},'
  $match = [regex]::Match($content, $pattern)
}
if (-not $match.Success) { throw 'Could not locate the expected Integrations entry. No files were changed.' }
$entry = @'
  Businesses: {
    title: "My Businesses",
    description: "Activate and manage the businesses connected to your account.",
    icon: <Store size={20} />,
  },
'@
$updated = $content.Insert($match.Index + $match.Length, "`r`n" + $entry.TrimEnd("`r", "`n"))
$backupDir = Join-Path $projectRoot ('dropstack-backup-settings-build-' + (Get-Date -Format 'yyyyMMdd-HHmmss'))
New-Item -ItemType Directory -Path $backupDir | Out-Null
Copy-Item -LiteralPath $target -Destination (Join-Path $backupDir 'AdvancedSettings.tsx')
[System.IO.File]::WriteAllText($target, $updated, (New-Object System.Text.UTF8Encoding($false)))
Write-Host 'Fixed AdvancedSettings.tsx.' -ForegroundColor Green
Write-Host "Backup created: $backupDir"
