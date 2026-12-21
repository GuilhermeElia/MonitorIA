// Fila automatica: tarefas/fila.md do projeto configurado em config.json.
// Parte do servidor do MonitorIA (ver server.mjs).

import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { lerConfig, motivoDoLimite } from '../config.mjs';
import { readMeta } from './leitura.mjs';
import { pidAlive } from './vivo.mjs';

// ---------- Fila automática (tarefas/fila.md do projeto configurado em config.json) ----------
// O Agendador do Windows roda essa fila (horario em filaInicio/filaIntervaloMinutos do config.json) com o Claude sem interface.
// Cada afazer mandado para a fila vira uma linha em "Pendentes" com a marca <!-- afazer:<id> -->,
// e a seção em que essa marca está hoje diz a situação dele.

// Projeto e arquivo da fila: config.json (ver config.mjs). Sem projeto configurado, a aba Fila mostra o aviso.
export const CONFIG = lerConfig();
if (CONFIG.erro) console.error(CONFIG.erro);
export const FILA_FILE = CONFIG.filaFile;
export const FILA_AUSENTE = FILA_FILE
  ? `Não achei a fila (${FILA_FILE}).`
  : 'Fila não configurada: informe a pasta do projeto em config.json (veja config.example.json).';
export const FILA_SECOES = [['Pendentes', 'pendente'], ['Em andamento', 'rodando'], ['Aguardando', 'pronto'], ['Bloqueadas', 'bloqueada']];
export const filaTag = (id) => `<!-- afazer:${id} -->`;

export const FILA_ITEM = /^\s*-\s+\S/;

// Marcas escondidas no fim da linha (mesmo formato do fila/rodar-fila.mjs):
//   <!-- afazer:ID -->  <!-- id:ID -->  <!-- depois:ID1,ID2 -->  <!-- paralelo -->
//   <!-- pausada -->  (não roda até tirar)   <!-- cancelar -->  (o rodar-fila.mjs para o Claude dela e tira a linha)
export function marcasDaLinha(line) {
  const afazer = line.match(/<!--\s*afazer:(\w+)\s*-->/)?.[1] ?? null;
  const proprio = line.match(/<!--\s*id:(\w+)\s*-->/)?.[1] ?? null;
  const deps = (line.match(/<!--\s*depois:([\w,]+)\s*-->/)?.[1] ?? '').split(',').filter(Boolean);
  return {
    id: afazer ?? proprio, afazer, deps,
    paralelo: /<!--\s*paralelo\s*-->/.test(line),
    pausada: /<!--\s*pausada\s*-->/.test(line),
    cancelar: /<!--\s*cancelar\s*-->/.test(line),
  };
}

/** Põe ou tira uma marca simples (<!-- nome -->) no fim da linha. */
export function comMarca(line, nome, on) {
  let l = line.replace(new RegExp(`\\s*<!--\\s*${nome}\\s*-->`, 'g'), '').replace(/\s+$/, '');
  if (on) l += ` <!-- ${nome} -->`;
  return l;
}

// O rodar-fila.mjs grava em tarefas/.execucao.json as tarefas que ele está rodando agora (com o PID dele).
// Se o PID dele não está vivo, nada está rodando de verdade (ex.: tarefa interrompida pelo limite de uso).
export async function lerExecucao() {
  const j = await readMeta(path.join(path.dirname(FILA_FILE), '.execucao.json'));
  if (!j || !Number.isInteger(j.pid) || !pidAlive(j.pid) || !Array.isArray(j.tarefas)) return { ativo: false, ids: new Set(), contas: new Map() };
  // conta (nome) em que cada tarefa está rodando, gravada pelo rodar-fila.mjs
  const contas = new Map(j.tarefas.filter((t) => t && t.id && typeof t.contaNome === 'string').map((t) => [t.id, t.contaNome]));
  return { ativo: true, pid: j.pid, ids: new Set(j.tarefas.map((t) => t && t.id).filter(Boolean)), contas };
}

