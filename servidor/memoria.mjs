// Grupos de memoria: contas que compartilham a memoria dos projetos (juncoes).
// Parte do servidor do MonitorIA (ver server.mjs).

import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { PERFIL_CORES, samePath, expandHome, loadPerfis } from './perfis.mjs';
import { MAX_PERFIS, CLAUDE_EXE, projetoDir, lerPerfisArquivo, gravarPerfisArquivo, limparNome, siglaDe } from './contas.mjs';
import { live } from './vivo.mjs';
import { DEFAULT_DIR, HERE } from './base.mjs';

// ---------- Grupos de memória ----------
// Cada conta tem memória própria (o padrão) ou entra num grupo de memória. As contas de um grupo leem e gravam a
// mesma memória, em todos os projetos: ela mora em ~/.claude-memorias/<grupo>/<projeto>/ e, em cada conta do
// grupo, <conta>/projects/<projeto>/memory é uma junção para lá. Não há conta "principal".
// Grupos: memorias.json ao lado deste arquivo ({ grupos: [{ id, nome }] }). Conta: "memoria": "<id do grupo>" no
// perfis.json (ausente = própria).
export const MEMORIAS_FILE = path.join(HERE, 'memorias.json');
export const MEM_RAIZ = path.join(os.homedir(), '.claude-memorias');
export const pastaGrupo = (gid) => path.join(MEM_RAIZ, gid);

export async function lerGrupos() {
  try {
    const j = JSON.parse((await fsp.readFile(MEMORIAS_FILE, 'utf8')).replace(/^\uFEFF/, ''));
    const lista = j && Array.isArray(j.grupos) ? j.grupos : [];
    return lista.filter((g) => g && typeof g.id === 'string' && /^[\w-]{1,32}$/.test(g.id) && typeof g.nome === 'string');
  } catch (e) {
    if (e.code === 'ENOENT') return [];
    throw e;
  }
}

export async function gravarGrupos(lista) {
  try { await fsp.copyFile(MEMORIAS_FILE, `${MEMORIAS_FILE}.bak`); } catch { /* primeira gravação */ }
  const tmp = `${MEMORIAS_FILE}.${process.pid}.tmp`;
  await fsp.writeFile(tmp, `${JSON.stringify({ grupos: lista }, null, 2)}\n`, 'utf8');
  await fsp.rename(tmp, MEMORIAS_FILE);
}

/** Tipo do caminho: 'link' (junção/symlink), 'pasta', 'outro' ou null (não existe). */
export async function tipoDe(p) {
  try {
    const st = await fsp.lstat(p);
    if (st.isSymbolicLink()) return 'link';
    return st.isDirectory() ? 'pasta' : 'outro';
  } catch { return null; }
}

/** Nome livre para o backup de uma memória: memory.bak-<data e hora>[-n]. */
export async function nomeBackup(mem) {
  const base = `${mem}.bak-${new Date().toISOString().slice(0, 19).replace(/:/g, '-')}`;
  let nome = base;
  for (let n = 2; (await tipoDe(nome)) !== null; n++) nome = `${base}-${n}`;
  return nome;
}

/**
 * Junta uma memória em outra: arquivos que o destino não tem são copiados, as linhas novas do MEMORY.md são
 * acrescentadas. Em conflito (mesmo nome, conteúdo diferente) vale o do destino, e a versão da origem é guardada
 * em `conflitos` (<pasta do grupo>.conflitos/<data>/<projeto>/), para nada ser perdido em silêncio.
 */
export async function juntarMemoria(origem, destino, conflitos = null) {
  await fsp.mkdir(destino, { recursive: true });
  for (const f of await fsp.readdir(origem)) {
    const de = path.join(origem, f);
    const para = path.join(destino, f);
    if (!(await fsp.stat(de)).isFile()) continue;
    if (f === 'MEMORY.md') {
      const atual = await fsp.readFile(para, 'utf8').catch(() => '');
      const linhas = (await fsp.readFile(de, 'utf8')).split(/\r?\n/).filter((l) => l.trim().startsWith('- [') && !atual.includes(l.trim()));
      if (linhas.length) await fsp.writeFile(para, `${atual.replace(/\s*$/, '')}${atual.trim() ? '\n' : ''}${linhas.join('\n')}\n`, 'utf8');
      continue;
    }
    if ((await tipoDe(para)) === null) { await fsp.copyFile(de, para); continue; }
    if (conflitos) {
      const igual = (await fsp.readFile(de)).equals(await fsp.readFile(para));
      if (!igual) {
        const guarda = path.join(conflitos, path.basename(destino));
        await fsp.mkdir(guarda, { recursive: true });
        await fsp.copyFile(de, path.join(guarda, f));
      }
    }
  }
}

