# Compila o MonitorClaude.exe (sem instalar nada: usa o csc do .NET Framework que vem no Windows)
# e cria os atalhos "Monitor do Claude" no Menu Iniciar e na Inicializacao do Windows.
# Uso: powershell -ExecutionPolicy Bypass -File exe\build.ps1 [-SemAtalhos]
param([switch]$SemAtalhos)
$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$root = Split-Path -Parent $here
$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$sma = [System.Management.Automation.PSObject].Assembly.Location
$out = Join-Path $root 'MonitorClaude.exe'
$ico = Join-Path $root 'app.ico'
if (-not (Test-Path $ico)) { & node (Join-Path $root 'extension\gen-icons.mjs') }

# o exe em uso nao pode ser sobrescrito: renomeia o antigo (apagado no proximo build)
Get-ChildItem $root -Filter 'MonitorClaude.exe.old*' -ErrorAction SilentlyContinue | ForEach-Object { try { Remove-Item $_.FullName -Force } catch { $null = $_ } }
if (Test-Path $out) { try { Remove-Item $out -Force } catch { Rename-Item $out ("MonitorClaude.exe.old" + (Get-Date -Format 'HHmmss')) } }

& $csc /nologo /target:winexe /optimize+ /platform:anycpu "/out:$out" "/win32icon:$ico" `
  "/reference:$sma" /reference:System.Windows.Forms.dll /reference:System.Core.dll `
  (Join-Path $here 'MonitorClaude.cs')
if ($LASTEXITCODE -ne 0) { throw "csc falhou ($LASTEXITCODE)" }
"compilado: $out"

if ($SemAtalhos) { return }
$sh = New-Object -ComObject WScript.Shell
$menu = Join-Path ([Environment]::GetFolderPath('Programs')) 'Monitor do Claude.lnk'
$ini = Join-Path ([Environment]::GetFolderPath('Startup')) 'Monitor do Claude.lnk'
foreach ($lnk in @($menu, $ini)) {
  $l = $sh.CreateShortcut($lnk)
  $l.TargetPath = $out; $l.WorkingDirectory = $root; $l.IconLocation = "$out,0"
  $l.Description = 'Chats do Claude Code: quem esta trabalhando, quem terminou, afazeres e fila'
  $l.Save()
  "atalho: $lnk"
}
