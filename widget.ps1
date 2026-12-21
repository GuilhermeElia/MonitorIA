# Widget flutuante dos chats do Claude Code (WPF nativo, sem dependencias).
# Abas:  Atuando = azul (trabalhando) + amarelo (precisa de voce)  |  Finalizado = verde (terminou) + cinza (fechado)
# Arrastar: segure no cabecalho. Botao no canto: encolhe / volta.
# Engrenagem no cabecalho (ou botao direito > Configuracoes): tema claro/escuro, tamanho, avisos, afazeres e fila etc.
# Soltar encostado na borda esquerda/direita da tela: vira uma aba na borda (clique abre, clique fora recolhe, arraste para soltar).
# Clique num chat: abre ele no VS Code. Botao direito no chat: abrir no navegador (claude.ai/code).
param([int]$Port = 0, [switch]$DemoOi, [switch]$AbrirConfig)

Add-Type -AssemblyName PresentationFramework, PresentationCore, WindowsBase, System.Windows.Forms, System.Drawing, Microsoft.VisualBasic
# Animacoes a 15 quadros/s (padrao do WPF e 60). Janela transparente e redesenhada por software: so as
# bolinhas pulsando a 60 quadros/s gastavam ~18% de um nucleo e deixavam o widget engasgado (a 10-15, ~3%).
[System.Windows.Media.Animation.Timeline]::DesiredFrameRateProperty.OverrideMetadata([System.Windows.Media.Animation.Timeline], (New-Object System.Windows.FrameworkPropertyMetadata([int]15)))
Add-Type -Namespace ChatWidget -Name Native -MemberDefinition @'
[DllImport("user32.dll")] public static extern bool ShowWindow(System.IntPtr hWnd, int nCmdShow);
[DllImport("user32.dll")] public static extern int GetWindowLong(System.IntPtr hWnd, int nIndex);
[DllImport("user32.dll")] public static extern int SetWindowLong(System.IntPtr hWnd, int nIndex, int dwNewLong);
'@

$here = Split-Path -Parent $MyInvocation.MyCommand.Path
# 127.0.0.1 e nao localhost: o servidor so escuta em IPv4 e o "localhost" tenta o IPv6 antes (ate 2 s de espera)
# Porta: cada usuario do Windows tem o seu servidor, e a porta que ele escolheu fica em %LOCALAPPDATA% (porta.mjs).
# -Port explicito vale como esta. Sem arquivo ainda (servidor nao subiu), a 4317 so serve de ponto de partida.
$script:portaArq = Join-Path $env:LOCALAPPDATA 'claude-chat-monitor-porta.json'
$script:portaFixa = ($Port -gt 0)
function Read-Porta {
  try {
    $j = [IO.File]::ReadAllText($script:portaArq) | ConvertFrom-Json
    if ([int]$j.porta -ge 1024 -and [int]$j.porta -le 65535) { return $j }
  } catch { $null = $_ }  # sem arquivo ou invalido: o servidor ainda nao gravou a porta
  return $null
}
$script:portaId = $null
if (-not $script:portaFixa) {
  $pj = Read-Porta
  if ($pj) { $Port = [int]$pj.porta; $script:portaId = [string]$pj.id } else { $Port = 4317 }
}
$script:api = "http://127.0.0.1:$Port/api/live"
$script:dash = "http://localhost:$Port/"
$script:stateFile = Join-Path $env:LOCALAPPDATA 'claude-chat-widget.json'
$script:DOT = [string][char]0x00B7
$ICON_MIN = [string][char]0xE921     # Segoe MDL2: ChromeMinimize
$ICON_RESTORE = [string][char]0xE923 # Segoe MDL2: ChromeRestore

# ---- instancia unica ----
$created = $false
$script:mutex = New-Object System.Threading.Mutex($true, 'Local\ClaudeChatWidget', [ref]$created)
if (-not $created) { exit 0 }

# ---- cores e temas ----
# As cores ficam nas paletas abaixo (uma por tema) e sao aplicadas por Set-Theme nas variaveis $script:FG, $script:C...
# Nada de cor solta no resto do arquivo: cor nova entra nas duas paletas.
$bc = New-Object System.Windows.Media.BrushConverter
function New-Brush([string]$hex) { $b = $bc.ConvertFromString($hex); $b.Freeze(); return $b }
$script:CLEAR = [System.Windows.Media.Brushes]::Transparent
$script:TABCOLORS = @{ atuando = @('blue', 'yellow'); finalizado = @('green', 'gray') }
# bg/bgHover sem alfa: a opacidade do fundo vem da configuracao. No claro, as cores de status sao mais escuras (contraste no branco).
$script:PALETTES = @{
  escuro = @{
    yellow = '#FACC15'; blue = '#60A5FA'; green = '#4ADE80'; gray = '#78716C'; red = '#F87171'
    tYellow = '#33FACC15'; tBlue = '#2660A5FA'; tGreen = '#334ADE80'; tGray = '#1A78716C'
    fg = '#F5F5F4'; muted = '#A8A29E'; hover = '#14FFFFFF'; tabon = '#24FFFFFF'; track = '#2EFFFFFF'; input = '#1AFFFFFF'
    onAccent = '#1A1A19'; knob = '#F5F5F4'; bg = '1A1A19'; bgHover = '2A2A28'; border = '#2EFFFFFF'; line = '#1FFFFFFF'
    alert = '#80FACC15'; done = '#804ADE80'; shadow = 0.5
  }
  claro = @{
    yellow = '#CA8A04'; blue = '#2563EB'; green = '#16A34A'; gray = '#A8A29E'; red = '#DC2626'
    tYellow = '#29EAB308'; tBlue = '#1F3B82F6'; tGreen = '#2422C55E'; tGray = '#14A8A29E'
    fg = '#1C1917'; muted = '#78716C'; hover = '#0F000000'; tabon = '#17000000'; track = '#1F000000'; input = '#0D000000'
    onAccent = '#FFFFFF'; knob = '#FFFFFF'; bg = 'FAFAF9'; bgHover = 'EFEEEC'; border = '#26000000'; line = '#14000000'
    alert = '#B3CA8A04'; done = '#9916A34A'; shadow = 0.22
  }
}

# ---- janela ----
[xml]$xaml = @'
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
        xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
        WindowStyle="None" AllowsTransparency="True" Background="Transparent"
        Title="Monitor do Claude" Topmost="True" ShowInTaskbar="True" ResizeMode="NoResize"
        SizeToContent="WidthAndHeight" FontFamily="Segoe UI Variable Text, Segoe UI"
        UseLayoutRounding="True" TextOptions.TextFormattingMode="Display">
  <Grid>
  <Border x:Name="Root" Margin="12" CornerRadius="14" BorderThickness="1" Padding="6">
    <Border.Effect><DropShadowEffect BlurRadius="20" ShadowDepth="3" Opacity="0.5" Color="Black"/></Border.Effect>
    <StackPanel>
      <StackPanel x:Name="TopBar" Width="296" Margin="6,2,6,6" Cursor="SizeAll" Background="Transparent">
        <Grid x:Name="PerfilBar" Margin="0,0,0,7" Visibility="Collapsed"/>
        <StackPanel x:Name="Plans"/>
        <StackPanel x:Name="Agent" Orientation="Horizontal"/>
      </StackPanel>
      <Border x:Name="TopLine" Height="1" Margin="2,0,2,6"/>
      <Grid x:Name="Header" Background="Transparent" Cursor="SizeAll" MinHeight="26">
        <Grid.ColumnDefinitions>
          <ColumnDefinition Width="*"/>
          <ColumnDefinition Width="Auto"/>
          <ColumnDefinition Width="Auto"/>
          <ColumnDefinition Width="Auto"/>
        </Grid.ColumnDefinitions>
        <StackPanel x:Name="Tabs" Grid.Column="0" Orientation="Horizontal" VerticalAlignment="Center"/>
        <StackPanel x:Name="Counts" Grid.Column="1" Orientation="Horizontal" VerticalAlignment="Center" Margin="4,0,2,0"/>
        <Border x:Name="Gear" Grid.Column="2" Width="26" Height="24" CornerRadius="7" Cursor="Hand"
                Background="Transparent" Margin="2,0,0,0" VerticalAlignment="Center">
          <TextBlock x:Name="GearIcon" FontFamily="Segoe MDL2 Assets" FontSize="11"
                     HorizontalAlignment="Center" VerticalAlignment="Center"/>
        </Border>
        <Border x:Name="Toggle" Grid.Column="3" Width="26" Height="24" CornerRadius="7" Cursor="Hand"
                Background="Transparent" Margin="2,0,0,0" VerticalAlignment="Center" ToolTip="Encolher / voltar">
          <TextBlock x:Name="ToggleIcon" FontFamily="Segoe MDL2 Assets" FontSize="10"
                     HorizontalAlignment="Center" VerticalAlignment="Center"/>
        </Border>
      </Grid>
      <StackPanel x:Name="Body" Width="296" Margin="0,4,0,0">
        <ScrollViewer x:Name="Scroll" MaxHeight="470" VerticalScrollBarVisibility="Hidden" HorizontalScrollBarVisibility="Disabled">
          <StackPanel x:Name="List"/>
        </ScrollViewer>
        <TextBlock x:Name="Empty" FontSize="12" Margin="8,6,8,4" TextWrapping="Wrap" Visibility="Collapsed"/>
      </StackPanel>
    </StackPanel>
  </Border>
  <Border x:Name="DockTab" Visibility="Collapsed" Width="40" Margin="14,12,0,12" BorderThickness="1,1,0,1" CornerRadius="12,0,0,12" Cursor="Hand"
          Padding="0,10,6,10" HorizontalAlignment="Right">
    <Border.RenderTransform><TranslateTransform x:Name="DockShift" X="6"/></Border.RenderTransform>
    <Border.Effect><DropShadowEffect BlurRadius="14" ShadowDepth="0" Opacity="0.55" Color="Black"/></Border.Effect>
    <StackPanel x:Name="DockStack" HorizontalAlignment="Center"/>
  </Border>
  </Grid>
</Window>
'@
$script:win = [Windows.Markup.XamlReader]::Load((New-Object System.Xml.XmlNodeReader $xaml))
# icone do claudezinho na barra de tarefas (app.ico, gerado por extension\gen-icons.mjs)
try { $script:win.Icon = [System.Windows.Media.Imaging.BitmapFrame]::Create((New-Object System.Uri (Join-Path $here 'app.ico'))) } catch { $null = $_ }
foreach ($n in 'Root', 'DockTab', 'DockShift', 'DockStack', 'Header', 'Tabs', 'Counts', 'Gear', 'GearIcon', 'Toggle', 'ToggleIcon', 'Body', 'Scroll', 'List', 'Empty', 'TopBar', 'TopLine', 'PerfilBar', 'Plans', 'Agent') {
  Set-Variable -Scope Script -Name $n -Value $script:win.FindName($n)
}
$script:tab = 'atuando'
$script:collapsed = $false
$script:data = $null
$script:perfilSel = ''   # conta escolhida no seletor ('' = todas)
$script:bg = [hashtable]::Synchronized(@{ portaArq = $script:portaArq; portaFixa = $script:portaFixa; port = 0; id = $null; ok = $null; json = $null; sig = ''; seq = 0; auto = $null; wake = $false; stop = $false })
$script:todoSig = $null; $script:filaSig = $null
$script:dock = ''        # aba na borda: '' (solto) | 'left' | 'right'
$script:dockTop = $null  # altura da aba na borda
$script:peek = $false    # widget aberto a partir da aba

# ---- estado salvo (posicao, aba, encolhido, configuracoes) ----
. (Join-Path $here 'widget-config.ps1')
. (Join-Path $here 'widget-i18n.ps1')
. (Join-Path $here 'fila\agenda.ps1')
$script:cfg = Get-WidgetCfgDefault
$script:TX = @{}           # textos do idioma escolhido (i18n/<idioma>.json)
$script:lang = 'pt-BR'
$script:CULTURE = [Globalization.CultureInfo]::GetCultureInfo('pt-BR')   # datas e numeros no idioma
# texto da interface no idioma escolhido: T 'chave' [valores para {0} {1}...]
function T([string]$k) { return (Format-WidgetText $script:TX $k $args) }
$script:cfgOpen = $false   # tela de configuracoes aberta (engrenagem)
function Save-State {
  try {
    Write-WidgetState $script:stateFile ([ordered]@{
        left = $script:win.Left; top = $script:win.Top; tab = $script:tab; collapsed = $script:collapsed; perfil = $script:perfilSel
        dock = $script:dock; dockTop = $script:dockTop; cfg = $script:cfg
      })
  } catch {
    $null = $_   # disco cheio ou arquivo preso: a posicao e as configuracoes so nao ficam salvas desta vez
  }
}
$wa = [System.Windows.SystemParameters]::WorkArea
$script:win.Left = $wa.Right - 340
$script:win.Top = $wa.Top + 60
try {
  $st = Read-WidgetState $script:stateFile
  if ($st) {
    $script:cfg = ConvertTo-WidgetCfg $st.cfg
    $vl = [System.Windows.SystemParameters]::VirtualScreenLeft; $vt = [System.Windows.SystemParameters]::VirtualScreenTop
    $vw = [System.Windows.SystemParameters]::VirtualScreenWidth; $vh = [System.Windows.SystemParameters]::VirtualScreenHeight
    if ($null -ne $st.left -and $st.left -ge $vl -and $st.left -lt ($vl + $vw - 20) -and $st.top -ge $vt -and $st.top -lt ($vt + $vh - 40)) {
      $script:win.Left = [double]$st.left; $script:win.Top = [double]$st.top
    }
    if (@('finalizado', 'afazeres', 'fila') -contains $st.tab) { $script:tab = [string]$st.tab }
    if ($st.collapsed) { $script:collapsed = $true }
    if ($st.perfil -and [string]$st.perfil -match '^[\w-]{1,32}$') { $script:perfilSel = [string]$st.perfil }
    if (@('left', 'right') -contains $st.dock) { $script:dock = [string]$st.dock; if ($null -ne $st.dockTop) { $script:dockTop = [double]$st.dockTop } }
  }
} catch {
  $null = $_   # estado com valor estranho: abre na posicao e com as configuracoes padrao
}

# ---- tema e configuracoes aplicadas na janela ----
$script:themeOn = ''   # tema aplicado agora ('escuro' | 'claro')
function Set-Theme([string]$name) {
  $p = $script:PALETTES[$name]
  if (-not $p) { $name = 'escuro'; $p = $script:PALETTES.escuro }
  $script:themeOn = $name
  $script:C = @{ yellow = New-Brush $p.yellow; blue = New-Brush $p.blue; green = New-Brush $p.green; gray = New-Brush $p.gray }
  $script:Tint = @{ yellow = New-Brush $p.tYellow; blue = New-Brush $p.tBlue; green = New-Brush $p.tGreen; gray = New-Brush $p.tGray }
  $script:FG = New-Brush $p.fg
  $script:MUTED = New-Brush $p.muted
  $script:HOVER = New-Brush $p.hover
  $script:TABON = New-Brush $p.tabon
  $script:RED = New-Brush $p.red
  $script:TRACK = New-Brush $p.track
  $script:INPUTBG = New-Brush $p.input
  $script:ON_ACCENT = New-Brush $p.onAccent
  $script:KNOB = New-Brush $p.knob
  $script:DOCK_ALERT = New-Brush $p.alert
  $script:DOCK_BORDER = New-Brush $p.border
  $script:OI_DONE = New-Brush $p.done
  # fundo com a opacidade escolhida (alfa em hexa na frente da cor)
  $alpha = '{0:X2}' -f [int][Math]::Round(255 * [int]$script:cfg.opacidade / 100)
  $script:DOCK_BG = New-Brush ('#' + $alpha + $p.bg)
  $script:DOCK_BG_HOVER = New-Brush ('#' + $alpha + $p.bgHover)
  $script:Root.Background = $script:DOCK_BG; $script:Root.BorderBrush = $script:DOCK_BORDER
  $script:DockTab.Background = $script:DOCK_BG; $script:DockTab.BorderBrush = $script:DOCK_BORDER
  $script:TopLine.Background = New-Brush $p.line
  $script:Empty.Foreground = $script:MUTED
  $script:ToggleIcon.Foreground = $script:MUTED
  foreach ($el in @($script:Root, $script:DockTab)) { if ($el.Effect) { $el.Effect.Opacity = [double]$p.shadow } }
}

# aplica tudo o que a configuracao muda na janela (tema, tamanho, largura, altura, por cima, fila)
function Set-WidgetLook {
  $novo = Get-WidgetLang $script:cfg ([Globalization.CultureInfo]::CurrentUICulture.Name)
  if ($novo -ne $script:lang -or $script:TX.Count -eq 0) {
    $script:lang = $novo
    $script:TX = Read-WidgetI18n (Join-Path $here 'i18n') $novo
    $script:CULTURE = Get-WidgetCulture $novo
    $script:menusLang = ''   # menus refeitos no idioma novo (Update-Menus)
  }
  Set-Theme (Get-WidgetTheme $script:cfg (Test-WindowsLightTheme))
  $s = [double]$script:cfg.escala / 100
  $script:win.Content.LayoutTransform = $(if ($s -eq 1) { $null } else { New-Object System.Windows.Media.ScaleTransform($s, $s) })
  $w = $script:WIDGET_LARGURA[[string]$script:cfg.largura]; if (-not $w) { $w = 296 }
  $script:TopBar.Width = $w; $script:Body.Width = $w
  $h = $script:WIDGET_ALTURA[[string]$script:cfg.altura]; if (-not $h) { $h = 470 }
  $script:Scroll.MaxHeight = $h
  $script:win.Topmost = [bool]$script:cfg.porCima
  $script:bg.filaOn = [bool]$script:cfg.afazeresFila   # sem a fila, o loop de fundo nao consulta o Agendador
  if (-not $script:cfg.afazeresFila -and @('afazeres', 'fila') -contains $script:tab) { $script:tab = 'atuando' }
  $script:GearIcon.Foreground = $script:MUTED
}

# muda uma configuracao: salva na hora e redesenha tudo
function Set-WidgetCfg([string]$key, $value) {
  $ok = Test-WidgetCfgValue $key $value
  if ($null -eq $ok) { return }
  $script:cfg[$key] = $ok
  Save-State
  Update-WholeWidget
}
function Update-WholeWidget {
  Set-WidgetLook
  Update-Menus
  $script:lastFrameSig = ''; $script:lastListSig = ''; $script:forceList = $true
  Render
  if ($script:dock) { $script:win.UpdateLayout(); Set-DockPosition }
}
Set-WidgetLook

# ---- helpers ----
function Get-Ago($since) {
  try {
    $t = if ($since -is [datetime]) { [DateTimeOffset]$since } else { [DateTimeOffset]::Parse([string]$since) }
    $s = ([DateTimeOffset]::Now - $t).TotalSeconds
    if ($s -lt 60) { return (T 'tempo.agora') }
    if ($s -lt 3600) { return (T 'tempo.min' ([math]::Floor($s / 60))) }
    if ($s -lt 86400) { return (T 'tempo.h' ([math]::Floor($s / 3600))) }
    return (T 'tempo.d' ([math]::Floor($s / 86400)))
  } catch { return '' }
}

