// Testes das configurações do widget (widget-config.ps1): padrões, validação, gravação/leitura do estado e tema.
// Roda o PowerShell 5.1 de verdade (o mesmo que abre o widget), sempre em pastas temporárias.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CFG_PS1 = path.join(RAIZ, 'widget-config.ps1');
const I18N_PS1 = path.join(RAIZ, 'widget-i18n.ps1');
const I18N_DIR = path.join(RAIZ, 'i18n');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'monitoria-widget-'));
const psStr = (s) => "'" + String(s).replaceAll("'", "''") + "'";

// roda um trecho com o widget-config.ps1 carregado e devolve o JSON que ele imprimir
function ps(corpo) {
  const script = `$ErrorActionPreference = 'Stop'\n[Console]::OutputEncoding = [Text.Encoding]::UTF8\n.${psStr(CFG_PS1)}\n. ${psStr(I18N_PS1)}\n${corpo}`;
  // -EncodedCommand (UTF-16LE em base64): pelo stdin o PowerShell 5.1 le linha a linha e quebra blocos de varias linhas
  const b64 = Buffer.from(script, 'utf16le').toString('base64');
  const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', b64], {
    encoding: 'utf8',
  });
  const txt = out.trim();
  return txt ? JSON.parse(txt) : null;
}

test('padrões: afazeres e fila desligados, tema escuro, avisos ligados', () => {
  const c = ps('Get-WidgetCfgDefault | ConvertTo-Json -Compress');
  assert.equal(c.afazeresFila, false);
  assert.equal(c.tema, 'escuro');
  assert.equal(c.escala, 100);
  assert.equal(c.opacidade, 95);
  assert.equal(c.oiTerminou, true);
  assert.equal(c.oiPrecisa, true);
  assert.equal(c.som, false);
  assert.equal(c.porCima, true);
});

test('estado antigo, sem "cfg": tudo no padrão (afazeres e fila escondidos)', () => {
  const c = ps("ConvertTo-WidgetCfg $null | ConvertTo-Json -Compress");
  assert.equal(c.afazeresFila, false);
  assert.equal(c.tema, 'escuro');
});

test('valores válidos vindos do arquivo são mantidos', () => {
  const raw = { tema: 'claro', escala: 125, largura: 'larga', altura: 'alta', opacidade: 75, afazeresFila: true, som: true, porCima: false };
  const c = ps(`ConvertTo-WidgetCfg (${psStr(JSON.stringify(raw))} | ConvertFrom-Json) | ConvertTo-Json -Compress`);
  assert.deepEqual(
    { tema: c.tema, escala: c.escala, largura: c.largura, altura: c.altura, opacidade: c.opacidade, afazeresFila: c.afazeresFila, som: c.som, porCima: c.porCima },
    raw,
  );
});

test('valor inválido volta ao padrão e chave desconhecida é ignorada', () => {
  const raw = { tema: 'roxo', escala: 33, opacidade: 95.5, largura: 'NORMAL', afazeresFila: 'sim', som: 1, mostrarPlano: null, hack: 'x' };
  const c = ps(`ConvertTo-WidgetCfg (${psStr(JSON.stringify(raw))} | ConvertFrom-Json) | ConvertTo-Json -Compress`);
  assert.equal(c.tema, 'escuro');
  assert.equal(c.escala, 100);
  assert.equal(c.opacidade, 95);
  assert.equal(c.largura, 'normal');
  assert.equal(c.afazeresFila, false);
  assert.equal(c.som, false);
  assert.equal(c.mostrarPlano, true);
  assert.equal('hack' in c, false);
});

test('afazeres e fila ligados ficam salvos e voltam marcados ao reabrir', () => {
  const f = path.join(tmp(), 'claude-chat-widget.json');
  const c = ps(`
    $cfg = Get-WidgetCfgDefault
    $cfg.afazeresFila = $true; $cfg.tema = 'sistema'
    Write-WidgetState ${psStr(f)} ([ordered]@{ left = 10; tab = 'fila'; cfg = $cfg })
    $st = Read-WidgetState ${psStr(f)}
    ConvertTo-WidgetCfg $st.cfg | ConvertTo-Json -Compress`);
  assert.equal(c.afazeresFila, true);
  assert.equal(c.tema, 'sistema');
  const gravado = JSON.parse(fs.readFileSync(f, 'utf8'));
  assert.equal(gravado.tab, 'fila');
  assert.equal(gravado.cfg.afazeresFila, true);
});

test('gravar por cima troca o arquivo inteiro e não deixa temporário', () => {
  const dir = tmp();
  const f = path.join(dir, 'claude-chat-widget.json');
  fs.writeFileSync(f, JSON.stringify({ left: 1, cfg: { afazeresFila: true } }));
  ps(`$cfg = Get-WidgetCfgDefault; Write-WidgetState ${psStr(f)} ([ordered]@{ left = 2; cfg = $cfg })`);
  const g = JSON.parse(fs.readFileSync(f, 'utf8'));
  assert.equal(g.left, 2);
  assert.equal(g.cfg.afazeresFila, false);
  assert.deepEqual(fs.readdirSync(dir), ['claude-chat-widget.json']);
});

