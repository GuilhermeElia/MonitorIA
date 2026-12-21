// Afazeres (temas + planos) e as operacoes sobre eles.
// Parte do servidor do MonitorIA (ver server.mjs).

import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { readMeta } from './leitura.mjs';
import { setPausada, cancelarNaFila, removeFromFila, setParalelo, setDependencia, moveInFila, addToFila } from './fila.mjs';
import { HERE } from './base.mjs';

// ---------- Afazeres (temas + planos) ----------
// Salvo em afazeres.json ao lado deste arquivo. Escrita atômica (arquivo temporário + rename).

export const TODO_FILE = path.join(HERE, 'afazeres.json');
export const LIMITS = { nome: 80, texto: 2000, temas: 200, itens: 500 };

export async function readTodos() {
  const j = await readMeta(TODO_FILE);
  const temas = j && Array.isArray(j.temas) ? j.temas : [];
  return {
    temas: temas.filter((t) => t && typeof t.id === 'string').map((t) => ({
      id: t.id,
      nome: String(t.nome || 'Sem nome').slice(0, LIMITS.nome),
      aberto: t.aberto !== false,
      criadoEm: t.criadoEm || null,
      itens: (Array.isArray(t.itens) ? t.itens : []).filter((i) => i && typeof i.id === 'string').map((i) => ({
        id: i.id,
        texto: String(i.texto || '').slice(0, LIMITS.texto),
        feito: !!i.feito,
        criadoEm: i.criadoEm || null,
        feitoEm: i.feitoEm || null,
        chatEm: i.chatEm || null,
        filaEm: i.filaEm || null,
      })),
    })),
  };
}

export async function writeTodos(doc) {
  const tmp = `${TODO_FILE}.${process.pid}.tmp`;
  await fsp.writeFile(tmp, JSON.stringify({ versao: 1, temas: doc.temas }, null, 2), 'utf8');
  await fsp.rename(tmp, TODO_FILE);
}

export const newId = () => crypto.randomBytes(6).toString('hex');
export const cleanText = (v, max) => (typeof v === 'string' ? v.replace(/\r\n/g, '\n').trim().slice(0, max) : '');

