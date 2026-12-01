# Cria (ou recria) a tarefa agendada que roda a fila do Claude.
# Tudo vem do config.json do MonitorIA (pasta acima desta):
#   projeto, tarefaAgendada                 qual projeto e o nome da tarefa
#   filaInicio ("05:20"), filaIntervaloMinutos (60)   horario: ver fila\agenda.ps1
# Uso:      powershell -ExecutionPolicy Bypass -File fila\instalar-agendamento.ps1
# Simular:  ... -Simular   (so mostra o que seria agendado, em JSON; nao mexe no Agendador nem no config.json)
# Horario:  ... -Inicio 05:20 -IntervaloMinutos 60   (grava no config.json e recria; usado pela engrenagem do widget)
# Remover:  ... -Remover
# Mudou o horario no config.json? Rode de novo: a tarefa e recriada (fica ligada ou desligada como estava).
# Arquivo so com ASCII de proposito (PowerShell 5.1).

param([switch]$Remover, [switch]$Simular, [string]$Config, [string]$Inicio, [int]$IntervaloMinutos = 0)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'   # sem barra de progresso: com a saida redirecionada (widget) ela viraria CLIXML no stderr
. (Join-Path $PSScriptRoot 'agenda.ps1')
$Monitor = Split-Path -Parent $PSScriptRoot
$cfgFile = $(if ($Config) { $Config } else { Join-Path $Monitor 'config.json' })
if (-not (Test-Path $cfgFile)) { throw "Crie $cfgFile (modelo em config.example.json) com a pasta do projeto." }
$cfg = Read-FilaConfig $cfgFile

# horario novo pela linha de comando (engrenagem do widget): o que nao veio fica como esta no config.json
if ($Inicio -or $IntervaloMinutos) {
  $atual = try { Get-FilaAgenda $cfg } catch { @{ inicio = $script:FILA_INICIO_PADRAO; intervaloMinutos = $script:FILA_INTERVALO_PADRAO } }  # horario atual invalido: o novo substitui
  $novoInicio = $(if ($Inicio) { $Inicio } else { $atual.inicio })
  $novoIntervalo = $(if ($IntervaloMinutos) { $IntervaloMinutos } else { $atual.intervaloMinutos })
  if ($Simular) {
    $cfg | Add-Member -NotePropertyName filaInicio -NotePropertyValue $novoInicio -Force
    $cfg | Add-Member -NotePropertyName filaIntervaloMinutos -NotePropertyValue $novoIntervalo -Force
  } else {
    Set-FilaAgendaConfig $cfgFile $novoInicio $novoIntervalo | Out-Null
    $cfg = Read-FilaConfig $cfgFile
  }
}
if (-not $cfg.projeto) { throw "Informe ""projeto"" em $cfgFile." }
$Projeto = [System.IO.Path]::GetFullPath((([string]$cfg.projeto) -replace '^~', $env:USERPROFILE))
$Nome = $(if ($cfg.tarefaAgendada) { [string]$cfg.tarefaAgendada } else { (Split-Path -Leaf $Projeto) + ' - fila do Claude' })

if ($Remover) {
  Unregister-ScheduledTask -TaskName $Nome -Confirm:$false
  "Tarefa agendada '$Nome' removida."
  exit 0
}

$agenda = Get-FilaAgenda $cfg
$agora = Get-Date
$base = Get-FilaBase $agenda.inicio $agora
$proxima = Get-FilaProxima $agenda.inicio $agenda.intervaloMinutos $agora

if ($Simular) {
  [ordered]@{
    nome = $Nome
    projeto = $Projeto
    inicio = $agenda.inicio
    intervaloMinutos = $agenda.intervaloMinutos
    gatilhoDesde = $base.ToString('yyyy-MM-ddTHH:mm:ss')
    proxima = $proxima.ToString('yyyy-MM-ddTHH:mm:ss')
  } | ConvertTo-Json -Compress
  exit 0
}

if (-not (Test-Path $Projeto)) { throw "Pasta do projeto nao existe: $Projeto" }
$Script = Join-Path $PSScriptRoot 'rodar-fila.ps1'

$acao = New-ScheduledTaskAction -Execute 'powershell.exe' `
  -Argument "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$Script`"" `
  -WorkingDirectory $Projeto

# Gatilho diario no horario de inicio, repetindo a cada N minutos durante o dia (sem data para acabar).
# Comeca no inicio de ontem quando o de hoje ainda nao chegou: assim as repeticoes da madrugada valem ja.
$gatilho = New-ScheduledTaskTrigger -Daily -At $base
if ($agenda.intervaloMinutos -lt 1440) {
  $gatilho.Repetition = (New-ScheduledTaskTrigger -Once -At $base `
    -RepetitionInterval (New-TimeSpan -Minutes $agenda.intervaloMinutos) `
    -RepetitionDuration (New-TimeSpan -Days 1)).Repetition
}

$ajustes = New-ScheduledTaskSettingsSet `
  -StartWhenAvailable `
  -MultipleInstances IgnoreNew `
  -ExecutionTimeLimit (New-TimeSpan -Hours 6) `
  -AllowStartIfOnBatteries `
  -DontStopIfGoingOnBatteries

# Roda como o proprio usuario, so quando ele estiver logado (nao precisa guardar senha)
$principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited

# recriar nao muda o liga/desliga escolhido no widget
$estavaDesligada = $false
try { $estavaDesligada = -not (Get-ScheduledTask -TaskName $Nome -ErrorAction Stop).Settings.Enabled } catch { $estavaDesligada = $false }  # nao existia: fica ligada

Register-ScheduledTask -TaskName $Nome -Action $acao -Trigger $gatilho -Settings $ajustes -Principal $principal -Force | Out-Null
if ($estavaDesligada) { Disable-ScheduledTask -TaskName $Nome | Out-Null }

$cada = Format-FilaCada $agenda.intervaloMinutos
$info = Get-ScheduledTaskInfo -TaskName $Nome
$prox = $(if ($info.NextRunTime) { $info.NextRunTime } else { $proxima })
"Tarefa agendada '$Nome' criada para $Projeto."
"Horario: comeca as $($agenda.inicio) e repete $cada. Proxima execucao: $($prox.ToString('dd/MM HH:mm'))."
if ($estavaDesligada) { "Atencao: a tarefa estava desligada e continua desligada (ligue no widget, aba Fila)." }
