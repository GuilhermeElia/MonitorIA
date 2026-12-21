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
  fs.cpSync(path.join(RAIZ, 'servidor'), path.join(app, 'servidor'), { recursive: true });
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

// ---------- grupos de memória ----------

/** Sobe o servidor com um home falso já montado por `montar(home)`; grupos opcionais em memorias.json. */
async function subirMem(perfis, montar, grupos) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'monitoria-mem-'));
  const home = path.join(base, 'home');
  fs.mkdirSync(path.join(home, '.claude', 'projects'), { recursive: true });
  montar(home);
  const app = path.join(base, 'app');
  fs.mkdirSync(app);
  for (const f of fs.readdirSync(RAIZ)) if (/\.(mjs|html)$/.test(f)) fs.copyFileSync(path.join(RAIZ, f), path.join(app, f));
  fs.cpSync(path.join(RAIZ, 'servidor'), path.join(app, 'servidor'), { recursive: true });
  const arq = path.join(app, 'perfis.json');
  fs.writeFileSync(arq, JSON.stringify({ perfis }));
  if (grupos) fs.writeFileSync(path.join(app, 'memorias.json'), JSON.stringify({ grupos }));
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/^(CLAUDE_CONFIG_DIR|USERPROFILE|HOME)$/i.test(k)) delete env[k];
  Object.assign(env, { USERPROFILE: home, HOME: home, MONITORIA_PROJETO: '', FILA_FILE: '', CHAT_MONITOR_FILA: '' });
  const port = 46000 + Math.floor(Math.random() * 2000);
  const srv = spawn(process.execPath, [path.join(app, 'server.mjs'), '--port', String(port)], { stdio: 'ignore', env });
  const url = `http://127.0.0.1:${port}`;
  const op = async (corpo) => {
    const r = await fetch(`${url}/api/perfis`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-chat-monitor': '1' }, body: JSON.stringify(corpo) });
    return { status: r.status, ...(await r.json()) };
  };
  const live = async () => (await fetch(`${url}/api/live`)).json();
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 250));
    try { if ((await fetch(`${url}/api/live`)).ok) break; } catch { /* ainda subindo */ }
  }
  return { srv, home, app, arq, op, live };
}

const escrever = (p, txt) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, txt); };
const ehLink = (p) => { try { return fs.lstatSync(p).isSymbolicLink(); } catch { return false; } };
const ler = (p) => fs.readFileSync(p, 'utf8');
const memDe = (home, conta, proj) => path.join(home, conta, 'projects', proj, 'memory');

test('grupos de memória: as contas do grupo ligam (por junção) a memória do grupo; quem está fora não é tocado', async () => {
  const perfis = [
    { id: 'conta1', nome: 'SI', dir: '~/.claude' },
    { id: 'conta2', nome: 'PE', dir: '~/.claude-conta2', memoria: 'g1' },
    { id: 'conta3', nome: 'SA', dir: '~/.claude-conta3', memoria: 'g1' },
  ];
  const s = await subirMem(perfis, (home) => {
    escrever(path.join(memDe(home, '.claude', 'proj-x'), 'x.md'), 'x');
    escrever(path.join(memDe(home, '.claude-conta2', 'proj-a'), 'a.md'), 'a');
    escrever(path.join(memDe(home, '.claude-conta2', 'PROJ-B'), 'MEMORY.md'), '- [B](b.md) — b\n');
    escrever(path.join(memDe(home, '.claude-conta2', 'PROJ-B'), 'b.md'), 'conta2');
    escrever(path.join(memDe(home, '.claude-conta3', 'proj-b'), 'MEMORY.md'), '- [B](b.md) — b\n- [B3](b3.md) — b3\n');
    escrever(path.join(memDe(home, '.claude-conta3', 'proj-b'), 'b.md'), 'conta3');
    escrever(path.join(memDe(home, '.claude-conta3', 'proj-b'), 'b3.md'), 'b3');
    // modelo antigo: junção da conta 3 para a memória da conta 1
    fs.mkdirSync(path.dirname(memDe(home, '.claude-conta3', 'proj-x')), { recursive: true });
    fs.symlinkSync(memDe(home, '.claude', 'proj-x'), memDe(home, '.claude-conta3', 'proj-x'), 'junction');
  }, [{ id: 'g1', nome: 'PE e SA' }]);
  const grupo = (proj) => path.join(s.home, '.claude-memorias', 'g1', proj);
  const c2 = (p) => memDe(s.home, '.claude-conta2', p);
  const c3 = (p) => memDe(s.home, '.claude-conta3', p);
  try {
    const pronto = () => ehLink(c3('proj-a')) && ehLink(c2('proj-x')) && ehLink(c2('PROJ-B'));
    for (let i = 0; i < 40 && !pronto(); i++) await new Promise((r) => setTimeout(r, 250));
    for (const p of [c2('proj-a'), c2('PROJ-B'), c2('proj-x'), c3('proj-a'), c3('proj-b'), c3('proj-x')]) assert.ok(ehLink(p), `${p} ligada ao grupo`);
    assert.equal(fs.realpathSync(c3('proj-a')), fs.realpathSync(grupo('proj-a')));
    assert.equal(ler(path.join(c3('proj-a'), 'a.md')), 'a', 'o que a PE sabia chega na SA');
    assert.equal(ler(path.join(grupo('PROJ-B'), 'b.md')), 'conta2', 'conflito: vale o que já estava no grupo');
    assert.equal(ler(path.join(grupo('PROJ-B'), 'b3.md')), 'b3', 'arquivo novo copiado');
    assert.match(ler(path.join(grupo('PROJ-B'), 'MEMORY.md')), /\[B3\]\(b3\.md\)/);
    const bak = fs.readdirSync(path.dirname(c3('proj-b'))).find((n) => n.startsWith('memory.bak-'));
    assert.ok(bak, 'original da SA guardada');
    assert.equal(ler(path.join(path.dirname(c3('proj-b')), bak, 'b.md')), 'conta3');
    assert.equal(ler(path.join(grupo('proj-x'), 'x.md')), 'x', 'junção antiga: conteúdo levado para o grupo');
    // a SI (sem grupo) continua com a memória dela e não recebe nada do grupo
    const si = memDe(s.home, '.claude', 'proj-x');
    assert.ok(!ehLink(si) && fs.statSync(si).isDirectory());
    assert.ok(!fs.existsSync(memDe(s.home, '.claude', 'proj-a')), 'a SI não recebe o grupo');
  } finally { s.srv.kill(); }
});

