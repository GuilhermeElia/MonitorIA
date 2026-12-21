#!/usr/bin/env node
// Cria um afazer (plano) na aba Afazeres do monitor de chats, pela linha de comando.
// Usado pelos agentes (ex.: o orquestrador de um projeto) para anotar pendências reais que surgiram numa tarefa.
//
//   node ~/.claude/tools/chat-monitor/afazer.mjs --tema "Pendências da IA" --texto "o que precisa ser feito"
//   node ~/.claude/tools/chat-monitor/afazer.mjs --listar            (mostra temas e planos abertos)
//
// - Cria o tema se ele ainda não existir (nome comparado sem diferenciar maiúsculas).
// - Não duplica: se já existe plano aberto com o mesmo texto no tema, só avisa.
// - Com o servidor do monitor rodando, usa a API dele (o widget atualiza na hora).
//   Com o servidor desligado, grava direto em afazeres.json (escrita atômica, mesmo formato).
// - Não manda para a fila: quem decide isso é o usuário.

import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { portaDoMonitor } from './porta.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TODO_FILE = path.join(HERE, 'afazeres.json');
const PORT = portaDoMonitor();
const BASE = `http://127.0.0.1:${PORT}`;

const args = process.argv.slice(2);
const arg = (name) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined; };
const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
const fail = (msg) => { console.error(`ERRO: ${msg}`); process.exit(1); };

async function viaApi() {
  try {
    const r = await fetch(`${BASE}/api/live`, { signal: AbortSignal.timeout(3000) });
    if (!r.ok) return null;
    const j = await r.json();
    return j && j.todos && Array.isArray(j.todos.temas) ? j.todos : null;
  } catch {
    return null; // servidor desligado: cai para o arquivo
  }
}

async function apiOp(op) {
  const r = await fetch(`${BASE}/api/todos`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-chat-monitor': '1' },
    body: JSON.stringify(op),
    signal: AbortSignal.timeout(5000),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) fail(j.error || `servidor respondeu ${r.status}`);
}

async function readFile() {
  try {
    const j = JSON.parse(await fsp.readFile(TODO_FILE, 'utf8'));
    return { temas: Array.isArray(j.temas) ? j.temas : [] };
  } catch (e) {
    if (e.code === 'ENOENT') return { temas: [] };
    fail(`não consegui ler ${TODO_FILE}: ${e.message}`);
  }
}

async function writeFile(doc) {
  const tmp = `${TODO_FILE}.${process.pid}.tmp`;
  await fsp.writeFile(tmp, JSON.stringify({ versao: 1, temas: doc.temas }, null, 2), 'utf8');
  await fsp.rename(tmp, TODO_FILE);
}

const findTema = (doc, nome) => doc.temas.find((t) => norm(t.nome) === norm(nome));

if (args.includes('--listar')) {
  const doc = (await viaApi()) || (await readFile());
  for (const t of doc.temas) {
    const abertos = t.itens.filter((i) => !i.feito);
    console.log(`# ${t.nome} (${abertos.length} abertos)`);
    for (const i of abertos) console.log(`  - ${i.texto.replace(/\s+/g, ' ')}${i.filaEm ? '  [na fila]' : ''}`);
  }
  process.exit(0);
}

const temaNome = (arg('tema') || 'Pendências da IA').trim().slice(0, 80);
const texto = (arg('texto') || '').replace(/\r\n/g, '\n').trim().slice(0, 2000);
if (!texto) fail('use --texto "o que precisa ser feito"');

let doc = await viaApi();
if (doc) {
  let tema = findTema(doc, temaNome);
  if (!tema) {
    await apiOp({ op: 'addTheme', nome: temaNome });
    doc = await viaApi();
    tema = doc && findTema(doc, temaNome);
    if (!tema) fail('o tema foi criado mas não apareceu na lista');
  }
  if (tema.itens.some((i) => !i.feito && norm(i.texto) === norm(texto))) {
    console.log(`já existe em "${tema.nome}": ${texto}`);
    process.exit(0);
  }
  await apiOp({ op: 'addItem', temaId: tema.id, texto });
  console.log(`afazer criado em "${tema.nome}" (via monitor): ${texto}`);
} else {
  doc = await readFile();
  const now = new Date().toISOString();
  const newId = () => crypto.randomBytes(6).toString('hex');
  let tema = findTema(doc, temaNome);
  if (!tema) { tema = { id: newId(), nome: temaNome, aberto: true, criadoEm: now, itens: [] }; doc.temas.push(tema); }
  if (tema.itens.some((i) => !i.feito && norm(i.texto) === norm(texto))) {
    console.log(`já existe em "${tema.nome}": ${texto}`);
    process.exit(0);
  }
  tema.itens.push({ id: newId(), texto, feito: false, criadoEm: now, feitoEm: null, chatEm: null, filaEm: null });
  await writeFile(doc);
  console.log(`afazer criado em "${tema.nome}" (direto no arquivo; monitor desligado): ${texto}`);
}
