# Configuracoes do widget (engrenagem no cabecalho): padroes, validacao e o arquivo de estado.
# Sem WPF aqui: o widget.ps1 carrega este arquivo, e os testes (tests/widget-config.test.mjs) tambem.
# Arquivo so com ASCII (o PowerShell 5.1 le .ps1 sem BOM como ANSI).

# Padroes. Afazeres e fila comecam desligados: aparecem so para quem liga na engrenagem.
function Get-WidgetCfgDefault {
  return [ordered]@{
    tema         = 'escuro'    # escuro | claro | sistema (segue o modo do Windows)
    idioma       = 'sistema'   # sistema (idioma do Windows) | pt-BR | en | es (widget-i18n.ps1 e i18n/)
    escala       = 100         # tamanho de tudo, em %
    largura      = 'normal'    # compacta | normal | larga
    altura       = 'media'     # altura maxima da lista: baixa | media | alta
    opacidade    = 95          # opacidade do fundo, em %
    afazeresFila = $false      # abas Afazeres e Fila
    mostrarPlano = $true       # barras de uso de 5 h e da semana
    mostrarAgente = $true      # linha "agente trabalhando agora"
    animacoes    = $true       # bolinhas pulsando
    oiTerminou   = $true       # aviso quando um chat termina
    oiPrecisa    = $true       # aviso quando um chat precisa de voce
    som          = $false      # som do Windows junto com o aviso
    balao        = $false      # balao da bandeja em vez do claudezinho
    porCima      = $true       # janela sempre por cima das outras
  }
}

# valores aceitos nas opcoes de escolha (o resto e liga/desliga)
$script:WIDGET_CFG_OPCOES = @{
  tema      = @('escuro', 'claro', 'sistema')
  idioma    = @('sistema', 'pt-BR', 'en', 'es')
  escala    = @(90, 100, 110, 125)
  largura   = @('compacta', 'normal', 'larga')
  altura    = @('baixa', 'media', 'alta')
  opacidade = @(100, 95, 85, 75)
}
$script:WIDGET_LARGURA = @{ compacta = 260; normal = 296; larga = 360 }
$script:WIDGET_ALTURA = @{ baixa = 320; media = 470; alta = 650 }

# valor valido para a chave (ou $null se nao serve): bool para liga/desliga, um dos valores da lista para escolha
function Test-WidgetCfgValue([string]$key, $value) {
  $def = Get-WidgetCfgDefault
  if (-not $def.Contains($key) -or $null -eq $value) { return $null }
  if ($def[$key] -is [bool]) {
    if ($value -is [bool]) { return $value }
    return $null
  }
  $ops = $script:WIDGET_CFG_OPCOES[$key]
  if ($def[$key] -is [int]) {
    if (-not ($value -is [int] -or $value -is [long] -or $value -is [double] -or $value -is [decimal])) { return $null }
    if ([double]$value -ne [Math]::Floor([double]$value)) { return $null }
    $n = [int]$value
    if ($ops -contains $n) { return $n }
    return $null
  }
  if ($value -isnot [string]) { return $null }
  if ($ops -ccontains $value) { return [string]$value }
  return $null
}

# junta o que veio do arquivo com os padroes: chave desconhecida e ignorada; valor invalido volta ao padrao
function ConvertTo-WidgetCfg($raw) {
  $cfg = Get-WidgetCfgDefault
  if ($null -eq $raw) { return $cfg }
  foreach ($k in @($cfg.Keys)) {
    $v = $null
    if ($raw -is [System.Collections.IDictionary]) { if ($raw.Contains($k)) { $v = $raw[$k] } }
    elseif ($raw.PSObject -and $raw.PSObject.Properties[$k]) { $v = $raw.PSObject.Properties[$k].Value }
    $ok = Test-WidgetCfgValue $k $v
    if ($null -ne $ok) { $cfg[$k] = $ok }
  }
  return $cfg
}

# le o estado salvo; arquivo ausente, vazio ou JSON invalido (inclusive com BOM) vira $null
function Read-WidgetState([string]$path) { return (Read-JsonFile $path) }
function Read-JsonFile([string]$path) {
  if (-not $path -or -not (Test-Path -LiteralPath $path -PathType Leaf)) { return $null }
  try {
    $txt = [IO.File]::ReadAllText($path, [Text.Encoding]::UTF8)
    if ($txt.Length -gt 0 -and $txt[0] -eq [char]0xFEFF) { $txt = $txt.Substring(1) }
    if (-not $txt.Trim()) { return $null }
    return ($txt | ConvertFrom-Json)
  } catch {
    return $null   # arquivo corrompido: o widget abre com os padroes e regrava na proxima mudanca
  }
}

# grava atomico (temporario + troca): o widget pode fechar no meio sem deixar o arquivo pela metade
function Write-WidgetState([string]$path, $state) {
  $json = $state | ConvertTo-Json -Depth 4
  $tmp = "$path.$PID.tmp"
  [IO.File]::WriteAllText($tmp, $json, (New-Object Text.UTF8Encoding($false)))
  try {
    # [NullString]::Value e nao $null: o PowerShell passaria $null como "" e o Replace recusa ("caminho invalido")
    if (Test-Path -LiteralPath $path) { [IO.File]::Replace($tmp, $path, [NullString]::Value) }
    else { [IO.File]::Move($tmp, $path) }
  } catch {
    Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue
    throw
  }
}

# modo do Windows para apps (Configuracoes > Personalizacao > Cores); sem a chave, escuro
function Test-WindowsLightTheme {
  try {
    $v = Get-ItemPropertyValue -Path 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize' -Name 'AppsUseLightTheme' -ErrorAction Stop
    return ([int]$v -eq 1)
  } catch {
    return $false   # chave ausente (Windows antigo ou politica): fica no escuro
  }
}

# tema que vale agora: 'sistema' segue o Windows
function Get-WidgetTheme($cfg, [bool]$windowsClaro) {
  if ($cfg.tema -eq 'sistema') { if ($windowsClaro) { return 'claro' } else { return 'escuro' } }
  if ($cfg.tema -eq 'claro') { return 'claro' }
  return 'escuro'
}