test('grupos de memória pelo monitor: criar, entrar, renomear, sair (cópia própria) e apagar', async () => {
  const perfis = [{ id: 'conta1', nome: 'SI', dir: '~/.claude' }, { id: 'conta2', nome: 'PE', dir: '~/.claude-conta2' }, { id: 'conta3', nome: 'SA', dir: '~/.claude-conta3' }];
  const s = await subirMem(perfis, (home) => {
    escrever(path.join(memDe(home, '.claude', 'proj-a'), 'si.md'), 'si');
    escrever(path.join(memDe(home, '.claude-conta2', 'proj-a'), 'pe.md'), 'pe');
    escrever(path.join(memDe(home, '.claude-conta3', 'proj-a'), 'sa.md'), 'sa');
  });
  const c2 = memDe(s.home, '.claude-conta2', 'proj-a');
  const c3 = memDe(s.home, '.claude-conta3', 'proj-a');
  const gravado = () => JSON.parse(ler(s.arq)).perfis;
  try {
    const cria = await s.op({ op: 'grupo-criar', nome: 'Casa', perfil: 'conta2' });
    assert.equal(cria.status, 200, cria.error);
    const gid = cria.id;
    assert.ok(ehLink(c2), 'quem criou já entra no grupo');
    assert.equal((await s.op({ op: 'grupo-criar', nome: 'casa' })).status, 400, 'nome repetido');

    const entra = await s.op({ op: 'memoria', perfil: 'conta3', grupo: gid });
    assert.equal(entra.status, 200, entra.error);
    assert.ok(ehLink(c3));
    assert.equal(ler(path.join(c2, 'sa.md')), 'sa', 'a PE vê o que a SA sabia');
    assert.equal(ler(path.join(c3, 'pe.md')), 'pe');
    assert.ok(!ehLink(memDe(s.home, '.claude', 'proj-a')), 'a SI fica de fora');
    assert.deepEqual(gravado().map((p) => p.memoria), [undefined, gid, gid]);

    let l = null; // o /api/live pode estar em cache por um instante
    for (let i = 0; i < 20; i++) {
      l = await s.live();
      if (l.profiles.find((p) => p.id === 'conta3').memoria === gid) break;
      await new Promise((r) => setTimeout(r, 250));
    }
    assert.equal(l.profiles.find((p) => p.id === 'conta3').memoria, gid);
    const g = l.memoria.grupos.find((x) => x.id === gid);
    assert.deepEqual([g.nome, g.contas, g.projetos], ['Casa', ['conta2', 'conta3'], 1]);

    assert.equal((await s.op({ op: 'grupo-renomear', grupo: gid, nome: 'PE e SA' })).status, 200);
    assert.equal(JSON.parse(ler(path.join(s.app, 'memorias.json'))).grupos[0].nome, 'PE e SA');

    const sync = await s.op({ op: 'sincronizar-memoria' });
    assert.equal(sync.status, 200, sync.error);

    const sai = await s.op({ op: 'memoria', perfil: 'conta3', grupo: '' });
    assert.equal(sai.status, 200, sai.error);
    assert.ok(!ehLink(c3) && fs.statSync(c3).isDirectory(), 'virou pasta própria');
    assert.equal(ler(path.join(c3, 'pe.md')), 'pe', 'começa com a cópia');
    assert.equal(gravado()[2].memoria, undefined);
    fs.writeFileSync(path.join(c3, 'so-sa.md'), 'x');
    assert.ok(!fs.existsSync(path.join(c2, 'so-sa.md')), 'o que a SA aprende sozinha não chega no grupo');

    assert.equal((await s.op({ op: 'memoria', perfil: 'conta3', grupo: 'nao-existe' })).status, 400);
    assert.equal((await s.op({ op: 'memoria', perfil: 'nao-existe', grupo: gid })).status, 400);

    const apaga = await s.op({ op: 'grupo-apagar', grupo: gid });
    assert.equal(apaga.status, 200, apaga.error);
    assert.ok(!ehLink(c2) && fs.statSync(c2).isDirectory(), 'conta do grupo apagado fica com cópia própria');
    assert.equal(ler(path.join(c2, 'sa.md')), 'sa');
    assert.deepEqual(JSON.parse(ler(path.join(s.app, 'memorias.json'))).grupos, []);
    assert.ok(fs.existsSync(path.join(s.home, '.claude-memorias', gid, 'proj-a')), 'pasta do grupo guardada');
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
