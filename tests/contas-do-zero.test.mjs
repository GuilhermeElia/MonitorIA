// Repositório recém-baixado (sem perfis.json): o botão + aparece com uma conta só e o servidor cria, renomeia e
// liga/desliga contas. Tudo em pastas temporárias (USERPROFILE falso) e sem abrir terminal (ComSpec inexistente).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const psStr = (s) => "'" + String(s).replaceAll("'", "''") + "'";

// ---------- servidor ----------

async function subir({ perfis, configDir } = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'monitoria-zero-'));
  const home = path.join(base, 'home');
  const app = path.join(base, 'app');
  fs.mkdirSync(path.join(home, '.claude', 'projects'), { recursive: true });
  if (configDir) fs.mkdirSync(path.join(home, configDir), { recursive: true });
  fs.mkdirSync(app);
  for (const f of fs.readdirSync(RAIZ)) if (/\.(mjs|html)$/.test(f)) fs.copyFileSync(path.join(RAIZ, f), path.join(app, f));
  const arq = path.join(app, 'perfis.json');
  if (perfis !== undefined) fs.writeFileSync(arq, perfis);
  const env = { ...process.env };
  for (const k of Object.keys(env)) {
    if (/^(CLAUDE_CONFIG_DIR|CLAUDE_EXE|COMSPEC|USERPROFILE|HOME|PATH)$/i.test(k)) delete env[k];
  }
  Object.assign(env, {
    USERPROFILE: home, HOME: home, MONITORIA_PROJETO: '', FILA_FILE: '', CHAT_MONITOR_FILA: '',
    ComSpec: path.join(base, 'nao-existe.exe'), // não abre o terminal do login
    PATH: path.join(process.env.SystemRoot || 'C:\\Windows', 'System32'), // sem o claude de verdade
  });
  if (configDir) env.CLAUDE_CONFIG_DIR = path.join(home, configDir);
  const port = 45000 + Math.floor(Math.random() * 1000);
  const srv = spawn(process.execPath, [path.join(app, 'server.mjs'), '--port', String(port)], { stdio: 'ignore', env });
  const url = `http://127.0.0.1:${port}`;
  const op = async (corpo) => {
    const r = await fetch(`${url}/api/perfis`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-chat-monitor': '1' }, body: JSON.stringify(corpo),
    });
    return { status: r.status, ...(await r.json()) };
  };
  const ids = async () => (await (await fetch(`${url}/api/live`)).json()).profiles.map((p) => p.id);
  const gravado = () => JSON.parse(fs.readFileSync(arq, 'utf8')).perfis;
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 250));
    try { if ((await fetch(`${url}/api/live`)).ok) return { srv, home, arq, op, ids, gravado }; } catch { /* ainda subindo */ }
  }
  srv.kill();
  throw new Error('servidor não respondeu');
}

/** Espera até a lista de contas ficar como esperado (o /api/live pode estar em cache por um instante). */
async function esperarIds(s, esperado) {
  let atual = [];
  for (let i = 0; i < 20; i++) {
    atual = await s.ids();
    if (JSON.stringify(atual) === JSON.stringify(esperado)) return;
    await new Promise((r) => setTimeout(r, 250));
  }
  assert.deepEqual(atual, esperado);
}

test('sem perfis.json: cria a segunda e a terceira conta, e a primeira mantém o id', async () => {
  const s = await subir();
  try {
    const antes = await s.ids();
    assert.equal(antes.length, 1);
    const r2 = await s.op({ op: 'criar', nome: 'Trabalho' });
    assert.equal(r2.status, 200, r2.error);
    const r3 = await s.op({ op: 'criar', nome: 'Pessoal' });
    assert.equal(r3.status, 200, r3.error);
    await esperarIds(s, [antes[0], 'conta2', 'conta3']);
    assert.equal(s.gravado()[0].dir, '~/.claude');
    assert.ok(fs.existsSync(path.join(s.home, '.claude-conta3')));
  } finally { s.srv.kill(); }
});

test('sem perfis.json: renomear e tirar da fila funcionam na única conta', async () => {
  const s = await subir();
  try {
    const [id] = await s.ids();
    const r = await s.op({ op: 'renomear', perfil: id, nome: 'Minha conta' });
    assert.equal(r.status, 200, r.error);
    const f = await s.op({ op: 'fila', perfil: id, on: false });
    assert.equal(f.status, 200, f.error);
    assert.deepEqual(s.gravado().map((p) => [p.id, p.nome, p.fila]), [[id, 'Minha conta', false]]);
    assert.equal((await s.op({ op: 'remover', perfil: id })).status, 400, 'a principal não sai');
    assert.equal((await s.op({ op: 'renomear', perfil: 'nao-existe', nome: 'X' })).status, 400);
  } finally { s.srv.kill(); }
});

