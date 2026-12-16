param(
  [string]$NodePath = (Get-Command node.exe).Source,
  [string]$Desktop = [Environment]::GetFolderPath("DesktopDirectory"),
  [string]$Programs = [Environment]::GetFolderPath("Programs")
)
$ErrorActionPreference = "Stop"
$root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot "..")).Path
$entry = Join-Path $root "dist\standalone\cli.js"
if (-not (Test-Path -LiteralPath $entry -PathType Leaf)) { throw "Run install.cmd first." }
$shell = New-Object -ComObject WScript.Shell
foreach ($folder in @($Desktop, $Programs)) {
  if (-not $folder) { throw "Cannot resolve shortcut directory" }
  New-Item -ItemType Directory -Path $folder -Force | Out-Null
  $link = Join-Path $folder "DashBear Literature.lnk"
  $shortcut = $shell.CreateShortcut($link)
  if ((Test-Path -LiteralPath $link) -and $shortcut.Description -ne "DashBear Literature standalone") {
    throw "Unmanaged shortcut: $link"
  }
  $shortcut.TargetPath = $NodePath
  $shortcut.Arguments = "`"$entry`" --open"
  $shortcut.WorkingDirectory = $root
  $shortcut.Description = "DashBear Literature standalone"
  $shortcut.Save()
  Write-Output "Shortcut created: $link"
}
