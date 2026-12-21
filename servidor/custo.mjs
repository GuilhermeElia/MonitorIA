// Custo: equivalente ao preco da API (US$ por 1M tokens).
// Parte do servidor do MonitorIA (ver server.mjs).

import { cache } from './leitura.mjs';

// ---------- Custo (equivalente ao preço da API, US$ por 1M tokens) ----------
// [input, output, cache read, cache write 5m, cache write 1h]. Fonte: tabela oficial (nov/2026).
// Conferido contra o costUSD que o Claude Code grava no ~/.claude.json (bate exato no Opus 5.5).
export const PRICES = [
  [/opus-5-5/, [4, 20, 0.2, 5, 8]],
  [/opus-5/, [5, 25, 0.5, 6.25, 10]],
  [/opus-4/, [5, 25, 0.5, 6.25, 10]],
  [/sonnet-5-5/, [2, 10, 0.1, 2.5, 4]],
  [/sonnet-5/, [2, 10, 0.2, 2.5, 4]],
  [/sonnet-4/, [3, 15, 0.3, 3.75, 6]],
  [/haiku-5-5/, [0.1, 0.5, 0.01, 0.125, 0.2]],
  [/haiku-4/, [1, 5, 0.1, 1.25, 2]],
  [/(fable|mythos)-5-2/, [8, 40, 0.2, 10, 16]],
  [/(fable|mythos)-5/, [10, 50, 1, 12.5, 20]],
];
export function costOf(usage, model) {
  if (!usage || !model) return 0;
  const p = (PRICES.find(([re]) => re.test(model)) || PRICES[0])[1];
  const cc = usage.cache_creation || {};
  const w5 = cc.ephemeral_5m_input_tokens ?? 0;
  const w1 = cc.ephemeral_1h_input_tokens ?? Math.max(0, (usage.cache_creation_input_tokens || 0) - w5);
  const usd = ((usage.input_tokens || 0) * p[0] + (usage.output_tokens || 0) * p[1] +
    (usage.cache_read_input_tokens || 0) * p[2] + w5 * p[3] + w1 * p[4]) / 1e6;
  return usage.speed === 'fast' ? usd * 2 : usd;
}
export function localDay(ts) {
  const d = ts ? new Date(ts) : new Date();
  if (Number.isNaN(d.getTime())) return null;
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Soma custo e tokens das mensagens a partir de startMs (janela de 5h) e o total do arquivo. */
export function winStats(st, startMs) {
  const w = { usd: 0, inp: 0, out: 0, cr: 0, cw: 0, allUsd: 0 };
  for (const v of st.msgCost.values()) {
    w.allUsd += v.usd;
    if (v.t >= startMs) { w.usd += v.usd; w.inp += v.inp || 0; w.out += v.out || 0; w.cr += v.cr || 0; w.cw += v.cw || 0; }
  }
  return w;
}
export function addStats(a, b) {
  for (const k of Object.keys(a)) a[k] += b[k] || 0;
  return a;
}
export const emptyStats = () => ({ usd: 0, inp: 0, out: 0, cr: 0, cw: 0, allUsd: 0 });