function Open-Url([string]$u) {
  if (-not $u) { return }
  try { Start-Process $u } catch { <# sem navegador padrao: nada a fazer #> }
}
# relatorio e fila.md: so abre arquivo .md que existe (o caminho vem da fila.md, escrita pelo Claude; Start-Process
# num .exe/.bat/.lnk executaria o arquivo). O servidor ja filtra; isto e a segunda barreira.
function Open-Markdown([string]$p) {
  if (-not $p -or $p -notmatch '\.md$' -or -not (Test-Path -LiteralPath $p -PathType Leaf)) {
    Show-Toast 'Arquivo nao encontrado (so abro .md da pasta de relatorios).' 'Warning' 'Fila'
    return
  }
  # 1) programa padrao do Windows para .md; 2) sem associacao (Start-Process da "Aplicativo nao encontrado"):
  # VS Code pela URL vscode://file/ (so abre o arquivo como texto); 3) Bloco de Notas, com o caminho como argumento.
  try { Start-Process -FilePath $p -ErrorAction Stop; return } catch { <# sem programa associado: tenta o proximo #> }
  try {
    $full = [System.IO.Path]::GetFullPath($p)
    $partes = @($full -split '\\' | ForEach-Object { [uri]::EscapeDataString($_) })
    # o drive (C:) fica sem codificar o ':'
    $partes[0] = $full.Substring(0, 2)
    Start-Process -FilePath ('vscode://file/' + ($partes -join '/')) -ErrorAction Stop
    return
  } catch { <# VS Code nao instalado: tenta o Bloco de Notas #> }
  try { Start-Process -FilePath 'notepad.exe' -ArgumentList @("`"$p`"") -ErrorAction Stop }
  catch { Show-Toast 'Nao consegui abrir o arquivo (nenhum programa para .md).' 'Warning' 'Fila' }
}
function Get-VsCodeUrl([string]$id) { return "vscode://anthropic.claude-code/open?session=$([uri]::EscapeDataString($id))" }

function New-Dot([string]$color, [double]$size) {
  $d = New-Object System.Windows.Shapes.Ellipse
  $d.Width = $size; $d.Height = $size; $d.Fill = $script:C[$color]
  if ($color -eq 'blue' -and $script:cfg.animacoes) {
    $a = New-Object System.Windows.Media.Animation.DoubleAnimation(1.0, 0.25, [TimeSpan]::FromMilliseconds(900))
    $a.AutoReverse = $true
    $a.RepeatBehavior = [System.Windows.Media.Animation.RepeatBehavior]::Forever
    $d.BeginAnimation([System.Windows.UIElement]::OpacityProperty, $a)
  }
  return $d
}

function New-Text([string]$text, [double]$size, $brush) {
  $t = New-Object System.Windows.Controls.TextBlock
  $t.Text = $text; $t.FontSize = $size; $t.Foreground = $brush; $t.VerticalAlignment = 'Center'
  return $t
}

function New-Row($it, [bool]$flash) {
  $row = New-Object System.Windows.Controls.Border
  $row.CornerRadius = New-Object System.Windows.CornerRadius(9)
  $row.Padding = New-Object System.Windows.Thickness(8, 6, 8, 6)
  $row.Margin = New-Object System.Windows.Thickness(0, 1, 0, 1)
  $row.Cursor = [System.Windows.Input.Cursors]::Hand
  $base = if ($flash) { $script:Tint[$it.color] } else { $script:CLEAR }
  $row.Background = $base
  $row.Tag = @{ id = [string]$it.id; web = $it.url; base = $base }

  $g = New-Object System.Windows.Controls.Grid
  $c0 = New-Object System.Windows.Controls.ColumnDefinition; $c0.Width = New-Object System.Windows.GridLength(18)
  $c1 = New-Object System.Windows.Controls.ColumnDefinition
  $g.ColumnDefinitions.Add($c0); $g.ColumnDefinitions.Add($c1)

  $dot = New-Dot $it.color 9
  $dot.VerticalAlignment = 'Top'; $dot.HorizontalAlignment = 'Left'
  $dot.Margin = New-Object System.Windows.Thickness(1, 5, 0, 0)
  [System.Windows.Controls.Grid]::SetColumn($dot, 0)
  $g.Children.Add($dot) | Out-Null

  $sp = New-Object System.Windows.Controls.StackPanel
  [System.Windows.Controls.Grid]::SetColumn($sp, 1)
  $t = New-Text ([string]$it.title) 12.5 $(if ($it.color -eq 'gray') { $script:MUTED } else { $script:FG })
  $t.FontWeight = 'SemiBold'; $t.TextTrimming = 'CharacterEllipsis'
  # titulo + % da janela de 5h que esse chat gastou
  $tl = New-Object System.Windows.Controls.Grid
  $tl.ColumnDefinitions.Add((New-Col 1 'Star')); $tl.ColumnDefinitions.Add((New-Col 1 'Auto'))
  [System.Windows.Controls.Grid]::SetColumn($t, 0); $tl.Children.Add($t) | Out-Null
  if ($null -ne $it.pct5h) {
    $p = [double]$it.pct5h
    $ptxt = if ($p -gt 0 -and $p -lt 1) { '<1%' } elseif ($p -lt 10) { $p.ToString('0.#', $script:CULTURE) + '%' } else { ([Math]::Round($p)).ToString() + '%' }
    $pb = if ($p -ge 50) { $script:RED } elseif ($p -ge 25) { $script:C.yellow } elseif ($p -ge 5) { $script:FG } else { $script:MUTED }
    $pt = New-Text $ptxt 11.5 $pb
    $pt.FontWeight = 'SemiBold'; $pt.Margin = New-Object System.Windows.Thickness(8, 0, 0, 0)
    [System.Windows.Controls.Grid]::SetColumn($pt, 1); $tl.Children.Add($pt) | Out-Null
  }
  $sp.Children.Add($tl) | Out-Null

  $m = New-Object System.Windows.Controls.TextBlock
  $m.FontSize = 11.5; $m.TextTrimming = 'CharacterEllipsis'; $m.Margin = New-Object System.Windows.Thickness(0, 1, 0, 0)
  $r1 = New-Object System.Windows.Documents.Run([string]$it.label); $r1.Foreground = $script:C[$it.color]
  $D = $script:DOT
  $m.Inlines.Add($r1)
  # com 2+ contas: nome da conta na cor dela
  if ($script:multiPerfil -and $it.profileName) {
    $rs = New-Object System.Windows.Documents.Run("  $D  "); $rs.Foreground = $script:MUTED; $m.Inlines.Add($rs)
    $rp = New-Object System.Windows.Documents.Run([string]$it.profileName); $rp.Foreground = (Get-HexBrush $it.profileColor); $m.Inlines.Add($rp)
  }
  $extra = "  $D  $($it.project)  $D  $(Get-Ago $it.since)"
  if ($it.workingSubs -gt 0) { $extra += "  $D  " + (T 'chat.subagentes' $it.workingSubs) }
  $r2 = New-Object System.Windows.Documents.Run($extra); $r2.Foreground = $script:MUTED
  $m.Inlines.Add($r2)
  $sp.Children.Add($m) | Out-Null
  $g.Children.Add($sp) | Out-Null
  $row.Child = $g

  # passar o mouse: detalhes (uso da janela, custo, tokens, modelo...). Atualizado no lugar a cada leitura.
  $tip = New-Object System.Windows.Controls.TextBlock
  $tip.Text = $(if ($it.info) { [string]$it.info } else { [string]$it.detail })
  $tip.TextWrapping = 'Wrap'; $tip.MaxWidth = 380
  $row.ToolTip = $tip
  [System.Windows.Controls.ToolTipService]::SetShowDuration($row, 120000)
  [System.Windows.Controls.ToolTipService]::SetInitialShowDelay($row, 350)
  $script:tipBlocks[[string]$it.id] = $tip
  $row.Add_MouseEnter({ $this.Background = $script:HOVER })
  $row.Add_MouseLeave({ $this.Background = $this.Tag.base })
  $row.Add_MouseLeftButtonUp({ Open-Url (Get-VsCodeUrl $this.Tag.id) })

  $cm = New-Object System.Windows.Controls.ContextMenu
  $mi1 = New-Object System.Windows.Controls.MenuItem; $mi1.Header = (T 'chat.abrirVscode'); $mi1.Tag = $row.Tag
  $mi1.Add_Click({ Open-Url (Get-VsCodeUrl $this.Tag.id) })
  $cm.Items.Add($mi1) | Out-Null
  if ($it.url) {
    $mi2 = New-Object System.Windows.Controls.MenuItem; $mi2.Header = (T 'chat.abrirWeb'); $mi2.Tag = $row.Tag
    $mi2.Add_Click({ Open-Url $this.Tag.web })
    $cm.Items.Add($mi2) | Out-Null
  }
  $row.ContextMenu = $cm
  return $row
}

# aba do cabecalho. $icon: so o simbolo + a contagem (nome no tooltip), para caber no widget estreito.
# Simbolo: bolinha na cor da aba (chats) ou glifo (afazeres, fila).
function New-Tab([string]$key, [string]$label, [int]$count, [bool]$icon = $false, [string]$dot = '') {
  $b = New-Object System.Windows.Controls.Border
  $b.CornerRadius = New-Object System.Windows.CornerRadius(8)
  $b.Padding = $(if ($icon) { New-Object System.Windows.Thickness(7, 3, 7, 4) } else { New-Object System.Windows.Thickness(8, 3, 8, 4) })
  $b.Margin = New-Object System.Windows.Thickness(0, 0, $(if ($icon) { 2 } else { 4 }), 0)
  $b.Cursor = [System.Windows.Input.Cursors]::Hand
  $on = $script:tab -eq $key -and -not $script:cfgOpen
  $b.Background = $(if ($on) { $script:TABON } else { $script:CLEAR })
  $b.Tag = $key
  [System.Windows.Automation.AutomationProperties]::SetName($b, $label)
  $p = New-Object System.Windows.Controls.StackPanel; $p.Orientation = 'Horizontal'
  if ($icon) {
    $b.ToolTip = $label
    if ($dot) {
      $sym = New-Object System.Windows.Shapes.Ellipse
      $sym.Width = 8; $sym.Height = 8; $sym.Fill = $script:C[$dot]; $sym.VerticalAlignment = 'Center'
    } else {
      $sym = New-Text $(if ($key -eq 'fila') { $script:GLYPH_QUEUE } else { $script:GLYPH_CHECK }) 11 $(if ($on) { $script:FG } else { $script:MUTED })
      $sym.FontFamily = New-Object System.Windows.Media.FontFamily('Segoe MDL2 Assets')
    }
    $p.Children.Add($sym) | Out-Null
    $n = New-Text ([string]$count) 11.5 $(if ($on) { $script:FG } else { $script:MUTED })
    if ($on) { $n.FontWeight = 'SemiBold' }
    $n.Margin = New-Object System.Windows.Thickness(5, 0, 0, 0)
    $p.Children.Add($n) | Out-Null
  } else {
    $t = New-Text $label 12 $(if ($on) { $script:FG } else { $script:MUTED })
    $t.FontWeight = $(if ($on) { 'SemiBold' } else { 'Normal' })
    $n = New-Text ([string]$count) 11 $script:MUTED
    $n.Margin = New-Object System.Windows.Thickness(6, 0, 0, 0)
    $p.Children.Add($t) | Out-Null; $p.Children.Add($n) | Out-Null
  }
  $b.Child = $p
  $b.Add_MouseLeftButtonDown({
    param($s, $e)
    $e.Handled = $true
    $script:tab = $s.Tag
    $script:cfgOpen = $false
    $script:lastFrameSig = ''; $script:lastListSig = ''
    Save-State
    Render
  })
  return $b
}

function Set-Counts($counts) {
  $script:Counts.Children.Clear()
  foreach ($k in 'yellow', 'blue', 'green', 'gray') {
    $n = [int]$counts.$k
    if ($n -le 0) { continue }
    $p = New-Object System.Windows.Controls.StackPanel
    $p.Orientation = 'Horizontal'; $p.Margin = New-Object System.Windows.Thickness(8, 0, 0, 0)
    $d = New-Dot $k 8; $d.VerticalAlignment = 'Center'
    $tb = New-Text ([string]$n) 12 $script:FG
    $tb.Margin = New-Object System.Windows.Thickness(4, 0, 0, 0)
    $p.Children.Add($d) | Out-Null; $p.Children.Add($tb) | Out-Null
    $script:Counts.Children.Add($p) | Out-Null
  }
}

# ---- barra superior: gasto do dia + agente atual ----
function Format-Usd($v) {
  try { return 'US$ ' + ([double]$v).ToString('N2', $script:CULTURE) } catch { return 'US$ --' }
}


function Get-Level([int]$pct) {
  if ($pct -ge 85) { return $script:RED }
  if ($pct -ge 60) { return $script:C.yellow }
  return $script:C.green
}

function Format-Reset($iso) {
  if (-not $iso) { return '' }
  try {
    $t = if ($iso -is [datetime]) { [DateTimeOffset]$iso } else { [DateTimeOffset]::Parse([string]$iso) }
    $l = $t.ToLocalTime()
    if ($l.Date -eq [DateTime]::Today) { return $l.ToString('HH:mm', $script:CULTURE) }
    return $l.ToString('ddd HH:mm', $script:CULTURE)
  } catch { return '' }
}

function New-Col([double]$w, [string]$unit) {
  $c = New-Object System.Windows.Controls.ColumnDefinition
  $c.Width = New-Object System.Windows.GridLength($w, [System.Windows.GridUnitType]::$unit)
  return $c
}

# linha "5 horas [=====-----] 65%  05:30"
function Set-PlanRow($grid, [string]$label, $w) {
  $grid.Children.Clear(); $grid.ColumnDefinitions.Clear()
  foreach ($c in @((New-Col 56 'Pixel'), (New-Col 1 'Star'), (New-Col 40 'Pixel'), (New-Col 66 'Pixel'))) { $grid.ColumnDefinitions.Add($c) }

  $l = New-Text $label 11.5 $script:MUTED
  [System.Windows.Controls.Grid]::SetColumn($l, 0); $grid.Children.Add($l) | Out-Null

  $pct = if ($w) { [int]$w.percent } else { 0 }
  $pct = [Math]::Max(0, [Math]::Min(100, $pct))
  $bar = New-Object System.Windows.Controls.Grid
  $bar.Height = 6; $bar.VerticalAlignment = 'Center'
  $bar.ColumnDefinitions.Add((New-Col ([Math]::Max($pct, 0.001)) 'Star'))
  $bar.ColumnDefinitions.Add((New-Col ([Math]::Max(100 - $pct, 0.001)) 'Star'))
  $track = New-Object System.Windows.Controls.Border
  $track.CornerRadius = New-Object System.Windows.CornerRadius(3); $track.Background = $script:TRACK
  [System.Windows.Controls.Grid]::SetColumnSpan($track, 2)
  $bar.Children.Add($track) | Out-Null
  if ($w -and $pct -gt 0) {
    $fill = New-Object System.Windows.Controls.Border
    $fill.CornerRadius = New-Object System.Windows.CornerRadius(3); $fill.Background = (Get-Level $pct)
    $bar.Children.Add($fill) | Out-Null
  }
  [System.Windows.Controls.Grid]::SetColumn($bar, 1); $grid.Children.Add($bar) | Out-Null

  $p = New-Text $(if ($w) { "$pct%" } else { '--' }) 12 $script:FG
  $p.FontWeight = 'SemiBold'; $p.HorizontalAlignment = 'Right'
  [System.Windows.Controls.Grid]::SetColumn($p, 2); $grid.Children.Add($p) | Out-Null

  $r = New-Text (Format-Reset $(if ($w) { $w.resetsAt } else { $null })) 11.5 $script:MUTED
  $r.HorizontalAlignment = 'Right'
  [System.Windows.Controls.Grid]::SetColumn($r, 3); $grid.Children.Add($r) | Out-Null
}

# ---- contas (perfis): cada pasta de configuracao do Claude = uma conta logada ----
$script:brushCache = @{}
function Get-HexBrush([string]$hex) {
  if (-not $hex) { return $script:MUTED }
  if (-not $script:brushCache.ContainsKey($hex)) {
    try { $script:brushCache[$hex] = New-Brush $hex } catch { $script:brushCache[$hex] = $script:MUTED }
  }
  return $script:brushCache[$hex]
}

# lista de contas vinda do servidor; servidor antigo (sem "profiles") vira uma conta so.
# Quem usa .Count ou [0] chama com @(Get-Profiles ...): com 1 conta o PowerShell devolve o objeto solto, sem .Count
function Get-Profiles($data) {
  if ($data -and $data.profiles) { return @($data.profiles) }
  return @([pscustomobject]@{
      id = ''; nome = ''; sigla = ''; cor = $null; email = $null
      plan = $(if ($data) { $data.plan } else { $null }); spend = $(if ($data) { $data.spend } else { $null })
    })
}

# passar o mouse nas barras: dolar gasto hoje + horario do reset
function Get-PlanTip($pf, [bool]$multi) {
  $plan = $pf.plan
  $tip = ''
  if ($multi) { $tip += [string]$pf.nome + $(if ($pf.email) { " ($($pf.email))" } else { '' }) + "`n" }
  $tip += (T 'plano.gastoHoje' $(if ($null -ne $pf.spend) { Format-Usd $pf.spend.today } else { 'US$ --' }))
  $tip += "`n" + $(if ($multi) { T 'plano.estimativaConta' } else { T 'plano.estimativa' })
  if ($plan) {
    $tip += "`n`n" + (T 'plano.reset' (Format-Reset $plan.session.resetsAt) (Format-Reset $plan.week.resetsAt))
    $tip += "`n" + (T 'plano.lido' (Format-Reset $plan.at)) + $(if ($plan.source -ne 'live') { T 'plano.cache' } else { '' })
  } elseif ($multi -and -not $pf.email) {
    $tip += "`n`n" + (T 'plano.semLogin')
  } else {
    $tip += "`n`n" + (T 'plano.naoCarregou')
  }
  return $tip
}

# contas que aparecem: todas ou so a escolhida no seletor (escolha que sumiu do perfis.json volta para "todas")
function Get-ShownProfiles($profs) {
  if ($script:perfilSel) {
    $sel = @($profs | Where-Object { [string]$_.id -eq $script:perfilSel })
    if ($sel.Count) { return $sel }
    $script:perfilSel = ''
  }
  return $profs
}

function Select-Perfil([string]$id) {
  $script:perfilSel = $id
  $script:lastFrameSig = ''; $script:lastListSig = ''
  Save-State
  Render
}

$script:apiTrocar = "http://127.0.0.1:$Port/api/contas/trocar"
$script:GLYPH_SWAP = [string][char]0xE8AB   # Segoe MDL2: Switch

# POST no servidor; devolve @{ ok; msg } com a mensagem do servidor (ou de erro de conexao)
function Send-Api([string]$url, $obj) {
  try {
    $bytes = [Text.Encoding]::UTF8.GetBytes(($obj | ConvertTo-Json -Compress))
    $r = Invoke-RestMethod -Uri $url -Method Post -Headers @{ 'X-Chat-Monitor' = '1' } `
      -ContentType 'application/json; charset=utf-8' -Body $bytes -TimeoutSec 15
    return @{ ok = $true; msg = [string]$r.msg }
  } catch {
    $body = $null
    try { $body = $_.ErrorDetails.Message } catch { <# sem corpo de erro: cai na mensagem padrao #> }
    if (-not $body) {
      try {
        $resp = $_.Exception.Response
        if ($resp) { $sr = New-Object System.IO.StreamReader($resp.GetResponseStream(), [Text.Encoding]::UTF8); $body = $sr.ReadToEnd(); $sr.Close() }
      } catch { <# sem corpo de erro: cai na mensagem padrao #> }
    }
    $msg = 'Nao consegui falar com o servidor do painel.'
    try { if ($body) { $j = $body | ConvertFrom-Json; if ($j.error) { $msg = [string]$j.error } } } catch { <# corpo nao e JSON: fica a mensagem padrao #> }
    return @{ ok = $false; msg = $msg }
  }
}

# troca os logins entre a conta principal (1a do perfis.json) e a escolhida (ou a 2a)
function Invoke-TrocarContas {
  $profs = @(Get-Profiles $script:data)
  if ($profs.Count -lt 2) { return }
  $a = $profs[0]
  $b = @($profs | Where-Object { [string]$_.id -eq $script:perfilSel -and [string]$_.id -ne [string]$a.id })[0]
  if (-not $b) { $b = $profs[1] }
  $ea = if ($a.email) { [string]$a.email } else { T 'conta.semLogin' }
  $eb = if ($b.email) { [string]$b.email } else { T 'conta.semLogin' }
  $txt = T 'conta.trocarPergunta' ([string]$a.nome) $ea $eb ([string]$b.nome)
  $res = [System.Windows.MessageBox]::Show($script:win, $txt, (T 'conta.trocarTitulo'), 'YesNo', 'Question')
  if ($res -ne 'Yes') { return }
  $r = Send-Api $script:apiTrocar @{ perfil = [string]$b.id }
  if ($r.ok) { Show-Toast $r.msg 'Info' (T 'conta.trocadas') } else { Show-Toast $r.msg 'Warning' (T 'conta.trocarTitulo') }
  $script:lastFrameSig = ''
  try { Update-Widget } catch { <# o proximo ciclo atualiza de novo #> }
}

$script:apiPerfis = "http://127.0.0.1:$Port/api/perfis"
$script:AACUTE = [string][char]0x00E1

# operacao nas contas (criar, entrar, renomear, fila, remover); mostra a mensagem do servidor
function Invoke-PerfilOp($obj, [string]$titulo) {
  $r = Send-Api $script:apiPerfis $obj
  if ($r.ok) { Show-Toast $r.msg 'Info' $titulo } else { Show-Toast $r.msg 'Warning' $titulo }
  $script:lastFrameSig = ''
  try { Update-Widget } catch { <# o proximo ciclo atualiza de novo #> }
  return $r
}

# caixinha para digitar o nome ('' = cancelou)
function Read-NomeConta([string]$pergunta, [string]$titulo, [string]$padrao) {
  try { return ([Microsoft.VisualBasic.Interaction]::InputBox($pergunta, $titulo, $padrao)).Trim() } catch { return '' }
}

# botao + : conta nova (pasta ~/.claude-contaN) e abre o terminal para o login
function Invoke-NovaConta {
  $n = @(Get-Profiles $script:data).Count + 1
  $nome = Read-NomeConta (T 'conta.novaPergunta') (T 'conta.novaTitulo') (T 'conta.novaPadrao' $n)
  if (-not $nome) { return }
  $r = Invoke-PerfilOp @{ op = 'criar'; nome = $nome } (T 'conta.nova')
  if ($r.ok) { Select-Perfil '' }
}

# menu do botao direito na sigla de uma conta
function New-PerfilMenu($pf, [bool]$principal) {
  $cm = New-Object System.Windows.Controls.ContextMenu
  $cm.Items.Add((New-MenuItem (T 'conta.entrar') ([string]$pf.id) {
        Invoke-PerfilOp @{ op = 'entrar'; perfil = [string]$this.Tag } (T 'conta.contas') | Out-Null })) | Out-Null
  $cm.Items.Add((New-MenuItem (T 'conta.renomear') $pf {
        $p = $this.Tag
        $nome = Read-NomeConta (T 'conta.renomearPergunta') (T 'conta.renomearTitulo') ([string]$p.nome)
        if ($nome -and $nome -ne [string]$p.nome) { Invoke-PerfilOp @{ op = 'renomear'; perfil = [string]$p.id; nome = $nome } (T 'conta.contas') | Out-Null }
      })) | Out-Null
  if ($script:cfg.afazeresFila) {
    $mf = New-MenuItem (T 'conta.usarFila') $pf {
      Invoke-PerfilOp @{ op = 'fila'; perfil = [string]$this.Tag.id; on = [bool]$this.IsChecked } 'Fila' | Out-Null
    }
    $mf.IsCheckable = $true; $mf.IsChecked = ($pf.fila -ne $false)
    $mf.ToolTip = T 'conta.usarFilaTip'
    $cm.Items.Add($mf) | Out-Null
  }
  # memoria: propria ou um grupo (contas do mesmo grupo compartilham a memoria de todos os projetos)
  $cm.Items.Add((New-MemoriaMenu $pf)) | Out-Null
  if (-not $principal) {
    $cm.Items.Add((New-Object System.Windows.Controls.Separator)) | Out-Null
    $cm.Items.Add((New-MenuItem (T 'conta.tirar') $pf {
          $p = $this.Tag
          $txt = T 'conta.tirarPergunta' ([string]$p.nome)
          if ([System.Windows.MessageBox]::Show($script:win, $txt, (T 'conta.tirarTitulo'), 'YesNo', 'Question') -ne 'Yes') { return }
          Invoke-PerfilOp @{ op = 'remover'; perfil = [string]$p.id } (T 'conta.contas') | Out-Null
        })) | Out-Null
  }
  return $cm
}

function New-Chip([string]$id, [string]$label, $brush, [string]$tip) {
  $b = New-Object System.Windows.Controls.Border
  $b.CornerRadius = New-Object System.Windows.CornerRadius(7)
  $b.Padding = New-Object System.Windows.Thickness(8, 2, 8, 3)
  $b.Margin = New-Object System.Windows.Thickness(0, 0, 4, 0)
  $b.Cursor = [System.Windows.Input.Cursors]::Hand
  $on = $script:perfilSel -eq $id
  $b.Background = $(if ($on) { $script:TABON } else { $script:CLEAR })
  $b.Tag = $id
  $t = New-Text $label 11.5 $(if ($on) { $brush } else { $script:MUTED })
  $t.FontWeight = $(if ($on) { 'SemiBold' } else { 'Normal' })
  $b.Child = $t
  if ($tip) { $b.ToolTip = $tip }
  $b.Add_MouseLeftButtonDown({ param($s, $e) $e.Handled = $true; Select-Perfil ([string]$s.Tag) })
  return $b
}

# faixa "Todas | C1 | C2 | + ........ Trocar", como abas de navegador: + cria conta, botao direito na sigla
# entra, renomeia, liga/desliga na fila ou tira. Com 1 conta so aparecem a sigla e o +.
function Set-PerfilBar($profs) {
  $profs = @($profs)
  $bar = $script:PerfilBar
  $bar.Children.Clear(); $bar.ColumnDefinitions.Clear()
  if ($profs.Count -lt 1 -or -not $profs[0].id) { $bar.Visibility = 'Collapsed'; return }   # servidor antigo, sem contas
  $bar.Visibility = 'Visible'
  $bar.ColumnDefinitions.Add((New-Col 1 'Star')); $bar.ColumnDefinitions.Add((New-Col 1 'Auto'))
  $chips = New-Object System.Windows.Controls.StackPanel; $chips.Orientation = 'Horizontal'
  if ($profs.Count -ge 2) { $chips.Children.Add((New-Chip '' (T 'conta.todas') $script:FG (T 'conta.todasTip'))) | Out-Null }
  $i = 0
  foreach ($pf in $profs) {
    $tip = [string]$pf.nome + $(if ($pf.email) { " ($($pf.email))" } else { ' (' + (T 'conta.semLogin') + ')' })
    if ($script:cfg.afazeresFila -and $pf.fila -eq $false) { $tip += "`n" + (T 'conta.foraFila') }
    $gm = Get-GrupoMemoria ([string]$pf.memoria)
    if ($gm) { $tip += "`n" + (T 'conta.memoriaGrupoTip' ([string]$gm.nome)) }
    $tip += "`n" + $(if ($script:cfg.afazeresFila) { T 'conta.menuTipFila' } else { T 'conta.menuTip' })
    $chip = New-Chip ([string]$pf.id) ([string]$pf.sigla) (Get-HexBrush $pf.cor) $tip
    $chip.ContextMenu = New-PerfilMenu $pf ($i -eq 0)
    $chips.Children.Add($chip) | Out-Null
    $i++
  }
  # + (nova conta)
  $plus = New-Object System.Windows.Controls.Border
  $plus.CornerRadius = New-Object System.Windows.CornerRadius(7)
  $plus.Padding = New-Object System.Windows.Thickness(7, 0, 7, 1)
  $plus.Cursor = [System.Windows.Input.Cursors]::Hand
  $plus.Background = $script:CLEAR
  $plus.Child = (New-Text '+' 14 $script:MUTED)
  $plus.ToolTip = T 'conta.novaTip'
  $plus.Add_MouseEnter({ $this.Background = $script:HOVER })
  $plus.Add_MouseLeave({ $this.Background = $script:CLEAR })
  $plus.Add_MouseLeftButtonDown({ param($s, $e) $e.Handled = $true; Invoke-NovaConta })
  $chips.Children.Add($plus) | Out-Null
  [System.Windows.Controls.Grid]::SetColumn($chips, 0); $bar.Children.Add($chips) | Out-Null
  if ($profs.Count -lt 2) { return }

  $sw = New-Object System.Windows.Controls.Border
  $sw.CornerRadius = New-Object System.Windows.CornerRadius(7)
  $sw.Padding = New-Object System.Windows.Thickness(8, 2, 8, 3)
  $sw.Cursor = [System.Windows.Input.Cursors]::Hand
  $sw.Background = $script:CLEAR
  $sp = New-Object System.Windows.Controls.StackPanel; $sp.Orientation = 'Horizontal'
  $g = New-Text $script:GLYPH_SWAP 11 $script:FG; $g.FontFamily = 'Segoe MDL2 Assets'; $g.Margin = New-Object System.Windows.Thickness(0, 1, 6, 0)
  $sp.Children.Add($g) | Out-Null
  $sp.Children.Add((New-Text (T 'conta.trocar') 11.5 $script:FG)) | Out-Null
  $sw.Child = $sp
  $a = $profs[0]
  $b = @($profs | Where-Object { [string]$_.id -eq $script:perfilSel -and [string]$_.id -ne [string]$a.id })[0]
  if (-not $b) { $b = $profs[1] }
  $sw.ToolTip = T 'conta.trocarTip' ([string]$a.nome) ([string]$b.nome)
  $sw.Add_MouseEnter({ $this.Background = $script:HOVER })
  $sw.Add_MouseLeave({ $this.Background = $script:CLEAR })
  $sw.Add_MouseLeftButtonDown({ param($s, $e) $e.Handled = $true; Invoke-TrocarContas })
  [System.Windows.Controls.Grid]::SetColumn($sw, 1); $bar.Children.Add($sw) | Out-Null
}

function Set-TopBar($data) {
  $all = @(Get-Profiles $data)
  $multi = $all.Count -gt 1
  Set-PerfilBar $all
  $profs = @(Get-ShownProfiles $all)
  $script:Plans.Children.Clear()
  $script:Plans.Visibility = $(if ($script:cfg.mostrarPlano) { 'Visible' } else { 'Collapsed' })
  $script:Agent.Visibility = $(if ($script:cfg.mostrarAgente) { 'Visible' } else { 'Collapsed' })
  # nada para mostrar no topo (uma conta, sem plano e sem agente): some a faixa e a linha
  $vazio = $script:PerfilBar.Visibility -ne 'Visible' -and -not $script:cfg.mostrarPlano -and -not $script:cfg.mostrarAgente
  $script:TopBar.Visibility = $(if ($vazio) { 'Collapsed' } else { 'Visible' })
  $script:TopLine.Visibility = $script:TopBar.Visibility
  if (-not $script:cfg.mostrarPlano) { $profs = @() }
  $i = 0
  foreach ($pf in $profs) {
    $plan = $pf.plan
    $tip = Get-PlanTip $pf $multi
    if ($multi) {
      # cabecalho da conta: nome (cor da conta) + e-mail
      $h = New-Object System.Windows.Controls.TextBlock
      $h.FontSize = 11; $h.TextTrimming = 'CharacterEllipsis'
      $h.Margin = New-Object System.Windows.Thickness(0, $(if ($i -gt 0) { 2 } else { 0 }), 0, 3)
      $rn = New-Object System.Windows.Documents.Run([string]$pf.nome); $rn.Foreground = (Get-HexBrush $pf.cor); $rn.FontWeight = 'SemiBold'
      $h.Inlines.Add($rn)
      $mail = if ($pf.email) { [string]$pf.email } else { T 'conta.semLogin' }
      $re = New-Object System.Windows.Documents.Run("  $($script:DOT)  $mail"); $re.Foreground = $script:MUTED
      $h.Inlines.Add($re)
      $h.ToolTip = $tip
      $script:Plans.Children.Add($h) | Out-Null
    }
    $g1 = New-Object System.Windows.Controls.Grid; $g1.Margin = New-Object System.Windows.Thickness(0, 0, 0, 5)
    Set-PlanRow $g1 (T 'plano.5h') $(if ($plan) { $plan.session } else { $null })
    $g1.ToolTip = $tip
    $g2 = New-Object System.Windows.Controls.Grid; $g2.Margin = New-Object System.Windows.Thickness(0, 0, 0, 7)
    Set-PlanRow $g2 (T 'plano.semana') $(if ($plan) { $plan.week } else { $null })
    $g2.ToolTip = $tip
    $script:Plans.Children.Add($g1) | Out-Null
    $script:Plans.Children.Add($g2) | Out-Null
    $i++
  }

  $script:Agent.Children.Clear()
  $cur = if ($data) { $data.current } else { $null }
  if (-not $cur) {
    $script:Agent.Children.Add((New-Text (T 'agente.nenhum') 11.5 $script:MUTED)) | Out-Null
    $script:Agent.ToolTip = $null
    return
  }
  $d = New-Dot 'blue' 7; $d.VerticalAlignment = 'Center'; $d.Margin = New-Object System.Windows.Thickness(0, 0, 6, 0)
  $t = New-Object System.Windows.Controls.TextBlock
  $t.FontSize = 12; $t.VerticalAlignment = 'Center'; $t.TextTrimming = 'CharacterEllipsis'; $t.MaxWidth = 190
  $r1 = New-Object System.Windows.Documents.Run([string]$cur.agent); $r1.Foreground = $script:FG; $r1.FontWeight = 'SemiBold'
  $t.Inlines.Add($r1)
  if ($cur.model) { $r2 = New-Object System.Windows.Documents.Run("  $($script:DOT)  $($cur.model)"); $r2.Foreground = $script:MUTED; $t.Inlines.Add($r2) }
  if ($cur.others -gt 0) { $r3 = New-Object System.Windows.Documents.Run("  +$($cur.others)"); $r3.Foreground = $script:C.blue; $t.Inlines.Add($r3) }
  $script:Agent.Children.Add($d) | Out-Null
  $script:Agent.Children.Add($t) | Out-Null
  $tip = (T 'agente.agora' ([string]$cur.agent) ([string]$cur.task)) + "`n" + (T 'agente.chat' ([string]$cur.chat))
  if ($cur.others -gt 0) { $tip += "`n" + (T 'agente.mais' $cur.others) }
  $script:Agent.ToolTip = $tip
}

$TopBar.Add_MouseLeftButtonDown({
  param($s, $e)
  if ($e.ClickCount -eq 2) { Switch-CollapsedOrDock; return }
  Invoke-WidgetDrag
})

# ---- encolher / voltar ----
function Set-Collapsed([bool]$c) {
  $script:collapsed = $c
  $script:lastFrameSig = ''; $script:lastListSig = ''
  Save-State
  Render
}
$Toggle.Add_MouseEnter({ $this.Background = $script:HOVER })
$Toggle.Add_MouseLeave({ $this.Background = $script:CLEAR })
$Toggle.Add_MouseLeftButtonDown({ param($s, $e) $e.Handled = $true; Switch-CollapsedOrDock })

# arrastar pelo cabecalho; duplo clique tambem encolhe/volta
$Header.Add_MouseLeftButtonDown({
  param($s, $e)
  if ($e.ClickCount -eq 2) { Switch-CollapsedOrDock; return }
  Invoke-WidgetDrag
})

# ---- aba na borda da tela ----
# Soltar o widget encostado na borda esquerda/direita vira uma aba fininha presa na borda.
# Clique na aba abre o widget inteiro encostado na borda; clicar fora (ou no botao do canto) recolhe.
# Arrastar a aba para longe da borda (ou arrastar o widget aberto) solta de novo.
$script:DOCK_SNAP = 6        # distancia da borda (px) que ja conta como "encostou"
$script:DOCK_PEEK = 6        # quanto da aba fica escondido fora da tela (aparece no hover)

function Test-DockTab { return [bool]($script:dock -and -not $script:peek) }
function Test-Collapsed { return [bool]($script:collapsed -and -not $script:dock) }

# area de trabalho do monitor onde o widget esta (em unidades WPF) e se ha outro monitor colado em cada lado
function Get-ScreenInfo {
  $sx = 1.0; $sy = 1.0
  $src = [System.Windows.PresentationSource]::FromVisual($script:win)
  if ($src -and $src.CompositionTarget) { $m = $src.CompositionTarget.TransformFromDevice; $sx = $m.M11; $sy = $m.M22 }
  # monitor pelo centro da janela (pelo handle, logo ao abrir, o Windows ainda devolve o monitor principal)
  $ww = [Math]::Max(1, $script:win.ActualWidth); $wh = [Math]::Max(1, $script:win.ActualHeight)
  $cx = [int](($script:win.Left + $ww / 2) / $sx); $cy = [int](($script:win.Top + $wh / 2) / $sy)
  $scr = [System.Windows.Forms.Screen]::FromPoint((New-Object System.Drawing.Point($cx, $cy)))
  $w = $scr.WorkingArea; $b = $scr.Bounds
  $hasL = $false; $hasR = $false
  foreach ($o in [System.Windows.Forms.Screen]::AllScreens) {
    if ($o.DeviceName -eq $scr.DeviceName) { continue }
    $ob = $o.Bounds
    if (-not ($ob.Top -lt $b.Bottom -and $ob.Bottom -gt $b.Top)) { continue }
    if ([Math]::Abs($ob.Left - $b.Right) -le 2) { $hasR = $true }
    if ([Math]::Abs($ob.Right - $b.Left) -le 2) { $hasL = $true }
  }
  return @{
    left = $w.Left * $sx; right = $w.Right * $sx; top = $w.Top * $sy; bottom = $w.Bottom * $sy
    hasLeft = $hasL; hasRight = $hasR
  }
}

# visual da aba conforme o lado (lado da borda reto e colado; o resto arredondado, com sombra)
function Set-DockSideVisual {
  $r = $script:dock -ne 'left'
  $script:DockTab.HorizontalAlignment = $(if ($r) { 'Right' } else { 'Left' })
  $script:DockTab.CornerRadius = $(if ($r) { New-Object System.Windows.CornerRadius(12, 0, 0, 12) } else { New-Object System.Windows.CornerRadius(0, 12, 12, 0) })
  $script:DockTab.BorderThickness = $(if ($r) { New-Object System.Windows.Thickness(1, 1, 0, 1) } else { New-Object System.Windows.Thickness(0, 1, 1, 1) })
  $script:DockTab.Padding = $(if ($r) { New-Object System.Windows.Thickness(0, 10, $script:DOCK_PEEK, 10) } else { New-Object System.Windows.Thickness($script:DOCK_PEEK, 10, 0, 10) })
  $script:DockTab.Margin = $(if ($r) { New-Object System.Windows.Thickness(14, 12, 0, 12) } else { New-Object System.Windows.Thickness(0, 12, 14, 12) })
  $script:DockShift.BeginAnimation([System.Windows.Media.TranslateTransform]::XProperty, $null)
  $script:DockShift.X = $(if ($r) { $script:DOCK_PEEK } else { -$script:DOCK_PEEK })
}

# encosta a janela na borda (aba ou widget aberto) e mantem dentro da tela na vertical
function Set-DockPosition {
  if (-not $script:dock -or -not $script:win.IsLoaded) { return }
  $si = Get-ScreenInfo
  if (-not $si) { return }
  $w = $script:win.ActualWidth; $h = $script:win.ActualHeight
  if ($w -le 0) { return }
  $script:win.Left = $(if ($script:dock -eq 'right') { $si.right - $w } else { $si.left })
  $top = $(if ($null -ne $script:dockTop) { [double]$script:dockTop } else { $script:win.Top })
  $top = [Math]::Min($top, $si.bottom - $h)
  $script:win.Top = [Math]::Max($si.top, $top)
  if (-not $script:peek) { $script:dockTop = $script:win.Top }   # guarda a altura real da aba (ja dentro da tela)
}

function Update-DockLayout {
  $script:lastFrameSig = ''; $script:lastListSig = ''
  Render
  $script:win.UpdateLayout()
  Set-DockPosition
  Save-State
}

function Set-Dock([string]$side) {
  $script:dock = $side
  $script:peek = $false
  if ($side) { $script:dockTop = $script:win.Top; Set-DockSideVisual }
  Update-DockLayout
}

function Open-DockPeek {
  if (-not $script:dock -or $script:peek) { return }
  $script:peek = $true
  $script:peekAt = Get-Date
  Update-DockLayout
  try { $script:win.Activate() | Out-Null } catch { <# janela pode estar fechando #> }
}

function Close-DockPeek {
  if (-not $script:dock -or -not $script:peek) { return }
  $script:peek = $false
  Update-DockLayout
}

# botao do canto / duplo clique: aberto pela aba volta para a aba; solto encolhe / volta
function Switch-CollapsedOrDock {
  if ($script:dock) {
    # duplo clique na aba: o 2o clique cai no widget recem-aberto; nao fecha de novo
    if ($script:peekAt -and ((Get-Date) - $script:peekAt).TotalMilliseconds -lt 600) { return }
    Close-DockPeek
  } else { Set-Collapsed (-not $script:collapsed) }
}

# soltou o widget: encostou na borda (sem outro monitor daquele lado) vira aba; arrastado para longe, solta
function Invoke-WidgetDrag {
  $l0 = $script:win.Left; $t0 = $script:win.Top
  try { $script:win.DragMove() } catch { <# DragMove falha se o botao ja foi solto #> }
  if ([Math]::Abs($script:win.Left - $l0) -lt 2 -and [Math]::Abs($script:win.Top - $t0) -lt 2) { return }
  $si = Get-ScreenInfo
  $side = ''
  if ($si) {
    $rl = $script:win.Left + 12; $rr = $script:win.Left + $script:win.ActualWidth - 12   # borda visivel (sem a margem da sombra)
    if (-not $si.hasRight -and $rr -ge $si.right - $script:DOCK_SNAP) { $side = 'right' }
    elseif (-not $si.hasLeft -and $rl -le $si.left + $script:DOCK_SNAP) { $side = 'left' }
  }
  if ($side) { Set-Dock $side }
  elseif ($script:dock) { Set-Dock '' }
  else { Save-State }
}

# arrastar a aba: na vertical continua na borda; para longe da borda solta o widget ali
function Invoke-DockTabDrag {
  $l0 = $script:win.Left; $t0 = $script:win.Top
  try { $script:win.DragMove() } catch { <# DragMove falha se o botao ja foi solto #> }
  $dx = $script:win.Left - $l0; $dy = $script:win.Top - $t0
  if ([Math]::Abs($dx) -lt 3 -and [Math]::Abs($dy) -lt 3) {
    $script:win.Left = $l0; $script:win.Top = $t0
    Open-DockPeek
    return
  }
  $away = $(if ($script:dock -eq 'right') { -$dx } else { $dx })
  if ($away -gt 60) {
    $script:dock = ''; $script:peek = $false
    $script:lastFrameSig = ''; $script:lastListSig = ''
    Render
    $script:win.UpdateLayout()
    # o widget aberto fica inteiro dentro da tela
    $si = Get-ScreenInfo
    if ($si) {
      $w = $script:win.ActualWidth
      if ($script:win.Left + $w -gt $si.right) { $script:win.Left = $si.right - $w }
      if ($script:win.Left -lt $si.left) { $script:win.Left = $si.left }
    }
    Save-State
    return
  }
  $script:dockTop = $script:win.Top
  Set-DockPosition
  Save-State
}

function Set-DockHover([bool]$on) {
  $to = $(if ($on) { 0.0 } elseif ($script:dock -eq 'left') { [double](-$script:DOCK_PEEK) } else { [double]$script:DOCK_PEEK })
  $a = New-Object System.Windows.Media.Animation.DoubleAnimation($to, (New-Object System.Windows.Duration([TimeSpan]::FromMilliseconds(140))))
  $a.EasingFunction = New-Object System.Windows.Media.Animation.CubicEase
  [System.Windows.Media.Animation.Timeline]::SetDesiredFrameRate($a, 60)   # deslize curto: suave
  $script:DockShift.BeginAnimation([System.Windows.Media.TranslateTransform]::XProperty, $a)
  $script:DockTab.Background = $(if ($on) { $script:DOCK_BG_HOVER } else { $script:DOCK_BG })
}

$DockTab.Add_MouseEnter({ Set-DockHover $true })
$DockTab.Add_MouseLeave({ Set-DockHover $false })
$DockTab.Add_MouseLeftButtonDown({ param($s, $e) $e.Handled = $true; if ($e.ClickCount -ge 2) { return }; Invoke-DockTabDrag })

# aberto pela aba: clicar fora recolhe (abrir um chat no VS Code tambem recolhe)
$script:win.Add_Deactivated({ if ($script:peek) { Close-DockPeek } })
$script:win.Add_KeyDown({ param($s, $e) if ($e.Key -eq 'Escape' -and $script:peek) { $e.Handled = $true; Close-DockPeek } })

# ---- claudezinho (pixel art 14 x 10) ----
# B = corpo, E = olho, A = braco, L = perna. O mesmo desenho gera os icones (extension\gen-icons.mjs).
$script:CLAUDE_GRID = @(
  '..BBBBBBBBBB..',
  '..BBBBBBBBBB..',
  '..BBEBBBBEBB..',
  '..BBEBBBBEBB..',
  'AABBBBBBBBBBAA',
  'AABBBBBBBBBBAA',
  '..BBBBBBBBBB..',
  '..BBBBBBBBBB..',
  '...L.L..L.L...',
  '...L.L..L.L...'
)
$script:CLAUDE_BODY = New-Brush '#D97757'
$script:CLAUDE_EYE = New-Brush '#1A1A19'

function New-PixelRect($cv, [int]$r, [int]$c, [double]$cell, $brush) {
  $rc = New-Object System.Windows.Shapes.Rectangle
  $rc.Width = $cell; $rc.Height = $cell; $rc.Fill = $brush
  [System.Windows.Controls.Canvas]::SetLeft($rc, $c * $cell)
  [System.Windows.Controls.Canvas]::SetTop($rc, $r * $cell)
  $cv.Children.Add($rc) | Out-Null
  return $rc
}

# desenha o claudezinho; com $waveArm ('left' / 'right') esse braco pode acenar (Set-ClaudinhoWave)
function New-Claudinho([double]$cell, [string]$waveArm = '') {
  $cv = New-Object System.Windows.Controls.Canvas
  $cv.Width = 14 * $cell; $cv.Height = 10 * $cell
  [System.Windows.Media.RenderOptions]::SetEdgeMode($cv, [System.Windows.Media.EdgeMode]::Aliased)
  $down = New-Object System.Collections.ArrayList
  $up = New-Object System.Collections.ArrayList
  for ($r = 0; $r -lt $script:CLAUDE_GRID.Count; $r++) {
    $row = $script:CLAUDE_GRID[$r]
    for ($c = 0; $c -lt $row.Length; $c++) {
      $ch = [string]$row[$c]
      if ($ch -eq '.') { continue }
      $brush = $(if ($ch -eq 'E') { $script:CLAUDE_EYE } else { $script:CLAUDE_BODY })
      $rc = New-PixelRect $cv $r $c $cell $brush
      if ($ch -eq 'A' -and (($waveArm -eq 'left' -and $c -le 1) -or ($waveArm -eq 'right' -and $c -ge 12))) { $down.Add($rc) | Out-Null }
    }
  }
  if ($waveArm) {
    # braco levantado: sai do corpo na linha 4 e sobe pela coluna de fora
    $col = $(if ($waveArm -eq 'left') { 0 } else { 13 })
    $inner = $(if ($waveArm -eq 'left') { 1 } else { 12 })
    foreach ($pos in @(@(4, $col), @(4, $inner), @(3, $col), @(2, $col))) {
      $rc = New-PixelRect $cv $pos[0] $pos[1] $cell $script:CLAUDE_BODY
      $rc.Visibility = 'Hidden'
      $up.Add($rc) | Out-Null
    }
  }
  return @{ view = $cv; down = $down; up = $up }
}

function Set-ClaudinhoWave($cl, [bool]$raised) {
  foreach ($rc in $cl.down) { $rc.Visibility = $(if ($raised) { 'Hidden' } else { 'Visible' }) }
  foreach ($rc in $cl.up) { $rc.Visibility = $(if ($raised) { 'Visible' } else { 'Hidden' }) }
}

# ---- "oi" do claudezinho: chat terminou (ou precisa de voce) ----
# Janela propria ao lado do widget (aberto, encolhido ou aba na borda); com o widget oculto, no canto da tela.
# Acena, mostra o chat e some sozinho em ~8 s (parado com o mouse em cima). Clique abre o chat; botao direito fecha.
$script:ois = New-Object System.Collections.ArrayList

function Get-OiAnchor {
  if ($script:win.IsVisible -and $script:win.WindowState -ne 'Minimized' -and $script:win.ActualWidth -gt 0) {
    $si = Get-ScreenInfo
    $l = $script:win.Left; $w = $script:win.ActualWidth
    if ($script:dock -eq 'right') { $side = 'left' }
    elseif ($script:dock -eq 'left') { $side = 'right' }
    elseif ($si -and ($l + $w / 2) -gt (($si.left + $si.right) / 2)) { $side = 'left' }
    else { $side = 'right' }
    # x: para 'left' e onde o oi termina (borda do widget); para 'right' e onde ele comeca
    return @{ side = $side; x = $(if ($side -eq 'left') { $l + 16 } else { $l + $w - 16 }); y = $script:win.Top; screen = $si }
  }
  $wa = [System.Windows.SystemParameters]::WorkArea
  return @{ side = 'left'; x = $wa.Right; y = $null; bottom = $wa.Bottom; screen = @{ left = $wa.Left; right = $wa.Right; top = $wa.Top; bottom = $wa.Bottom } }
}

function New-Anim([double]$from, [double]$to, [int]$ms) {
  $a = New-Object System.Windows.Media.Animation.DoubleAnimation($from, $to, (New-Object System.Windows.Duration([TimeSpan]::FromMilliseconds($ms))))
  [System.Windows.Media.Animation.Timeline]::SetDesiredFrameRate($a, 60)   # animacao curta: suave
  return $a
}

function Show-Oi($it) {
  while ($script:ois.Count -ge 3) { Close-Oi $script:ois[0] }   # no maximo 3 na tela
  $need = [string]$it.color -eq 'yellow'
  $a = Get-OiAnchor
  $left = $a.side -eq 'left'

  $w = New-Object System.Windows.Window
  $w.WindowStyle = 'None'; $w.AllowsTransparency = $true; $w.Background = $script:CLEAR
  $w.Topmost = $true; $w.ShowInTaskbar = $false; $w.ShowActivated = $false; $w.ResizeMode = 'NoResize'
  $w.SizeToContent = 'WidthAndHeight'; $w.UseLayoutRounding = $true
  $w.FontFamily = New-Object System.Windows.Media.FontFamily('Segoe UI Variable Text, Segoe UI')
  $w.Cursor = [System.Windows.Input.Cursors]::Hand
  $w.Left = -32000; $w.Top = -32000

  $root = New-Object System.Windows.Controls.StackPanel
  $root.Orientation = 'Horizontal'; $root.Margin = New-Object System.Windows.Thickness(10)
  $zoom = [double]$script:cfg.escala / 100
  if ($zoom -ne 1) { $root.LayoutTransform = New-Object System.Windows.Media.ScaleTransform($zoom, $zoom) }
  $shift = New-Object System.Windows.Media.TranslateTransform
  $root.RenderTransform = $shift

  # acena com o braco do lado livre (longe do balao)
  $cl = New-Claudinho 3 $(if ($left) { 'right' } else { 'left' })
  $cl.view.VerticalAlignment = 'Bottom'
  $cl.view.Margin = $(if ($left) { New-Object System.Windows.Thickness(8, 0, 0, 2) } else { New-Object System.Windows.Thickness(0, 0, 8, 2) })
  $bounce = New-Object System.Windows.Media.TranslateTransform
  $cl.view.RenderTransform = $bounce

  $bub = New-Object System.Windows.Controls.Border
  $bub.Background = $script:DOCK_BG
  $bub.BorderBrush = $(if ($need) { $script:DOCK_ALERT } else { $script:OI_DONE })
  $bub.BorderThickness = New-Object System.Windows.Thickness(1)
  $bub.CornerRadius = New-Object System.Windows.CornerRadius(12)
  $bub.Padding = New-Object System.Windows.Thickness(12, 8, 12, 9)
  $fx = New-Object System.Windows.Media.Effects.DropShadowEffect
  $fx.BlurRadius = 14; $fx.ShadowDepth = 2; $fx.Opacity = 0.5; $fx.Color = [System.Windows.Media.Colors]::Black
  $bub.Effect = $fx
  $sp = New-Object System.Windows.Controls.StackPanel
  $t1 = New-Text $(if ($need) { T 'oi.preciso' } else { T 'oi.terminei' }) 13 $script:FG
  $t1.FontWeight = 'SemiBold'
  $t2 = New-Text ([string]$it.title) 12 $script:FG
  $t2.TextTrimming = 'CharacterEllipsis'; $t2.MaxWidth = 240; $t2.Margin = New-Object System.Windows.Thickness(0, 2, 0, 0)
  $meta = @([string]$it.label, [string]$it.project) | Where-Object { $_ }
  if ($script:multiPerfil -and $it.profileName) { $meta += [string]$it.profileName }
  $t3 = New-Text (($meta -join "  $($script:DOT)  ")) 11 $script:MUTED
  $t3.TextTrimming = 'CharacterEllipsis'; $t3.MaxWidth = 240; $t3.Margin = New-Object System.Windows.Thickness(0, 1, 0, 0)
  $sp.Children.Add($t1) | Out-Null
  if ($t2.Text) { $sp.Children.Add($t2) | Out-Null }
  if ($t3.Text) { $sp.Children.Add($t3) | Out-Null }
  $bub.Child = $sp
  if ($left) { $root.Children.Add($bub) | Out-Null; $root.Children.Add($cl.view) | Out-Null }
  else { $root.Children.Add($cl.view) | Out-Null; $root.Children.Add($bub) | Out-Null }
  $w.Content = $root
  $w.Tag = @{ id = [string]$it.id; timer = $null; wave = $null; closing = $false; cl = $cl; n = 0 }

  $w.Add_MouseLeftButtonUp({ param($s, $e) $id = $s.Tag.id; Close-Oi $s; if ($id) { Open-Url (Get-VsCodeUrl $id) } })
  $w.Add_MouseRightButtonUp({ param($s, $e) Close-Oi $s })
  $w.Add_MouseEnter({ param($s, $e) if ($s.Tag.timer) { $s.Tag.timer.Stop() } })
  $w.Add_MouseLeave({ param($s, $e) $t = $s.Tag.timer; if ($t -and -not $s.Tag.closing) { $t.Interval = [TimeSpan]::FromSeconds(3); $t.Start() } })

  $w.Opacity = 0
  $w.Show()
  $w.UpdateLayout()
  $ww = $w.ActualWidth; $wh = $w.ActualHeight
  # empilha com os ois que ja estao na tela
  if ($null -ne $a.y) { $y = $a.y; foreach ($o in $script:ois) { $y += $o.ActualHeight - 8 } }
  else { $y = $a.bottom - $wh; foreach ($o in $script:ois) { $y -= $o.ActualHeight - 8 } }
  $x = $(if ($left) { $a.x - $ww } else { $a.x })
  $sc = $a.screen
  if ($sc) {
    $x = [Math]::Max($sc.left, [Math]::Min($x, $sc.right - $ww))
    $y = [Math]::Max($sc.top, [Math]::Min($y, $sc.bottom - $wh))
  }
  $w.Left = $x; $w.Top = $y
  $script:ois.Add($w) | Out-Null

  # entra deslizando do lado do widget, da pulinhos e acena
  $w.BeginAnimation([System.Windows.Window]::OpacityProperty, (New-Anim 0 1 220))
  $sl = New-Anim $(if ($left) { 24 } else { -24 }) 0 300
  $ease = New-Object System.Windows.Media.Animation.BackEase
  $ease.EasingMode = 'EaseOut'; $ease.Amplitude = 0.4
  $sl.EasingFunction = $ease
  $shift.BeginAnimation([System.Windows.Media.TranslateTransform]::XProperty, $sl)
  $bo = New-Anim 0 -5 170
  $bo.AutoReverse = $true; $bo.RepeatBehavior = New-Object System.Windows.Media.Animation.RepeatBehavior(3)
  $bo.BeginTime = [TimeSpan]::FromMilliseconds(250)
  $bounce.BeginAnimation([System.Windows.Media.TranslateTransform]::YProperty, $bo)

  $wt = New-Object System.Windows.Threading.DispatcherTimer
  $wt.Interval = [TimeSpan]::FromMilliseconds(230); $wt.Tag = $w
  $wt.Add_Tick({
    param($s, $e)
    $t = $s.Tag.Tag
    $t.n = $t.n + 1
    Set-ClaudinhoWave $t.cl (($t.n % 2) -eq 1)
    if ($t.n -ge 8) { $s.Stop(); Set-ClaudinhoWave $t.cl $false }
  })
  $w.Tag.wave = $wt
  $wt.Start()

  $tm = New-Object System.Windows.Threading.DispatcherTimer
  $tm.Interval = [TimeSpan]::FromSeconds(8); $tm.Tag = $w
  $tm.Add_Tick({ param($s, $e) $s.Stop(); Close-Oi $s.Tag })
  $w.Tag.timer = $tm
  $tm.Start()
}

function Close-Oi($w) {
  if (-not $w -or $w.Tag.closing) { return }
  $w.Tag.closing = $true
  try { $w.Tag.timer.Stop() } catch { $null = $_ }
  try { $w.Tag.wave.Stop() } catch { $null = $_ }
  $script:ois.Remove($w)
  $w.BeginAnimation([System.Windows.Window]::OpacityProperty, (New-Anim $w.Opacity 0 160))
  $ct = New-Object System.Windows.Threading.DispatcherTimer
  $ct.Interval = [TimeSpan]::FromMilliseconds(190); $ct.Tag = $w
  $ct.Add_Tick({ param($s, $e) $s.Stop(); try { $s.Tag.Close() } catch { $null = $_ } })
  $ct.Start()
}

function Show-OiDemo {
  # passa pelo Show-Alert: respeita som e balao das configuracoes
  Show-Alert ([pscustomobject]@{ id = ''; color = 'green'; title = (T 'oi.exemploTerminou'); label = (T 'oi.labelTerminou'); project = (T 'oi.projeto'); profileName = '' })
  if (-not $script:cfg.balao) { Show-Alert ([pscustomobject]@{ id = ''; color = 'yellow'; title = (T 'oi.exemploPrecisa'); label = (T 'oi.labelPrecisa'); project = (T 'oi.projeto'); profileName = '' }) }
}

# conteudo da aba: icone, contagens por cor (amarelo pulsa = precisa de voce) e barrinhas do uso de 5 h
function Build-DockTab($data, $items) {
  $st = $script:DockStack
  $st.Children.Clear()
  $cl = New-Claudinho 2
  $cl.view.HorizontalAlignment = 'Center'
  $st.Children.Add($cl.view) | Out-Null
  $cnt = [ordered]@{ yellow = 0; blue = 0; green = 0 }
  foreach ($it in $items) { if ($cnt.Contains([string]$it.color)) { $cnt[[string]$it.color]++ } }
  $names = @{ yellow = 'dock.precisando'; blue = 'dock.trabalhando'; green = 'dock.terminados' }
  $tip = T 'dock.titulo'
  if (-not $data) { $tip += "`n" + (T 'vazio.ligando') }
  $any = $false
  foreach ($k in @($cnt.Keys)) {
    $n = [int]$cnt[$k]
    if ($n -le 0) { continue }
    $any = $true
    $tip += "`n" + (T $names[$k] $n)
    $p = New-Object System.Windows.Controls.StackPanel
    $p.HorizontalAlignment = 'Center'; $p.Margin = New-Object System.Windows.Thickness(0, 9, 0, 0)
    $d = New-Dot $k 8; $d.HorizontalAlignment = 'Center'
    if ($k -eq 'yellow' -and $script:cfg.animacoes) {
      $a = New-Object System.Windows.Media.Animation.DoubleAnimation(1.0, 0.3, [TimeSpan]::FromMilliseconds(650))
      $a.AutoReverse = $true; $a.RepeatBehavior = [System.Windows.Media.Animation.RepeatBehavior]::Forever
      $d.BeginAnimation([System.Windows.UIElement]::OpacityProperty, $a)
    }
    $tb = New-Text ([string]$n) 11 $script:FG
    $tb.HorizontalAlignment = 'Center'; $tb.FontWeight = 'SemiBold'; $tb.Margin = New-Object System.Windows.Thickness(0, 2, 0, 0)
    $p.Children.Add($d) | Out-Null; $p.Children.Add($tb) | Out-Null
    $st.Children.Add($p) | Out-Null
  }
  if ($data -and -not $any) {
    $d = New-Dot 'gray' 6; $d.HorizontalAlignment = 'Center'; $d.Margin = New-Object System.Windows.Thickness(0, 10, 0, 0)
    $st.Children.Add($d) | Out-Null
    $tip += "`n" + (T 'vazio.atuando')
  }
  # uso do plano (5 h) em barrinhas verticais, uma por conta mostrada
  $allP = @(Get-Profiles $data)
  $profs = @(Get-ShownProfiles $allP | Where-Object { $_.plan -and $_.plan.session })
  if ($profs.Count) {
    $multi = $allP.Count -gt 1
    $bars = New-Object System.Windows.Controls.StackPanel
    $bars.Orientation = 'Horizontal'; $bars.HorizontalAlignment = 'Center'; $bars.Margin = New-Object System.Windows.Thickness(0, 11, 0, 0)
    foreach ($pf in ($profs | Select-Object -First 3)) {
      $pct = [Math]::Max(0, [Math]::Min(100, [int]$pf.plan.session.percent))
      $track = New-Object System.Windows.Controls.Border
      $track.Width = 4; $track.Height = 26; $track.CornerRadius = New-Object System.Windows.CornerRadius(2)
      $track.Background = $script:TRACK; $track.Margin = New-Object System.Windows.Thickness(1.5, 0, 1.5, 0)
      $fill = New-Object System.Windows.Controls.Border
      $fill.VerticalAlignment = 'Bottom'; $fill.CornerRadius = New-Object System.Windows.CornerRadius(2)
      $fill.Height = [Math]::Max(2, 26 * $pct / 100); $fill.Background = Get-Level $pct
      $track.Child = $fill
      $bars.Children.Add($track) | Out-Null
      $tip += "`n" + $(if ($multi) { "$($pf.sigla) " } else { '' }) + "5h $pct%" + $(if ($pf.plan.week) { "  $($script:DOT)  " + (T 'dock.semana') + " $([int]$pf.plan.week.percent)%" } else { '' })
    }
    $st.Children.Add($bars) | Out-Null
  }
  $tip += "`n`n" + (T 'dock.clique')
  $script:DockTab.ToolTip = $tip
  $script:DockTab.BorderBrush = $(if ($cnt['yellow'] -gt 0) { $script:DOCK_ALERT } else { $script:DOCK_BORDER })
}

# ---- bandeja + alertas ----
$script:tray = New-Object System.Windows.Forms.NotifyIcon
try {
  # le para a memoria: carregar direto do arquivo deixava o 32.png travado enquanto o widget roda
  $ms = New-Object System.IO.MemoryStream(, [System.IO.File]::ReadAllBytes((Join-Path $here 'extension\icons\32.png')))
  $bmp = New-Object System.Drawing.Bitmap $ms
  $script:tray.Icon = [System.Drawing.Icon]::FromHandle($bmp.GetHicon())
} catch { $script:tray.Icon = [System.Drawing.SystemIcons]::Information }
$script:tray.Visible = $true
$script:alertId = $null

function Switch-Widget {
  if ($script:win.IsVisible -and $script:win.WindowState -ne 'Minimized') { $script:win.Hide() } else { Show-WidgetFront }
}

# traz o widget para a frente (abrir o MonitorClaude.exe de novo, clique na bandeja): oculto ou minimizado volta;
# na borda, abre o widget a partir da aba
function Show-WidgetFront {
  if (-not $script:win.IsVisible) { $script:win.Show() }
  if ($script:win.WindowState -eq 'Minimized') { $script:win.WindowState = 'Normal' }
  if ($script:dock) { Open-DockPeek } else { try { $script:win.Activate() | Out-Null } catch { $null = $_ } }
}

# aviso do MonitorClaude.exe quando ja tem um widget aberto (ele so sinaliza e sai)
$script:showEvt = $null
try { $script:showEvt = New-Object System.Threading.EventWaitHandle($false, [System.Threading.EventResetMode]::AutoReset, 'Local\ClaudeChatWidgetShow') } catch { $script:showEvt = $null }
function Stop-Widget { Save-State; $script:win.Close() }

$script:tray.Add_MouseClick({ param($s, $e) if ($e.Button -eq [System.Windows.Forms.MouseButtons]::Left) { Switch-Widget } })
$script:tray.Add_BalloonTipClicked({
  if (-not $script:win.IsVisible) { $script:win.Show() }
  if ($script:alertId) { Open-Url (Get-VsCodeUrl $script:alertId) }
})

# menus da bandeja e do botao direito no fundo do widget; refeitos quando o idioma muda
$script:menusLang = ''
function Update-Menus {
  if ($script:menusLang -eq $script:lang) { return }
  $script:menusLang = $script:lang
  $script:tray.Text = T 'dock.titulo'
  $menu = New-Object System.Windows.Forms.ContextMenuStrip
  $menu.Items.Add((T 'menu.mostrar'), $null, { Switch-Widget }) | Out-Null
  $menu.Items.Add((T 'menu.painel'), $null, { Open-Url $script:dash }) | Out-Null
  $menu.Items.Add((T 'menu.configBandeja'), $null, { if (-not $script:win.IsVisible) { $script:win.Show() }; Open-Config }) | Out-Null
  $menu.Items.Add((T 'menu.sair'), $null, { Stop-Widget }) | Out-Null
  $old = $script:tray.ContextMenuStrip
  $script:tray.ContextMenuStrip = $menu
  if ($old) { try { $old.Dispose() } catch { $null = $_ } }   # menu antigo ja fora de uso

  $cm = New-Object System.Windows.Controls.ContextMenu
  foreach ($pair in @(
      @((T 'menu.config'), { Open-Config }),
      @((T 'menu.painel'), { Open-Url $script:dash }),
      @((T 'menu.ocultar'), { $script:win.Hide() }),
      @((T 'menu.testarOi'), { Show-OiDemo }),
      @((T 'menu.sair'), { Stop-Widget }))) {
    $mi = New-Object System.Windows.Controls.MenuItem
    $mi.Header = $pair[0]
    $mi.Add_Click($pair[1])
    $cm.Items.Add($mi) | Out-Null
  }
  $script:miUndock = New-Object System.Windows.Controls.MenuItem
  $script:miUndock.Header = T 'menu.soltar'
  $script:miUndock.Add_Click({ Set-Dock '' })
  $cm.Items.Insert(0, $script:miUndock)
  $cm.Add_Opened({ $script:miUndock.Visibility = $(if ($script:dock) { 'Visible' } else { 'Collapsed' }) })
  $script:Root.ContextMenu = $cm
  $script:DockTab.ContextMenu = $cm
}
Update-Menus

function Show-Alert($it) {
  $script:alertId = [string]$it.id
  if ($script:cfg.som) {
    try { if ($it.color -eq 'yellow') { [System.Media.SystemSounds]::Exclamation.Play() } else { [System.Media.SystemSounds]::Asterisk.Play() } }
    catch { $null = $_ }   # sem dispositivo de som: o aviso visual continua
  }
  # o claudezinho da o oi ao lado do widget; o balao da bandeja quando escolhido nas configuracoes ou se o oi falhar
  if (-not $script:cfg.balao) { try { Show-Oi $it; return } catch { $null = $_ } }
  $title = "$($it.label): $($it.title)"
  if ($title.Length -gt 60) { $title = $title.Substring(0, 59) + [char]0x2026 }
  $body = if ($it.detail) { [string]$it.detail } else { [string]$it.project }
  if ($script:multiPerfil -and $it.profileName) { $body = "[$($it.profileName)] $body" }
  $icon = if ($it.color -eq 'yellow') { [System.Windows.Forms.ToolTipIcon]::Warning } else { [System.Windows.Forms.ToolTipIcon]::Info }
  try { $script:tray.ShowBalloonTip(6000, $title, $body, $icon) } catch { <# aviso na bandeja e opcional #> }
}

# ---- desenho ----
$script:prev = @{}
$script:first = $true
$script:flashUntil = @{}
$script:lastFrameSig = ''; $script:lastListSig = ''
$script:serverStarted = $false

# ---- afazeres (temas + planos) ----
$script:todoApi = "http://127.0.0.1:$Port/api/todos"
# servidor trocou de porta (reiniciou e a antiga estava ocupada): refaz todos os enderecos
function Set-Portas([int]$nova, [string]$id) {
  $script:Port = $nova; $script:portaId = $id
  $script:api = "http://127.0.0.1:$nova/api/live"
  $script:dash = "http://localhost:$nova/"
  $script:apiTrocar = "http://127.0.0.1:$nova/api/contas/trocar"
  $script:apiPerfis = "http://127.0.0.1:$nova/api/perfis"
  $script:todoApi = "http://127.0.0.1:$nova/api/todos"
}
# resposta de outro servidor (outro usuario na mesma porta) nao serve: o /api/live traz o id do servidor
function Test-Servidor($data) {
  return ($data -and ((-not $script:portaId) -or ([string]$data.srv -eq $script:portaId)))
}
$script:GLYPH_CHECK = [string][char]0xE73E
$script:GLYPH_PLAY = [string][char]0xE768
$script:GLYPH_DOWN = [string][char]0xE70D
$script:GLYPH_RIGHT = [string][char]0xE76C
$script:editing = $null     # "theme:<id>" ou "item:<id>" em edicao
$script:refocus = $null     # chave do campo que deve ganhar foco depois de redesenhar
$script:focusTarget = $null
$script:forceList = $false

function Show-Toast([string]$msg, [string]$icon = 'Warning', [string]$title = 'Afazeres') {
  try { $script:tray.ShowBalloonTip(4000, $title, $msg, [System.Windows.Forms.ToolTipIcon]::$icon) } catch { <# aviso na bandeja e opcional #> }
}

# ---- fila automatica (tarefas/fila.md do projeto do config.json, rodada pelo Agendador do Windows no horario do config.json) ----
# Aba Afazeres: so o botao "Mandar para a fila" (o plano sai dos afazeres enquanto estiver na fila).
# Aba Fila: ordem numerada, subir/descer, tirar, concluir, relatorio, rodar agora e liga/desliga do automatico.
$script:GLYPH_QUEUE = [string][char]0xE8FD   # Segoe MDL2: BulletedList
$script:GLYPH_CANCEL = [string][char]0xE711  # Segoe MDL2: Cancel
$script:GLYPH_UP = [string][char]0xE70E      # Segoe MDL2: ChevronUp
$script:GLYPH_MORE = [string][char]0xE712    # Segoe MDL2: More (...)
$script:GLYPH_PAUSE = [string][char]0xE769   # Segoe MDL2: Pause
$script:GLYPH_STOP = [string][char]0xE71A    # Segoe MDL2: Stop
$script:filaProxima = @{}                    # key -> 'agora' | 'depois' (calculado em Build-Fila)
# nome da tarefa agendada: config.json ("tarefaAgendada"); padrao '<pasta do projeto> - fila do Claude' (mesma regra do config.mjs)
$script:FILA_TASK = 'Fila do Claude'
try {
  $cfgFile = Join-Path $here 'config.json'
  if (Test-Path $cfgFile) {
    $cfgMonitor = Get-Content -Raw -Encoding UTF8 $cfgFile | ConvertFrom-Json
    if ($cfgMonitor.tarefaAgendada) { $script:FILA_TASK = [string]$cfgMonitor.tarefaAgendada }
    elseif ($cfgMonitor.projeto) { $script:FILA_TASK = (Split-Path -Leaf ([string]$cfgMonitor.projeto)) + ' - fila do Claude' }
  }
} catch { $script:FILA_TASK = 'Fila do Claude' }
$script:ORD = [string][char]0x00BA           # o "o" sobrescrito de 1o, 2o...
$script:OACUTE = [string][char]0x00F3
$script:ATILDE = [string][char]0x00E1

function Send-ToFila([string]$id) {
  if (Send-Todo @{ op = 'queue'; id = $id }) { Show-Toast 'Mandado para a fila (veja na aba Fila).' 'Info' 'Fila' }
}
function Send-FilaOp([string]$op, [string]$key) { return (Send-Todo @{ op = $op; key = $key }) }

function Remove-FilaEntry([hashtable]$e) {
  if ($e.key -notlike 'a:*') {
    $r = [System.Windows.MessageBox]::Show($script:win, "Excluir da fila a tarefa '$($e.texto)'? Ela foi escrita direto na fila e nao esta nos afazeres.", 'Fila', 'YesNo', 'Warning')
    if ($r -ne 'Yes') { return }
  }
  if (Send-FilaOp 'filaRemove' $e.key) {
    if ($e.key -like 'a:*') { Show-Toast 'Tirado da fila. O plano voltou para a aba Afazeres.' 'Info' 'Fila' }
  }
}
function Complete-FilaEntry([hashtable]$e) {
  if (Send-FilaOp 'filaDone' $e.key) {
    if ($e.key -like 'a:*') { Show-Toast 'Concluido: saiu da fila e ficou como feito nos afazeres.' 'Info' 'Fila' }
  }
}

# pausar / retomar / cancelar: o servidor poe a marca na linha da fila.md e o rodar-fila.mjs (que confere
# a cada 2 s) encerra o Claude da tarefa se ela estiver rodando.
function Suspend-FilaEntry([hashtable]$e) {
  if (Send-Todo @{ op = 'filaPausar'; key = $e.key; on = $true }) {
    if ($e.executando) { Show-Toast 'Pausando: o Claude dessa tarefa vai ser parado em alguns segundos. Ela fica em andamento ate voce retomar.' 'Info' 'Fila' }
    else { Show-Toast 'Pausada: nao roda ate voce retomar.' 'Info' 'Fila' }
  }
}
function Resume-FilaEntry([hashtable]$e) {
  if (Send-Todo @{ op = 'filaPausar'; key = $e.key; on = $false }) {
    # em andamento: retoma ja (a trava do script evita rodar dobrado; se a fila ja estiver rodando, ela pega a tarefa)
    if ($e.st -eq 'rodando') { Start-Fila } else { Show-Toast 'Retomada: volta a esperar a vez na fila.' 'Info' 'Fila' }
  }
}
function Stop-FilaEntry([hashtable]$e) {
  $q = "Cancelar a tarefa '$($e.texto)'?`n`n"
  if ($e.executando) { $q += "O Claude que esta rodando nela vai ser parado. O que ele ja alterou no codigo fica como esta (nada e desfeito).`n`n" }
  $q += $(if ($e.key -like 'a:*') { 'Ela sai da fila e o plano volta para a aba Afazeres.' } else { 'Ela foi escrita direto na fila e vai ser apagada.' })
  $r = [System.Windows.MessageBox]::Show($script:win, $q, 'Fila', 'YesNo', 'Warning')
  if ($r -ne 'Yes') { return }
  if (Send-Todo @{ op = 'filaCancelar'; key = $e.key }) {
    Show-Toast $(if ($e.executando) { 'Cancelando: o Claude dessa tarefa vai ser parado em alguns segundos.' } else { 'Cancelada: saiu da fila.' }) 'Info' 'Fila'
  }
}

function Get-FilaRunner {
  $p = Join-Path $here 'fila\rodar-fila.ps1'
  if (Test-Path $p) { return $p }
  return $null
}

# estado da tarefa agendada: lido pelo COM do Agendador (~100 ms; o modulo ScheduledTasks levava 3 a 5 s
# e travava a tela). O loop de fundo atualiza a cada 30 s; -Force le na hora (depois de um clique).
function Get-FilaTaskCom {
  $svc = New-Object -ComObject Schedule.Service
  $svc.Connect()
  return $svc.GetFolder('\').GetTask($script:FILA_TASK)
}
function Get-FilaAuto([switch]$Force) {
  if (-not $Force -and $script:bg.auto) { return $script:bg.auto }
  $info = & ([scriptblock]::Create($script:FILA_READER)) $script:FILA_TASK
  $script:bg.auto = $info
  return $info
}
# limite de uso da fila (config.json: filaLimite5h, filaLimiteSemana); o servidor manda em fila.limiteUso
function Get-FilaLimiteUso {
  if ($script:data -and $script:data.fila -and $script:data.fila.limiteUso) { return $script:data.fila.limiteUso }
  return $null
}
# motivo no idioma do widget (o config.mjs escreve em portugues); texto em outro formato aparece como veio
function Format-FilaMotivo([string]$motivo) {
  $m = [regex]::Match($motivo, '^uso (de 5 h|da semana) em (\d+)% \(limite (\d+)%\)$')
  if (-not $m.Success) { return $motivo }
  if ($m.Groups[1].Value -eq 'de 5 h') { return (T 'fila.motivo5h' $m.Groups[2].Value $m.Groups[3].Value) }
  return (T 'fila.motivoSemana' $m.Groups[2].Value $m.Groups[3].Value)
}
# o rodar-fila.mjs anota em tarefas/.limite-uso.json por que desligou o automatico; ligar ou desligar a mao apaga o aviso
function Clear-FilaParada {
  if (-not $script:data -or -not $script:data.fila -or -not $script:data.fila.file) { return }
  $p = Join-Path (Split-Path -Parent ([string]$script:data.fila.file)) '.limite-uso.json'
  try { if (Test-Path -LiteralPath $p -PathType Leaf) { Remove-Item -LiteralPath $p -Force -ErrorAction Stop } }
  catch { $null = $_ }   # arquivo em uso: o aviso antigo so fica mais um pouco
}
# avisa uma vez quando a fila para sozinha (a primeira leitura depois de abrir o widget nao avisa)
$script:filaParadaVista = $null
function Watch-FilaParada {
  $lu = Get-FilaLimiteUso
  if (-not $lu) { return }
  $em = $(if ($lu.parada) { [string]$lu.parada.em } else { '' })
  if ($null -ne $script:filaParadaVista -and $em -and $em -ne $script:filaParadaVista -and $script:cfg.afazeresFila) {
    Show-Toast (T 'fila.parouLimite' (Format-FilaMotivo ([string]$lu.parada.motivo))) 'Warning' (T 'tab.fila')
    Get-FilaAuto -Force | Out-Null   # mostra o desligado na hora (o loop de fundo so le a cada 30 s)
  }
  $script:filaParadaVista = $em
}
function Switch-FilaAuto {
  $a = Get-FilaAuto -Force
  if (-not $a.existe) { Show-Toast 'Nao achei a tarefa agendada da fila. Rode fila\instalar-agendamento.ps1 do MonitorIA.' 'Warning' 'Fila'; return }
  try {
    if ($a.ligado) {
      (Get-FilaTaskCom).Enabled = $false
      Show-Toast 'Automatico desligado. A fila so roda quando voce clicar em rodar agora.' 'Info' 'Fila'
    } else {
      (Get-FilaTaskCom).Enabled = $true
      $lu = Get-FilaLimiteUso
      if ($lu -and $lu.atingido) { Show-Toast (T 'fila.ligadoAcima' (Format-FilaMotivo ([string]$lu.motivo))) 'Warning' (T 'tab.fila') }
      else { Show-Toast 'Automatico ligado. A fila roda sozinha no horario agendado.' 'Info' 'Fila' }
    }
    Clear-FilaParada
  } catch { Show-Toast 'Nao consegui mudar o agendamento do Windows.' 'Warning' 'Fila' }
  Get-FilaAuto -Force | Out-Null
  Invoke-ListRefresh
}

# roda agora: pela tarefa agendada se ela estiver ligada; senao, chama o script direto (a trava dele evita rodar dobrado)
function Start-Fila {
  $lu = Get-FilaLimiteUso
  if ($lu -and $lu.atingido) { Show-Toast (T 'fila.acimaLimite' (Format-FilaMotivo ([string]$lu.motivo))) 'Warning' (T 'tab.fila'); return }
  $a = Get-FilaAuto -Force
  try {
    if ($a.existe -and $a.ligado) {
      (Get-FilaTaskCom).Run($null) | Out-Null
    } else {
      $runner = Get-FilaRunner
      if (-not $runner) { throw 'sem script' }
      Start-Process -FilePath 'powershell.exe' -ArgumentList ('-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "{0}"' -f $runner) -WindowStyle Hidden
    }
    Show-Toast 'Fila iniciada. Acompanhe na aba Fila.' 'Info' 'Fila'
  } catch { Show-Toast 'Nao consegui rodar a fila. Confira fila\rodar-fila.ps1 do MonitorIA.' 'Warning' 'Fila' }
}
function Open-Fila {
  if ($script:data -and $script:data.fila -and $script:data.fila.file) { Open-Markdown ([string]$script:data.fila.file) }
  else { Show-Toast 'Nao achei a fila (tarefas/fila.md do projeto no config.json).' 'Warning' 'Fila' }
}

function Invoke-ListRefresh {
  $script:forceList = $true
  $script:lastListSig = ''
  try { Update-Widget } catch { <# o proximo ciclo atualiza de novo #> }
}

function Send-Todo($op) {
  $ok = $true
  try {
    # corpo em bytes UTF-8: o PowerShell 5.1 mandaria acentos em Latin-1
    $bytes = [Text.Encoding]::UTF8.GetBytes(($op | ConvertTo-Json -Compress))
    Invoke-RestMethod -Uri $script:todoApi -Method Post -Headers @{ 'X-Chat-Monitor' = '1' } `
      -ContentType 'application/json; charset=utf-8' -Body $bytes -TimeoutSec 5 | Out-Null
  } catch {
    $ok = $false
    $msg = 'Nao consegui salvar. O servidor do painel esta ligado?'
    # mensagem do servidor: ErrorDetails costuma vir vazio no PowerShell 5.1, entao le o corpo da resposta
    $body = $null
    try { $body = $_.ErrorDetails.Message } catch { <# sem corpo de erro: cai na mensagem padrao #> }
    if (-not $body) {
      try {
        $resp = $_.Exception.Response
        if ($resp) { $sr = New-Object System.IO.StreamReader($resp.GetResponseStream(), [Text.Encoding]::UTF8); $body = $sr.ReadToEnd(); $sr.Close() }
      } catch { <# sem corpo de erro: cai na mensagem padrao #> }
    }
    try { $er = $body | ConvertFrom-Json; if ($er.error) { $msg = [string]$er.error } } catch { <# corpo nao e JSON: fica a mensagem padrao #> }
    Show-Toast $msg
  }
  Invoke-ListRefresh
  return $ok
}

function Start-TodoChat([string]$id, [string]$texto) {
  Open-Url ('vscode://anthropic.claude-code/open?prompt=' + [uri]::EscapeDataString($texto))
  Send-Todo @{ op = 'launched'; id = $id } | Out-Null
}

# campo de texto com placeholder; Enter envia, Esc cancela
function New-Input([string]$placeholder, [hashtable]$tag, [string]$text = '') {
  $box = New-Object System.Windows.Controls.Border
  $box.CornerRadius = New-Object System.Windows.CornerRadius(7)
  $box.Background = $script:INPUTBG
  $g = New-Object System.Windows.Controls.Grid
  $tb = New-Object System.Windows.Controls.TextBox
  $tb.Background = $script:CLEAR; $tb.Foreground = $script:FG; $tb.CaretBrush = $script:FG
  $tb.BorderThickness = New-Object System.Windows.Thickness(0); $tb.FontSize = 12
  $tb.Padding = New-Object System.Windows.Thickness(5, 4, 5, 4); $tb.TextWrapping = 'Wrap'
  $tb.SelectionBrush = $script:C.blue
  $ph = New-Text $placeholder 12 $script:MUTED
  $ph.Margin = New-Object System.Windows.Thickness(8, 0, 0, 0); $ph.IsHitTestVisible = $false
  $tag.ph = $ph
  $tb.Tag = $tag
  $tb.Text = $text
  $ph.Visibility = $(if ($text) { 'Collapsed' } else { 'Visible' })
  $tb.Add_TextChanged({ $this.Tag.ph.Visibility = $(if ($this.Text) { 'Collapsed' } else { 'Visible' }) })
  $tb.Add_KeyDown({
    param($s, $e)
    if ($e.Key -eq [System.Windows.Input.Key]::Return) { $e.Handled = $true; Submit-Input $s }
    elseif ($e.Key -eq [System.Windows.Input.Key]::Escape) {
      $e.Handled = $true; $s.Text = ''
      if ($script:editing) { $script:editing = $null; Invoke-ListRefresh }
      [System.Windows.Input.Keyboard]::ClearFocus()
    }
  })
  $g.Children.Add($tb) | Out-Null
  $g.Children.Add($ph) | Out-Null
  $box.Child = $g
  if ($tag.key -and $tag.key -eq $script:refocus) { $script:focusTarget = $tb }
  return $box
}

function Submit-Input($tb) {
  $t = $tb.Tag
  $text = ([string]$tb.Text).Trim()
  if (-not $text) { return }
  switch ($t.kind) {
    'addTheme' { $script:refocus = 'addTheme'; Send-Todo @{ op = 'addTheme'; nome = $text } | Out-Null }
    'addItem' { $script:refocus = "add:$($t.id)"; Send-Todo @{ op = 'addItem'; temaId = $t.id; texto = $text } | Out-Null }
    'renameTheme' { $script:editing = $null; $script:refocus = $null; Send-Todo @{ op = 'renameTheme'; id = $t.id; nome = $text } | Out-Null }
    'editItem' { $script:editing = $null; $script:refocus = $null; Send-Todo @{ op = 'editItem'; id = $t.id; texto = $text } | Out-Null }
  }
}

function New-MenuItem([string]$header, $tag, [scriptblock]$onClick) {
  $mi = New-Object System.Windows.Controls.MenuItem
  $mi.Header = $header; $mi.Tag = $tag
  $mi.Add_Click($onClick)
  return $mi
}

function New-IconButton([string]$glyph, $brush, [string]$tip) {
  $b = New-Object System.Windows.Controls.Border
  $b.Width = 22; $b.Height = 22; $b.CornerRadius = New-Object System.Windows.CornerRadius(6)
  $b.Background = $script:CLEAR; $b.Cursor = [System.Windows.Input.Cursors]::Hand; $b.ToolTip = $tip
  $t = New-Text $glyph 10 $brush
  $t.FontFamily = New-Object System.Windows.Media.FontFamily('Segoe MDL2 Assets')
  $t.HorizontalAlignment = 'Center'
  $b.Child = $t
  $b.Add_MouseEnter({ $this.Background = $script:HOVER })
  $b.Add_MouseLeave({ $this.Background = $script:CLEAR })
  return $b
}

function New-TodoRow($i) {
  $key = "item:$($i.id)"
  if ($script:editing -eq $key) {
    $inp = New-Input 'Plano' @{ kind = 'editItem'; id = [string]$i.id; key = $key } ([string]$i.texto)
    $inp.Margin = New-Object System.Windows.Thickness(22, 1, 0, 1)
    return $inp
  }
  $row = New-Object System.Windows.Controls.Border
  $row.CornerRadius = New-Object System.Windows.CornerRadius(7)
  $row.Padding = New-Object System.Windows.Thickness(4, 4, 2, 4)
  $row.Margin = New-Object System.Windows.Thickness(10, 0, 0, 0)
  $row.Background = $script:CLEAR
  $info = @{ id = [string]$i.id; texto = [string]$i.texto; chatId = $(if ($i.chat) { [string]$i.chat.id } else { $null }); fila = [string]$i.fila; pos = $(if ($i.filaPos) { [int]$i.filaPos } else { 0 }) }
  $row.Tag = $info
  $row.Add_MouseEnter({ $this.Background = $script:HOVER })
  $row.Add_MouseLeave({ $this.Background = $script:CLEAR })

  $g = New-Object System.Windows.Controls.Grid
  foreach ($c in @((New-Col 22 'Pixel'), (New-Col 1 'Star'), (New-Col 24 'Pixel'), (New-Col 24 'Pixel'))) { $g.ColumnDefinitions.Add($c) }

  # bolinha de feito
  $chk = New-Object System.Windows.Controls.Border
  $chk.Width = 14; $chk.Height = 14; $chk.CornerRadius = New-Object System.Windows.CornerRadius(7)
  $chk.BorderThickness = New-Object System.Windows.Thickness(1.5); $chk.VerticalAlignment = 'Top'
  $chk.Margin = New-Object System.Windows.Thickness(0, 2, 0, 0); $chk.Cursor = [System.Windows.Input.Cursors]::Hand
  $chk.ToolTip = $(if ($i.feito) { 'Desmarcar' } else { 'Marcar como feito' })
  if ($i.feito) {
    $chk.Background = $script:C.green; $chk.BorderBrush = $script:C.green
    $ck = New-Text $script:GLYPH_CHECK 8 $script:ON_ACCENT
    $ck.FontFamily = New-Object System.Windows.Media.FontFamily('Segoe MDL2 Assets'); $ck.HorizontalAlignment = 'Center'
    $chk.Child = $ck
  } else { $chk.Background = $script:CLEAR; $chk.BorderBrush = $script:MUTED }
  $chk.Tag = $info
  $chk.Add_MouseLeftButtonUp({ param($s, $e) $e.Handled = $true; Send-Todo @{ op = 'toggleItem'; id = $s.Tag.id } | Out-Null })
  [System.Windows.Controls.Grid]::SetColumn($chk, 0); $g.Children.Add($chk) | Out-Null

  # texto + status do chat
  $sp = New-Object System.Windows.Controls.StackPanel
  $t = New-Object System.Windows.Controls.TextBlock
  $t.Text = [string]$i.texto; $t.FontSize = 12.5; $t.TextWrapping = 'Wrap'
  $t.Foreground = $(if ($i.feito) { $script:MUTED } else { $script:FG })
  if ($i.feito) { $t.TextDecorations = [System.Windows.TextDecorations]::Strikethrough }
  $sp.Children.Add($t) | Out-Null
  if ($i.chat -and -not $i.feito) {
    $st = New-Object System.Windows.Controls.StackPanel; $st.Orientation = 'Horizontal'; $st.Margin = New-Object System.Windows.Thickness(0, 2, 0, 0)
    $dd = New-Dot ([string]$i.chat.color) 7; $dd.VerticalAlignment = 'Center'; $dd.Margin = New-Object System.Windows.Thickness(0, 0, 5, 0)
    $lb = New-Text ("chat: " + [string]$i.chat.label) 11 $script:C[[string]$i.chat.color]
    $st.Children.Add($dd) | Out-Null; $st.Children.Add($lb) | Out-Null
    $st.Cursor = [System.Windows.Input.Cursors]::Hand; $st.ToolTip = 'Abrir esse chat no VS Code'; $st.Tag = $info
    $st.Add_MouseLeftButtonUp({ param($s, $e) $e.Handled = $true; Open-Url (Get-VsCodeUrl $s.Tag.chatId) })
    $sp.Children.Add($st) | Out-Null
  } elseif ($i.chatEm -and -not $i.feito) {
    $sp.Children.Add((New-Text ("chat aberto " + (Get-Ago $i.chatEm)) 11 $script:MUTED)) | Out-Null
  }
  [System.Windows.Controls.Grid]::SetColumn($sp, 1); $g.Children.Add($sp) | Out-Null

  # mandar para a fila automatica
  if (-not $i.feito -and -not $info.fila) {
    $qb = New-IconButton $script:GLYPH_QUEUE $script:C.green 'Mandar para a fila (o Claude roda sozinho no horario agendado)'
    $qb.VerticalAlignment = 'Top'; $qb.Tag = $info
    $qb.Add_MouseLeftButtonUp({ param($s, $e) $e.Handled = $true; Send-ToFila $s.Tag.id })
    [System.Windows.Controls.Grid]::SetColumn($qb, 2); $g.Children.Add($qb) | Out-Null
  }
  # abrir num chat
  if (-not $i.feito) {
    $play = New-IconButton $script:GLYPH_PLAY $script:C.blue 'Abrir num chat novo no VS Code'
    $play.VerticalAlignment = 'Top'; $play.Tag = $info
    $play.Add_MouseLeftButtonUp({ param($s, $e) $e.Handled = $true; Start-TodoChat $s.Tag.id $s.Tag.texto })
    [System.Windows.Controls.Grid]::SetColumn($play, 3); $g.Children.Add($play) | Out-Null
  }
  $row.Child = $g

  $row.Add_MouseLeftButtonDown({ param($s, $e) if ($e.ClickCount -eq 2) { $e.Handled = $true; $script:editing = "item:$($s.Tag.id)"; $script:refocus = $script:editing; Invoke-ListRefresh } })
  $cm = New-Object System.Windows.Controls.ContextMenu
  if (-not $i.feito -and -not $info.fila) { $cm.Items.Add((New-MenuItem 'Mandar para a fila' $info { Send-ToFila $this.Tag.id })) | Out-Null }
  $cm.Items.Add((New-MenuItem 'Abrir num chat novo' $info { Start-TodoChat $this.Tag.id $this.Tag.texto })) | Out-Null
  if ($info.chatId) { $cm.Items.Add((New-MenuItem 'Ir para o chat dele' $info { Open-Url (Get-VsCodeUrl $this.Tag.chatId) })) | Out-Null }
  $cm.Items.Add((New-MenuItem 'Editar' $info { $script:editing = "item:$($this.Tag.id)"; $script:refocus = $script:editing; Invoke-ListRefresh })) | Out-Null
  $cm.Items.Add((New-MenuItem 'Excluir' $info { Send-Todo @{ op = 'delItem'; id = $this.Tag.id } | Out-Null })) | Out-Null
  $row.ContextMenu = $cm
  return $row
}

function New-ThemeBlock($t) {
  $wrap = New-Object System.Windows.Controls.StackPanel
  $wrap.Margin = New-Object System.Windows.Thickness(0, 1, 0, 5)
  # planos que estao na fila ficam so na aba Fila (voltam para ca se forem tirados de la)
  $itens = @($t.itens | Where-Object { -not $_.fila })
  $pend = @($itens | Where-Object { -not $_.feito }).Count
  $info = @{ id = [string]$t.id; nome = [string]$t.nome; n = $itens.Count }
  $key = "theme:$($t.id)"

  if ($script:editing -eq $key) {
    $wrap.Children.Add((New-Input 'Nome do tema' @{ kind = 'renameTheme'; id = [string]$t.id; key = $key } ([string]$t.nome))) | Out-Null
  } else {
    $h = New-Object System.Windows.Controls.Border
    $h.CornerRadius = New-Object System.Windows.CornerRadius(7)
    $h.Padding = New-Object System.Windows.Thickness(4, 5, 6, 5)
    $h.Background = $script:CLEAR; $h.Cursor = [System.Windows.Input.Cursors]::Hand; $h.Tag = $info
    $h.Add_MouseEnter({ $this.Background = $script:HOVER })
    $h.Add_MouseLeave({ $this.Background = $script:CLEAR })
    $hg = New-Object System.Windows.Controls.Grid
    foreach ($c in @((New-Col 18 'Pixel'), (New-Col 1 'Star'), (New-Col 1 'Auto'))) { $hg.ColumnDefinitions.Add($c) }
    $chev = New-Text $(if ($t.aberto) { $script:GLYPH_DOWN } else { $script:GLYPH_RIGHT }) 9 $script:MUTED
    $chev.FontFamily = New-Object System.Windows.Media.FontFamily('Segoe MDL2 Assets')
    [System.Windows.Controls.Grid]::SetColumn($chev, 0); $hg.Children.Add($chev) | Out-Null
    $nm = New-Text ([string]$t.nome) 12.5 $script:FG
    $nm.FontWeight = 'SemiBold'; $nm.TextTrimming = 'CharacterEllipsis'
    [System.Windows.Controls.Grid]::SetColumn($nm, 1); $hg.Children.Add($nm) | Out-Null
    $ct = New-Text $(if ($itens.Count) { "$pend de $($itens.Count)" } else { 'vazio' }) 11 $script:MUTED
    [System.Windows.Controls.Grid]::SetColumn($ct, 2); $hg.Children.Add($ct) | Out-Null
    $h.Child = $hg
    $h.Add_MouseLeftButtonUp({ param($s, $e) Send-Todo @{ op = 'toggleTheme'; id = $s.Tag.id } | Out-Null })
    $cm = New-Object System.Windows.Controls.ContextMenu
    $cm.Items.Add((New-MenuItem 'Renomear' $info { $script:editing = "theme:$($this.Tag.id)"; $script:refocus = $script:editing; Invoke-ListRefresh })) | Out-Null
    $cm.Items.Add((New-MenuItem 'Excluir tema' $info {
          $q = "Excluir o tema '$($this.Tag.nome)'"
          if ($this.Tag.n -gt 0) { $q += " e os $($this.Tag.n) plano(s) dele" }
          $r = [System.Windows.MessageBox]::Show($script:win, "$q?", 'Afazeres', 'YesNo', 'Warning')
          if ($r -eq 'Yes') { Send-Todo @{ op = 'delTheme'; id = $this.Tag.id } | Out-Null }
        })) | Out-Null
    $h.ContextMenu = $cm
    $wrap.Children.Add($h) | Out-Null
  }

  if ($t.aberto) {
    foreach ($i in @($itens | Where-Object { -not $_.feito }) + @($itens | Where-Object { $_.feito })) {
      $wrap.Children.Add((New-TodoRow $i)) | Out-Null
    }
    $add = New-Input 'Novo plano (Enter)' @{ kind = 'addItem'; id = [string]$t.id; key = "add:$($t.id)" }
    $add.Margin = New-Object System.Windows.Thickness(32, 3, 2, 0)
    $wrap.Children.Add($add) | Out-Null
  }
  return $wrap
}

# cabecalho da aba Fila: resumo (clique abre a fila.md) + rodar agora + liga/desliga do automatico
# botao de uma conta na barra da fila: colorido = a fila usa; apagado = fora da fila
function New-FilaContaChip($pf, $profs) {
  $on = $pf.fila -ne $false
  $semLogin = -not $pf.email
  $b = New-Object System.Windows.Controls.Border
  $b.CornerRadius = New-Object System.Windows.CornerRadius(8)
  $b.Padding = New-Object System.Windows.Thickness(8, 1, 8, 2)
  $b.Margin = New-Object System.Windows.Thickness(0, 0, 4, 0)
  $b.Cursor = [System.Windows.Input.Cursors]::Hand
  $b.Background = $(if ($on) { $script:TABON } else { $script:CLEAR })
  $b.BorderThickness = New-Object System.Windows.Thickness(1)
  $b.BorderBrush = $(if ($on) { Get-HexBrush $pf.cor } else { $script:TRACK })
  $t = New-Text ([string]$pf.sigla) 11 $(if ($on) { Get-HexBrush $pf.cor } else { $script:MUTED })
  $t.FontWeight = 'SemiBold'
  if (-not $on) { $t.TextDecorations = [System.Windows.TextDecorations]::Strikethrough }
  $b.Child = $t
  $tip = "$($pf.nome)" + $(if ($pf.email) { " ($($pf.email))" } else { '' })
  $tip += "`n" + $(if ($on) { 'Na fila. Clique para tirar.' } else { 'Fora da fila. Clique para usar.' })
  if ($semLogin) { $tip += "`nSem login: a fila pula esta conta at$([char]0x00E9) voc$([char]0x00EA) entrar (bot$([char]0x00E3)o direito na sigla > Entrar)." }
  $pl = $pf.plan
  if ($pl -and $pl.session) { $tip += "`nUso: 5h $([int]$pl.session.percent)%" + $(if ($pl.week) { "  $($script:DOT)  semana $([int]$pl.week.percent)%" } else { '' }) }
  $b.ToolTip = $tip
  $b.Tag = @{ id = [string]$pf.id; on = $on; nOn = @($profs | Where-Object { $_.fila -ne $false }).Count }
  $b.Add_MouseEnter({ if (-not $this.Tag.on) { $this.Background = $script:HOVER } })
  $b.Add_MouseLeave({ if (-not $this.Tag.on) { $this.Background = $script:CLEAR } })
  $b.Add_MouseLeftButtonUp({
    param($s, $e)
    $e.Handled = $true
    $tg = $s.Tag
    if ($tg.on -and $tg.nOn -le 1) { Show-Toast 'A fila precisa de pelo menos uma conta ligada.' 'Warning' 'Fila'; return }
    Invoke-PerfilOp @{ op = 'fila'; perfil = $tg.id; on = (-not $tg.on) } 'Fila' | Out-Null
  })
  return $b
}

function New-FilaBar($fila) {
  $c = $fila.counts
  $b = New-Object System.Windows.Controls.Border
  $b.CornerRadius = New-Object System.Windows.CornerRadius(7)
  $b.Padding = New-Object System.Windows.Thickness(8, 3, 2, 5)
  $b.Margin = New-Object System.Windows.Thickness(2, 0, 2, 6)
  $b.Background = $script:INPUTBG
  $outer = New-Object System.Windows.Controls.StackPanel
  $g = New-Object System.Windows.Controls.Grid
  foreach ($col in @((New-Col 1 'Star'), (New-Col 24 'Pixel'))) { $g.ColumnDefinitions.Add($col) }
  $parts = @()
  if ([int]$c.pendente) { $parts += "$([int]$c.pendente) esperando" }
  if ([int]$c.rodando) { $parts += "$([int]$c.rodando) em andamento" }
  if ([int]$c.pronto) { $parts += "$([int]$c.pronto) pronto" + $(if ([int]$c.pronto -gt 1) { 's' } else { '' }) }
  if ([int]$c.bloqueada) { $parts += "$([int]$c.bloqueada) bloqueada" + $(if ([int]$c.bloqueada -gt 1) { 's' } else { '' }) }
  $t = New-Text $(if ($parts.Count) { 'Fila: ' + ($parts -join " $($script:DOT) ") } else { 'Fila vazia' }) 11.5 $script:MUTED
  $t.TextTrimming = 'CharacterEllipsis'; $t.Cursor = [System.Windows.Input.Cursors]::Hand; $t.ToolTip = 'Abrir a fila (tarefas/fila.md)'
  $t.Add_MouseLeftButtonUp({ param($s, $e) $e.Handled = $true; Open-Fila })
  [System.Windows.Controls.Grid]::SetColumn($t, 0); $g.Children.Add($t) | Out-Null
  $run = New-IconButton $script:GLYPH_PLAY $script:C.green 'Rodar a fila agora (sem esperar o proximo horario)'
  $run.Add_MouseLeftButtonUp({ param($s, $e) $e.Handled = $true; Start-Fila })
  [System.Windows.Controls.Grid]::SetColumn($run, 1); $g.Children.Add($run) | Out-Null
  $outer.Children.Add($g) | Out-Null

  # liga/desliga do automatico (tarefa agendada do Windows; horario em filaInicio/filaIntervaloMinutos do config.json)
  $a = Get-FilaAuto
  $ag = New-Object System.Windows.Controls.Grid
  $ag.Margin = New-Object System.Windows.Thickness(0, 3, 4, 0)
  foreach ($col in @((New-Col 1 'Star'), (New-Col 1 'Auto'))) { $ag.ColumnDefinitions.Add($col) }
  $txt = if (-not $a.existe) { "Autom$($script:ATILDE)tico: agendamento n$($script:ATILDE)o encontrado" }
  elseif ($a.ligado) { "Autom$($script:ATILDE)tico " + (Format-FilaCada $a.intervalo) + $(if ($a.proxima) { " $($script:DOT) pr$($script:OACUTE)xima $(([datetime]$a.proxima).ToString('HH:mm'))" } else { '' }) }
  else { "Autom$($script:ATILDE)tico desligado $($script:DOT) s$($script:OACUTE) roda no play" }
  $at = New-Text $txt 11 $(if ($a.ligado) { $script:FG } else { $script:MUTED })
  $at.TextTrimming = 'CharacterEllipsis'
  $lu = $fila.limiteUso
  if ($a.existe -and -not $a.ligado -and $lu -and $lu.parada) {
    # desligado sozinho: o motivo no lugar do "so roda no play"
    $at.Text = T 'fila.desligadoLimite' (Format-FilaMotivo ([string]$lu.parada.motivo))
    $at.Foreground = $script:C.yellow
    $at.TextTrimming = 'None'; $at.TextWrapping = 'Wrap'
  }
  if ($a.existe) {
    $at.ToolTip = $(if ($a.inicio) { "Come$([char]0x00E7)a $([char]0x00E0)s $($a.inicio) e repete $(Format-FilaCada $a.intervalo)." } else { "Repete $(Format-FilaCada $a.intervalo)." }) +
      "`nPara mudar: engrenagem > Fila autom$($script:ATILDE)tica."
  }
  [System.Windows.Controls.Grid]::SetColumn($at, 0); $ag.Children.Add($at) | Out-Null
  if ($a.existe) {
    $pill = New-Object System.Windows.Controls.Border
    $pill.CornerRadius = New-Object System.Windows.CornerRadius(8)
    $pill.Padding = New-Object System.Windows.Thickness(8, 1, 8, 2)
    $pill.Cursor = [System.Windows.Input.Cursors]::Hand
    $pill.Background = $(if ($a.ligado) { $script:Tint.green } else { $script:HOVER })
    $pill.ToolTip = $(if ($a.ligado) { 'Desligar: a fila para de rodar sozinha (o play continua funcionando)' } else { 'Ligar: a fila volta a rodar sozinha no horario agendado' })
    $pt = New-Text $(if ($a.ligado) { 'Ligado' } else { 'Desligado' }) 11 $(if ($a.ligado) { $script:C.green } else { $script:MUTED })
    $pt.FontWeight = 'SemiBold'
    $pill.Child = $pt
    $pill.Add_MouseLeftButtonUp({ param($s, $e) $e.Handled = $true; Switch-FilaAuto })
    [System.Windows.Controls.Grid]::SetColumn($pill, 1); $ag.Children.Add($pill) | Out-Null
  }
  $outer.Children.Add($ag) | Out-Null

  # contas que a fila usa (liga/desliga cada uma; mesma marca do botao direito na sigla: "fila" no perfis.json)
  $profs = @(Get-Profiles $script:data | Where-Object { $_.id })
  if ($profs.Count) {
    $cr = New-Object System.Windows.Controls.StackPanel
    $cr.Orientation = 'Horizontal'; $cr.Margin = New-Object System.Windows.Thickness(0, 5, 4, 0)
    $cl = New-Text 'Contas da fila:' 11 $script:MUTED
    $cl.Margin = New-Object System.Windows.Thickness(0, 0, 6, 0)
    $cl.ToolTip = "A fila usa as contas ligadas, na ordem das siglas: come$([char]0x00E7)a na primeira livre e, se ela bater o limite de uso, continua na pr$($script:OACUTE)xima."
    $cr.Children.Add($cl) | Out-Null
    foreach ($pf in $profs) { $cr.Children.Add((New-FilaContaChip $pf $profs)) | Out-Null }
    $outer.Children.Add($cr) | Out-Null
  }

  $b.Child = $outer
  $cm = New-Object System.Windows.Controls.ContextMenu
  $cm.Items.Add((New-MenuItem 'Rodar a fila agora' $null { Start-Fila })) | Out-Null
  $cm.Items.Add((New-MenuItem $(if ($a.ligado) { 'Desligar o automatico' } else { 'Ligar o automatico' }) $null { Switch-FilaAuto })) | Out-Null
  $cm.Items.Add((New-MenuItem 'Abrir a fila (fila.md)' $null { Open-Fila })) | Out-Null
  $b.ContextMenu = $cm
  return $b
}

# uma tarefa da aba Fila
function New-FilaRow($e, [int]$nPend, [int]$rodando, $entries) {
  $st = [string]$e.st
  $pos = [int]$e.pos
  $ativa = ($st -eq 'pendente' -or $st -eq 'rodando')   # ainda nao terminou: da para pausar/cancelar
  $pausada = $ativa -and [bool]$e.pausada
  $cancelando = $ativa -and [bool]$e.cancelando
  $info = @{ key = [string]$e.key; texto = [string]$e.texto; relatorio = [string]$e.relatorio; st = $st; executando = [bool]$e.executando }
  $row = New-Object System.Windows.Controls.Border
  $row.CornerRadius = New-Object System.Windows.CornerRadius(7)
  $row.Padding = New-Object System.Windows.Thickness(4, 4, 2, 4)
  $row.Margin = New-Object System.Windows.Thickness(6, 0, 0, 0)
  $row.Background = $script:CLEAR; $row.Tag = $info
  $row.Add_MouseEnter({ $this.Background = $script:HOVER })
  $row.Add_MouseLeave({ $this.Background = $script:CLEAR })
  $g = New-Object System.Windows.Controls.Grid
  foreach ($col in @((New-Col 26 'Pixel'), (New-Col 1 'Star'), (New-Col 1 'Auto'))) { $g.ColumnDefinitions.Add($col) }

  # coluna 0: posicao (esperando) ou bolinha da situacao
  $colors = @{ pendente = 'gray'; rodando = 'blue'; pronto = 'green'; bloqueada = 'yellow' }
  if ($pausada -or $cancelando -or ($st -eq 'rodando' -and -not $e.executando)) {
    # parada: pausada, sendo cancelada ou interrompida (nada rodando de verdade)
    $badge = New-Dot $(if ($cancelando) { 'yellow' } else { 'gray' }) 8
    $badge.VerticalAlignment = 'Top'; $badge.Margin = New-Object System.Windows.Thickness(3, 5, 0, 0)
  } elseif ($st -eq 'pendente') {
    $n = New-Text "$pos$($script:ORD)" 12 $(if ($script:filaProxima[$info.key]) { $script:C.green } else { $script:MUTED })
    $n.FontWeight = 'SemiBold'; $n.VerticalAlignment = 'Top'
    $badge = $n
  } else {
    $badge = New-Dot $colors[$st] 8
    $badge.VerticalAlignment = 'Top'; $badge.Margin = New-Object System.Windows.Thickness(3, 5, 0, 0)
  }
  [System.Windows.Controls.Grid]::SetColumn($badge, 0); $g.Children.Add($badge) | Out-Null

  # coluna 1: texto + linhas de situacao
  $sp = New-Object System.Windows.Controls.StackPanel
  $t = New-Object System.Windows.Controls.TextBlock
  $t.Text = [string]$e.texto; $t.FontSize = 12.5; $t.TextWrapping = 'Wrap'; $t.Foreground = $script:FG
  $sp.Children.Add($t) | Out-Null
  $sub = $null
  $subColor = $script:C[$colors[$st]]
  switch ($st) {
    'pendente' {
      if ($e.aguardando) { $sub = $null }
      elseif ($script:filaProxima[$info.key] -eq 'agora') { $sub = "pr$($script:OACUTE)xima a rodar"; $subColor = $script:C.green }
      elseif ($script:filaProxima[$info.key] -eq 'depois') { $sub = 'roda depois da atual'; $subColor = $script:C.green }
      elseif ($e.paralelo) { $sub = "entra na pr$($script:OACUTE)xima execu$([char]0x00E7)$([char]0x00E3)o, junto com as outras"; $subColor = $script:C.green }
    }
    'rodando' {
      if ($e.executando) { $sub = 'rodando agora' + $(if ($e.conta) { " $($script:DOT) $($e.conta)" } else { '' }) }
      else { $sub = "parada $($script:DOT) retoma na pr$($script:OACUTE)xima execu$([char]0x00E7)$([char]0x00E3)o"; $subColor = $script:MUTED }
    }
    'pronto' { $sub = $(if ($info.relatorio) { "ver relat$($script:OACUTE)rio" } else { 'pronto, aguardando seu commit' }) }
    'bloqueada' { $sub = $(if ($info.relatorio) { "ver relat$($script:OACUTE)rio (motivo)" } else { 'bloqueada (motivo na fila.md)' }) }
  }
  # dependencias e paralelo (so importam enquanto a tarefa nao terminou)
  if ($st -eq 'pendente' -or $st -eq 'rodando') {
    $deps = @($e.depsInfo)
    if ($deps.Count) {
      $nomes = ($deps | ForEach-Object { $tx = [string]$_.texto; if ($tx.Length -gt 40) { $tx = $tx.Substring(0, 40) + '...' }; $tx }) -join '; '
      $dl = New-Text $(if ($e.aguardando) { "esperando terminar: $nomes" } else { "depois de: $nomes (ok)" }) 11 $(if ($e.aguardando) { $script:C.yellow } else { $script:MUTED })
      $dl.TextWrapping = 'Wrap'; $dl.Margin = New-Object System.Windows.Thickness(0, 2, 0, 0)
      $sp.Children.Add($dl) | Out-Null
    }
    if ($e.paralelo) {
      $pl = New-Text "em paralelo (n$([char]0x00E3)o espera a vez)" 11 $script:C.blue
      $pl.Margin = New-Object System.Windows.Thickness(0, 2, 0, 0)
      $sp.Children.Add($pl) | Out-Null
    }
  }
  if ($cancelando) { $sub = $(if ($e.executando) { 'cancelando: parando o Claude...' } else { 'cancelando...' }); $subColor = $script:C.yellow }
  elseif ($pausada) {
    $sub = $(if ($e.executando) { 'pausando: parando o Claude...' } else { "pausada $($script:DOT) n$([char]0x00E3)o roda at$([char]0x00E9) voc$([char]0x00EA) retomar" })
    $subColor = $script:C.yellow
  }
  if (-not $e.afazerId) { $sub = $(if ($sub) { "$sub $($script:DOT) " } else { '' }) + 'escrita na fila.md' }
  if ($sub) {
    $sl = New-Text $sub 11 $subColor
    $sl.Margin = New-Object System.Windows.Thickness(0, 2, 0, 0); $sl.TextWrapping = 'Wrap'
    if ($info.relatorio -and ($st -eq 'pronto' -or $st -eq 'bloqueada')) {
      $sl.Cursor = [System.Windows.Input.Cursors]::Hand; $sl.ToolTip = $info.relatorio; $sl.Tag = $info
      $sl.TextDecorations = [System.Windows.TextDecorations]::Underline
      $sl.Add_MouseLeftButtonUp({ param($s, $ev) $ev.Handled = $true; Open-Markdown $s.Tag.relatorio })
    }
    $sp.Children.Add($sl) | Out-Null
  }
  [System.Windows.Controls.Grid]::SetColumn($sp, 1); $g.Children.Add($sp) | Out-Null

  # coluna 2: botoes
  $btns = New-Object System.Windows.Controls.StackPanel
  $btns.Orientation = 'Horizontal'; $btns.VerticalAlignment = 'Top'
  if ($st -eq 'pendente' -and $pos -gt 1) {
    $up = New-IconButton $script:GLYPH_UP $script:FG 'Subir na fila'; $up.Tag = $info
    $up.Add_MouseLeftButtonUp({ param($s, $ev) $ev.Handled = $true; Send-FilaOp 'filaUp' $s.Tag.key | Out-Null })
    $btns.Children.Add($up) | Out-Null
  }
  if ($st -eq 'pendente' -and $pos -lt $nPend) {
    $dn = New-IconButton $script:GLYPH_DOWN $script:FG 'Descer na fila'; $dn.Tag = $info
    $dn.Add_MouseLeftButtonUp({ param($s, $ev) $ev.Handled = $true; Send-FilaOp 'filaDown' $s.Tag.key | Out-Null })
    $btns.Children.Add($dn) | Out-Null
  }
  # pausar / retomar (em andamento sempre; esperando so mostra o botao quando ja esta pausada)
  if ($ativa -and -not $cancelando) {
    if ($pausada) {
      $rb = New-IconButton $script:GLYPH_PLAY $script:C.green $(if ($st -eq 'rodando') { 'Retomar agora (continua de onde parou)' } else { 'Retomar: volta a esperar a vez' }); $rb.Tag = $info
      $rb.Add_MouseLeftButtonUp({ param($s, $ev) $ev.Handled = $true; Resume-FilaEntry $s.Tag })
      $btns.Children.Add($rb) | Out-Null
    } elseif ($st -eq 'rodando') {
      $pb = New-IconButton $script:GLYPH_PAUSE $script:FG $(if ($e.executando) { 'Pausar: para o Claude agora; a tarefa fica em andamento ate voce retomar' } else { 'Pausar: nao retoma na proxima execucao ate voce mandar' }); $pb.Tag = $info
      $pb.Add_MouseLeftButtonUp({ param($s, $ev) $ev.Handled = $true; Suspend-FilaEntry $s.Tag })
      $btns.Children.Add($pb) | Out-Null
    }
  }
  if ($st -eq 'rodando' -and -not $cancelando) {
    $cb = New-IconButton $script:GLYPH_STOP $script:C.yellow 'Cancelar: para o Claude e tira da fila'; $cb.Tag = $info
    $cb.Add_MouseLeftButtonUp({ param($s, $ev) $ev.Handled = $true; Stop-FilaEntry $s.Tag })
    $btns.Children.Add($cb) | Out-Null
  }
  if ($st -eq 'pronto') {
    $ok = New-IconButton $script:GLYPH_CHECK $script:C.green 'Concluir: tira da fila e marca o plano como feito'; $ok.Tag = $info
    $ok.Add_MouseLeftButtonUp({ param($s, $ev) $ev.Handled = $true; Complete-FilaEntry $s.Tag })
    $btns.Children.Add($ok) | Out-Null
  }
  if ($st -ne 'rodando') {
    $x = New-IconButton $script:GLYPH_CANCEL $script:MUTED $(if ($e.key -like 'a:*') { 'Tirar da fila (volta para os afazeres)' } else { 'Excluir da fila' }); $x.Tag = $info
    $x.Add_MouseLeftButtonUp({ param($s, $ev) $ev.Handled = $true; Remove-FilaEntry $s.Tag })
    $btns.Children.Add($x) | Out-Null
  }

  # menu da tarefa (botao direito ou botao "...")
  $cm = New-Object System.Windows.Controls.ContextMenu
  if ($ativa -and -not $cancelando) {
    if ($pausada) { $cm.Items.Add((New-MenuItem $(if ($st -eq 'rodando') { 'Retomar agora' } else { 'Retomar (volta a esperar a vez)' }) $info { Resume-FilaEntry $this.Tag })) | Out-Null }
    else { $cm.Items.Add((New-MenuItem $(if ($st -eq 'rodando' -and $info.executando) { 'Pausar (para o Claude agora)' } else { "Pausar (n$([char]0x00E3)o roda at$([char]0x00E9) retomar)" }) $info { Suspend-FilaEntry $this.Tag })) | Out-Null }
    if ($st -eq 'rodando') { $cm.Items.Add((New-MenuItem 'Cancelar (para o Claude e tira da fila)' $info { Stop-FilaEntry $this.Tag })) | Out-Null }
    $cm.Items.Add((New-Object System.Windows.Controls.Separator)) | Out-Null
  }
  if ($st -eq 'pendente') {
    $mp = New-MenuItem 'Rodar em paralelo (sem esperar a vez)' @{ key = $info.key; on = -not [bool]$e.paralelo } { Send-Todo @{ op = 'filaParalelo'; key = $this.Tag.key; on = $this.Tag.on } | Out-Null }
    $mp.IsCheckable = $true; $mp.IsChecked = [bool]$e.paralelo
    $cm.Items.Add($mp) | Out-Null
    # "rodar so depois de": as outras tarefas que ainda nao terminaram
    $md = New-Object System.Windows.Controls.MenuItem
    $md.Header = "Rodar s$($script:OACUTE) depois de"
    $depIds = @($e.deps | ForEach-Object { [string]$_ })
    $outras = @($entries | Where-Object { [string]$_.key -ne $info.key -and @('pendente', 'rodando', 'bloqueada') -contains [string]$_.st })
    foreach ($o in $outras) {
      $tx = [string]$o.texto; if ($tx.Length -gt 55) { $tx = $tx.Substring(0, 55) + '...' }
      $pre = switch ([string]$o.st) { 'pendente' { "$([int]$o.pos)$($script:ORD) " } 'rodando' { '(rodando) ' } default { '(bloqueada) ' } }
      $marcado = ($o.id -and ($depIds -contains [string]$o.id))
      $it = New-MenuItem ($pre + $tx).Replace('_', '__') @{ key = $info.key; alvo = [string]$o.key; on = -not $marcado } { Send-Todo @{ op = 'filaDep'; key = $this.Tag.key; alvo = $this.Tag.alvo; on = $this.Tag.on } | Out-Null }
      $it.IsCheckable = $true; $it.IsChecked = [bool]$marcado
      $md.Items.Add($it) | Out-Null
    }
    if ($outras.Count -eq 0) { $vz = New-Object System.Windows.Controls.MenuItem; $vz.Header = 'Nenhuma outra tarefa na fila'; $vz.IsEnabled = $false; $md.Items.Add($vz) | Out-Null }
    $cm.Items.Add($md) | Out-Null
    if ($depIds.Count) { $cm.Items.Add((New-MenuItem "Tirar depend$([char]0x00EA)ncias" @{ key = $info.key } { Send-Todo @{ op = 'filaDep'; key = $this.Tag.key; alvo = ''; on = $false } | Out-Null })) | Out-Null }
    $cm.Items.Add((New-Object System.Windows.Controls.Separator)) | Out-Null
  }
  if ($st -eq 'pendente' -and $pos -gt 1) { $cm.Items.Add((New-MenuItem 'Subir na fila' $info { Send-FilaOp 'filaUp' $this.Tag.key | Out-Null })) | Out-Null }
  if ($st -eq 'pendente' -and $pos -lt $nPend) { $cm.Items.Add((New-MenuItem 'Descer na fila' $info { Send-FilaOp 'filaDown' $this.Tag.key | Out-Null })) | Out-Null }
  if ($st -eq 'pronto') { $cm.Items.Add((New-MenuItem 'Concluir (marca como feito)' $info { Complete-FilaEntry $this.Tag })) | Out-Null }
  if ($info.relatorio) { $cm.Items.Add((New-MenuItem 'Abrir o relatorio' $info { Open-Markdown $this.Tag.relatorio })) | Out-Null }
  if ($st -ne 'rodando') { $cm.Items.Add((New-MenuItem $(if ($info.key -like 'a:*') { 'Tirar da fila' } else { 'Excluir da fila' }) $info { Remove-FilaEntry $this.Tag })) | Out-Null }
  $cm.Items.Add((New-MenuItem 'Abrir a fila (fila.md)' $info { Open-Fila })) | Out-Null
  $row.ContextMenu = $cm

  # botao "..." visivel que abre o mesmo menu
  $more = New-IconButton $script:GLYPH_MORE $script:FG 'Mais: paralelo, rodar depois de, relatorio...'
  $more.Tag = $cm
  $more.Add_MouseLeftButtonUp({ param($s, $ev) $ev.Handled = $true; $s.Tag.PlacementTarget = $s; $s.Tag.IsOpen = $true })
  $btns.Children.Add($more) | Out-Null
  [System.Windows.Controls.Grid]::SetColumn($btns, 2); $g.Children.Add($btns) | Out-Null
  $row.Child = $g
  return $row
}

function Build-Fila($fila) {
  if (-not $fila) {
    $hint = New-Text 'Nao achei a fila (tarefas/fila.md do projeto no config.json).' 12 $script:MUTED
    $hint.TextWrapping = 'Wrap'; $hint.Margin = New-Object System.Windows.Thickness(6, 4, 6, 8)
    $script:List.Children.Add($hint) | Out-Null
    return
  }
  $script:List.Children.Add((New-FilaBar $fila)) | Out-Null
  $entries = @($fila.entries)
  if ($entries.Count -eq 0) {
    $hint = New-Text 'Fila vazia. Mande planos pela aba Afazeres (botao de lista ao lado do plano).' 12 $script:MUTED
    $hint.TextWrapping = 'Wrap'; $hint.Margin = New-Object System.Windows.Thickness(6, 4, 6, 8)
    $script:List.Children.Add($hint) | Out-Null
    return
  }
  $nPend = [int]$fila.counts.pendente
  $rod = [int]$fila.counts.rodando
  # qual tarefa normal roda primeiro (mesma regra do rodar-fila.mjs: uma normal por vez, pulando as que esperam dependencia)
  $script:filaProxima = @{}
  # (pausadas e canceladas sao puladas pelo script)
  $normaisRodando = @($entries | Where-Object { $_.st -eq 'rodando' -and -not $_.paralelo -and -not $_.pausada -and -not $_.cancelando }).Count
  foreach ($p in @($entries | Where-Object { $_.st -eq 'pendente' -and -not $_.aguardando -and -not $_.paralelo -and -not $_.pausada -and -not $_.cancelando })) {
    $script:filaProxima[[string]$p.key] = $(if ($normaisRodando -gt 0) { 'depois' } else { 'agora' })
    break
  }
  $secoes = @(
    @('rodando', 'Em andamento', 'blue'),
    @('pendente', 'Esperando (nesta ordem)', 'gray'),
    @('pronto', 'Pronto, aguardando seu commit', 'green'),
    @('bloqueada', 'Bloqueadas', 'yellow')
  )
  foreach ($sec in $secoes) {
    $its = @($entries | Where-Object { $_.st -eq $sec[0] })
    if ($its.Count -eq 0) { continue }
    $hd = New-Text $sec[1] 12 $script:C[$sec[2]]
    if ($sec[0] -eq 'pendente') { $hd.Foreground = $script:FG }
    $hd.FontWeight = 'SemiBold'; $hd.Margin = New-Object System.Windows.Thickness(6, 4, 0, 2)
    $script:List.Children.Add($hd) | Out-Null
    foreach ($e in $its) { $script:List.Children.Add((New-FilaRow $e $nPend $rod $entries)) | Out-Null }
  }
}

function Get-FilaAtiva($data) {
  if ($data -and $data.fila) { return [int]$data.fila.counts.pendente + [int]$data.fila.counts.rodando }
  return 0
}

function Build-Todos($todos) {
  $temas = if ($todos) { @($todos.temas) } else { @() }
  if ($temas.Count -eq 0) {
    $hint = New-Text 'Crie um tema (ex.: Trabalho, Pessoal) e coloque os planos dentro dele. O botao de lista manda o plano para a fila automatica (aba Fila); o de play abre num chat novo.' 12 $script:MUTED
    $hint.TextWrapping = 'Wrap'; $hint.Margin = New-Object System.Windows.Thickness(6, 4, 6, 8)
    $script:List.Children.Add($hint) | Out-Null
  }
  foreach ($t in $temas) { $script:List.Children.Add((New-ThemeBlock $t)) | Out-Null }
  $nt = New-Input 'Novo tema (Enter)' @{ kind = 'addTheme'; key = 'addTheme' }
  $nt.Margin = New-Object System.Windows.Thickness(2, 6, 2, 2)
  $script:List.Children.Add($nt) | Out-Null
}

function Get-TodoPending($data) {
  $n = 0
  if ($data -and $data.todos) { foreach ($t in @($data.todos.temas)) { $n += @($t.itens | Where-Object { -not $_.feito -and -not $_.fila }).Count } }
  return $n
}

# ---- configuracoes (engrenagem no cabecalho) ----
# Cada mudanca e salva na hora em %LOCALAPPDATA%\claude-chat-widget.json (chave "cfg") e volta igual ao reabrir.
# Textos em i18n/<idioma>.json (T 'chave'); o .ps1 continua so com ASCII.
$script:GLYPH_GEAR = [string][char]0xE713   # Segoe MDL2: Setting
$script:GearIcon.Text = $script:GLYPH_GEAR
$script:startupLnk = Join-Path ([Environment]::GetFolderPath('Startup')) 'Monitor do Claude.lnk'

# "abrir junto com o Windows" = atalho na pasta Inicializacao (o mesmo que o exe\build.ps1 cria)
function Test-StartupShortcut { return [bool](Test-Path -LiteralPath $script:startupLnk) }
function Set-StartupShortcut([bool]$on) {
  try {
    if ($on) {
      $exe = Join-Path $here 'MonitorClaude.exe'
      if (-not (Test-Path -LiteralPath $exe)) { Show-Toast (T 'config.semExe') 'Warning' (T 'config.titulo'); return }
      $sh = New-Object -ComObject WScript.Shell
      $l = $sh.CreateShortcut($script:startupLnk)
      $l.TargetPath = $exe; $l.WorkingDirectory = $here; $l.IconLocation = "$exe,0"
      $l.Description = 'Chats do Claude Code: quem esta trabalhando, quem terminou, afazeres e fila'
      $l.Save()
    } elseif (Test-StartupShortcut) {
      Remove-Item -LiteralPath $script:startupLnk -Force -ErrorAction Stop
    }
  } catch { Show-Toast (T 'config.erroAtalho') 'Warning' (T 'config.titulo') }
  Update-WholeWidget
}

function Open-Config {
  if ($script:dock -and -not $script:peek) { Open-DockPeek }
  if ($script:collapsed -and -not $script:dock) { $script:collapsed = $false }
  $script:cfgOpen = $true
  Save-State
  Update-WholeWidget
}
function Close-Config {
  $script:cfgOpen = $false
  Update-WholeWidget
}
function Switch-Config { if ($script:cfgOpen) { Close-Config } else { Open-Config } }

function Reset-WidgetCfg {
  $r = [System.Windows.MessageBox]::Show($script:win, (T 'config.restaurarPergunta'), (T 'config.titulo'), 'YesNo', 'Question')
  if ($r -ne 'Yes') { return }
  $script:cfg = Get-WidgetCfgDefault
  Save-State
  Update-WholeWidget
}

function New-CfgSection([string]$title) {
  $t = New-Text $title 11 $script:MUTED
  $t.FontWeight = 'SemiBold'; $t.Margin = New-Object System.Windows.Thickness(8, 10, 0, 3)
  return $t
}

# linha liga/desliga: texto (+ explicacao) e a chavinha; clique em qualquer lugar da linha alterna
function New-CfgSwitch([string]$label, [string]$hint, [bool]$on, [scriptblock]$onToggle) {
  $row = New-Object System.Windows.Controls.Border
  $row.CornerRadius = New-Object System.Windows.CornerRadius(8)
  $row.Padding = New-Object System.Windows.Thickness(8, 5, 8, 6)
  $row.Background = $script:CLEAR; $row.Cursor = [System.Windows.Input.Cursors]::Hand
  $row.Tag = @{ on = $on; act = $onToggle }
  $g = New-Object System.Windows.Controls.Grid
  $g.ColumnDefinitions.Add((New-Col 1 'Star')); $g.ColumnDefinitions.Add((New-Col 1 'Auto'))
  $sp = New-Object System.Windows.Controls.StackPanel
  $t = New-Text $label 12.5 $script:FG
  $t.TextWrapping = 'Wrap'
  $sp.Children.Add($t) | Out-Null
  if ($hint) {
    $h = New-Text $hint 11 $script:MUTED
    $h.TextWrapping = 'Wrap'; $h.Margin = New-Object System.Windows.Thickness(0, 1, 0, 0)
    $sp.Children.Add($h) | Out-Null
  }
  [System.Windows.Controls.Grid]::SetColumn($sp, 0); $g.Children.Add($sp) | Out-Null
  # chavinha
  $track = New-Object System.Windows.Controls.Border
  $track.Width = 30; $track.Height = 17; $track.CornerRadius = New-Object System.Windows.CornerRadius(8.5)
  $track.VerticalAlignment = 'Top'; $track.Margin = New-Object System.Windows.Thickness(10, 1, 0, 0)
  $track.Background = $(if ($on) { $script:C.blue } else { $script:TRACK })
  $knob = New-Object System.Windows.Shapes.Ellipse
  $knob.Width = 13; $knob.Height = 13
  $knob.Fill = $(if ($on) { $script:KNOB } else { $script:MUTED })
  $knob.HorizontalAlignment = $(if ($on) { 'Right' } else { 'Left' })
  $knob.Margin = New-Object System.Windows.Thickness(2, 0, 2, 0)
  $track.Child = $knob
  [System.Windows.Controls.Grid]::SetColumn($track, 1); $g.Children.Add($track) | Out-Null
  $row.Child = $g
  [System.Windows.Automation.AutomationProperties]::SetName($row, $label)
  $row.Add_MouseEnter({ $this.Background = $script:HOVER })
  $row.Add_MouseLeave({ $this.Background = $script:CLEAR })
  $row.Add_MouseLeftButtonUp({ param($s, $e) $e.Handled = $true; & $s.Tag.act (-not $s.Tag.on) })
  return $row
}

# escolha entre opcoes: lista suspensa (nome a esquerda; a direita o valor atual com a setinha, clique abre as opcoes)
# $ops = @(@(valor, texto), ...). Sem $onPick, o valor e o de $script:cfg[$key] e a escolha vai para Set-WidgetCfg;
# com $onPick (valor fora das configuracoes do widget, ex.: horario da fila), o atual vem em $valor e a escolha vai para ele.
function New-CfgChoice([string]$label, [string]$key, $ops, [scriptblock]$onPick = $null, $valor = $null) {
  $cur = $(if ($onPick) { $valor } else { $script:cfg[$key] })
  $g = New-Object System.Windows.Controls.Grid
  $g.Margin = New-Object System.Windows.Thickness(8, 4, 8, 4)
  $g.ColumnDefinitions.Add((New-Col 1 'Star')); $g.ColumnDefinitions.Add((New-Col 1 'Auto'))
  $t = New-Text $label 12.5 $script:FG
  $t.TextWrapping = 'Wrap'
  [System.Windows.Controls.Grid]::SetColumn($t, 0); $g.Children.Add($t) | Out-Null

  $atual = @($ops | Where-Object { [string]$_[0] -eq [string]$cur })[0]
  $b = New-Object System.Windows.Controls.Border
  $b.CornerRadius = New-Object System.Windows.CornerRadius(7)
  $b.Padding = New-Object System.Windows.Thickness(9, 3, 7, 4)
  $b.Margin = New-Object System.Windows.Thickness(10, 0, 0, 0)
  $b.Width = 136   # todas as listas com a mesma largura (alinhadas)
  $b.BorderThickness = New-Object System.Windows.Thickness(1)
  $b.BorderBrush = $script:TRACK
  $b.Background = $script:INPUTBG
  $b.Cursor = [System.Windows.Input.Cursors]::Hand
  $b.VerticalAlignment = 'Center'
  $bg = New-Object System.Windows.Controls.Grid
  $bg.ColumnDefinitions.Add((New-Col 1 'Star')); $bg.ColumnDefinitions.Add((New-Col 1 'Auto'))
  $v = New-Text $(if ($atual) { [string]$atual[1] } else { '' }) 11.5 $script:FG
  $v.FontWeight = 'SemiBold'; $v.TextTrimming = 'CharacterEllipsis'
  [System.Windows.Controls.Grid]::SetColumn($v, 0); $bg.Children.Add($v) | Out-Null
  $chev = New-Text $script:GLYPH_DOWN 8 $script:MUTED
  $chev.FontFamily = New-Object System.Windows.Media.FontFamily('Segoe MDL2 Assets')
  $chev.Margin = New-Object System.Windows.Thickness(8, 1, 0, 0)
  [System.Windows.Controls.Grid]::SetColumn($chev, 1); $bg.Children.Add($chev) | Out-Null
  $b.Child = $bg

  # opcoes: menu logo abaixo, com a atual marcada
  $cm = New-Object System.Windows.Controls.ContextMenu
  foreach ($o in $ops) {
    $mi = New-MenuItem ([string]$o[1]) @{ key = $key; value = $o[0]; pick = $onPick } {
      if ($this.Tag.pick) { & $this.Tag.pick $this.Tag.value } else { Set-WidgetCfg $this.Tag.key $this.Tag.value }
    }
    $mi.IsCheckable = $true
    $mi.IsChecked = ([string]$o[0] -eq [string]$cur)
    $cm.Items.Add($mi) | Out-Null
  }
  $cm.PlacementTarget = $b
  $cm.Placement = [System.Windows.Controls.Primitives.PlacementMode]::Bottom
  $b.ContextMenu = $cm
  $b.Tag = $cm
  [System.Windows.Automation.AutomationProperties]::SetName($b, "$label $(if ($atual) { $atual[1] })")
  $b.Add_MouseEnter({ $this.Background = $script:HOVER })
  $b.Add_MouseLeave({ $this.Background = $script:INPUTBG })
  $b.Add_MouseLeftButtonUp({ param($s, $e) $e.Handled = $true; $s.Tag.PlacementTarget = $s; $s.Tag.IsOpen = $true })
  [System.Windows.Controls.Grid]::SetColumn($b, 1); $g.Children.Add($b) | Out-Null
  return $g
}

function New-CfgLink([string]$text, [scriptblock]$onClick) {
  $b = New-Object System.Windows.Controls.Border
  $b.CornerRadius = New-Object System.Windows.CornerRadius(7)
  $b.Padding = New-Object System.Windows.Thickness(9, 3, 9, 4)
  $b.Background = $script:CLEAR; $b.Cursor = [System.Windows.Input.Cursors]::Hand
  $b.Child = (New-Text $text 11.5 $script:C.blue)
  $b.Tag = $onClick
  $b.Add_MouseEnter({ $this.Background = $script:HOVER })
  $b.Add_MouseLeave({ $this.Background = $script:CLEAR })
  $b.Add_MouseLeftButtonUp({ param($s, $e) $e.Handled = $true; & $s.Tag })
  return $b
}

# ---- horario da fila (secao "Fila automatica" da engrenagem) ----
# O horario fica no config.json do MonitorIA (filaInicio, filaIntervaloMinutos). Mudar aqui roda o
# fila\instalar-agendamento.ps1 -Inicio -IntervaloMinutos num processo a parte (Register-ScheduledTask leva
# segundos e travaria a tela); um timer confere quando ele termina e avisa o resultado.
$script:filaHor = @{ proc = $null; out = $null; err = $null }
$script:filaHorTimer = New-Object System.Windows.Threading.DispatcherTimer
$script:filaHorTimer.Interval = [TimeSpan]::FromMilliseconds(400)
$script:filaHorTimer.Add_Tick({
    $h = $script:filaHor
    if (-not $h.proc) { $script:filaHorTimer.Stop(); return }
    if (-not $h.proc.HasExited -or -not $h.out.IsCompleted -or -not $h.err.IsCompleted) { return }
    $script:filaHorTimer.Stop()
    Complete-FilaHorario
  })

# horario atual do config.json; sem arquivo, sem projeto ou com valor invalido, os padroes (e o motivo em .erro)
function Get-FilaHorario {
  $r = @{ projeto = $false; inicio = $script:FILA_INICIO_PADRAO; intervalo = $script:FILA_INTERVALO_PADRAO; limite5h = 0; limiteSemana = 0; erro = $null }
  try {
    $fc = Read-FilaConfig (Join-Path $here 'config.json')
    $r.projeto = [bool]$fc.projeto
    $r.limite5h = Get-FilaLimite $fc 'filaLimite5h'
    $r.limiteSemana = Get-FilaLimite $fc 'filaLimiteSemana'
    $ag = Get-FilaAgenda $fc
    $r.inicio = $ag.inicio; $r.intervalo = $ag.intervaloMinutos
  } catch { $r.erro = $_.Exception.Message }
  return $r
}

function Format-FilaIntervaloCurto([int]$m) {
  if ($m -ge 1440) { return (T 'config.filaUmaVez') }
  if ($m -lt 60) { return "$m min" }
  if ($m % 60 -eq 0) { return "$($m / 60) h" }
  return "$([Math]::Floor($m / 60)) h $($m % 60) min"
}

# opcoes do intervalo; um valor fora da lista (escrito no config.json) entra nela para aparecer marcado
function Get-FilaIntervaloOps([int]$atual) {
  $lista = @(5, 10, 15, 20, 30, 45, 60, 90, 120, 180, 240, 360, 720, 1440)
  if ($lista -notcontains $atual) { $lista = @($lista + $atual | Sort-Object) }
  $ops = @()
  foreach ($m in $lista) { $ops += , @($m, (Format-FilaIntervaloCurto $m)) }
  return , $ops
}

# opcoes do limite de uso; um valor fora da lista (escrito no config.json) entra nela para aparecer marcado
function Get-FilaLimiteOps([int]$atual) {
  $lista = @(0, 50, 60, 70, 75, 80, 85, 90, 95)
  if ($lista -notcontains $atual) { $lista = @($lista + $atual | Sort-Object) }
  $ops = @()
  foreach ($n in $lista) { $ops += , @($n, $(if ($n -eq 0) { T 'config.filaNaoParar' } else { "$n%" })) }
  return , $ops
}
# so grava o config.json: o rodar-fila.mjs e o servidor releem o limite sozinhos (nao mexe no Agendador)
function Set-FilaLimite([string]$campo, [int]$valor) {
  if ($script:filaHor.proc) { Show-Toast (T 'config.filaOcupado') 'Info' (T 'config.titulo'); return }   # o instalador tambem grava o config.json
  try { Set-FilaLimiteConfig (Join-Path $here 'config.json') $campo $valor }
  catch { Show-Toast (T 'config.filaLimiteErro' $_.Exception.Message) 'Warning' (T 'config.titulo') }
  $script:bg.wake = $true
  Update-WholeWidget
}

function Start-FilaHorario([string]$inicio, [int]$intervalo) {
  if ($script:filaHor.proc) { Show-Toast (T 'config.filaOcupado') 'Info' (T 'config.titulo'); return }
  try { $ag = Get-FilaAgenda ([pscustomobject]@{ filaInicio = $inicio; filaIntervaloMinutos = $intervalo }) }
  catch { Show-Toast (T 'config.filaInvalido') 'Warning' (T 'config.titulo'); Update-WholeWidget; return }
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = 'powershell.exe'
  $psi.Arguments = '-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "{0}" -Inicio {1} -IntervaloMinutos {2}' -f (Join-Path $here 'fila\instalar-agendamento.ps1'), $ag.inicio, $ag.intervaloMinutos
  $psi.UseShellExecute = $false; $psi.CreateNoWindow = $true
  $psi.RedirectStandardOutput = $true; $psi.RedirectStandardError = $true
  try {
    $p = [System.Diagnostics.Process]::Start($psi)
    # leitura assincrona: o instalador escreve pouco, mas ler so no fim poderia travar com o buffer cheio
    $script:filaHor.out = $p.StandardOutput.ReadToEndAsync()
    $script:filaHor.err = $p.StandardError.ReadToEndAsync()
    $script:filaHor.proc = $p
    $script:filaHorTimer.Start()
  } catch {
    Show-Toast (T 'config.filaErro' $_.Exception.Message) 'Warning' (T 'config.titulo')
  }
  Update-WholeWidget
}

function Complete-FilaHorario {
  $h = $script:filaHor
  $code = $h.proc.ExitCode
  $err = [string]$h.err.Result
  try { $h.proc.Dispose() } catch { $null = $_ }   # so libera o handle; o processo ja terminou
  $script:filaHor = @{ proc = $null; out = $null; err = $null }
  if ($code -eq 0) {
    $a = Get-FilaAuto -Force
    $hor = Get-FilaHorario
    $prox = $(if ($a.proxima) { [datetime]$a.proxima } else { Get-FilaProxima $hor.inicio $hor.intervalo (Get-Date) })
    $msg = T 'config.filaSalvo' $prox.ToString('HH:mm')
    if (-not $a.ligado) { $msg += ' ' + (T 'config.filaDesligada') }
    Show-Toast $msg 'Info' (T 'config.titulo')
  } else {
    Show-Toast (T 'config.filaErro' (Get-FilaErroTexto $err)) 'Warning' (T 'config.titulo')
  }
  if ($script:cfgOpen) { Update-WholeWidget } else { Invoke-ListRefresh }
}

# campo de hora (HH:mm) no mesmo formato das listas; Enter ou sair do campo salva, Esc volta ao valor atual
function New-CfgHora([string]$label, [string]$valor, [scriptblock]$onSet) {
  $g = New-Object System.Windows.Controls.Grid
  $g.Margin = New-Object System.Windows.Thickness(8, 4, 8, 4)
  $g.ColumnDefinitions.Add((New-Col 1 'Star')); $g.ColumnDefinitions.Add((New-Col 1 'Auto'))
  $t = New-Text $label 12.5 $script:FG
  $t.TextWrapping = 'Wrap'
  [System.Windows.Controls.Grid]::SetColumn($t, 0); $g.Children.Add($t) | Out-Null
  $b = New-Object System.Windows.Controls.Border
  $b.CornerRadius = New-Object System.Windows.CornerRadius(7)
  $b.Padding = New-Object System.Windows.Thickness(6, 1, 6, 2)
  $b.Margin = New-Object System.Windows.Thickness(10, 0, 0, 0)
  $b.Width = 136
  $b.BorderThickness = New-Object System.Windows.Thickness(1)
  $b.BorderBrush = $script:TRACK
  $b.Background = $script:INPUTBG
  $b.VerticalAlignment = 'Center'
  $tb = New-Object System.Windows.Controls.TextBox
  $tb.Background = $script:CLEAR; $tb.Foreground = $script:FG; $tb.CaretBrush = $script:FG
  $tb.BorderThickness = New-Object System.Windows.Thickness(0); $tb.FontSize = 11.5; $tb.FontWeight = 'SemiBold'
  $tb.SelectionBrush = $script:C.blue; $tb.MaxLength = 5
  $tb.Text = $valor
  $tb.Tag = @{ orig = $valor; set = $onSet }
  [System.Windows.Automation.AutomationProperties]::SetName($tb, $label)
  $tb.Add_KeyDown({
      param($s, $e)
      if ($e.Key -eq [System.Windows.Input.Key]::Return) { $e.Handled = $true; Submit-CfgHora $s }
      elseif ($e.Key -eq [System.Windows.Input.Key]::Escape) { $e.Handled = $true; $s.Text = $s.Tag.orig; [System.Windows.Input.Keyboard]::ClearFocus() }
    })
  $tb.Add_LostKeyboardFocus({ param($s, $e) Submit-CfgHora $s })
  $b.Child = $tb
  [System.Windows.Controls.Grid]::SetColumn($b, 1); $g.Children.Add($b) | Out-Null
  return $g
}
function Submit-CfgHora($tb) {
  $v = ([string]$tb.Text).Trim()
  if (-not $v -or $v -eq $tb.Tag.orig) { return }
  $tb.Tag.orig = $v   # o redesenho tira o foco do campo: sem isto, salvaria duas vezes
  & $tb.Tag.set $v
}

function Build-CfgFila($L) {
  $L.Add((New-CfgSection (T 'config.fila'))) | Out-Null
  $hor = Get-FilaHorario
  if (-not $hor.projeto) {
    $m = New-Text (T 'config.filaSemProjeto') 11 $script:MUTED
    $m.TextWrapping = 'Wrap'; $m.Margin = New-Object System.Windows.Thickness(8, 2, 8, 2)
    $L.Add($m) | Out-Null
    return
  }
  $L.Add((New-CfgHora (T 'config.filaInicio') $hor.inicio { param($v) Start-FilaHorario $v (Get-FilaHorario).intervalo })) | Out-Null
  $L.Add((New-CfgChoice (T 'config.filaIntervalo') 'filaIntervalo' (Get-FilaIntervaloOps $hor.intervalo) { param($v) Start-FilaHorario (Get-FilaHorario).inicio ([int]$v) } $hor.intervalo)) | Out-Null

  # situacao: salvando / proxima execucao / desligado / sem agendamento
  $a = Get-FilaAuto
  $st = $(if ($script:filaHor.proc) { T 'config.filaSalvando' }
    elseif (-not $a.existe) { T 'config.filaSemTarefa' }
    else {
      $prox = $(if ($a.proxima) { [datetime]$a.proxima } else { Get-FilaProxima $hor.inicio $hor.intervalo (Get-Date) })
      (T 'config.filaProxima' $prox.ToString('HH:mm')) + $(if (-not $a.ligado) { "`n" + (T 'config.filaDesligada') } else { '' })
    })
  $s = New-Text $st 11 $script:MUTED
  $s.TextWrapping = 'Wrap'; $s.Margin = New-Object System.Windows.Thickness(8, 2, 8, 0)
  $L.Add($s) | Out-Null
  # limite de uso: para a fila e desliga o automatico
  $L.Add((New-CfgChoice (T 'config.filaLimite5h') 'filaLimite5h' (Get-FilaLimiteOps $hor.limite5h) { param($v) Set-FilaLimite 'filaLimite5h' ([int]$v) } $hor.limite5h)) | Out-Null
  $L.Add((New-CfgChoice (T 'config.filaLimiteSemana') 'filaLimiteSemana' (Get-FilaLimiteOps $hor.limiteSemana) { param($v) Set-FilaLimite 'filaLimiteSemana' ([int]$v) } $hor.limiteSemana)) | Out-Null
  $ld = New-Text (T 'config.filaLimiteDica') 11 $script:MUTED
  $ld.TextWrapping = 'Wrap'; $ld.Margin = New-Object System.Windows.Thickness(8, 1, 8, 4)
  $L.Add($ld) | Out-Null
  $tl = New-CfgLink (T 'config.filaTestar') { Start-FilaHorario ((Get-Date).AddMinutes(2).ToString('HH:mm')) (Get-FilaHorario).intervalo }
  $tl.HorizontalAlignment = 'Left'; $tl.Margin = New-Object System.Windows.Thickness(0, 2, 0, 0)
  $L.Add($tl) | Out-Null
}

# ---- grupos de memoria ----
# Cada conta tem memoria propria ou entra num grupo; as contas do mesmo grupo leem e gravam a mesma memoria,
# em todos os projetos (o servidor liga por juncao). Os grupos vem em $script:data.memoria.grupos.
function Get-GruposMemoria {
  $m = $script:data.memoria
  if (-not $m -or -not $m.grupos) { return @() }
  return @($m.grupos)
}

function Get-GrupoMemoria([string]$gid) {
  if (-not $gid) { return $null }
  return @(Get-GruposMemoria | Where-Object { [string]$_.id -eq $gid })[0]
}

# submenu "Memoria" da sigla: Propria, um item por grupo (o atual marcado) e "Novo grupo..."
function New-MemoriaMenu($pf) {
  $mm = New-Object System.Windows.Controls.MenuItem
  $mm.Header = T 'conta.memoria'
  $mm.ToolTip = T 'conta.memoriaTip'
  $atual = [string]$pf.memoria
  $ops = @(, @('', (T 'conta.memoriaPropriaOp'))) + @(Get-GruposMemoria | ForEach-Object { , @([string]$_.id, [string]$_.nome) })
  foreach ($o in $ops) {
    $mi = New-MenuItem ([string]$o[1]) @{ id = [string]$pf.id; grupo = [string]$o[0] } {
      Set-MemoriaConta $this.Tag.id $this.Tag.grupo
    }
    $mi.IsCheckable = $true
    $mi.IsChecked = ([string]$o[0] -eq $atual)
    $mm.Items.Add($mi) | Out-Null
  }
  $mm.Items.Add((New-Object System.Windows.Controls.Separator)) | Out-Null
  $mm.Items.Add((New-MenuItem (T 'conta.memoriaNovoGrupo') $pf {
        $p = $this.Tag
        $nome = Read-NomeConta (T 'conta.memoriaNovoPergunta' ([string]$p.nome)) (T 'conta.memoriaTitulo') ''
        if ($nome) { Invoke-PerfilOp @{ op = 'grupo-criar'; perfil = [string]$p.id; nome = $nome } (T 'conta.memoriaTitulo') | Out-Null }
      })) | Out-Null
  return $mm
}

# secao "Memoria" da engrenagem: o grupo de cada conta, os grupos (contas e projetos, renomear/apagar),
# "Novo grupo" e "Sincronizar agora"
function Build-CfgMemoria($L) {
  $profs = @(Get-Profiles $script:data)
  if ($profs.Count -lt 2 -or -not $profs[0].id) { return }
  $L.Add((New-CfgSection (T 'config.memoria'))) | Out-Null
  $d = New-Text (T 'config.memoriaDica') 11 $script:MUTED
  $d.TextWrapping = 'Wrap'; $d.Margin = New-Object System.Windows.Thickness(8, 2, 8, 2)
  $L.Add($d) | Out-Null
  $grupos = @(Get-GruposMemoria)
  $ops = @(, @('', (T 'conta.memoriaPropriaOp'))) + @($grupos | ForEach-Object { , @([string]$_.id, [string]$_.nome) })
  foreach ($pf in $profs) {
    $pick = [scriptblock]::Create("param(`$v) Set-MemoriaConta '" + ([string]$pf.id -replace "'", "''") + "' ([string]`$v)")
    $L.Add((New-CfgChoice ([string]$pf.nome) '' $ops $pick ([string]$pf.memoria))) | Out-Null
  }
  foreach ($g in $grupos) {
    $quem = @($profs | Where-Object { @($g.contas) -contains [string]$_.id } | ForEach-Object { [string]$_.nome })
    $txt = T 'config.memoriaGrupo' ([string]$g.nome) $(if ($quem.Count) { $quem -join ', ' } else { T 'config.memoriaNinguem' }) ([int]$g.projetos)
    $row = New-Object System.Windows.Controls.Grid
    $row.Margin = New-Object System.Windows.Thickness(0, 4, 0, 0)
    $row.ColumnDefinitions.Add((New-Col 1 'Star')); $row.ColumnDefinitions.Add((New-Col 1 'Auto')); $row.ColumnDefinitions.Add((New-Col 1 'Auto'))
    $t = New-Text $txt 11.5 $script:FG
    $t.TextWrapping = 'Wrap'; $t.Margin = New-Object System.Windows.Thickness(8, 3, 4, 0)
    [System.Windows.Controls.Grid]::SetColumn($t, 0); $row.Children.Add($t) | Out-Null
    $gid = [string]$g.id -replace "'", "''"
    $rn = New-CfgLink (T 'config.memoriaRenomear') ([scriptblock]::Create("Rename-GrupoMemoria '$gid'"))
    [System.Windows.Controls.Grid]::SetColumn($rn, 1); $row.Children.Add($rn) | Out-Null
    $ap = New-CfgLink (T 'config.memoriaApagar') ([scriptblock]::Create("Remove-GrupoMemoria '$gid'"))
    [System.Windows.Controls.Grid]::SetColumn($ap, 2); $row.Children.Add($ap) | Out-Null
    $L.Add($row) | Out-Null
  }
  $m = $script:data.memoria
  $st = $(if ($m -and $m.em) { T 'config.memoriaStatus' (([datetime]$m.em).ToLocalTime().ToString('HH:mm')) } else { T 'config.memoriaNunca' })
  if ($m -and $m.erro) { $st += "`n" + (T 'config.memoriaErro' ([string]$m.erro)) }
  $s = New-Text $st 11 $script:MUTED
  $s.TextWrapping = 'Wrap'; $s.Margin = New-Object System.Windows.Thickness(8, 4, 8, 0)
  $L.Add($s) | Out-Null
  $links = New-Object System.Windows.Controls.StackPanel; $links.Orientation = 'Horizontal'
  $links.Margin = New-Object System.Windows.Thickness(0, 2, 0, 0)
  $links.Children.Add((New-CfgLink (T 'config.memoriaNovo') {
        $nome = Read-NomeConta (T 'config.memoriaNovoPergunta') (T 'conta.memoriaTitulo') ''
        if ($nome) { Invoke-PerfilOp @{ op = 'grupo-criar'; nome = $nome } (T 'conta.memoriaTitulo') | Out-Null }
        Update-WholeWidget
      })) | Out-Null
  $links.Children.Add((New-CfgLink (T 'config.memoriaSincronizar') {
        Invoke-PerfilOp @{ op = 'sincronizar-memoria' } (T 'conta.memoriaTitulo') | Out-Null
        Update-WholeWidget
      })) | Out-Null
  $L.Add($links) | Out-Null
}

# poe a conta num grupo ('' = propria); sair de um grupo para a propria pede confirmacao
function Set-MemoriaConta([string]$id, [string]$grupo) {
  $pf = @(Get-Profiles $script:data | Where-Object { [string]$_.id -eq $id })[0]
  $atual = $(if ($pf) { [string]$pf.memoria } else { '' })
  if ($grupo -eq $atual) { return }
  if (-not $grupo) {
    $g = Get-GrupoMemoria $atual
    $txt = T 'conta.memoriaSairPergunta' $(if ($pf) { [string]$pf.nome } else { $id }) $(if ($g) { [string]$g.nome } else { $atual })
    if ([System.Windows.MessageBox]::Show($script:win, $txt, (T 'conta.memoriaTitulo'), 'YesNo', 'Question') -ne 'Yes') { Update-WholeWidget; return }
  }
  if ($grupo) {
    $g = Get-GrupoMemoria $grupo
    $txt = T 'conta.memoriaEntrarPergunta' $(if ($pf) { [string]$pf.nome } else { $id }) $(if ($g) { [string]$g.nome } else { $grupo })
    if ([System.Windows.MessageBox]::Show($script:win, $txt, (T 'conta.memoriaTitulo'), 'YesNo', 'Question') -ne 'Yes') { Update-WholeWidget; return }
  }
  Invoke-PerfilOp @{ op = 'memoria'; perfil = $id; grupo = $grupo } (T 'conta.memoriaTitulo') | Out-Null
  Update-WholeWidget
}

function Rename-GrupoMemoria([string]$gid) {
  $g = Get-GrupoMemoria $gid
  if (-not $g) { return }
  $nome = Read-NomeConta (T 'config.memoriaRenomearPergunta' ([string]$g.nome)) (T 'conta.memoriaTitulo') ([string]$g.nome)
  if ($nome -and $nome -ne [string]$g.nome) { Invoke-PerfilOp @{ op = 'grupo-renomear'; grupo = $gid; nome = $nome } (T 'conta.memoriaTitulo') | Out-Null }
  Update-WholeWidget
}

function Remove-GrupoMemoria([string]$gid) {
  $g = Get-GrupoMemoria $gid
  if (-not $g) { return }
  $txt = T 'config.memoriaApagarPergunta' ([string]$g.nome)
  if ([System.Windows.MessageBox]::Show($script:win, $txt, (T 'conta.memoriaTitulo'), 'YesNo', 'Question') -ne 'Yes') { return }
  Invoke-PerfilOp @{ op = 'grupo-apagar'; grupo = $gid } (T 'conta.memoriaTitulo') | Out-Null
  Update-WholeWidget
}

function Build-Config {
  $L = $script:List.Children
  $hd = New-Text (T 'config.titulo') 13 $script:FG
  $hd.FontWeight = 'SemiBold'; $hd.Margin = New-Object System.Windows.Thickness(8, 2, 0, 0)
  $L.Add($hd) | Out-Null
  $sub = New-Text (T 'config.sub') 11 $script:MUTED
  $sub.TextWrapping = 'Wrap'; $sub.Margin = New-Object System.Windows.Thickness(8, 1, 0, 0)
  $L.Add($sub) | Out-Null

  $L.Add((New-CfgSection (T 'config.aparencia'))) | Out-Null
  $L.Add((New-CfgChoice (T 'config.tema') 'tema' @(@('escuro', (T 'config.temaEscuro')), @('claro', (T 'config.temaClaro')), @('sistema', (T 'config.temaSistema'))))) | Out-Null
  # nome de cada idioma escrito nele mesmo (o mesmo em qualquer idioma da tela)
  $L.Add((New-CfgChoice (T 'config.idioma') 'idioma' @(
        @('sistema', (T 'config.idiomaSistema')),
        @('pt-BR', ('Portugu' + [char]0x00EA + 's')),
        @('en', 'English'),
        @('es', ('Espa' + [char]0x00F1 + 'ol'))))) | Out-Null
  $L.Add((New-CfgChoice (T 'config.tamanho') 'escala' @(@(90, '90%'), @(100, '100%'), @(110, '110%'), @(125, '125%')))) | Out-Null
  $L.Add((New-CfgChoice (T 'config.largura') 'largura' @(@('compacta', (T 'config.larguraCompacta')), @('normal', (T 'config.larguraNormal')), @('larga', (T 'config.larguraLarga'))))) | Out-Null
  $L.Add((New-CfgChoice (T 'config.altura') 'altura' @(@('baixa', (T 'config.alturaBaixa')), @('media', (T 'config.alturaMedia')), @('alta', (T 'config.alturaAlta'))))) | Out-Null
  $L.Add((New-CfgChoice (T 'config.opacidade') 'opacidade' @(@(100, '100%'), @(95, '95%'), @(85, '85%'), @(75, '75%')))) | Out-Null

  $L.Add((New-CfgSection (T 'config.mostrar'))) | Out-Null
  $L.Add((New-CfgSwitch (T 'config.afazeresFila') (T 'config.afazeresFilaDica') ([bool]$script:cfg.afazeresFila) { param($v) Set-WidgetCfg 'afazeresFila' $v })) | Out-Null
  $L.Add((New-CfgSwitch (T 'config.plano') (T 'config.planoDica') ([bool]$script:cfg.mostrarPlano) { param($v) Set-WidgetCfg 'mostrarPlano' $v })) | Out-Null
  $L.Add((New-CfgSwitch (T 'config.agente') (T 'config.agenteDica') ([bool]$script:cfg.mostrarAgente) { param($v) Set-WidgetCfg 'mostrarAgente' $v })) | Out-Null
  $L.Add((New-CfgSwitch (T 'config.animacoes') (T 'config.animacoesDica') ([bool]$script:cfg.animacoes) { param($v) Set-WidgetCfg 'animacoes' $v })) | Out-Null

  if ($script:cfg.afazeresFila) { Build-CfgFila $L }
  Build-CfgMemoria $L

  $L.Add((New-CfgSection (T 'config.avisos'))) | Out-Null
  $L.Add((New-CfgSwitch (T 'config.oiTerminou') '' ([bool]$script:cfg.oiTerminou) { param($v) Set-WidgetCfg 'oiTerminou' $v })) | Out-Null
  $L.Add((New-CfgSwitch (T 'config.oiPrecisa') '' ([bool]$script:cfg.oiPrecisa) { param($v) Set-WidgetCfg 'oiPrecisa' $v })) | Out-Null
  $L.Add((New-CfgSwitch (T 'config.som') (T 'config.somDica') ([bool]$script:cfg.som) { param($v) Set-WidgetCfg 'som' $v })) | Out-Null
  $L.Add((New-CfgSwitch (T 'config.balao') (T 'config.balaoDica') ([bool]$script:cfg.balao) { param($v) Set-WidgetCfg 'balao' $v })) | Out-Null
  $tl = New-CfgLink (T 'config.testar') { Show-OiDemo }
  $tl.HorizontalAlignment = 'Left'; $tl.Margin = New-Object System.Windows.Thickness(0, 2, 0, 0)
  $L.Add($tl) | Out-Null

  $L.Add((New-CfgSection (T 'config.janela'))) | Out-Null
  $L.Add((New-CfgSwitch (T 'config.porCima') (T 'config.porCimaDica') ([bool]$script:cfg.porCima) { param($v) Set-WidgetCfg 'porCima' $v })) | Out-Null
  $L.Add((New-CfgSwitch (T 'config.iniciar') (T 'config.iniciarDica') (Test-StartupShortcut) { param($v) Set-StartupShortcut $v })) | Out-Null

  $ft = New-Object System.Windows.Controls.Grid
  $ft.Margin = New-Object System.Windows.Thickness(0, 10, 0, 2)
  $ft.ColumnDefinitions.Add((New-Col 1 'Star')); $ft.ColumnDefinitions.Add((New-Col 1 'Auto'))
  $rs = New-CfgLink (T 'config.restaurar') { Reset-WidgetCfg }
  $rs.HorizontalAlignment = 'Left'
  [System.Windows.Controls.Grid]::SetColumn($rs, 0); $ft.Children.Add($rs) | Out-Null
  $ok = New-CfgLink (T 'config.fechar') { Close-Config }
  [System.Windows.Controls.Grid]::SetColumn($ok, 1); $ft.Children.Add($ok) | Out-Null
  $L.Add($ft) | Out-Null
}

$Gear.Add_MouseEnter({ if (-not $script:cfgOpen) { $this.Background = $script:HOVER } })
$Gear.Add_MouseLeave({ if (-not $script:cfgOpen) { $this.Background = $script:CLEAR } })
$Gear.Add_MouseLeftButtonDown({ param($s, $e) $e.Handled = $true; Switch-Config })

$script:lastFrameSig = ''
$script:lastListSig = ''
$script:tipBlocks = @{}

# atualiza o texto dos tooltips sem redesenhar a linha (o tooltip aberto nao fecha)
function Update-Tips($data) {
  if (-not $data) { return }
  foreach ($it in @($data.items)) {
    $tb = $script:tipBlocks[[string]$it.id]
    if ($tb -and $it.info -and $tb.Text -ne [string]$it.info) { $tb.Text = [string]$it.info }
  }
}

function Render {
  $data = $script:data
  $now = Get-Date
  $items = if ($data) { @($data.items) } else { @() }
  # seletor de conta: so os chats da conta escolhida
  if ($data -and $script:perfilSel) {
    $null = Get-ShownProfiles (Get-Profiles $data)   # zera a escolha se a conta saiu do perfis.json
    if ($script:perfilSel) { $items = @($items | Where-Object { [string]$_.profile -eq $script:perfilSel }) }
  }

  # ---- moldura: barra superior, abas, modo encolhido ----
  $frameSig = "$($script:tab)|$($script:collapsed)|$($script:dock)|$($script:peek)|$([bool]$data)|$($script:perfilSel)|$($script:cfgOpen)|$($script:themeOn)|" +(($items | ForEach-Object { $_.color }) -join ',') + "|$(Get-TodoPending $data)|$(Get-FilaAtiva $data)"
  if ($data) {
    $cur = $data.current
    $frameSig += "|$($data.spend.today)|$($cur.agent)|$($cur.task)|$($cur.model)|$($cur.others)|$($cur.chat)"
    foreach ($pf in (Get-Profiles $data)) {
      $frameSig += "|$($pf.id)|$($pf.nome)|$($pf.sigla)|$($pf.cor)|$($pf.fila)|$($pf.email)|$($pf.spend.today)"
      $pl = $pf.plan
      if ($pl) { $frameSig += "|$($pl.at)|$($pl.session.percent)|$($pl.session.resetsAt)|$($pl.week.percent)|$($pl.week.resetsAt)" }
    }
  }
  $script:multiPerfil = @(Get-Profiles $data).Count -gt 1
  if ($frameSig -ne $script:lastFrameSig) {
    $script:lastFrameSig = $frameSig
    Render-Frame $data $items
  }
  if ((Test-Collapsed) -or (Test-DockTab)) { return }

  # ---- lista ----
  if ($script:cfgOpen) {
    $listSig = 'cfg|' + ($script:cfg | ConvertTo-Json -Compress) + "|$(Test-StartupShortcut)"
  } elseif ($script:tab -eq 'afazeres') {
    if ($null -eq $script:todoSig) { $script:todoSig = $(if ($data -and $data.todos) { $data.todos | ConvertTo-Json -Depth 8 -Compress } else { '' }) }
    $listSig = 'todo|' + $script:todoSig + "|$($script:editing)"
  } elseif ($script:tab -eq 'fila') {
    $au = Get-FilaAuto
    if ($null -eq $script:filaSig) { $script:filaSig = $(if ($data -and $data.fila) { $data.fila | ConvertTo-Json -Depth 6 -Compress } else { '' }) }
    $contasSig = (@(Get-Profiles $data) | ForEach-Object { "$($_.id):$($_.sigla):$($_.cor):$($_.fila):$([bool]$_.email):$(if ($_.plan -and $_.plan.session) { [int]$_.plan.session.percent })" }) -join ','
    $listSig = 'fila|' + $script:filaSig + "|$($au.existe)|$($au.ligado)|$($au.proxima)|$contasSig"
  } else {
    $shown = @($items | Where-Object { $script:TABCOLORS[$script:tab] -contains $_.color })
    $listSig = ($shown | ForEach-Object {
        $f = $script:flashUntil[$_.id] -and $script:flashUntil[$_.id] -gt $now
        $pr = if ($null -ne $_.pct5h) { [Math]::Round([double]$_.pct5h) } else { '' }
        "$($_.id)|$($_.color)|$($_.label)|$($_.title)|$(Get-Ago $_.since)|$($_.workingSubs)|$f|$pr"
      }) -join "`n"
  }
  $listSig += "|$($script:tab)|$([bool]$data)|$($script:multiPerfil)|$($script:perfilSel)"
  if ($listSig -eq $script:lastListSig) { return }
  # nao redesenha enquanto voce digita num campo (senao perde o que esta escrevendo)
  $fe = [System.Windows.Input.Keyboard]::FocusedElement
  if (-not $script:forceList -and $script:List.IsKeyboardFocusWithin -and $fe -is [System.Windows.Controls.TextBox] -and ($fe.Text -or $script:editing)) { return }
  $script:forceList = $false
  $script:lastListSig = $listSig

  $script:List.Children.Clear()
  $script:focusTarget = $null
  if ($script:cfgOpen) {
    # configuracoes nao dependem do servidor: abrem mesmo sem dados
    $script:Empty.Visibility = 'Collapsed'
    Build-Config
    return
  }
  if (-not $data) {
    $script:Empty.Text = T 'vazio.ligando'
    $script:Empty.Visibility = 'Visible'
    return
  }
  if ($script:tab -eq 'afazeres') {
    $script:Empty.Visibility = 'Collapsed'
    Build-Todos $data.todos
    if ($script:focusTarget) {
      $ft = $script:focusTarget
      $script:win.Dispatcher.BeginInvoke([Action] { try { $ft.Focus() | Out-Null; $ft.CaretIndex = $ft.Text.Length } catch { <# foco e opcional: janela pode ter fechado #> } }.GetNewClosure(), [System.Windows.Threading.DispatcherPriority]::Loaded) | Out-Null
    }
    $script:refocus = $null
    return
  }
  if ($script:tab -eq 'fila') {
    $script:Empty.Visibility = 'Collapsed'
    Build-Fila $data.fila
    return
  }
  if ($shown.Count -eq 0) {
    $script:Empty.Text = $(if ($script:tab -eq 'atuando') { T 'vazio.atuando' } else { T 'vazio.finalizado' })
    $script:Empty.Visibility = 'Visible'
    return
  }
  $script:Empty.Visibility = 'Collapsed'
  $script:tipBlocks = @{}
  foreach ($it in $shown) {
    $flash = [bool]($script:flashUntil[$it.id] -and $script:flashUntil[$it.id] -gt $now)
    $script:List.Children.Add((New-Row $it $flash)) | Out-Null
  }
}

function Render-Frame($data, $items) {
  # aba na borda: so a aba aparece
  if (Test-DockTab) {
    $script:Root.Visibility = 'Collapsed'
    $script:DockTab.Visibility = 'Visible'
    Build-DockTab $data $items
    return
  }
  $script:DockTab.Visibility = 'Collapsed'
  $script:Root.Visibility = 'Visible'
  $script:ToggleIcon.Text = $(if (Test-Collapsed) { $ICON_RESTORE } else { $ICON_MIN })
  $script:Toggle.ToolTip = $(if ($script:dock) { T 'header.recolher' } else { T 'header.encolher' })
  $script:Gear.ToolTip = T 'header.config'
  if (Test-Collapsed) {
    $script:TopBar.Visibility = 'Collapsed'
    $script:TopLine.Visibility = 'Collapsed'
    $script:Tabs.Visibility = 'Collapsed'
    $script:Body.Visibility = 'Collapsed'
    $script:Gear.Visibility = 'Collapsed'
    $script:Header.Width = [double]::NaN   # encolhido: so o tamanho das contagens
    $script:Counts.Visibility = 'Visible'
    if ($data) {
      # contagem dos chats mostrados (respeita o seletor de conta)
      $cnt = @{ yellow = 0; blue = 0; green = 0; gray = 0 }
      foreach ($it in $items) { if ($cnt.ContainsKey([string]$it.color)) { $cnt[[string]$it.color]++ } }
      Set-Counts ([pscustomobject]$cnt)
    } else { $script:Counts.Children.Clear() }
    # uso do plano tambem aparece na barrinha encolhida (dolar no tooltip); com 2+ contas, uma sigla por conta
    $allP = @(Get-Profiles $data)
    $multi = $allP.Count -gt 1
    $profs = @(Get-ShownProfiles $allP)
    $mini = New-Object System.Windows.Controls.TextBlock
    $mini.FontSize = 12; $mini.VerticalAlignment = 'Center'; $mini.Margin = New-Object System.Windows.Thickness(2, 0, 4, 0)
    $first = $true
    $tipMini = T 'plano.gastoHoje' (Format-Usd $(if ($data) { $data.spend.today } else { $null }))
    foreach ($pf in $profs) {
      $pl = $pf.plan
      if ($multi) {
        $s = New-Object System.Windows.Documents.Run($(if ($first) { '' } else { '    ' }) + "$($pf.sigla) ")
        $s.Foreground = (Get-HexBrush $pf.cor); $s.FontWeight = 'SemiBold'; $mini.Inlines.Add($s)
        $tipMini += "`n$($pf.nome): " + (Format-Usd $(if ($pf.spend) { $pf.spend.today } else { $null }))
      }
      $sep = $(if ($multi) { '  ' } else { '   ' }) + (T 'mini.semana')
      $pares = @(, @((T 'mini.5h'), $(if ($pl) { $pl.session } else { $null })))
      # largura compacta: so o uso de 5 h na barrinha; a semana vai para o tooltip
      if ($script:cfg.largura -ne 'compacta') { $pares += , @($sep, $(if ($pl) { $pl.week } else { $null })) }
      elseif ($pl -and $pl.week) { $tipMini += "`n" + $(if ($multi) { "$($pf.sigla) " } else { '' }) + (T 'plano.semana') + ": $([int]$pl.week.percent)%" }
      foreach ($pair in $pares) {
        $a = New-Object System.Windows.Documents.Run($pair[0]); $a.Foreground = $script:MUTED; $mini.Inlines.Add($a)
        $v = $pair[1]
        $b = New-Object System.Windows.Documents.Run($(if ($v) { "$([int]$v.percent)%" } else { '--' }))
        $b.Foreground = $(if ($v) { Get-Level ([int]$v.percent) } else { $script:MUTED }); $b.FontWeight = 'SemiBold'
        $mini.Inlines.Add($b)
      }
      $first = $false
    }
    $mini.ToolTip = $tipMini
    $script:Counts.Children.Insert(0, $mini)
    return
  }
  Set-TopBar $data   # decide se a faixa do topo aparece (configuracoes)
  $script:Tabs.Visibility = 'Visible'
  $script:Body.Visibility = 'Visible'
  $script:Counts.Visibility = 'Collapsed'
  $nA = @($items | Where-Object { $script:TABCOLORS.atuando -contains $_.color }).Count
  $nF = @($items | Where-Object { $script:TABCOLORS.finalizado -contains $_.color }).Count
  # abas: com nome se couberem na largura escolhida; senao a aba aberta com nome e as outras so com simbolo;
  # senao todas com simbolo. Assim o cabecalho nunca alarga o widget (4 abas + engrenagem + encolher no compacto).
  $abas = @(
    @('atuando', (T 'tab.atuando'), $nA, $(if (@($items | Where-Object { $_.color -eq 'yellow' }).Count) { 'yellow' } else { 'blue' })),
    @('finalizado', (T 'tab.finalizado'), $nF, 'green'))
  if ($script:cfg.afazeresFila) {
    $abas += , @('afazeres', (T 'tab.afazeres'), (Get-TodoPending $data), '')
    $abas += , @('fila', (T 'tab.fila'), (Get-FilaAtiva $data), '')
  }
  $script:Header.Width = $script:TopBar.Width
  $cabe = $script:TopBar.Width - 2 * 28 - 4   # menos engrenagem e encolher
  foreach ($modo in 'nome', 'aberta', 'simbolo') {
    $script:Tabs.Children.Clear()
    foreach ($a in $abas) {
      $icon = ($modo -eq 'simbolo') -or ($modo -eq 'aberta' -and -not ($a[0] -eq $script:tab -and -not $script:cfgOpen))
      $script:Tabs.Children.Add((New-Tab $a[0] $a[1] ([int]$a[2]) $icon $a[3])) | Out-Null
    }
    $script:Tabs.Measure((New-Object System.Windows.Size([double]::PositiveInfinity, [double]::PositiveInfinity)))
    if ($script:Tabs.DesiredSize.Width -le $cabe) { break }
  }
  $script:Gear.Visibility = 'Visible'
  $script:Gear.Background = $(if ($script:cfgOpen) { $script:TABON } else { $script:CLEAR })
  $script:GearIcon.Foreground = $(if ($script:cfgOpen) { $script:FG } else { $script:MUTED })
}

# sobe o servidor se ele nao responde; tenta de novo a cada 15 s (antes era uma vez so: se caisse, o widget ficava sem dados)
$script:serverTryAt = [datetime]::MinValue
function Start-Server {
  if (((Get-Date) - $script:serverTryAt).TotalSeconds -lt 15) { return }
  $script:serverTryAt = Get-Date
  try {
    $node = (Get-Command node -ErrorAction Stop).Source
    Start-Process -FilePath $node -ArgumentList ('"{0}"' -f (Join-Path $here 'server.mjs')) -WindowStyle Hidden
  } catch { <# sem node no PATH: o proximo ciclo tenta de novo #> }
}

# acompanha a porta que o servidor gravou (o loop de fundo le o arquivo a cada busca)
function Sync-Porta {
  if ($script:portaFixa) { return }
  $pj = Read-Porta
  if ($pj -and (([int]$pj.porta -ne $script:Port) -or ([string]$pj.id -ne $script:portaId))) { Set-Portas ([int]$pj.porta) ([string]$pj.id) }
}

# busca sincrona: so na abertura e logo depois de um clique (resposta imediata); o resto vem do loop de fundo
function Update-Widget {
  $data = $null
  Sync-Porta
  try { $data = Invoke-RestMethod -Uri $script:api -TimeoutSec 3 } catch { $data = $null }
  if (-not (Test-Servidor $data)) { $data = $null }
  $script:bg.wake = $true   # o loop de fundo tambem busca de novo
  if (-not $data) { Start-Server; $script:data = $null; Render; return }
  Use-LiveData $data
}

# aplica dados novos: alertas (terminou / precisa de voce), redesenho e tooltips
function Use-LiveData($data) {
  $script:todoSig = $null; $script:filaSig = $null
  $script:lastRenderAt = Get-Date
  $now = Get-Date
  foreach ($it in @($data.items)) {
    $p = $script:prev[$it.id]
    if (-not $script:first -and $p -ne $it.color) {
      # alerta: estava trabalhando e terminou, ou passou a precisar de voce
      if (($p -eq 'blue' -and $it.color -eq 'green') -or ($it.color -eq 'yellow' -and $p -ne 'yellow')) {
        $script:flashUntil[$it.id] = $now.AddSeconds(20)
        if (($it.color -eq 'yellow' -and $script:cfg.oiPrecisa) -or ($it.color -eq 'green' -and $script:cfg.oiTerminou)) { Show-Alert $it }
      }
    }
  }
  $script:prev = @{}
  foreach ($it in @($data.items)) { $script:prev[$it.id] = $it.color }
  $script:first = $false
  $script:data = $data
  Watch-FilaParada
  Render
  Update-Tips $data
}

# ---- loop de fundo ----
# A busca no servidor e a leitura da tarefa agendada rodam num runspace separado, fora da thread da tela
# (antes travavam o widget). O resultado fica em $script:bg; a tela le a cada 300 ms e so processa
# quando os dados mudaram (o campo "now", que muda sempre, e ignorado na comparacao).
$script:FILA_READER = @'
param($name)
$info = @{ existe = $false; ligado = $false; proxima = $null; intervalo = 0; inicio = $null }
try {
  $svc = New-Object -ComObject Schedule.Service
  $svc.Connect()
  $t = $svc.GetFolder('\').GetTask($name)
  $info.existe = $true
  $info.ligado = [bool]$t.Enabled
  $n = $t.NextRunTime
  if ($info.ligado -and $n -is [datetime] -and $n.Year -gt 2000) { $info.proxima = $n }
  try {
    # horario do primeiro gatilho: inicio (HH:mm do StartBoundary) e intervalo de repeticao (ISO 8601, ex.: PT1H)
    foreach ($g in $t.Definition.Triggers) {
      $iso = [string]$g.Repetition.Interval
      if ($iso) { $info.intervalo = [int][System.Xml.XmlConvert]::ToTimeSpan($iso).TotalMinutes }
      $m = [regex]::Match([string]$g.StartBoundary, 'T(\d\d:\d\d)')
      if ($m.Success) { $info.inicio = $m.Groups[1].Value }
      break
    }
  } catch { $info.intervalo = 0 }  # gatilho ilegivel: o widget mostra "1x por dia", sem quebrar a aba
} catch { $info.existe = $false }
return $info
'@
$script:bg.api = $script:api
$script:bg.task = $script:FILA_TASK
$script:bg.reader = $script:FILA_READER
$bgLoop = {
  param($bg)
  $reader = [scriptblock]::Create($bg.reader)
  $rx = [regex]'"now":\s*("[^"]*"|-?[\d.]+|null),?'
  $autoAt = [datetime]::MinValue
  while (-not $bg.stop) {
    try {
      $url = $bg.api; $idEsp = $null
      if (-not $bg.portaFixa) {
        # porta e id do servidor deste usuario; sem arquivo, ainda nao subiu (nao arrisca ler o de outro usuario)
        $pj = $null
        try { $pj = [IO.File]::ReadAllText($bg.portaArq) | ConvertFrom-Json } catch { $pj = $null }
        if (-not $pj -or [int]$pj.porta -lt 1024) { throw 'sem porta' }
        $url = 'http://127.0.0.1:' + [int]$pj.porta + '/api/live'; $idEsp = [string]$pj.id
      }
      $req = [System.Net.HttpWebRequest]::Create($url)
      $req.Timeout = 3000; $req.ReadWriteTimeout = 3000; $req.Proxy = $null
      $resp = $req.GetResponse()
      try { $sr = New-Object System.IO.StreamReader($resp.GetResponseStream(), [Text.Encoding]::UTF8); $body = $sr.ReadToEnd() } finally { $resp.Close() }
      if ($idEsp -and $body.IndexOf('"srv":"' + $idEsp + '"') -lt 0) { throw 'servidor de outro usuario' }
      $sig = $rx.Replace($body, '')
      if ($sig -ne $bg.sig) { $bg.json = $body; $bg.sig = $sig; $bg.seq = $bg.seq + 1 }
      $bg.ok = $true
    } catch { $bg.ok = $false; $bg.sig = '' }
    if ($bg.filaOn -and ((Get-Date) - $autoAt).TotalSeconds -ge 30) {
      try { $bg.auto = & $reader $bg.task } catch { $bg.auto = $null }
      $autoAt = Get-Date
    }
    for ($i = 0; $i -lt 20 -and -not $bg.wake -and -not $bg.stop; $i++) { Start-Sleep -Milliseconds 100 }
    $bg.wake = $false
  }
}
$script:bgPs = [PowerShell]::Create()
$script:bgPs.Runspace = [RunspaceFactory]::CreateRunspace()
$script:bgPs.Runspace.Open()
$null = $script:bgPs.AddScript($bgLoop).AddArgument($script:bg)
$null = $script:bgPs.BeginInvoke()

$script:lastSeq = 0
$script:lastRenderAt = [datetime]::MinValue
$script:themeCheckAt = [datetime]::MinValue
function Update-FromBackground {
  if ($script:showEvt -and $script:showEvt.WaitOne(0)) { Show-WidgetFront }
  # tema 'Igual ao Windows': confere o modo do Windows a cada 3 s (leitura do registro, rapida)
  if ($script:cfg.tema -eq 'sistema' -and ((Get-Date) - $script:themeCheckAt).TotalSeconds -ge 3) {
    $script:themeCheckAt = Get-Date
    if ((Get-WidgetTheme $script:cfg (Test-WindowsLightTheme)) -ne $script:themeOn) { Update-WholeWidget }
  }
  Sync-Porta
  $bg = $script:bg
  if ($null -eq $bg.ok) { return }   # primeira busca ainda nao terminou
  if (-not $bg.ok) {
    if ($script:data) { $script:data = $null; Render }
    Start-Server
    return
  }
  if ($bg.seq -ne $script:lastSeq) {
    $script:lastSeq = $bg.seq
    $data = $null
    try { $data = $bg.json | ConvertFrom-Json } catch { $data = $null }
    if ($data) { Use-LiveData $data; return }
  }
  # sem dados novos: redesenha a cada 2 s so pelo relogio ("3 min") e pelo fim do destaque dos alertas
  if (((Get-Date) - $script:lastRenderAt).TotalSeconds -ge 2) {
    $script:lastRenderAt = Get-Date
    if (-not $script:data) { Start-Server }
    Render
  }
}

$timer = New-Object System.Windows.Threading.DispatcherTimer
$timer.Interval = [TimeSpan]::FromMilliseconds(300)
$timer.Add_Tick({ try { Update-FromBackground } catch { <# o proximo ciclo atualiza de novo #> } })

# Quando o PowerShell e iniciado escondido (widget.vbs), o Windows aplica SW_HIDE na primeira
# janela do processo. Forca a exibicao assim que a janela carrega.
$script:win.Add_Loaded({
  $h = (New-Object System.Windows.Interop.WindowInteropHelper($script:win)).Handle
  [ChatWidget.Native]::ShowWindow($h, 8) | Out-Null  # SW_SHOWNA: mostra sem roubar o foco
  # botao na barra de tarefas: com WS_MINIMIZEBOX o clique nele minimiza / restaura (janela sem borda nao tem por padrao)
  try { $gs = [ChatWidget.Native]::GetWindowLong($h, -16); [ChatWidget.Native]::SetWindowLong($h, -16, ($gs -bor 0x20000)) | Out-Null } catch { $null = $_ }
  # a barra de tarefas pede o icone logo ao criar o botao; ocupado carregando, o widget nao responde a tempo e
  # fica o icone generico. Reaplica com a janela ja livre (WM_SETICON avisa a barra para atualizar).
  $it = New-Object System.Windows.Threading.DispatcherTimer
  $it.Interval = [TimeSpan]::FromMilliseconds(1500)
  $it.Add_Tick({ param($s, $e) $s.Stop(); $ic = $script:win.Icon; if ($ic) { $script:win.Icon = $null; $script:win.Icon = $ic } })
  $it.Start()
  if ($script:dock) { Set-DockSideVisual; $script:win.UpdateLayout(); Set-DockPosition }
  if ($script:abrirConfig) { try { Open-Config } catch { ($_ | Out-String) + $_.ScriptStackTrace | Set-Content "$env:TEMP\widget-dbg.txt" } }   # widget.ps1 -AbrirConfig: abre direto nas configuracoes
  if ($script:demoOi) {
    $dt = New-Object System.Windows.Threading.DispatcherTimer
    $dt.Interval = [TimeSpan]::FromSeconds(2)
    $dt.Add_Tick({ param($s, $e) $s.Stop(); Show-OiDemo })
    $dt.Start()
  }
})
$script:demoOi = [bool]$DemoOi
$script:abrirConfig = [bool]$AbrirConfig

# se o conteudo crescer e passar do fim da tela, sobe o widget (sem passar do topo)
$script:win.Add_SizeChanged({
  if ($script:dock) { Set-DockPosition; return }   # na borda: continua colado nela
  $si = Get-ScreenInfo
  if (-not $si) { return }
  $bottom = $script:win.Top + $script:win.ActualHeight
  if ($bottom -gt $si.bottom) { $script:win.Top = [Math]::Max($si.top, $si.bottom - $script:win.ActualHeight) }
})

$script:win.Add_Closed({
  $timer.Stop()
  $script:bg.stop = $true
  try { $script:tray.Visible = $false; $script:tray.Dispose() } catch { <# saindo: bandeja pode ja ter sido liberada #> }
  try { $script:mutex.ReleaseMutex() } catch { <# saindo: mutex pode ja ter sido liberado #> }
})

try { Update-Widget } catch { <# primeira pintura: o ciclo seguinte tenta de novo #> }
$timer.Start()
$script:win.ShowDialog() | Out-Null
