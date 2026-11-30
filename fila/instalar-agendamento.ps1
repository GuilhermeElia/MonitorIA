# Cria (ou recria) a tarefa agendada que roda a fila do Claude de hora em hora.
# O projeto e o nome da tarefa vem do config.json do MonitorIA (pasta acima desta).
# Uso:      powershell -ExecutionPolicy Bypass -File fila\instalar-agendamento.ps1
# Remover:  powershell -ExecutionPolicy Bypass -File fila\instalar-agendamento.ps1 -Remover
# Arquivo so com ASCII de proposito (PowerShell 5.1).

param([switch]$Remover)

$ErrorActionPreference = 'Stop'
$Monitor = Split-Path -Parent $PSScriptRoot
$cfgFile = Join-Path $Monitor 'config.json'
if (-not (Test-Path $cfgFile)) { throw "Crie $cfgFile (modelo em config.example.json) com a pasta do projeto." }
$cfg = Get-Content -Raw -Encoding UTF8 $cfgFile | ConvertFrom-Json
if (-not $cfg.projeto) { throw "Informe ""projeto"" em $cfgFile." }
$Projeto = [System.IO.Path]::GetFullPath((([string]$cfg.projeto) -replace '^~', $env:USERPROFILE))
$Nome = $(if ($cfg.tarefaAgendada) { [string]$cfg.tarefaAgendada } else { (Split-Path -Leaf $Projeto) + ' - fila do Claude' })

if ($Remover) {
  Unregister-ScheduledTask -TaskName $Nome -Confirm:$false
  "Tarefa agendada '$Nome' removida."
  exit 0
}

if (-not (Test-Path $Projeto)) { throw "Pasta do projeto nao existe: $Projeto" }
$Script = Join-Path $PSScriptRoot 'rodar-fila.ps1'

$acao = New-ScheduledTaskAction -Execute 'powershell.exe' `
  -Argument "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$Script`"" `
  -WorkingDirectory $Projeto

# Comeca na proxima hora cheia e repete a cada hora, sem data para acabar
$inicio = (Get-Date).Date.AddHours((Get-Date).Hour + 1)
$gatilho = New-ScheduledTaskTrigger -Once -At $inicio -RepetitionInterval (New-TimeSpan -Hours 1)

$config = New-ScheduledTaskSettingsSet `
  -StartWhenAvailable `
  -MultipleInstances IgnoreNew `
  -ExecutionTimeLimit (New-TimeSpan -Hours 6) `
  -AllowStartIfOnBatteries `
  -DontStopIfGoingOnBatteries

# Roda como o proprio usuario, so quando ele estiver logado (nao precisa guardar senha)
$principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited

Register-ScheduledTask -TaskName $Nome -Action $acao -Trigger $gatilho -Settings $config -Principal $principal -Force | Out-Null
"Tarefa agendada '$Nome' criada para $Projeto. Primeira execucao: $inicio, depois a cada hora."