export let todoQueue = Promise.resolve();
/** Aplica uma operação nos afazeres (serializado para não perder escrita). Devolve { ok } ou { error }. */
export function applyTodoOp(op) {
  const run = async () => {
    const doc = await readTodos();
    const now = new Date().toISOString();
    const tema = (id) => doc.temas.find((t) => t.id === id);
    const item = (id) => { for (const t of doc.temas) { const i = t.itens.find((x) => x.id === id); if (i) return { t, i }; } return null; };
    switch (op && op.op) {
      case 'addTheme': {
        const nome = cleanText(op.nome, LIMITS.nome);
        if (!nome) return { error: 'Dê um nome ao tema.' };
        if (doc.temas.length >= LIMITS.temas) return { error: 'Limite de temas atingido.' };
        doc.temas.push({ id: newId(), nome, aberto: true, criadoEm: now, itens: [] });
        break;
      }
      case 'renameTheme': {
        const t = tema(op.id); const nome = cleanText(op.nome, LIMITS.nome);
        if (!t) return { error: 'Tema não encontrado.' };
        if (!nome) return { error: 'Dê um nome ao tema.' };
        t.nome = nome; break;
      }
      case 'toggleTheme': { const t = tema(op.id); if (!t) return { error: 'Tema não encontrado.' }; t.aberto = !t.aberto; break; }
      case 'delTheme': { const n = doc.temas.length; doc.temas = doc.temas.filter((t) => t.id !== op.id); if (doc.temas.length === n) return { error: 'Tema não encontrado.' }; break; }
      case 'addItem': {
        const t = tema(op.temaId); const texto = cleanText(op.texto, LIMITS.texto);
        if (!t) return { error: 'Tema não encontrado.' };
        if (!texto) return { error: 'Escreva o plano.' };
        if (t.itens.length >= LIMITS.itens) return { error: 'Limite de planos no tema atingido.' };
        t.itens.push({ id: newId(), texto, feito: false, criadoEm: now, feitoEm: null, chatEm: null, filaEm: null });
        break;
      }
      case 'editItem': {
        const f = item(op.id); const texto = cleanText(op.texto, LIMITS.texto);
        if (!f) return { error: 'Plano não encontrado.' };
        if (!texto) return { error: 'Escreva o plano.' };
        f.i.texto = texto; break;
      }
      case 'toggleItem': { const f = item(op.id); if (!f) return { error: 'Plano não encontrado.' }; f.i.feito = !f.i.feito; f.i.feitoEm = f.i.feito ? now : null; break; }
      case 'delItem': {
        const f = item(op.id); if (!f) return { error: 'Plano não encontrado.' };
        // excluir o afazer também tira a linha dele da fila (se estiver rodando, recusa)
        const r = await removeFromFila(`a:${f.i.id}`);
        if (r.error) return r;
        f.t.itens = f.t.itens.filter((x) => x.id !== op.id); break;
      }
      case 'launched': { const f = item(op.id); if (!f) return { error: 'Plano não encontrado.' }; f.i.chatEm = now; break; }
      case 'queue': {
        const f = item(op.id); if (!f) return { error: 'Plano não encontrado.' };
        const r = await addToFila(f.i.id, f.i.texto);
        if (r.error) return r;
        f.i.filaEm = now; break;
      }
      // operações da aba Fila: `key` identifica a linha ("a:<id>" = afazer, "l:<hash>" = tarefa escrita à mão)
      case 'filaUp':
      case 'filaDown': {
        const key = typeof op.key === 'string' ? op.key : '';
        if (!key) return { error: 'Tarefa não encontrada na fila.' };
        const r = await moveInFila(key, op.op === 'filaUp' ? -1 : 1);
        if (r.error) return r;
        return { ok: true }; // só a fila muda; afazeres.json fica igual
      }
      case 'filaParalelo': {
        const key = typeof op.key === 'string' ? op.key : '';
        if (!key) return { error: 'Tarefa não encontrada na fila.' };
        const r = await setParalelo(key, !!op.on);
        return r.error ? r : { ok: true };
      }
      case 'filaDep': {
        const key = typeof op.key === 'string' ? op.key : '';
        if (!key) return { error: 'Tarefa não encontrada na fila.' };
        const r = await setDependencia(key, typeof op.alvo === 'string' ? op.alvo : '', !!op.on);
        return r.error ? r : { ok: true };
      }
      case 'filaPausar': { // pausa (on) ou retoma (off); se estiver rodando, o rodar-fila.mjs para o Claude dela
        const key = typeof op.key === 'string' ? op.key : '';
        if (!key) return { error: 'Tarefa não encontrada na fila.' };
        const r = await setPausada(key, !!op.on);
        return r.error ? r : { ok: true };
      }
      case 'filaCancelar': { // para o Claude (se estiver rodando) e tira da fila; o afazer volta para a aba Afazeres
        const key = typeof op.key === 'string' ? op.key : '';
        if (!key) return { error: 'Tarefa não encontrada na fila.' };
        const r = await cancelarNaFila(key);
        if (r.error) return r;
        const f = key.startsWith('a:') ? item(key.slice(2)) : null;
        if (!f) return r;
        f.i.filaEm = null;
        await writeTodos(doc);
        return r;
      }
      case 'filaRemove': // tira da fila; o afazer volta para a aba Afazeres
      case 'filaDone': { // concluída: tira da fila e marca o afazer como feito
        const key = typeof op.key === 'string' ? op.key : '';
        if (!key) return { error: 'Tarefa não encontrada na fila.' };
        const r = await removeFromFila(key);
        if (r.error) return r;
        const f = key.startsWith('a:') ? item(key.slice(2)) : null;
        if (!f) return { ok: true }; // tarefa escrita à mão: só a fila muda
        f.i.filaEm = null;
        if (op.op === 'filaDone') { f.i.feito = true; f.i.feitoEm = now; }
        break;
      }
      default: return { error: 'Operação inválida.' };
    }
    await writeTodos(doc);
    return { ok: true };
  };
  const p = todoQueue.then(run, run);
  todoQueue = p.catch(() => undefined);
  return p;
}
