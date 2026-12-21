// Uso do plano (sessao 5h / semana) e e-mail de cada conta.
// Parte do servidor do MonitorIA (ver server.mjs).

import { toPlan } from '../config.mjs';
import { loadPerfis } from './perfis.mjs';
import { cache, readMeta } from './leitura.mjs';
import { corrigirContaAposTroca } from './troca.mjs';
import { live } from './vivo.mjs';

// ---------- Uso do plano (sessão 5h / semana) ----------

export const USAGE_EVERY_MS = 120_000;
/** @type {Map<string, { plan: any, busy: boolean, email: string | null }>} perfil -> uso do plano e e-mail da conta */
export const perfisState = new Map();
// plan = { at, source, session: {percent, resetsAt}, week: {percent, resetsAt} }
export function perfilState(id) {
  let s = perfisState.get(id);
  if (!s) { s = { plan: null, busy: false, email: null }; perfisState.set(id, s); }
  return s;
}

/** Lê do .claude.json da conta o cache de uso que a própria CLI grava (pode estar desatualizado) e o e-mail logado. */
export async function metaDoPerfil(pf) {
  const j = await readMeta(pf.metaFile);
  const c = j && j.cachedUsageUtilization;
  const email = j && j.oauthAccount && typeof j.oauthAccount.emailAddress === 'string' ? j.oauthAccount.emailAddress : null;
  return { email, cachePlan: c ? toPlan(c.utilization, new Date(c.fetchedAtMs || 0).toISOString(), 'cache') : null };
}

export async function refreshPlanPerfil(pf) {
  const ps = perfilState(pf.id);
  if (ps.busy) return;
  ps.busy = true;
  try {
    await corrigirContaAposTroca(pf).catch((e) => console.warn(`Troca de contas (${pf.nome}):`, e.message));
    const meta = await metaDoPerfil(pf);
    ps.email = meta.email;
    try {
      const { probeUsage } = await import('../usage-probe.mjs');
      const r = await probeUsage({ configDir: pf.isDefault ? null : pf.dir });
      ps.plan = toPlan(r && r.rate_limits, new Date().toISOString(), 'live') || ps.plan;
    } catch (e) {
      console.warn(`Uso do plano (${pf.nome}): consulta à CLI falhou, usando cache.`, e.message);
      const c = meta.cachePlan;
      if (c && (!ps.plan || c.at > ps.plan.at)) ps.plan = c;
    }
  } finally {
    ps.busy = false;
  }
}

export async function refreshPlans() {
  const perfis = await loadPerfis();
  await Promise.all(perfis.map((pf) => refreshPlanPerfil(pf).catch((e) => console.warn(`Uso do plano (${pf.nome}):`, e.message))));
}
