# TutorAI Local installer for Windows.
#   irm https://yairbarak22.github.io/TutorAI/install.ps1 | iex
# Downloads tutorai.exe from the latest GitHub Release, checks it against the release's
# SHA256SUMS, installs it to %LOCALAPPDATA%\TutorAI, adds Start Menu and Desktop shortcuts,
# and opens TutorAI. No administrator rights needed. Uninstall: tutorai uninstall
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$Repo = 'yairbarak22/TutorAI'
$Base = if ($env:TUTORAI_RELEASE_BASE) { $env:TUTORAI_RELEASE_BASE } else { "https://github.com/$Repo/releases/latest/download" }
$Arch = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'arm64' } else { 'x64' }
$Asset = "tutorai-windows-$Arch.exe"
$Dir = Join-Path $env:LOCALAPPDATA 'TutorAI'
$Exe = Join-Path $Dir 'tutorai.exe'
$Tmp = Join-Path ([System.IO.Path]::GetTempPath()) ("tutorai-" + [guid]::NewGuid())
New-Item -ItemType Directory -Force -Path $Tmp | Out-Null

# Downloads a URL to a file; a file:// base (local test releases) is copied instead.
function Get-TutorAIFile([string]$Url, [string]$OutFile) {
  if ($Url -like 'file:*') { Copy-Item -Force ([uri]$Url).LocalPath $OutFile }
  else {
    # Retry dropped connections (unstable Wi-Fi) before giving up.
    for ($i = 1; ; $i++) {
      try { Invoke-WebRequest -UseBasicParsing -Uri $Url -OutFile $OutFile; return }
      catch {
        $status = if ($_.Exception.Response) { [int]$_.Exception.Response.StatusCode } else { 0 }
        if ($status -eq 404 -or $i -ge 5) { throw }
        Start-Sleep -Seconds 2
      }
    }
  }
}

try {
  Write-Host "Downloading TutorAI (windows, $Arch)..."
  try {
    Get-TutorAIFile "$Base/$Asset" (Join-Path $Tmp 'tutorai.exe')
  } catch {
    if ($_.Exception.Response -and [int]$_.Exception.Response.StatusCode -eq 404) {
      throw "no TutorAI release for $Asset was found yet. Use the browser version for now: https://yairbarak22.github.io/TutorAI/"
    }
    throw
  }
  Get-TutorAIFile "$Base/SHA256SUMS" (Join-Path $Tmp 'SHA256SUMS')

  $Line = Get-Content (Join-Path $Tmp 'SHA256SUMS') | ForEach-Object { $_.TrimEnd("`r") } | Where-Object { $_ -match "\s\*?$([regex]::Escape($Asset))$" } | Select-Object -First 1
  if (-not $Line) { throw "no checksum for $Asset" }
  $Want = ($Line -split '\s+')[0].ToLower()
  $Got = (Get-FileHash -Algorithm SHA256 (Join-Path $Tmp 'tutorai.exe')).Hash.ToLower()
  if ($Want -ne $Got) { throw 'checksum mismatch; the download is not the published file' }

  New-Item -ItemType Directory -Force -Path $Dir | Out-Null
  if (Test-Path $Exe) {
    & $Exe stop 2>$null | Out-Null
    # A running .exe can be renamed but not overwritten; the old copy is deleted on the next start.
    Remove-Item -Force "$Exe.old" -ErrorAction SilentlyContinue
    Rename-Item -Force $Exe "tutorai.exe.old"
  }
  Move-Item -Force (Join-Path $Tmp 'tutorai.exe') $Exe
  try { Get-TutorAIFile "$Base/icon.ico" (Join-Path $Dir 'icon.ico') } catch {}

  # Shortcuts in the Start Menu and on the Desktop. A shortcut that can't be saved (e.g. a
  # Desktop in OneDrive under a non-English name) is only a warning: the install goes on.
  $StartLnk = Join-Path ([Environment]::GetFolderPath('Programs')) 'TutorAI.lnk'
  $DesktopLnk = Join-Path ([Environment]::GetFolderPath('Desktop')) 'TutorAI.lnk'
  $StartOk = $false
  $DesktopOk = $false
  function New-TutorAIShortcut([string]$Path) {
    $Link = (New-Object -ComObject WScript.Shell).CreateShortcut($Path)
    $Link.TargetPath = $Exe
    $Link.Arguments = 'open'
    $Link.WindowStyle = 7
    $Link.Description = 'TutorAI study companion'
    if (Test-Path (Join-Path $Dir 'icon.ico')) { $Link.IconLocation = (Join-Path $Dir 'icon.ico') }
    $Link.Save()
  }
  try { New-TutorAIShortcut $StartLnk; $StartOk = $true }
  catch { Write-Warning "Could not create the Start Menu shortcut: $($_.Exception.Message)" }
  try { New-TutorAIShortcut $DesktopLnk; $DesktopOk = $true }
  catch {
    $DesktopError = $_.Exception.Message
    # Fallback: copy the Start Menu shortcut, which works where WScript.Shell can't save.
    if ($StartOk) {
      try { Copy-Item -Force -LiteralPath $StartLnk -Destination $DesktopLnk; $DesktopOk = $true } catch { $DesktopError = $_.Exception.Message }
    }
    if (-not $DesktopOk) { Write-Warning "Could not create the Desktop shortcut: $DesktopError" }
  }

  # The tutorai command in new terminals (user PATH, no admin).
  $UserPath = [Environment]::GetEnvironmentVariable('Path', 'User')
  if (-not ($UserPath -split ';' | Where-Object { $_ -eq $Dir })) {
    [Environment]::SetEnvironmentVariable('Path', (($UserPath, $Dir) | Where-Object { $_ }) -join ';', 'User')
  }

  Write-Host ''
  Write-Host 'TutorAI is installed.'
  if ($StartOk -or $DesktopOk) {
    $Where = @(if ($DesktopOk) { 'on your Desktop' }; if ($StartOk) { 'in the Start menu' }) -join ' or '
    Write-Host "  To open it later: the TutorAI icon $Where."
  } else {
    Write-Host '  To open it later: run "tutorai open" in a new terminal.'
  }
  Write-Host '  When you are done: just close the browser. TutorAI stops by itself after 15 minutes without use.'
  Write-Host 'Opening TutorAI in your browser...'
  if ($env:TUTORAI_NO_OPEN -ne '1') { & $Exe open }
} catch {
  # No `exit`: under `irm | iex` it would close the student's PowerShell window with the message.
  Write-Host "TutorAI install failed: $($_.Exception.Message)" -ForegroundColor Red
  return
} finally {
  Remove-Item -Recurse -Force $Tmp -ErrorAction SilentlyContinue
}