/** Chave de uma linha da fila: "a:<id>" (afazer), "i:<id>" (id próprio) ou "l:<hash>" (escrita à mão, sem id). */
export function lineKey(line) {
  const m = marcasDaLinha(line);
  if (m.afazer) return `a:${m.afazer}`;
  if (m.id) return `i:${m.id}`;
  return `l:${crypto.createHash('sha1').update(line.trim()).digest('hex').slice(0, 12)}`;
}

/** Troca (ou tira, se vazio) as marcas de dependência e paralelo de uma linha. */
export function comMarcas(line, deps, paralelo) {
  let l = line.replace(/\s*<!--\s*depois:[\w,]*\s*-->/g, '').replace(/\s*<!--\s*paralelo\s*-->/g, '').replace(/\s+$/, '');
  if (deps.length) l += ` <!-- depois:${deps.join(',')} -->`;
  if (paralelo) l += ' <!-- paralelo -->';
  return l;
}

/** Garante um id na linha (afazer ou id próprio); devolve [linha, id]. */
export function comId(line) {
  const m = marcasDaLinha(line);
  if (m.id) return [line, m.id];
  const id = crypto.randomBytes(4).toString('hex');
  return [`${line.replace(/\s+$/, '')} <!-- id:${id} -->`, id];
}

/**
 * Limite de uso da fila: os valores do config.json (relidos sempre, porque mudam pela engrenagem), se todas as contas
 * da fila já chegaram nele, e a última parada feita pelo rodar-fila.mjs (tarefas/.limite-uso.json).
 */
export async function estadoLimiteUso(profiles) {
  const { h5, semana } = lerConfig().limiteUso;
  const contas = profiles.filter((p) => p.fila !== false && p.email);
  const motivos = contas.map((p) => motivoDoLimite(p.plan, { h5, semana })).filter(Boolean);
  const j = await readMeta(path.join(path.dirname(FILA_FILE), '.limite-uso.json'));
  const parada = j && typeof j.em === 'string' && typeof j.motivo === 'string' ? { em: j.em, motivo: j.motivo } : null;
  return { h5, semana, atingido: contas.length > 0 && motivos.length === contas.length, motivo: motivos[0] ?? null, parada };
}

export async function loadFila() {
  if (!FILA_FILE) return null;
  let txt; try { txt = await fsp.readFile(FILA_FILE, 'utf8'); } catch { return null; }
  return { lines: txt.split(/\r?\n/), eol: txt.includes('\r\n') ? '\r\n' : '\n' };
}

export async function saveFila(lines, eol) {
  const tmp = `${FILA_FILE}.${process.pid}.tmp`;
  await fsp.writeFile(tmp, lines.join(eol), 'utf8');
  await fsp.rename(tmp, FILA_FILE);
}

/** Para cada linha, a situação da tarefa ('pendente' | 'rodando' | 'pronto' | 'bloqueada') ou null se não for tarefa. */
export function secoesDe(lines) {
  const out = [];
  let st = null;
  for (const l of lines) {
    const h = l.match(/^##\s+(.*)$/);
    if (h) { const f = FILA_SECOES.find(([n]) => (h[1] ?? '').trim().startsWith(n)); st = f ? f[1] : null; out.push(null); continue; }
    out.push(st && FILA_ITEM.test(l) ? st : null);
  }
  return out;
}

/** Texto da tarefa para mostrar: sem "- [ ]", sem marcas escondidas e sem o link do relatório. */
export function textoDaLinha(line) {
  return line
    .replace(/^\s*-\s+(\[[ x~]\]\s+)?/i, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\s*[—–-]?\s*\[relat[^\]]*\]\([^)]*\)/i, '')
    .trim();
}

/**
 * Caminho do relatório linkado na linha (relatorios/xxx.md), ou null. O widget abre esse caminho com o programa
 * padrão do Windows, então só vale um .md que fique de fato dentro de tarefas/relatorios: um link como
 * relatorios/../../x.exe (escrito por um Claude enganado por conteúdo malicioso) executaria o arquivo ao clicar.
 */
