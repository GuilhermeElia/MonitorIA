# Horario da fila automatica: hora de inicio e intervalo (config.json do MonitorIA).
#   "filaInicio": "05:20"          primeira execucao do dia (HH:mm). Padrao: "00:00".
#   "filaIntervaloMinutos": 60     repete a cada N minutos, de 5 a 1440 (1440 = uma vez por dia). Padrao: 60.
# A fila roda em inicio, inicio+N, inicio+2N... o dia todo; a contagem recomeca no inicio todo dia.
# Usado pelo instalar-agendamento.ps1 e pelo widget.ps1; testado em tests/agenda-fila.test.mjs.
# Arquivo so com ASCII (o PowerShell 5.1 le .ps1 sem BOM como ANSI).

# Limite de uso (a fila para e o automatico desliga; quem confere e o rodar-fila.mjs):
#   "filaLimite5h": 80, "filaLimiteSemana": 90   em %, inteiro de 1 a 100; 0 ou ausente = nao para.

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

# Le o config.json (aceita BOM). Ausente ou invalido: erro com a explicacao.
function Read-FilaConfig([string]$arquivo) {
  if (-not (Test-Path -LiteralPath $arquivo -PathType Leaf)) { throw "Nao achei $arquivo (modelo em config.example.json)." }
  $txt = [IO.File]::ReadAllText($arquivo, [Text.Encoding]::UTF8)
  if ($txt.Length -gt 0 -and $txt[0] -eq [char]0xFEFF) { $txt = $txt.Substring(1) }
  try { $obj = $txt | ConvertFrom-Json } catch { throw "config.json invalido: $($_.Exception.Message)" }
  if ($null -eq $obj -or $obj -isnot [System.Management.Automation.PSCustomObject]) { throw 'config.json precisa ser um objeto JSON.' }
  return $obj
}

# Limite de uso da fila em % (0 = nao para). Valor invalido conta como 0, igual ao config.mjs.
function Get-FilaLimite($cfg, [string]$campo) {
  if ($null -eq $cfg) { return 0 }
  $v = $cfg.$campo
  if (-not ($v -is [int] -or $v -is [long] -or $v -is [double] -or $v -is [decimal])) { return 0 }
  if ([double]$v -ne [Math]::Floor([double]$v) -or [double]$v -lt 1 -or [double]$v -gt 100) { return 0 }
  return [int]$v
}

# Grava um limite de uso no config.json, mantendo os outros campos. 0 = nao para.
function Set-FilaLimiteConfig([string]$arquivo, [string]$campo, [int]$valor) {
  if (@('filaLimite5h', 'filaLimiteSemana') -cnotcontains $campo) { throw "Campo de limite desconhecido: '$campo'." }
  if ($valor -lt 0 -or $valor -gt 100) { throw "$campo invalido: '$valor'. Use de 1 a 100 (0 = nao parar)." }
  $obj = Read-FilaConfig $arquivo
  $obj | Add-Member -NotePropertyName $campo -NotePropertyValue $valor -Force
  Write-FilaConfig $arquivo $obj
}

# Grava o config.json: copia em config.json.bak e troca atomica (temporario + Replace).
function Write-FilaConfig([string]$arquivo, $obj) {
  $json = $obj | ConvertTo-Json -Depth 8
  $utf8 = New-Object Text.UTF8Encoding($false)
  $tmp = "$arquivo.$PID.tmp"
  [IO.File]::WriteAllText($tmp, $json, $utf8)
  try {
    [IO.File]::Replace($tmp, $arquivo, "$arquivo.bak")
  } catch {
    Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue
    throw "Nao consegui gravar $($arquivo): $($_.Exception.Message)"
  }
}

# Grava filaInicio e filaIntervaloMinutos no config.json, mantendo os outros campos.
# Valida antes (nada e gravado se for invalido), guarda copia em config.json.bak e grava atomico (temporario + troca).
# Devolve a agenda gravada (@{ inicio; intervaloMinutos }).
function Set-FilaAgendaConfig([string]$arquivo, [string]$inicio, [int]$intervaloMinutos) {
  $obj = Read-FilaConfig $arquivo
  $obj | Add-Member -NotePropertyName filaInicio -NotePropertyValue $inicio -Force
  $obj | Add-Member -NotePropertyName filaIntervaloMinutos -NotePropertyValue $intervaloMinutos -Force
  $agenda = Get-FilaAgenda $obj
  $obj.filaInicio = $agenda.inicio
  Write-FilaConfig $arquivo $obj
  return $agenda
}

# Mensagem de erro do instalador para mostrar ao usuario: a primeira linha util do stderr, sem o
# "arquivo.ps1 : " do PowerShell. Aceita o formato CLIXML (stderr serializado quando a saida e redirecionada).
function Get-FilaErroTexto([string]$err) {
  $txt = [string]$err
  if ($txt.TrimStart().StartsWith('#< CLIXML')) {
    $partes = [regex]::Matches($txt, '<S S="Error">(.*?)</S>') | ForEach-Object { $_.Groups[1].Value }
    $txt = (($partes -join '') -replace '_x000D_', '' -replace '_x000A_', "`n")
    $txt = [System.Net.WebUtility]::HtmlDecode($txt)
  }
  $linha = @($txt -split "`r?`n" | ForEach-Object { $_.Trim() } | Where-Object { $_ })[0]
  if (-not $linha) { return '?' }
  return ($linha -replace '^.*\.ps1 : ', '')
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
