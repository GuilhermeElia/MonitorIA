#!/usr/bin/env node
// Painel de chats do Claude Code — genérico, sem dependências.
// Lê ~/.claude/projects/**/*.jsonl (somente leitura) e serve um painel em http://localhost:4317
//
// Uso:
//   node server.mjs                 -> só nesta máquina (localhost)
//   node server.mjs --lan           -> também na rede local (celular), protegido por token na URL
//   node server.mjs --port 5000 --days 7
//
// Variáveis: CLAUDE_CONFIG_DIR (padrão ~/.claude)
//
// Este arquivo so liga as pecas: o HTTP fica aqui; o resto mora em servidor/ (um arquivo por assunto).

import http from 'node:http';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { PORTA_PADRAO, PORTAS_TENTADAS, candidatas, gravarPorta, quemEstaNa } from './porta.mjs';
import { arg, LAN, DAYS, HERE, ID_SERVIDOR } from './servidor/base.mjs';
import { loadPerfis, TOKEN, tokenConfere, hostPermitido } from './servidor/perfis.mjs';
import { scan } from './servidor/leitura.mjs';
import { applyTodoOp } from './servidor/afazeres.mjs';
import { readBody } from './servidor/fila.mjs';
import { sincronizarTodas, opPerfil } from './servidor/memoria.mjs';
import { trocarContas } from './servidor/troca.mjs';
import { live, sessionDetail } from './servidor/vivo.mjs';
import { refreshPlans, USAGE_EVERY_MS } from './servidor/uso.mjs';

export { hostPermitido };
export { relatorioDaLinha } from './servidor/fila.mjs';

// Porta explicita (--port ou CHAT_MONITOR_PORT) vale como esta; sem ela, escolhe uma livre por usuario (porta.mjs).
const PORTA_FIXA = Number(arg('port', process.env.CHAT_MONITOR_PORT || 0)) || null;
let PORT = PORTA_FIXA || PORTA_PADRAO;

// ---------- HTTP ----------

const INDEX = path.join(HERE, 'index.html');

function send(res, code, body, type = 'application/json; charset=utf-8') {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', 'http://x');
    const ra = req.socket.remoteAddress || '';
    const loopback = ra === '127.0.0.1' || ra === '::1' || ra === '::ffff:127.0.0.1';
    // contra DNS rebinding: só atende quem chama pelo nome local (e, no modo rede, pelo IP ou nome desta máquina).
    // Um site malicioso que aponta o domínio dele para 127.0.0.1 chega aqui com Host = domínio dele e é barrado.
    if (!hostPermitido(req.headers.host)) return send(res, 403, { error: 'Host não permitido' });
    if (TOKEN && !loopback && !tokenConfere(url.searchParams.get('k'))) return send(res, 401, 'Token inválido. Use a URL completa exibida no terminal.', 'text/plain; charset=utf-8');
    if (url.pathname === '/' || url.pathname === '/index.html') {
      return send(res, 200, await fsp.readFile(INDEX), 'text/html; charset=utf-8');
    }
    if (url.pathname === '/api/sessions') return send(res, 200, await scan());
    if (url.pathname === '/api/quem') return send(res, 200, { id: ID_SERVIDOR });
    if (url.pathname === '/api/live') return send(res, 200, await live());
    if (url.pathname === '/api/todos' && req.method === 'POST') {
      // Só aceita chamada local com JSON + cabeçalho próprio: um site aberto no navegador não consegue
      // mandar isso sem preflight de CORS (que este servidor não libera), então não cria afazeres por trás.
      if (!loopback || req.headers['x-chat-monitor'] !== '1' || !String(req.headers['content-type'] || '').startsWith('application/json')) {
        return send(res, 403, { error: 'Proibido' });
      }
      let op; try { op = JSON.parse(await readBody(req)); } catch { return send(res, 400, { error: 'JSON inválido' }); }
      const r = await applyTodoOp(op);
      return send(res, r.error ? 400 : 200, r);
    }
    if (url.pathname === '/api/contas/trocar' && req.method === 'POST') {
      // mesma proteção dos afazeres: só local, JSON e cabeçalho próprio (um site não manda isso sem preflight)
      if (!loopback || req.headers['x-chat-monitor'] !== '1' || !String(req.headers['content-type'] || '').startsWith('application/json')) {
        return send(res, 403, { error: 'Proibido' });
      }
      let body; try { body = JSON.parse((await readBody(req)) || '{}'); } catch { return send(res, 400, { error: 'JSON inválido' }); }
      const r = await trocarContas(body && typeof body.perfil === 'string' ? body.perfil : '');
      return send(res, r.error ? 409 : 200, r);
    }
    if (url.pathname === '/api/perfis' && req.method === 'POST') {
      // mesma proteção dos afazeres: só local, JSON e cabeçalho próprio (um site não manda isso sem preflight)
      if (!loopback || req.headers['x-chat-monitor'] !== '1' || !String(req.headers['content-type'] || '').startsWith('application/json')) {
        return send(res, 403, { error: 'Proibido' });
      }
      let body; try { body = JSON.parse((await readBody(req)) || '{}'); } catch { return send(res, 400, { error: 'JSON inválido' }); }
      let r;
      try { r = await opPerfil(body); } catch (e) {
        console.error('Contas:', e);
        r = { error: 'Não consegui alterar as contas (perfis.json). Veja o console do servidor.' };
      }
      return send(res, r.error ? 400 : 200, r);
    }
    if (url.pathname === '/api/session') {
      const d = await sessionDetail(url.searchParams.get('p') || '', url.searchParams.get('s') || '', url.searchParams.get('a') || '', url.searchParams.get('f') || '');
      return d ? send(res, 200, d) : send(res, 404, { error: 'Sessão não encontrada' });
    }
    send(res, 404, { error: 'Não encontrado' });
  } catch (e) {
    console.error(e);
    send(res, 500, { error: 'Erro interno ao ler os chats' });
  }
});

