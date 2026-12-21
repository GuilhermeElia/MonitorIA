// Confere a instalacao do MonitorIA e diz o que falta. Uso: npm run verificar  (ou: node verificar.mjs)
// So le: nao altera nada. Saida 1 se algo obrigatorio falta.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { lerConfig, acharClaude, expandHome, RAIZ_MONITOR } from './config.mjs';
import { arquivoPorta, lerPorta, quemEstaNa, identidade } from './porta.mjs';

const linhas = [];
let faltou = false;
const ok = (txt) => linhas.push(`  [ok]    ${txt}`);
const aviso = (txt, como) => linhas.push(`  [aviso] ${txt}${como ? `\n          -> ${como}` : ''}`);
const erro = (txt, como) => { faltou = true; linhas.push(`  [FALTA] ${txt}${como ? `\n          -> ${como}` : ''}`); };

// Node
const maior = Number(process.versions.node.split('.')[0]);
if (maior >= 20) ok(`Node ${process.versions.node}`); else erro(`Node ${process.versions.node} e antigo demais`, 'instale o Node 20 ou mais novo (https://nodejs.org)');

// Windows, PowerShell, compilador do exe
if (process.platform !== 'win32') erro('Este monitor e para Windows 10/11', null);
else {
  const ps = spawnSync('powershell.exe', ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.ToString()'], { encoding: 'utf8', windowsHide: true, timeout: 15000 });
  if (ps.status === 0) ok(`PowerShell ${ps.stdout.trim()}`); else erro('PowerShell nao respondeu', 'o widget e o agendador dependem dele');
  const csc = path.join(process.env.SystemRoot || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
  if (fs.existsSync(csc)) ok('compilador .NET (csc.exe) para o MonitorClaude.exe'); else aviso('csc.exe nao encontrado: o exe nao compila', 'abra o widget com widget.vbs (usa o widget.ps1 direto)');
  if (fs.existsSync(path.join(RAIZ_MONITOR, 'MonitorClaude.exe'))) ok('MonitorClaude.exe compilado');
  else aviso('MonitorClaude.exe ainda nao foi gerado', 'rode: powershell -ExecutionPolicy Bypass -File exe\\build.ps1');
}

// Node do agendador (a tarefa agendada nao herda o PATH do terminal)
const noPath = spawnSync('where', ['node'], { encoding: 'utf8', windowsHide: true, timeout: 5000 });
if (noPath.status === 0) ok(`node no PATH (${noPath.stdout.split(/\r?\n/)[0].trim()})`);
else aviso('node fora do PATH', 'o widget nao consegue subir o servidor sozinho; instale o Node para todos os usuarios');

// Claude Code
const claude = acharClaude();
if (claude) ok(`Claude Code: ${claude}`);
else erro('claude.exe nao encontrado', 'instale o Claude Code e faca login, ou defina CLAUDE_EXE (variavel de ambiente do USUARIO, nao so do terminal)');

// contas
let perfis = [];
try { perfis = JSON.parse(fs.readFileSync(path.join(RAIZ_MONITOR, 'perfis.json'), 'utf8').replace(/^﻿/, '')).perfis ?? []; } catch { perfis = []; }
if (!perfis.length) {
  const dir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
  ok(`sem perfis.json: usa a conta inicial (${dir})`);
  perfis = [{ nome: 'Conta 1', dir }];
}
for (const p of perfis) {
  const dir = path.resolve(expandHome(String(p.dir || '')));
  if (!fs.existsSync(dir)) { erro(`conta ${p.nome}: pasta ${dir} nao existe`, 'crie a conta pelo + do widget'); continue; }
  const logada = fs.existsSync(path.join(dir, '.credentials.json'));
  if (logada) ok(`conta ${p.nome}: logada`); else aviso(`conta ${p.nome}: sem login`, 'botao direito na sigla > Entrar / abrir o Claude desta conta');
}

// fila
const cfg = lerConfig();
if (!cfg.projeto) aviso('fila nao configurada (sem config.json)', 'so precisa se for usar a fila: copie config.example.json para config.json');
else if (!fs.existsSync(cfg.projeto)) erro(`projeto da fila nao existe: ${cfg.projeto}`, 'ajuste "projeto" no config.json');
else ok(`projeto da fila: ${cfg.projeto}`);

// servidor deste usuario
const porta = lerPorta();
if (!porta) aviso('servidor ainda nao gravou a porta', `abra o widget ou rode npm start (arquivo: ${arquivoPorta()})`);
else {
  const quem = await quemEstaNa(porta);
  if (quem === identidade(RAIZ_MONITOR)) ok(`servidor no ar na porta ${porta}`);
  else if (quem) aviso(`a porta ${porta} gravada e de outro servidor`, 'reabra o widget: ele escolhe outra porta');
  else aviso(`servidor parado (ultima porta ${porta})`, 'abra o widget ou rode npm start');
}

console.log('MonitorIA - verificacao da instalacao\n');
console.log(linhas.join('\n'));
console.log(faltou ? '\nResolva os itens [FALTA] acima.' : '\nTudo certo (confira os [aviso], se houver).');
process.exit(faltou ? 1 : 0);
