// Lógica compartilhada entre o service worker e a janelinha.
// O servidor escolhe uma porta livre entre 4317 e 4336 (varios usuarios no mesmo PC). A extensao nao le arquivos:
// testa a faixa e fica com a primeira que responder (a ultima que funcionou e tentada antes).
const PORTA_PADRAO = 4317;
const PORTAS = 20;
export let SERVER = `http://localhost:${PORTA_PADRAO}`;

async function responde(base) {
  try {
    const r = await fetch(`${base}/api/quem`, { cache: 'no-store', signal: AbortSignal.timeout(1200) });
    return r.ok;
  } catch { return false; } // porta sem servidor
}

async function achaServidor() {
  if (await responde(SERVER)) return;
  for (let i = 0; i < PORTAS; i++) {
    const base = `http://localhost:${PORTA_PADRAO + i}`;
    if (base !== SERVER && await responde(base)) { SERVER = base; return; }
  }
}

const ATTENTION = new Set(['done', 'input', 'error']);
const COLORS = { attention: '#c2410c', working: '#2563eb', off: '#6b6a66' };

export async function fetchSessions() {
  await achaServidor();
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 5000);
  try {
    const r = await fetch(`${SERVER}/api/sessions`, { cache: 'no-store', signal: ctrl.signal });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await r.json();
  } finally {
    clearTimeout(t);
  }
}

/**
 * Busca o estado, detecta chats que acabaram de terminar/pedir resposta,
 * dispara avisos e atualiza o contador do ícone.
 * @param {{ seen?: boolean }} opts seen=true quando a janelinha está visível (zera os "não vistos")
 */
export async function poll({ seen = false } = {}) {
  let data = null;
  try { data = await fetchSessions(); } catch { data = null; }

  if (!data) {
    await chrome.action.setBadgeText({ text: 'off' });
    await chrome.action.setBadgeBackgroundColor({ color: COLORS.off });
    await chrome.action.setTitle({ title: 'Chats do Claude Code: servidor desligado (rode chat-monitor.cmd)' });
    return null;
  }

  const sessions = data.projects.flatMap((p) => p.sessions.map((s) => ({ ...s, project: p.name })));
  const { lastStatus = {}, unseen = {} } = await chrome.storage.local.get(['lastStatus', 'unseen']);
  const nextStatus = {};
  const nextUnseen = seen ? {} : { ...unseen };

  for (const s of sessions) {
    const code = s.status.code;
    nextStatus[s.id] = code;
    const prev = lastStatus[s.id];
    if (prev === 'working' && ATTENTION.has(code)) {
      if (!seen) nextUnseen[s.id] = true;
      notify(s);
    }
    // voltou a trabalhar (você respondeu): deixa de ser pendência
    if (code === 'working') delete nextUnseen[s.id];
  }
  for (const id of Object.keys(nextUnseen)) if (!(id in nextStatus)) delete nextUnseen[id];

  await chrome.storage.local.set({ lastStatus: nextStatus, unseen: nextUnseen });

  const pending = Object.keys(nextUnseen).length;
  const working = sessions.filter((s) => s.status.code === 'working').length;
  if (pending) {
    await chrome.action.setBadgeText({ text: String(pending) });
    await chrome.action.setBadgeBackgroundColor({ color: COLORS.attention });
  } else if (working) {
    await chrome.action.setBadgeText({ text: String(working) });
    await chrome.action.setBadgeBackgroundColor({ color: COLORS.working });
  } else {
    await chrome.action.setBadgeText({ text: '' });
  }
  const parts = [];
  if (working) parts.push(`${working} trabalhando`);
  if (pending) parts.push(`${pending} terminaram e você não viu`);
  await chrome.action.setTitle({ title: `Chats do Claude Code${parts.length ? ': ' + parts.join(', ') : ''}` });
  return data;
}

function notify(s) {
  try {
    chrome.notifications.create(`chat-${s.id}-${Date.now()}`, {
      type: 'basic',
      iconUrl: 'icons/128.png',
      title: s.status.label,
      message: `${s.project}: ${s.title}`,
      priority: s.status.code === 'input' ? 2 : 0,
    });
  } catch (e) {
    console.warn('Falha ao criar aviso', e);
  }
}