function aoSubir() {
  const q = TOKEN ? `/?k=${TOKEN}` : '/';
  console.log(`Painel de chats do Claude Code`);
  loadPerfis().then((ps) => { for (const p of ps) console.log(`  Lendo: ${p.nome} -> ${p.projectsDir} (últimos ${DAYS} dias)`); });
  sincronizarTodas();
  setInterval(sincronizarTodas, 10 * 60 * 1000).unref();
  console.log(`  Local: http://localhost:${PORT}${q}`);
  if (LAN) {
    for (const ifs of Object.values(os.networkInterfaces())) {
      for (const i of ifs || []) if (i.family === 'IPv4' && !i.internal) console.log(`  Rede:  http://${i.address}:${PORT}${q}`);
    }
  }
}

/** Tenta ouvir numa porta; resolve 'ok' ou 'ocupada' e rejeita em qualquer outro erro. */
function ouvirEm(porta) {
  return new Promise((resolve, reject) => {
    const falhou = (e) => { server.off('listening', subiu); if (e.code === 'EADDRINUSE') resolve('ocupada'); else reject(e); };
    const subiu = () => { server.off('error', falhou); resolve('ok'); };
    server.once('error', falhou);
    server.once('listening', subiu);
    server.listen(porta, LAN ? '0.0.0.0' : '127.0.0.1');
  });
}

async function iniciar() {
  const portas = PORTA_FIXA ? [PORTA_FIXA] : candidatas();
  for (const porta of portas) {
    PORT = porta;
    if ((await ouvirEm(porta)) === 'ok') {
      if (!PORTA_FIXA) gravarPorta(porta, ID_SERVIDOR);
      aoSubir();
      return;
    }
    // ocupada: se e o servidor deste usuario, ele ja esta rodando; se e de outro usuario ou programa, tenta a proxima
    const quem = await quemEstaNa(porta);
    if (quem === ID_SERVIDOR) {
      console.log(`Porta ${porta} ja em uso por este monitor: http://localhost:${porta}`);
      if (!PORTA_FIXA) gravarPorta(porta, ID_SERVIDOR);
      process.exit(0);
    }
    if (PORTA_FIXA) { console.log(`Porta ${porta} ja em uso por outro programa ou usuario. Use outra com --port.`); process.exit(1); }
    console.log(`Porta ${porta} ocupada por outro usuario ou programa; tentando a proxima.`);
  }
  console.log(`Nenhuma porta livre entre ${PORTA_PADRAO} e ${PORTA_PADRAO + PORTAS_TENTADAS - 1}.`);
  process.exit(1);
}

// Partida: uso do plano de cada conta (a cada USAGE_EVERY_MS) e depois o servidor.
refreshPlans();
setInterval(refreshPlans, USAGE_EVERY_MS).unref();
iniciar().catch((e) => { console.error('Nao consegui abrir o servidor:', e); process.exit(1); });