test('ler estado: arquivo ausente, vazio ou inválido vira nulo; com BOM é lido', () => {
  const dir = tmp();
  const vazio = path.join(dir, 'vazio.json'); fs.writeFileSync(vazio, '');
  const ruim = path.join(dir, 'ruim.json'); fs.writeFileSync(ruim, '{ nao e json');
  const bom = path.join(dir, 'bom.json'); fs.writeFileSync(bom, '﻿{"cfg":{"afazeresFila":true}}');
  const r = ps(`
    @{
      ausente = ($null -eq (Read-WidgetState ${psStr(path.join(dir, 'nao-existe.json'))}))
      vazio = ($null -eq (Read-WidgetState ${psStr(vazio)}))
      ruim = ($null -eq (Read-WidgetState ${psStr(ruim)}))
      bom = (ConvertTo-WidgetCfg (Read-WidgetState ${psStr(bom)}).cfg).afazeresFila
    } | ConvertTo-Json -Compress`);
  assert.deepEqual(r, { ausente: true, vazio: true, ruim: true, bom: true });
});

test('tema "Igual ao Windows" segue o modo do Windows; escuro e claro são fixos', () => {
  const r = ps(`
    @{
      sistemaClaro = Get-WidgetTheme @{ tema = 'sistema' } $true
      sistemaEscuro = Get-WidgetTheme @{ tema = 'sistema' } $false
      claro = Get-WidgetTheme @{ tema = 'claro' } $false
      escuro = Get-WidgetTheme @{ tema = 'escuro' } $true
      estranho = Get-WidgetTheme @{ tema = 'x' } $true
    } | ConvertTo-Json -Compress`);
  assert.deepEqual(r, { sistemaClaro: 'claro', sistemaEscuro: 'escuro', claro: 'claro', escuro: 'escuro', estranho: 'escuro' });
});

test('Test-WindowsLightTheme responde verdadeiro ou falso sem erro', () => {
  const r = ps('@{ v = (Test-WindowsLightTheme) } | ConvertTo-Json -Compress');
  assert.equal(typeof r.v, 'boolean');
});

// bug: o widget lia o config.json numa variável $cfg no nível do script, que no PowerShell é a mesma $script:cfg
// das configurações; ao abrir, as configurações viravam o conteúdo do config.json
test('widget.ps1 não usa $cfg solto (é a mesma variável que $script:cfg)', () => {
  const linhas = fs.readFileSync(path.join(RAIZ, 'widget.ps1'), 'utf8').split('\n');
  const ruins = linhas.map((l, i) => (/\$cfg\b/i.test(l.replace(/\$script:cfg\b/gi, '')) ? `${i + 1}: ${l.trim()}` : null)).filter(Boolean);
  assert.deepEqual(ruins, []);
});

test('widget.ps1 e widget-config.ps1: só ASCII e sem erro de sintaxe', () => {
  for (const f of ['widget.ps1', 'widget-config.ps1', 'widget-i18n.ps1']) {
    const linhas = fs.readFileSync(path.join(RAIZ, f), 'utf8').split('\n');
    const ruins = linhas.map((l, i) => (/[^\x00-\x7F]/.test(l) ? `${f}:${i + 1}` : null)).filter(Boolean);
    assert.deepEqual(ruins, [], 'acento direto no .ps1 (use [char]0x... ou \\uXXXX com Get-Txt)');
  }
  const r = ps(`
    $out = @{}
    foreach ($f in 'widget.ps1', 'widget-config.ps1', 'widget-i18n.ps1') {
      $e = $null; $t = $null
      [System.Management.Automation.Language.Parser]::ParseFile((Join-Path ${psStr(RAIZ)} $f), [ref]$t, [ref]$e) | Out-Null
      $out[$f] = @($e).Count
    }
    $out | ConvertTo-Json -Compress`);
  assert.deepEqual(r, { 'widget.ps1': 0, 'widget-config.ps1': 0, 'widget-i18n.ps1': 0 });
});

// ---- idiomas (i18n) ----
const lerIdioma = (l) => JSON.parse(fs.readFileSync(path.join(I18N_DIR, `${l}.json`), 'utf8'));
const marcas = (s) => [...new Set(String(s).match(/\{\d+\}/g) ?? [])].sort().join(',');

test('i18n: todo idioma tem as mesmas chaves do pt-BR, com os mesmos {0} {1}', () => {
  const base = lerIdioma('pt-BR');
  const idiomas = fs.readdirSync(I18N_DIR).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5));
  assert.ok(idiomas.includes('en') && idiomas.includes('es'));
  for (const l of idiomas) {
    const d = lerIdioma(l);
    assert.deepEqual(Object.keys(d).sort(), Object.keys(base).sort(), `chaves diferentes em ${l}.json`);
    for (const [k, v] of Object.entries(base)) {
      assert.equal(typeof d[k], 'string', `${l}.${k}`);
      assert.ok(d[k].trim(), `${l}.${k} vazio`);
      assert.equal(marcas(d[k]), marcas(v), `${l}.${k}: {N} diferente do pt-BR`);
    }
  }
});