/** Pasta onde ficam as versões que perderam um conflito ao entrar no grupo (fora da pasta do grupo, que só tem projetos). */
export const pastaConflitos = (loja) => `${loja}.conflitos/${new Date().toISOString().slice(0, 19).replace(/:/g, '-')}`;

/** Projetos de uma pasta: nome em minúsculas -> nome real. */
export async function nomesEm(dir) {
  const out = new Map();
  for (const n of await fsp.readdir(dir).catch(() => [])) out.set(n.toLowerCase(), n);
  return out;
}

/**
 * Deixa a memória de uma conta como o grupo dela manda.
 *  - Sem grupo (própria): cada junção vira uma cópia própria do conteúdo atual.
 *  - Com grupo: memória própria da conta entra no grupo (pasta nova vai inteira; se o grupo já tem o projeto,
 *    junta e guarda a original como memory.bak-<data>); junção que aponta para outro lugar (outro grupo, conta
 *    antiga) tem o conteúdo juntado no grupo e é refeita; todo projeto do grupo ganha junção na conta.
 */
export async function sincronizarConta(dir, gid) {
  const log = [];
  const projetos = path.join(dir, 'projects');
  const daConta = await nomesEm(projetos);
  if (!gid) {
    for (const nome of daConta.values()) {
      const mem = path.join(projetos, nome, 'memory');
      if ((await tipoDe(mem)) !== 'link') continue;
      try {
        const alvo = await fsp.realpath(mem);
        await fsp.unlink(mem); // tira só a junção; a memória do grupo fica
        await fsp.cp(alvo, mem, { recursive: true });
        log.push({ ok: true, txt: `${dir}: ${nome} ficou com memória própria` });
      } catch (e) { log.push({ ok: false, txt: `${dir}: ${nome}: ${e.message}` }); }
    }
    return log;
  }
  const loja = pastaGrupo(gid);
  await fsp.mkdir(loja, { recursive: true });
  // 1) o que a conta tem entra no grupo
  for (const [chave, nome] of daConta) {
    const mem = path.join(projetos, nome, 'memory');
    const tipo = await tipoDe(mem);
    if (tipo !== 'pasta' && tipo !== 'link') continue;
    try {
      const doGrupo = (await nomesEm(loja)).get(chave);
      const destino = path.join(loja, doGrupo || nome);
      if (tipo === 'link') {
        const alvo = await fsp.realpath(mem).catch(() => null);
        if (alvo && doGrupo && samePath(alvo, destino)) continue; // já ligada ao grupo
        if (alvo) await juntarMemoria(alvo, destino, pastaConflitos(loja));
        await fsp.unlink(mem);
      } else if (!doGrupo) {
        await fsp.cp(mem, destino, { recursive: true });
        await fsp.rm(mem, { recursive: true, force: true });
      } else {
        await juntarMemoria(mem, destino, pastaConflitos(loja));
        await fsp.rename(mem, await nomeBackup(mem));
      }
      await fsp.symlink(destino, mem, 'junction');
      log.push({ ok: true, txt: `${dir}: ${nome} entrou no grupo` });
    } catch (e) { log.push({ ok: false, txt: `${dir}: ${nome}: ${e.message}` }); }
  }
  // 2) todo projeto do grupo ganha junção na conta
  const agora = await nomesEm(projetos);
  for (const [chave, nome] of await nomesEm(loja)) {
    const pasta = path.join(projetos, agora.get(chave) || nome);
    const mem = path.join(pasta, 'memory');
    try {
      if ((await tipoDe(mem)) !== null) continue;
      await fsp.mkdir(pasta, { recursive: true });
      await fsp.symlink(path.join(loja, nome), mem, 'junction');
      log.push({ ok: true, txt: `${dir}: ${nome} ligado ao grupo` });
    } catch (e) { log.push({ ok: false, txt: `${dir}: ${nome}: ${e.message}` }); }
  }
  return log;
}

