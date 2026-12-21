// Trocar contas: troca os logins entre a pasta principal e outra.
// Parte do servidor do MonitorIA (ver server.mjs).

import fsp from 'node:fs/promises';
import path from 'node:path';
import { loadPerfis } from './perfis.mjs';
import { cache, readMeta } from './leitura.mjs';
import { perfilState, refreshPlans } from './uso.mjs';
import { pidAlive, readRegistry } from './vivo.mjs';

// ---------- Trocar contas (troca os logins entre a pasta principal e outra) ----------
// Troca claudeAiOauth (.credentials.json) e oauthAccount/cache de uso (.claude.json) entre as duas pastas.
// Backup de cada arquivo em <arquivo>.bak-troca. Um processo do Claude que ficou aberto pode regravar
// o oauthAccount antigo no .claude.json: durante 30 min o servidor corrige isso (TROCA_ESPERADA).
export const TROCA_FIX_MS = 30 * 60_000;
/** @type {Map<string, { oauthAccount: any, ate: number }>} metaFile -> conta que deveria estar ali */
export const TROCA_ESPERADA = new Map();
export let trocaBusy = false;

export async function gravarJsonAtomico(file, obj, mode) {
  const tmp = `${file}.${process.pid}.troca.tmp`;
  await fsp.writeFile(tmp, JSON.stringify(obj, null, 2), mode ? { encoding: 'utf8', mode } : 'utf8');
  await fsp.rename(tmp, file);
}

export async function corrigirContaAposTroca(pf) {
  const esp = TROCA_ESPERADA.get(pf.metaFile);
  if (!esp) return;
  if (Date.now() > esp.ate) { TROCA_ESPERADA.delete(pf.metaFile); return; }
  const j = await readMeta(pf.metaFile);
  if (!j || (j.oauthAccount && j.oauthAccount.accountUuid === esp.oauthAccount.accountUuid)) return;
  j.oauthAccount = esp.oauthAccount;
  await gravarJsonAtomico(pf.metaFile, j);
  console.log(`Troca de contas: ${pf.nome} tinha voltado para a conta antiga no .claude.json; corrigido.`);
}

export async function trocarContas(alvoId) {
  if (trocaBusy) return { error: 'Já tem uma troca em andamento.' };
  trocaBusy = true;
  try {
    const perfis = await loadPerfis();
    if (perfis.length < 2) return { error: 'Só existe uma conta configurada (perfis.json).' };
    const a = perfis[0];
    const b = perfis.find((p) => p.id === alvoId && p.id !== a.id) || perfis[1];
    if (!b) return { error: 'Conta não encontrada.' };
    // chat trabalhando: o processo dele está usando o login agora e pode regravar o antigo
    const ocupados = (await readRegistry([a, b])).filter((r) => pidAlive(r.pid) && r.status === 'busy');
    if (ocupados.length) {
      const onde = [...new Set(ocupados.map((r) => (r.perfil === a.id ? a.nome : b.nome)))].join(' e ');
      return { error: `Tem chat trabalhando na ${onde}. Espere terminar e tente de novo.` };
    }
    const credA = path.join(a.dir, '.credentials.json');
    const credB = path.join(b.dir, '.credentials.json');
    const [ca, cb, ma, mb] = await Promise.all([readMeta(credA), readMeta(credB), readMeta(a.metaFile), readMeta(b.metaFile)]);
    if (!ca || !ca.claudeAiOauth || !ma || !ma.oauthAccount) return { error: `A ${a.nome} não está logada.` };
    if (!cb || !cb.claudeAiOauth || !mb || !mb.oauthAccount) return { error: `A ${b.nome} não está logada.` };
    if (ma.oauthAccount.accountUuid === mb.oauthAccount.accountUuid) return { error: 'As duas estão com a mesma conta: não há o que trocar.' };

    for (const f of [credA, credB, a.metaFile, b.metaFile]) await fsp.copyFile(f, `${f}.bak-troca`);
    [ca.claudeAiOauth, cb.claudeAiOauth] = [cb.claudeAiOauth, ca.claudeAiOauth];
    [ma.oauthAccount, mb.oauthAccount] = [mb.oauthAccount, ma.oauthAccount];
    [ma.cachedUsageUtilization, mb.cachedUsageUtilization] = [mb.cachedUsageUtilization, ma.cachedUsageUtilization];
    for (const m of [ma, mb]) if (m.cachedUsageUtilization === undefined) delete m.cachedUsageUtilization;
    await gravarJsonAtomico(credA, ca, 0o600);
    await gravarJsonAtomico(credB, cb, 0o600);
    await gravarJsonAtomico(a.metaFile, ma);
    await gravarJsonAtomico(b.metaFile, mb);

    const ate = Date.now() + TROCA_FIX_MS;
    TROCA_ESPERADA.set(a.metaFile, { oauthAccount: ma.oauthAccount, ate });
    TROCA_ESPERADA.set(b.metaFile, { oauthAccount: mb.oauthAccount, ate });
    // o uso do plano acompanha a conta: troca já, e a próxima leitura confirma
    const sa = perfilState(a.id), sb = perfilState(b.id);
    [sa.plan, sb.plan] = [sb.plan, sa.plan];
    [sa.email, sb.email] = [ma.oauthAccount.emailAddress || null, mb.oauthAccount.emailAddress || null];
    refreshPlans().catch(() => { /* a próxima rodada tenta de novo */ });
    return {
      ok: true,
      msg: `${a.nome}: ${sa.email || '?'} · ${b.nome}: ${sb.email || '?'}. Recarregue as duas janelas do VS Code (Ctrl+Shift+P, "Recarregar a Janela").`,
    };
  } catch (e) {
    console.error('Troca de contas falhou:', e);
    return { error: 'Não consegui trocar as contas. Os backups estão em .bak-troca ao lado de cada arquivo.' };
  } finally {
    trocaBusy = false;
  }
}