export function relatorioDaLinha(line, filaFile = FILA_FILE) {
  if (!filaFile) return null;
  const m = line.match(/\]\((relatorios\/[^)\s]+)\)/);
  if (!m || !m[1]) return null;
  let rel = m[1];
  try { rel = decodeURIComponent(rel); } catch { return null; }
  const pasta = path.resolve(path.dirname(filaFile), 'relatorios');
  const arq = path.resolve(path.dirname(filaFile), rel);
  const dentro = arq.toLowerCase().startsWith(pasta.toLowerCase() + path.sep);
  return dentro && /\.md$/i.test(arq) ? arq : null;
}

/**
 * Lê a fila: situação e posição de cada tarefa, quantas há em cada seção e a lista completa. null se não existir.
 * Ordem de execução: o que está em "Em andamento" é retomado primeiro; depois "Pendentes" de cima para baixo.
 * `pos` é a posição dentro da seção (em "Pendentes", 1 = o próximo a rodar).
 */
export async function readFila() {
  const f = await loadFila();
  if (!f) return null;
  const exec = await lerExecucao();
  const secs = secoesDe(f.lines);
  const byId = new Map();
  const counts = { pendente: 0, rodando: 0, pronto: 0, bloqueada: 0 };
  const entries = [];
  f.lines.forEach((line, i) => {
    const st = secs[i];
    if (!st) return;
    counts[st]++;
    const key = lineKey(line);
    const m = marcasDaLinha(line);
    if (m.afazer) byId.set(m.afazer, { st, pos: counts[st] });
    entries.push({
      key, st, pos: counts[st], texto: textoDaLinha(line), afazerId: m.afazer, id: m.id, deps: m.deps, paralelo: m.paralelo,
      relatorio: relatorioDaLinha(line),
      // executando = o Claude dela está rodando agora; pausada/cancelando = pedidos feitos pelo monitor
      executando: !!(m.id && exec.ids.has(m.id)), conta: (m.id && exec.contas.get(m.id)) || null, pausada: m.pausada, cancelando: m.cancelar,
    });
  });
  // dependências: texto e situação de cada uma; "aguardando" = alguma ainda não terminou
  // (terminou = está em "pronto" ou já saiu da fila, mesma regra do rodar-fila.mjs)
  for (const e of entries) {
    e.depsInfo = e.deps.map((d) => {
      const x = entries.find((y) => y.id === d);
      return { id: d, texto: x ? x.texto : '(já saiu da fila)', st: x ? x.st : 'saiu' };
    });
    e.aguardando = e.depsInfo.some((d) => d.st !== 'pronto' && d.st !== 'saiu');
  }
  return { byId, counts, entries, execucao: { ativa: exec.ativo, pid: exec.pid ?? null } };
}

/**
 * Pausa (on=true) ou retoma uma tarefa pendente ou em andamento. Se ela estiver rodando, o rodar-fila.mjs
 * vê a marca em até ~2 s e encerra o Claude dela; a linha fica onde está até ser retomada.
 */
export async function setPausada(key, on) {
  const f = await loadFila();
  if (!f) return { error: FILA_AUSENTE };
  const secs = secoesDe(f.lines);
  const idx = f.lines.findIndex((l, i) => secs[i] && lineKey(l) === key);
  if (idx < 0) return { error: 'Tarefa não encontrada na fila.' };
  if (secs[idx] !== 'pendente' && secs[idx] !== 'rodando') return { error: 'Só dá para pausar tarefa esperando ou em andamento.' };
  const line = f.lines[idx] ?? '';
  if (marcasDaLinha(line).cancelar) return { error: 'Essa tarefa já está sendo cancelada.' };
  f.lines[idx] = comMarca(line, 'pausada', !!on);
  await saveFila(f.lines, f.eol);
  return { ok: true };
}