/** Situação mandada ao widget no /api/live: grupos (com contas e projetos), última conferência e erro. */
export const MEM_STATUS = { em: null, erro: null, grupos: [] };

export async function montarStatusMemoria(perfis, grupos) {
  const out = [];
  for (const g of grupos) {
    out.push({ id: g.id, nome: g.nome, contas: perfis.filter((p) => p.memoria === g.id).map((p) => p.id), projetos: (await nomesEm(pastaGrupo(g.id))).size });
  }
  MEM_STATUS.grupos = out;
}

/** Uma operação de memória por vez (a automática e as do widget não se atropelam). */
export let filaMemoria = Promise.resolve();
export const comTrava = (fn) => {
  const r = filaMemoria.then(fn, fn);
  filaMemoria = r.catch(() => {});
  return r;
};

/** Grupo válido da conta (o id gravado pode ser de um grupo que já não existe: aí é própria). */
export const grupoDe = (p, grupos) => (typeof p.memoria === 'string' && grupos.some((g) => g.id === p.memoria) ? p.memoria : null);

/** Confere todas as contas (na subida, de 10 em 10 min e pelo widget). Duas passadas: o que uma conta trouxe chega às outras. */
export function sincronizarTodas() {
  return comTrava(async () => {
    try {
      const perfis = await loadPerfis();
      const grupos = await lerGrupos();
      const log = [];
      for (let volta = 0; volta < 2; volta++) {
        for (const p of perfis) log.push(...(await sincronizarConta(p.dir, grupoDe(p, grupos))));
      }
      for (const l of log) console.log(`Memória: ${l.txt}`);
      MEM_STATUS.em = new Date().toISOString();
      MEM_STATUS.erro = (log.find((l) => !l.ok) || { txt: null }).txt;
      await montarStatusMemoria(perfis, grupos);
      const n = log.length;
      return { ok: true, msg: `Memória conferida: ${n ? `${n} ${n === 1 ? 'ajuste' : 'ajustes'}` : 'tudo já estava certo'}.` };
    } catch (e) {
      console.warn('Sincronizar memórias:', e.message);
      MEM_STATUS.erro = e.message;
      return { error: `Não consegui sincronizar a memória: ${e.message}` };
    }
  });
}

/** Põe a conta num grupo de memória (ou na própria, com grupo vazio). */
export function mudarMemoria(id, gidPedido) {
  return comTrava(async () => {
    const lista = await lerPerfisArquivo();
    const p = lista.find((x) => x && x.id === id);
    if (!p) return { error: 'Conta não encontrada.' };
    const grupos = await lerGrupos();
    const gid = typeof gidPedido === 'string' && gidPedido ? gidPedido : null;
    const g = gid ? grupos.find((x) => x.id === gid) : null;
    if (gid && !g) return { error: 'Grupo de memória não encontrado.' };
    if (g) p.memoria = g.id; else delete p.memoria;
    await gravarPerfisArquivo(lista);
    const dir = path.resolve(expandHome(String(p.dir)));
    const log = await sincronizarConta(dir, gid);
    for (const l of log) console.log(`Memória: ${l.txt}`);
    await montarStatusMemoria(await loadPerfis(), grupos);
    const falha = log.find((l) => !l.ok);
    if (falha) return { error: `A ${p.nome} mudou de memória, mas houve um erro: ${falha.txt}` };
    return { ok: true, msg: g ? `A ${p.nome} agora usa a memória do grupo ${g.nome}.` : `A ${p.nome} agora tem memória própria (começa com uma cópia da que usava).` };
  });
}

/** Cria um grupo de memória; com `perfil`, já põe essa conta nele. */
export async function criarGrupo(nomePedido, perfil) {
  const nome = limparNome(nomePedido);
  if (!nome) return { error: 'Digite um nome para o grupo.' };
  const r = await comTrava(async () => {
    const grupos = await lerGrupos();
    if (grupos.some((g) => g.nome.toLowerCase() === nome.toLowerCase())) return { error: `Já existe um grupo chamado "${nome}".` };
    const id = `g-${Date.now().toString(36)}`;
    grupos.push({ id, nome });
    await gravarGrupos(grupos);
    return { ok: true, id, msg: `Grupo de memória ${nome} criado.` };
  });
  if (r.error || !perfil) {
    if (!r.error) await montarStatusMemoria(await loadPerfis(), await lerGrupos());
    return r;
  }
  const m = await mudarMemoria(perfil, r.id);
  return m.error ? m : { ok: true, id: r.id, msg: `Grupo ${nome} criado. ${m.msg}` };
}

