# Idiomas do widget (i18n). Textos em i18n/<idioma>.json (UTF-8, chave -> texto, {0} {1} para valores).
# O pt-BR e a base: chave que falta num idioma usa o texto em portugues; chave que falta em tudo aparece como a
# propria chave (facil de achar). Idioma novo: copiar o i18n/pt-BR.json, traduzir e incluir o codigo em
# $WIDGET_IDIOMAS (abaixo). Texto novo no widget: chave nos arquivos de i18n e T 'chave' no codigo, nunca texto solto.
# Arquivo so com ASCII (o PowerShell 5.1 le .ps1 sem BOM como ANSI). Carregado pelo widget.ps1 e pelos testes.

$script:WIDGET_IDIOMAS = @('pt-BR', 'en', 'es')

# idioma que vale agora: 'sistema' segue o idioma da interface do Windows (portugues, espanhol; o resto, ingles)
function Get-WidgetLang($cfg, [string]$uiCulture) {
  $l = [string]$cfg.idioma
  if ($l -and $l -ne 'sistema' -and $script:WIDGET_IDIOMAS -ccontains $l) { return $l }
  if ($uiCulture -like 'pt*') { return 'pt-BR' }
  if ($uiCulture -like 'es*') { return 'es' }
  return 'en'
}

# cultura para datas e numeros do idioma
function Get-WidgetCulture([string]$lang) {
  $nome = @{ 'pt-BR' = 'pt-BR'; 'en' = 'en-US'; 'es' = 'es-ES' }[$lang]
  if (-not $nome) { $nome = 'pt-BR' }
  return [Globalization.CultureInfo]::GetCultureInfo($nome)
}

# dicionario do idioma: pt-BR por baixo e o idioma por cima; arquivo ausente ou invalido fica so com o que deu para ler
function Read-WidgetI18n([string]$dir, [string]$lang) {
  $d = @{}
  foreach ($l in @('pt-BR', $lang) | Select-Object -Unique) {
    if (-not $l -or $l -notmatch '^[A-Za-z]{2}(-[A-Za-z]{2})?$') { continue }   # vira nome de arquivo: so codigo de idioma
    $j = Read-JsonFile (Join-Path $dir "$l.json")
    if (-not $j) { continue }
    foreach ($pr in $j.PSObject.Properties) { if ($pr.Value -is [string]) { $d[$pr.Name] = $pr.Value } }
  }
  return $d
}

# texto da chave com os valores no lugar de {0} {1}...
function Format-WidgetText($dict, [string]$key, [object[]]$valores) {
  $s = $null
  if ($dict) { $s = $dict[$key] }
  if (-not $s) { return $key }
  if ($valores -and $valores.Count) {
    try { $s = $s -f $valores } catch { $null = $_ }   # texto com {N} a mais que os valores: mostra sem trocar
  }
  return $s
}