/**
 * Cancela uma tarefa pendente ou em andamento. Se o Claude dela estiver rodando, marca "cancelar" e o
 * rodar-fila.mjs para o processo e tira a linha; se não estiver, tira a linha na hora.
 * Devolve { ok, parando } (parando = o processo ainda vai ser encerrado) ou { error }.
 */
export async function cancelarNaFila(key) {
  const f = await loadFila();
  if (!f) return { error: FILA_AUSENTE };
  const secs = secoesDe(f.lines);
  const idx = f.lines.findIndex((l, i) => secs[i] && lineKey(l) === key);
  if (idx < 0) return { error: 'Tarefa não encontrada na fila.' };
  if (secs[idx] !== 'pendente' && secs[idx] !== 'rodando') return { error: 'Essa tarefa já terminou. Use Tirar ou Concluir.' };
  const line = f.lines[idx] ?? '';
  const m = marcasDaLinha(line);
  const exec = await lerExecucao();
  if (m.id && exec.ids.has(m.id)) {
    f.lines[idx] = comMarca(line, 'cancelar', true);
    await saveFila(f.lines, f.eol);
    return { ok: true, parando: true };
  }
  f.lines.splice(idx, 1);
  await saveFila(f.lines, f.eol);
  return { ok: true, parando: false };
}

/**
 * Tira a tarefa da fila (qualquer seção, menos "Em andamento", que é a que está rodando agora).
 * Se a fila ou a linha não existirem, não há nada a fazer: devolve { ok }.
 */
export async function removeFromFila(key) {
  const f = await loadFila();
  if (!f) return { ok: true };
  const secs = secoesDe(f.lines);
  const idx = f.lines.findIndex((l, i) => secs[i] && lineKey(l) === key);
  if (idx < 0) return { ok: true };
  if (secs[idx] === 'rodando') return { error: 'Essa tarefa está em andamento. Use Cancelar (ou Pausar).' };
  f.lines.splice(idx, 1);
  await saveFila(f.lines, f.eol);
  return { ok: true };
}

/** Liga/desliga "paralelo" numa tarefa que ainda não terminou. */
export async function setParalelo(key, on) {
  const f = await loadFila();
  if (!f) return { error: FILA_AUSENTE };
  const secs = secoesDe(f.lines);
  const idx = f.lines.findIndex((l, i) => secs[i] && lineKey(l) === key);
  if (idx < 0) return { error: 'Tarefa não encontrada na fila.' };
  const line = f.lines[idx] ?? '';
  f.lines[idx] = comMarcas(line, marcasDaLinha(line).deps, !!on);
  await saveFila(f.lines, f.eol);
  return { ok: true };
}

/**
 * Liga/desliga "rodar depois de <alvo>" na tarefa `key`. Com `alvo` vazio e on=false, tira todas as dependências.
 * Recusa dependência de si mesma e ciclos (A depois de B e B depois de A).
 */
export async function setDependencia(key, alvoKey, on) {
  const f = await loadFila();
  if (!f) return { error: FILA_AUSENTE };
  const secs = secoesDe(f.lines);
  const achar = (k) => f.lines.findIndex((l, i) => secs[i] && lineKey(l) === k);
  const idx = achar(key);
  if (idx < 0) return { error: 'Tarefa não encontrada na fila.' };
  const atual = marcasDaLinha(f.lines[idx] ?? '');
  if (!alvoKey) {
    if (on) return { error: 'Escolha de qual tarefa ela depende.' };
    f.lines[idx] = comMarcas(f.lines[idx] ?? '', [], atual.paralelo);
    await saveFila(f.lines, f.eol);
    return { ok: true };
  }
  const ai = achar(alvoKey);
  if (ai < 0) return { error: 'A outra tarefa não está mais na fila.' };
  if (ai === idx) return { error: 'Uma tarefa não pode depender dela mesma.' };
  const [linhaAlvo, alvoId] = comId(f.lines[ai] ?? '');
  f.lines[ai] = linhaAlvo;
  const [linhaEu, meuId] = comId(f.lines[idx] ?? '');
  let deps = marcasDaLinha(linhaEu).deps.filter((d) => d !== alvoId);
  if (on) {
    // ciclo: o alvo (direta ou indiretamente) já depende desta tarefa?
    const depsDe = new Map();
    f.lines.forEach((l, i) => { if (secs[i]) { const m = marcasDaLinha(l); if (m.id) depsDe.set(m.id, m.deps); } });
    const visto = new Set();
    const pilha = [alvoId];
    while (pilha.length) {
      const x = pilha.pop();
      if (x === undefined || visto.has(x)) continue;
      if (x === meuId) return { error: 'Isso criaria um ciclo: a outra tarefa já espera por esta.' };
      visto.add(x);
      pilha.push(...(depsDe.get(x) ?? []));
    }
    deps = [...deps, alvoId];
  }
  f.lines[idx] = comMarcas(linhaEu, deps, marcasDaLinha(linhaEu).paralelo);
  await saveFila(f.lines, f.eol);
  return { ok: true };
}

