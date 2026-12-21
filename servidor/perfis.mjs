// Perfis: cada pasta de configuracao do Claude = uma conta logada.
// Parte do servidor do MonitorIA (ver server.mjs).

import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { LAN, DEFAULT_DIR, CLAUDE_DIR, HERE } from './base.mjs';

// ---------- Perfis (uma pasta de configuração = uma conta logada) ----------
// perfis.json ao lado deste arquivo: { "perfis": [ { id, nome, sigla, dir, cor } ] }. Sem o arquivo, só a pasta padrão.
// Relido a cada leitura: dá para incluir/tirar conta sem reiniciar o servidor.
export const PERFIS_FILE = path.join(HERE, 'perfis.json');
export const PERFIL_CORES = ['#C4B5FD', '#FDBA74', '#67E8F9', '#F9A8D4', '#86EFAC', '#FCA5A5', '#FDE68A', '#A5B4FC'];
export const samePath = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
export const expandHome = (p) => p.replace(/^~(?=$|[\\/])/, os.homedir());

export function makePerfil(id, nome, sigla, dir, cor, fila = true, memoria = null) {
  const isDefault = samePath(dir, DEFAULT_DIR);
  return {
    id, nome, sigla, dir, cor, isDefault, fila, memoria,
    projectsDir: path.join(dir, 'projects'),
    sessionsDir: path.join(dir, 'sessions'),
    // sem CLAUDE_CONFIG_DIR a CLI usa ~/.claude.json; com ela, <pasta>/.claude.json
    metaFile: isDefault ? path.join(os.homedir(), '.claude.json') : path.join(dir, '.claude.json'),
  };
}

/** Conta usada enquanto não há perfis.json. A leitura e a edição usam a mesma, para o id não mudar ao gravar. */
export const contaInicial = () => ({ id: 'conta1', nome: 'Conta 1', sigla: 'C1', dir: samePath(CLAUDE_DIR, DEFAULT_DIR) ? '~/.claude' : CLAUDE_DIR, cor: PERFIL_CORES[0] });
/** JSON do perfis.json; aceita o BOM que o Bloco de Notas grava. */
export const parsePerfis = (txt) => JSON.parse(txt.replace(/^﻿/, ''));

export async function loadPerfis() {
  let j = null;
  try { j = parsePerfis(await fsp.readFile(PERFIS_FILE, 'utf8')); } catch { j = null; } // sem arquivo ou inválido: conta inicial
  const lista = j && Array.isArray(j.perfis) ? j.perfis : [];
  const out = [];
  for (const p of lista) {
    if (!p || typeof p.id !== 'string' || !/^[\w-]{1,32}$/.test(p.id) || typeof p.dir !== 'string' || !p.dir.trim()) continue;
    const dir = path.resolve(expandHome(p.dir.trim()));
    if (out.some((x) => x.id === p.id || samePath(x.dir, dir))) continue;
    try { if (!(await fsp.stat(dir)).isDirectory()) continue; } catch { continue; } // pasta ainda não criada: ignora
    const nome = typeof p.nome === 'string' && p.nome.trim() ? p.nome.trim().slice(0, 40) : p.id;
    const sigla = typeof p.sigla === 'string' && p.sigla.trim() ? p.sigla.trim().slice(0, 4) : nome.slice(0, 2);
    const cor = typeof p.cor === 'string' && /^#[0-9a-fA-F]{6}$/.test(p.cor) ? p.cor : PERFIL_CORES[out.length % PERFIL_CORES.length];
    out.push(makePerfil(p.id, nome, sigla, dir, cor, p.fila !== false, typeof p.memoria === "string" ? p.memoria : null));
  }
  if (!out.length) {
    const c = contaInicial();
    out.push(makePerfil(c.id, c.nome, c.sigla, CLAUDE_DIR, c.cor));
  }
  return out;
}
export const TOKEN = LAN ? crypto.randomBytes(12).toString('hex') : null;

/** Compara o token da URL em tempo constante (não vaza, pelo tempo de resposta, quantos caracteres batem). */
export function tokenConfere(k) {
  if (!TOKEN || typeof k !== 'string') return false;
  const a = Buffer.from(k);
  const b = Buffer.from(TOKEN);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/**
 * Nomes pelos quais o servidor aceita ser chamado (cabeçalho Host, sem a porta). Fora do modo rede: só os locais.
 * No modo rede: também os IPs e o nome desta máquina, relidos a cada minuto (o IP do Wi-Fi pode mudar).
 */
export const HOSTS_LOCAIS = ['localhost', '127.0.0.1', '[::1]'];
export let hostsRede = { em: 0, lista: /** @type {string[]} */ ([]) };
export function hostsPermitidos() {
  if (!LAN) return HOSTS_LOCAIS;
  if (Date.now() - hostsRede.em > 60_000) {
    const lista = [...HOSTS_LOCAIS, os.hostname().toLowerCase()];
    for (const ifs of Object.values(os.networkInterfaces())) {
      for (const i of ifs || []) lista.push(i.family === 'IPv6' ? `[${i.address.toLowerCase()}]` : i.address);
    }
    hostsRede = { em: Date.now(), lista };
  }
  return hostsRede.lista;
}
export function hostPermitido(hostHeader, permitidos = hostsPermitidos()) {
  const h = String(hostHeader || '').toLowerCase().trim();
  const m = h.match(/^(\[[0-9a-f:.%a-z]+\]|[^:]+)(?::\d+)?$/);
  return !!m && !!m[1] && permitidos.includes(m[1]);
}

// Janela em que um chat sem resposta final ainda é considerado "trabalhando".
export const ACTIVE_MS = 90_000;
// trabalho em segundo plano sem aviso de fim por mais que isso é ignorado (sessão reiniciada mata as tarefas sem avisar)
export const BG_MAX_MS = 6 * 3600_000;
// Tempo máximo guardado por sessão para a linha do tempo.
export const MAX_EVENTS = 400;