test('sem perfis.json e com CLAUDE_CONFIG_DIR: a conta que já aparecia continua na lista', async () => {
  const s = await subir({ configDir: '.claude-conta2' });
  try {
    const r = await s.op({ op: 'criar', nome: 'Outra' });
    assert.equal(r.status, 200, r.error);
    await esperarIds(s, ['conta1', 'conta3']);
    assert.equal(path.resolve(s.gravado()[0].dir), path.join(s.home, '.claude-conta2'));
  } finally { s.srv.kill(); }
});

for (const [caso, perfis] of [
  ['vazio', '{"perfis":[]}'],
  ['salvo com BOM', '\uFEFF{"perfis":[{"id":"conta1","nome":"Bloco de Notas","dir":"~/.claude"}]}'],
]) {
  test(`perfis.json ${caso}: deixa criar conta`, async () => {
    const s = await subir({ perfis });
    try {
      const r = await s.op({ op: 'criar', nome: 'Nova' });
      assert.equal(r.status, 200, r.error);
      await esperarIds(s, ['conta1', 'conta2']);
    } finally { s.srv.kill(); }
  });
}

test('perfis.json quebrado: criar dá erro e não sobrescreve o arquivo', async () => {
  const quebrado = '{ "perfis": [ quebrado';
  const s = await subir({ perfis: quebrado });
  try {
    assert.equal((await s.op({ op: 'criar', nome: 'Nova' })).status, 400);
    assert.equal(fs.readFileSync(s.arq, 'utf8'), quebrado);
  } finally { s.srv.kill(); }
});

// ---------- widget: usa as funções de verdade do widget.ps1 (lidas pelo parser), sem abrir a janela ----------

/** Monta o topo do widget com as contas dadas e devolve o que ficou visível. */
function barra(profiles) {
  const script = `
$ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue'
Add-Type -AssemblyName PresentationFramework, PresentationCore, WindowsBase
$ast = [System.Management.Automation.Language.Parser]::ParseFile(${psStr(path.join(RAIZ, 'widget.ps1'))}, [ref]$null, [ref]$null)
foreach ($f in $ast.EndBlock.Statements) { if ($f -is [System.Management.Automation.Language.FunctionDefinitionAst]) { . ([scriptblock]::Create($f.Extent.Text)) } }
function T([string]$k) { $k }
$bc = New-Object System.Windows.Media.BrushConverter
$script:CLEAR = [System.Windows.Media.Brushes]::Transparent
foreach ($n in 'FG', 'MUTED', 'HOVER', 'TABON', 'TRACK') { Set-Variable -Scope Script -Name $n -Value ([System.Windows.Media.Brushes]::Gray) }
$script:brushCache = @{}; $script:perfilSel = ''; $script:DOT = '-'; $script:GLYPH_SWAP = 'x'
$script:cfg = @{ afazeresFila = $false; mostrarPlano = $false; mostrarAgente = $false }
$script:PerfilBar = New-Object System.Windows.Controls.Grid
foreach ($n in 'Plans', 'Agent', 'TopBar') { Set-Variable -Scope Script -Name $n -Value (New-Object System.Windows.Controls.StackPanel) }
$script:TopLine = New-Object System.Windows.Controls.Border
Set-TopBar (${psStr(JSON.stringify({ profiles }))} | ConvertFrom-Json)
$textos = @()
if ($script:PerfilBar.Children.Count) { $textos = @($script:PerfilBar.Children[0].Children | ForEach-Object { $_.Child.Text }) }
[pscustomobject]@{ barra = [string]$script:PerfilBar.Visibility; topo = [string]$script:TopBar.Visibility; textos = $textos; trocar = ($script:PerfilBar.Children.Count -gt 1) } | ConvertTo-Json -Compress`;
  const b64 = Buffer.from(script, 'utf16le').toString('base64');
  const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', b64], { encoding: 'utf8' });
  return JSON.parse(out.trim());
}
const conta = (n) => ({ id: `conta${n}`, nome: `Conta ${n}`, sigla: `C${n}`, cor: '#C4B5FD', email: null, fila: true });

test('widget com uma conta só: aparecem a sigla e o + (sem "Todas" e sem Trocar)', () => {
  assert.deepEqual(barra([conta(1)]), { barra: 'Visible', topo: 'Visible', textos: ['C1', '+'], trocar: false });
});

test('widget com duas contas: "Todas", as siglas, o + e o Trocar', () => {
  assert.deepEqual(barra([conta(1), conta(2)]), { barra: 'Visible', topo: 'Visible', textos: ['conta.todas', 'C1', 'C2', '+'], trocar: true });
});

test('widget com servidor antigo (sem lista de contas): barra escondida', () => {
  assert.equal(barra([]).barra, 'Collapsed');
});