export function renomearGrupo(gid, nomePedido) {
  const nome = limparNome(nomePedido);
  if (!nome) return Promise.resolve({ error: 'Digite um nome para o grupo.' });
  return comTrava(async () => {
    const grupos = await lerGrupos();
    const g = grupos.find((x) => x.id === gid);
    if (!g) return { error: 'Grupo de memória não encontrado.' };
    if (grupos.some((x) => x !== g && x.nome.toLowerCase() === nome.toLowerCase())) return { error: `Já existe um grupo chamado "${nome}".` };
    g.nome = nome;
    await gravarGrupos(grupos);
    await montarStatusMemoria(await loadPerfis(), grupos);
    return { ok: true, msg: `Grupo renomeado para ${nome}.` };
  });
}

/** Apaga o grupo: as contas dele ficam com memória própria (cópia). A pasta do grupo fica guardada no disco. */
export async function apagarGrupo(gid) {
  const grupos = await lerGrupos();
  const g = grupos.find((x) => x.id === gid);
  if (!g) return { error: 'Grupo de memória não encontrado.' };
  for (const p of (await lerPerfisArquivo()).filter((x) => x && x.memoria === gid)) {
    const r = await mudarMemoria(p.id, null);
    if (r.error) return r;
  }
  return comTrava(async () => {
    const atuais = (await lerGrupos()).filter((x) => x.id !== gid);
    await gravarGrupos(atuais);
    await montarStatusMemoria(await loadPerfis(), atuais);
    return { ok: true, msg: `Grupo ${g.nome} apagado. As contas dele ficaram com memória própria; a pasta ${pastaGrupo(gid)} ficou guardada.` };
  });
}

