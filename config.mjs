// Configuração local do MonitorIA: config.json ao lado deste arquivo (fora do git; modelo em config.example.json).
// Lida por server.mjs, fila/rodar-fila.mjs e fila/acompanhar-fila.mjs. O widget.ps1 lê o mesmo arquivo.
//
// {
//   "projeto": "~/MeuProjeto",                     pasta do projeto onde a fila roda (tarefas/fila.md fica nela)
//   "tarefaAgendada": "MeuProjeto - fila do Claude" nome da tarefa do Agendador do Windows (padrão: "<pasta> - fila do Claude")
//   "filaInicio": "05:20", "filaIntervaloMinutos": 60  horário da fila; lidos só pelo fila/agenda.ps1 (instalador e widget)
// }
//
// Variáveis de ambiente têm prioridade: MONITORIA_PROJETO, CHAT_MONITOR_FILA / FILA_FILE (arquivo da fila).

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

/** Pasta do MonitorIA (onde ficam este arquivo, o perfis.json e o afazeres.json). */
export const RAIZ_MONITOR = path.dirname(fileURLToPath(import.meta.url));

export const expandHome = (p, home = os.homedir()) => p.replace(/^~(?=$|[\\/])/, home);

/**
 * Lê a configuração. `projeto` é null quando nada foi configurado (a fila fica desligada no monitor).
 * @param {{ file?: string, env?: NodeJS.ProcessEnv, home?: string }} [opts]
 */
export function lerConfig({ file = path.join(RAIZ_MONITOR, 'config.json'), env = process.env, home = os.homedir() } = {}) {
  /** @type {Record<string, unknown>} */
  let j = {};
  let erro = null;
  try {
    const lido = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    if (lido && typeof lido === 'object' && !Array.isArray(lido)) j = lido;
    else erro = 'config.json precisa ser um objeto JSON';
  } catch (e) {
    if (!(e && typeof e === 'object' && 'code' in e && e.code === 'ENOENT')) erro = `config.json inválido: ${e instanceof Error ? e.message : String(e)}`;
  }
  const texto = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
  const projetoBruto = texto(env.MONITORIA_PROJETO) ?? texto(j.projeto);
  const projeto = projetoBruto ? path.resolve(expandHome(projetoBruto, home)) : null;
  const filaEnv = texto(env.FILA_FILE) ?? texto(env.CHAT_MONITOR_FILA);
  const filaFile = filaEnv ? path.resolve(expandHome(filaEnv, home)) : projeto ? path.join(projeto, 'tarefas', 'fila.md') : null;
  const tarefaAgendada = texto(j.tarefaAgendada) ?? (projeto ? `${path.basename(projeto)} - fila do Claude` : 'Fila do Claude');
  return { projeto, filaFile, tarefaAgendada, erro };
}

/**
 * Instruções do modo automático: as do projeto (tarefas/prompt-fila.md) se existirem; senão, as genéricas
 * do MonitorIA (fila/prompt-fila.md).
 */
export function arquivoDoPromptDaFila(projeto) {
  if (projeto) {
    const proprio = path.join(projeto, 'tarefas', 'prompt-fila.md');
    if (fs.existsSync(proprio)) return proprio;
  }
  return path.join(RAIZ_MONITOR, 'fila', 'prompt-fila.md');
}
