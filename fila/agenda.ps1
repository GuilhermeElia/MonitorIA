# Horario da fila automatica: hora de inicio e intervalo (config.json do MonitorIA).
#   "filaInicio": "05:20"          primeira execucao do dia (HH:mm). Padrao: "00:00".
#   "filaIntervaloMinutos": 60     repete a cada N minutos, de 5 a 1440 (1440 = uma vez por dia). Padrao: 60.
# A fila roda em inicio, inicio+N, inicio+2N... o dia todo; a contagem recomeca no inicio todo dia.
# Usado pelo instalar-agendamento.ps1 e pelo widget.ps1; testado em tests/agenda-fila.test.mjs.
# Arquivo so com ASCII (o PowerShell 5.1 le .ps1 sem BOM como ANSI).

$script:FILA_INICIO_PADRAO = '00:00'
$script:FILA_INTERVALO_PADRAO = 60
$script:FILA_INTERVALO_MIN = 5
$script:FILA_INTERVALO_MAX = 1440

# Valida filaInicio e filaIntervaloMinutos do config.json. Ausente = padrao; invalido = erro com a explicacao.
function Get-FilaAgenda($cfg) {
  $inicio = $script:FILA_INICIO_PADRAO
  $intervalo = $script:FILA_INTERVALO_PADRAO
  $vInicio = $null
  $vIntervalo = $null
  if ($null -ne $cfg) {
    $vInicio = $cfg.filaInicio
    $vIntervalo = $cfg.filaIntervaloMinutos
  }
  if ($null -ne $vInicio -and -not ($vInicio -is [string] -and $vInicio.Trim() -eq '')) {
    $m = [regex]::Match([string]$vInicio, '^\s*([01]?\d|2[0-3]):([0-5]\d)\s*$')
    if (-not ($vInicio -is [string]) -or -not $m.Success) {
      throw "filaInicio invalido no config.json: '$vInicio'. Use HH:mm, por exemplo ""05:20""."
    }
    $inicio = '{0:D2}:{1}' -f [int]$m.Groups[1].Value, $m.Groups[2].Value
  }
  if ($null -ne $vIntervalo) {
    $ehNumero = $vIntervalo -is [int] -or $vIntervalo -is [long] -or $vIntervalo -is [double] -or $vIntervalo -is [decimal]
    if (-not $ehNumero -or [double]$vIntervalo -ne [Math]::Floor([double]$vIntervalo) -or
        [double]$vIntervalo -lt $script:FILA_INTERVALO_MIN -or [double]$vIntervalo -gt $script:FILA_INTERVALO_MAX) {
      throw "filaIntervaloMinutos invalido no config.json: '$vIntervalo'. Use um numero inteiro de $($script:FILA_INTERVALO_MIN) a $($script:FILA_INTERVALO_MAX) (minutos)."
    }
    $intervalo = [int]$vIntervalo
  }
  return @{ inicio = $inicio; intervaloMinutos = $intervalo }
}

# Inicio da "janela" do dia que contem $agora: o inicio de hoje, ou o de ontem se ainda nao chegou.
# E o StartBoundary do gatilho diario: assim as repeticoes de antes do inicio de hoje (vindas de ontem) valem.
function Get-FilaBase([string]$inicio, [datetime]$agora) {
  $p = $inicio.Split(':')
  $base = $agora.Date.AddHours([int]$p[0]).AddMinutes([int]$p[1])
  if ($agora -lt $base) { $base = $base.AddDays(-1) }
  return $base
}

# Proxima execucao a partir de $agora (inclusive, ao segundo zero do minuto seguinte quando cai no meio).
function Get-FilaProxima([string]$inicio, [int]$intervaloMinutos, [datetime]$agora) {
  $base = Get-FilaBase $inicio $agora
  $passou = ($agora - $base).TotalMinutes
  $k = [Math]::Ceiling($passou / $intervaloMinutos)
  $t = $base.AddMinutes($k * $intervaloMinutos)
  $fim = $base.AddDays(1)
  if ($t -ge $fim) { $t = $fim }
  return $t
}

# intervalo em minutos -> "a cada 45 min", "a cada 1 h", "a cada 1 h 30 min"; 0 (sem repeticao) ou 1440+ -> "1x por dia"
function Format-FilaCada([int]$minutos) {
  if ($minutos -le 0 -or $minutos -ge 1440) { return '1x por dia' }
  $h = [Math]::Floor($minutos / 60)
  $mi = $minutos % 60
  if ($h -eq 0) { return "a cada $mi min" }
  if ($mi -eq 0) { return "a cada $h h" }
  return "a cada $h h $mi min"
}