/** Abre uma janela de terminal com o Claude da conta (login na primeira vez). */
export async function entrarNaConta(id) {
  const pf = (await loadPerfis()).find((p) => p.id === id);
  if (!pf) return { error: 'Conta não encontrada.' };
  if (/["%^&|<>]/.test(pf.dir)) return { error: 'O caminho da pasta desta conta tem caracteres que o terminal não aceita.' };
  const nome = pf.nome.replace(/["%^&|<>]/g, '');
  let exe = 'claude';
  try { await fsp.stat(CLAUDE_EXE); exe = `"${CLAUDE_EXE}"`; } catch { /* usa o do PATH */ }
  const arq = path.join(pf.dir, 'abrir-claude.cmd');
  const linhas = [
    '@echo off',
    'chcp 65001 >nul',
    `title Claude - ${nome}`,
    pf.isDefault ? 'set "CLAUDE_CONFIG_DIR="' : `set "CLAUDE_CONFIG_DIR=${pf.dir}"`,
    `cd /d "${projetoDir()}"`,
    `echo Conta: ${nome}`,
    'echo Na primeira vez o Claude pede o login: entre com a conta desta assinatura.',
    'echo Depois do login pode usar aqui mesmo ou fechar a janela; o monitor ja passa a mostrar a conta.',
    'echo.',
    exe,
  ];
  await fsp.writeFile(arq, `${linhas.join('\r\n')}\r\n`, 'utf8');
  await new Promise((resolve, reject) => {
    const p = spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"start "" "${arq}""`], {
      windowsVerbatimArguments: true, detached: true, stdio: 'ignore', windowsHide: true,
    });
    p.on('error', reject);
    p.on('spawn', () => { p.unref(); resolve(undefined); });
  });
  return { ok: true, msg: `Abri o Claude da ${pf.nome} num terminal.` };
}

export async function criarPerfil(nomePedido) {
  const lista = await lerPerfisArquivo();
  if (lista.length >= MAX_PERFIS) return { error: `Já são ${MAX_PERFIS} contas. Tire uma antes de criar outra.` };
  let n = 2;
  const ocupado = (k) => lista.some((p) => p && (p.id === `conta${k}` || (typeof p.dir === 'string' && samePath(expandHome(p.dir), expandHome(`~/.claude-conta${k}`)))));
  while (ocupado(n)) n++;
  const nome = limparNome(nomePedido) || `Conta ${n}`;
  if (lista.some((p) => p && typeof p.nome === 'string' && p.nome.toLowerCase() === nome.toLowerCase())) return { error: `Já existe uma conta chamada "${nome}".` };
  const usadas = new Set(lista.map((p) => String(p && p.cor ? p.cor : '').toUpperCase()));
  const cor = PERFIL_CORES.find((c) => !usadas.has(c.toUpperCase())) || PERFIL_CORES[lista.length % PERFIL_CORES.length];
  const dirRel = `~/.claude-conta${n}`;
  const dir = expandHome(dirRel);
  let reaproveitada = false;
  try { await fsp.stat(path.join(dir, '.credentials.json')); reaproveitada = true; } catch { /* conta nova */ }
  await fsp.mkdir(dir, { recursive: true });
  // mesmas configurações gerais da conta principal (permissões, modelo, hooks)
  try { await fsp.stat(path.join(dir, 'settings.json')); } catch {
    try { await fsp.copyFile(path.join(DEFAULT_DIR, 'settings.json'), path.join(dir, 'settings.json')); } catch { /* principal sem settings.json */ }
  }
  // memória: a conta nova começa com a própria; o grupo se escolhe no widget
  const id = `conta${n}`;
  lista.push({ id, nome, sigla: siglaDe(nome), dir: dirRel, cor });
  await gravarPerfisArquivo(lista);
  if (reaproveitada) return { ok: true, id, msg: `${nome} criada com o login que já estava guardado em ${dirRel}.` };
  try { await entrarNaConta(id); } catch (e) {
    console.warn('Abrir o terminal da conta nova:', e.message);
    return { ok: true, id, msg: `${nome} criada, mas não consegui abrir o terminal. Clique com o botão direito na sigla > Entrar.` };
  }
  return { ok: true, id, msg: `${nome} criada. Faça o login na janela do terminal que abriu.` };
}

export async function editarPerfil(id, mudar) {
  const lista = await lerPerfisArquivo();
  const p = lista.find((x) => x && x.id === id);
  if (!p) return { error: 'Conta não encontrada.' };
  if (mudar.nome !== undefined) {
    const nome = limparNome(mudar.nome);
    if (!nome) return { error: 'Digite um nome.' };
    if (lista.some((x) => x !== p && x && typeof x.nome === 'string' && x.nome.toLowerCase() === nome.toLowerCase())) return { error: `Já existe uma conta chamada "${nome}".` };
    p.nome = nome;
    p.sigla = siglaDe(nome);
  }
  if (mudar.fila !== undefined) {
    if (mudar.fila) delete p.fila; else p.fila = false;
  }
  await gravarPerfisArquivo(lista);
  const msg = mudar.fila === undefined ? `Conta renomeada para ${p.nome}.`
    : mudar.fila ? `${p.nome} volta a ser usada pela fila automática.` : `${p.nome} não será mais usada pela fila automática.`;
  return { ok: true, msg };
}

export async function removerPerfil(id) {
  const lista = await lerPerfisArquivo();
  const i = lista.findIndex((x) => x && x.id === id);
  if (i < 0) return { error: 'Conta não encontrada.' };
  if (i === 0) return { error: 'A conta principal (a primeira) não pode ser tirada.' };
  const [p] = lista.splice(i, 1);
  await gravarPerfisArquivo(lista);
  return { ok: true, msg: `${p.nome} saiu da lista. A pasta ${p.dir} (login e chats) ficou guardada.` };
}

export async function opPerfil(body) {
  const op = body && typeof body.op === 'string' ? body.op : '';
  const id = body && typeof body.perfil === 'string' ? body.perfil : '';
  switch (op) {
    case 'criar': return criarPerfil(body.nome);
    case 'entrar': return entrarNaConta(id);
    case 'renomear': return editarPerfil(id, { nome: body.nome });
    case 'fila': return editarPerfil(id, { fila: body.on !== false });
    case 'memoria': return mudarMemoria(id, body.grupo ?? null);
    case 'sincronizar-memoria': return sincronizarTodas();
    case 'grupo-criar': return criarGrupo(body.nome, id || null);
    case 'grupo-renomear': return renomearGrupo(String(body.grupo ?? ''), body.nome);
    case 'grupo-apagar': return apagarGrupo(String(body.grupo ?? ''));
    case 'remover': return removerPerfil(id);
    default: return { error: 'Operação desconhecida.' };
  }
}
