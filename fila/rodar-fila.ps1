# Ponto de entrada da fila automatica (chamado pelo Agendador do Windows no horario do config.json).
# A logica fica em rodar-fila.mjs (Node): escolhe as tarefas (ordem, dependencias, paralelo) e chama o Claude.
# O projeto vem do config.json do MonitorIA (pasta acima desta).
# Uso:  rodar-fila.ps1              -> roda o que estiver pronto para rodar
#       rodar-fila.ps1 -SoVerificar -> so diz o que rodaria agora
# Arquivo so com ASCII de proposito: o PowerShell 5.1 le .ps1 sem BOM como ANSI.

param([switch]$SoVerificar)

$node = $null
try { $node = (Get-Command node -ErrorAction Stop).Source } catch { $node = $null }
if (-not $node) {
  foreach ($c in @("$env:ProgramFiles\nodejs\node.exe", 'C:\nvm4w\nodejs\node.exe', "$env:APPDATA\nvm\current\node.exe")) {
    if (Test-Path $c) { $node = $c; break }
  }
}
if (-not $node) {
  # sem Node nao da para ler o config.json pelo rodar-fila.mjs: registra na pasta do projeto, se der
  $projeto = (Get-Location).Path
  try {
    $cfg = Get-Content -Raw -Encoding UTF8 (Join-Path (Split-Path -Parent $PSScriptRoot) 'config.json') | ConvertFrom-Json
    if ($cfg.projeto) { $projeto = ([string]$cfg.projeto) -replace '^~', $env:USERPROFILE }
  } catch { $projeto = (Get-Location).Path }
  $logs = Join-Path $projeto 'tarefas\logs'
  New-Item -ItemType Directory -Force $logs | Out-Null
  Add-Content -Path (Join-Path $logs 'agendador.log') -Value ('{0}  node nao encontrado; a fila nao rodou.' -f (Get-Date -Format 'yyyy-MM-dd HH:mm')) -Encoding UTF8
  exit 1
}

$argsNode = @((Join-Path $PSScriptRoot 'rodar-fila.mjs'))
if ($SoVerificar) { $argsNode += '--so-verificar' }
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
& $node @argsNode
exit $LASTEXITCODE