test('i18n: toda chave usada no widget.ps1 existe no pt-BR (e nenhuma sobra sem uso)', () => {
  const base = lerIdioma('pt-BR');
  const src = fs.readFileSync(path.join(RAIZ, 'widget.ps1'), 'utf8');
  const prefixos = 'tab|header|tempo|chat|vazio|plano|mini|agente|conta|oi|dock|menu|config|fila';
  const usadas = new Set(
    [...src.matchAll(new RegExp(`'((?:${prefixos})\\.[A-Za-z0-9]+)'`, 'g'))]
      .map((m) => m[1])
      .filter((k) => !/\.(json|ps1|md|exe|cmd|mjs|lnk|ico|png)$/.test(k)),   // nomes de arquivo, nao chaves
  );
  const faltando = [...usadas].filter((k) => !(k in base));
  assert.deepEqual(faltando, [], 'chave usada no widget e ausente em i18n/pt-BR.json');
  const sobrando = Object.keys(base).filter((k) => !k.startsWith('_') && !usadas.has(k));
  assert.deepEqual(sobrando, [], 'chave no i18n que o widget nao usa');
});

test('i18n: idioma "Igual ao Windows" segue a cultura; escolhido manda; desconhecido vira inglês', () => {
  const r = ps(`
    @{
      ptSistema = Get-WidgetLang @{ idioma = 'sistema' } 'pt-BR'
      ptPortugal = Get-WidgetLang @{ idioma = 'sistema' } 'pt-PT'
      esMexico = Get-WidgetLang @{ idioma = 'sistema' } 'es-MX'
      francesVira = Get-WidgetLang @{ idioma = 'sistema' } 'fr-FR'
      escolhido = Get-WidgetLang @{ idioma = 'es' } 'pt-BR'
      invalido = Get-WidgetLang @{ idioma = '../x' } 'en-US'
    } | ConvertTo-Json -Compress`);
  assert.deepEqual(r, { ptSistema: 'pt-BR', ptPortugal: 'pt-BR', esMexico: 'es', francesVira: 'en', escolhido: 'es', invalido: 'en' });
});

test('i18n: chave que falta no idioma usa o pt-BR; arquivo ausente ou codigo invalido nao quebra', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'pt-BR.json'), JSON.stringify({ 'a.um': 'Um {0}', 'a.dois': 'Dois' }));
  fs.writeFileSync(path.join(dir, 'en.json'), '﻿' + JSON.stringify({ 'a.um': 'One {0}' }));
  fs.writeFileSync(path.join(dir, 'es.json'), '{ quebrado');
  const r = ps(`
    $en = Read-WidgetI18n ${psStr(dir)} 'en'
    $es = Read-WidgetI18n ${psStr(dir)} 'es'
    $mau = Read-WidgetI18n ${psStr(dir)} '..\\..\\x'
    @{
      enUm = Format-WidgetText $en 'a.um' @(7)
      enDois = Format-WidgetText $en 'a.dois' @()
      esUm = Format-WidgetText $es 'a.um' @('x')
      mau = $mau.Count
      semChave = Format-WidgetText $en 'nao.existe' @()
      valorAMenos = Format-WidgetText $en 'a.um' @()
    } | ConvertTo-Json -Compress`);
  assert.deepEqual(r, { enUm: 'One 7', enDois: 'Dois', esUm: 'Um x', mau: 2, semChave: 'nao.existe', valorAMenos: 'One {0}' });
});

test('i18n: arquivos reais carregam com acento correto (UTF-8) e trocam de idioma', () => {
  const r = ps(`
    $pt = Read-WidgetI18n ${psStr(I18N_DIR)} 'pt-BR'
    $en = Read-WidgetI18n ${psStr(I18N_DIR)} 'en'
    $es = Read-WidgetI18n ${psStr(I18N_DIR)} 'es'
    @{ pt = $pt['config.titulo']; en = $en['config.titulo']; es = $es['oi.terminei']; cult = (Get-WidgetCulture 'en').Name } | ConvertTo-Json -Compress`);
  assert.deepEqual(r, { pt: 'Configurações', en: 'Settings', es: '¡Hola! Terminé', cult: 'en-US' });
});

test('i18n: idioma padrão segue o Windows e valor inválido volta ao padrão', () => {
  const c = ps(`@{ d = (Get-WidgetCfgDefault).idioma; x = (ConvertTo-WidgetCfg ('{"idioma":"fr"}' | ConvertFrom-Json)).idioma; ok = (ConvertTo-WidgetCfg ('{"idioma":"en"}' | ConvertFrom-Json)).idioma } | ConvertTo-Json -Compress`);
  assert.deepEqual(c, { d: 'sistema', x: 'sistema', ok: 'en' });
});
