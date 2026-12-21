// Criar, renomear, tirar e entrar numa conta (botao + e menu das siglas no widget).
// Parte do servidor do MonitorIA (ver server.mjs).

import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { acharClaude } from '../config.mjs';
import { PERFIS_FILE, contaInicial, parsePerfis } from './perfis.mjs';
import { CONFIG } from './fila.mjs';

// ---------- Criar, renomear, tirar e entrar numa conta (botão + e menu das siglas no widget) ----------
// Conta nova = pasta ~/.claude-contaN + linha no perfis.json. O login é feito numa janela de terminal
// aberta com CLAUDE_CONFIG_DIR apontando para a pasta (o Claude pede o login na primeira vez).
// Tirar da lista não apaga a pasta: login e chats ficam guardados (e voltam se a conta for criada de novo).

export const MAX_PERFIS = 8;
export const CLAUDE_EXE = acharClaude() || path.join(os.homedir(), '.local', 'bin', 'claude.exe');
export const projetoDir = () => CONFIG.projeto ?? os.homedir(); // pasta onde a janela de login abre

/** Contas gravadas; sem arquivo ou com a lista vazia, a conta inicial (a que o monitor já mostra). */
export async function lerPerfisArquivo() {
  let txt;
  try { txt = await fsp.readFile(PERFIS_FILE, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return [contaInicial()]; throw e; }
  const j = parsePerfis(txt);
  return j && Array.isArray(j.perfis) && j.perfis.length ? j.perfis : [contaInicial()];
}

export async function gravarPerfisArquivo(lista) {
  try { await fsp.copyFile(PERFIS_FILE, `${PERFIS_FILE}.bak`); } catch { /* primeira gravação: sem backup */ }
  const tmp = `${PERFIS_FILE}.${process.pid}.tmp`;
  await fsp.writeFile(tmp, `${JSON.stringify({ perfis: lista }, null, 2)}\n`, 'utf8');
  await fsp.rename(tmp, PERFIS_FILE);
}

/** Nome digitado: sem caracteres de controle, espaços juntados, até 24 caracteres. */
export function limparNome(s) {
  return String(s ?? '').replace(/[\u0000-\u001f\u007f"<>|%^&]/g, '').replace(/\s+/g, ' ').trim().slice(0, 24);
}

/** Sigla da conta: "Conta 3" -> "C3", "Conta Trabalho" -> "CT", "Pessoal" -> "PE". */
export function siglaDe(nome) {
  const w = nome.split(' ').filter(Boolean);
  if (w.length >= 2) return w.slice(0, 2).map((x) => (/^\d+$/.test(x) ? x : x.charAt(0))).join('').toUpperCase().slice(0, 4);
  return (w[0] || '?').slice(0, 2).toUpperCase();
}