/** Sobe (-1) ou desce (+1) uma tarefa dentro de "Pendentes". Devolve { ok } ou { error }. */
export async function moveInFila(key, dir) {
  const f = await loadFila();
  if (!f) return { error: FILA_AUSENTE };
  const secs = secoesDe(f.lines);
  const itens = [];
  f.lines.forEach((_, i) => { if (secs[i] === 'pendente') itens.push(i); });
  const k = itens.findIndex((i) => lineKey(f.lines[i] ?? '') === key);
  if (k < 0) return { error: 'Essa tarefa não está esperando na fila.' };
  const a = itens[k];
  const alvo = itens[k + dir];
  if (alvo === undefined) return { error: dir < 0 ? 'Já é a primeira da fila.' : 'Já é a última da fila.' };
  if (a === undefined) return { error: 'Essa tarefa não está esperando na fila.' };
  [f.lines[a], f.lines[alvo]] = [f.lines[alvo] ?? '', f.lines[a] ?? ''];
  await saveFila(f.lines, f.eol);
  return { ok: true };
}

/** Acrescenta o afazer no fim de "Pendentes" (escrita atômica). Devolve { ok } ou { error }. */
export async function addToFila(id, texto) {
  if (!FILA_FILE) return { error: FILA_AUSENTE };
  let txt; try { txt = await fsp.readFile(FILA_FILE, 'utf8'); } catch { return { error: FILA_AUSENTE }; }
  if (txt.includes(filaTag(id))) return { error: 'Esse plano já está na fila.' };
  const eol = txt.includes('\r\n') ? '\r\n' : '\n';
  const lines = txt.split(/\r?\n/);
  const h = lines.findIndex((l) => /^##\s+Pendentes/.test(l));
  if (h < 0) return { error: 'A fila não tem a seção "Pendentes".' };
  let end = lines.findIndex((l, i) => i > h && /^##\s/.test(l));
  if (end < 0) end = lines.length;
  let at = end;
  while (at > h + 1 && (lines[at - 1] ?? '').trim() === '') at--;
  const umaLinha = texto.replace(/\s*\n\s*/g, ' ').replace(/<!--|-->/g, '').trim();
  lines.splice(at, 0, `- [ ] ${umaLinha} ${filaTag(id)}`);
  if (at + 1 < lines.length && (lines[at + 1] ?? '').trim() !== '') lines.splice(at + 1, 0, '');
  const tmp = `${FILA_FILE}.${process.pid}.tmp`;
  await fsp.writeFile(tmp, lines.join(eol), 'utf8');
  await fsp.rename(tmp, FILA_FILE);
  return { ok: true };
}

export async function readBody(req, max = 64 * 1024) {
  let size = 0; const chunks = [];
  for await (const c of req) { size += c.length; if (size > max) throw Object.assign(new Error('grande'), { status: 413 }); chunks.push(c); }
  return Buffer.concat(chunks).toString('utf8');
}
