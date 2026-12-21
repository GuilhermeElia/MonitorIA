// Teste do "terminou de verdade": copia o server.mjs para uma pasta temporaria com uma conta falsa
// e transcripts sinteticos, sobe numa porta livre e confere o status de cada cenario em /api/sessions.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';

const SRC = process.env.SRC || path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/(\w:)/, '$1')), '..', 'server.mjs');
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'cm-bg-'));
const claudeDir = path.join(base, 'conta');
const proj = path.join(claudeDir, 'projects', 'c--teste');
fs.mkdirSync(proj, { recursive: true });
fs.copyFileSync(SRC, path.join(base, 'server.mjs'));
fs.copyFileSync(path.join(path.dirname(SRC), 'config.mjs'), path.join(base, 'config.mjs')); // o servidor importa ./config.mjs
fs.copyFileSync(path.join(path.dirname(SRC), 'porta.mjs'), path.join(base, 'porta.mjs')); // idem
fs.cpSync(path.join(path.dirname(SRC), 'servidor'), path.join(base, 'servidor'), { recursive: true }); // modulos do servidor
fs.writeFileSync(path.join(base, 'perfis.json'), JSON.stringify({ perfis: [{ id: 't', nome: 'Teste', sigla: 'T', dir: claudeDir }] }));

const t0 = Date.now() - 10 * 60_000; // 10 min atras: fora da janela "recente", status vem so do conteudo
let n = 0;
const ts = () => new Date(t0 + (n++) * 1000).toISOString();
const user = (text) => ({ type: 'user', timestamp: ts(), cwd: 'C:\\teste', message: { role: 'user', content: text } });
const asst = (content, stop) => ({ type: 'assistant', timestamp: ts(), message: { id: 'm' + n, model: 'claude-x', role: 'assistant', content, stop_reason: stop } });
const toolUse = (id, name, input) => asst([{ type: 'tool_use', id, name, input }], 'tool_use');
const toolRes = (id, text, tur) => ({ type: 'user', timestamp: ts(), toolUseResult: tur, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: text }] } });
const endTurn = (text) => asst([{ type: 'text', text }], 'end_turn');
const notif = (taskId, status, summary) => user(`<task-notification>\n<task-id>${taskId}</task-id>\n<tool-use-id>x</tool-use-id>\n<status>${status}</status>\n<summary>${summary}</summary>\n</task-notification>`);
const agentLaunch = (tid, aid, desc) => [
  toolUse(tid, 'Agent', { description: desc, prompt: 'p', run_in_background: true }),
  toolRes(tid, `Async agent launched successfully.\nagentId: ${aid} (internal ID)`, { isAsync: true, status: 'async_launched', agentId: aid, description: desc }),
];
const cmdLaunch = (tid, bid) => [
  toolUse(tid, 'Bash', { command: 'sleep 100', run_in_background: true }),
  toolRes(tid, `Command running in background with ID: ${bid}. Output is being written to: x`, { stdout: '', stderr: '', interrupted: false, backgroundTaskId: bid }),
];

const cenarios = {
  // orquestrador lanca agente, responde e encerra o turno: NAO terminou
  'agente-rodando': [user('faz X'), ...agentLaunch('tu1', 'aaa1', 'dev implementa'), endTurn('Lancei o dev em segundo plano, aviso quando terminar.')],
  // agente avisou que terminou e o orquestrador respondeu: terminou
  'agente-terminou': [user('faz X'), ...agentLaunch('tu1', 'aaa2', 'dev'), endTurn('Lancei.'), notif('aaa2', 'completed', 'Agent "dev" finished'), endTurn('Pronto, o dev terminou.')],
  // agente falhou: tambem conta como fim
  'agente-falhou': [user('faz X'), ...agentLaunch('tu1', 'aaa3', 'dev'), endTurn('Lancei.'), notif('aaa3', 'failed', 'Agent "dev" failed'), endTurn('O dev falhou.')],
  // dois agentes, so um terminou: continua rodando
  'dois-agentes-um-ok': [user('faz X'), ...agentLaunch('tu1', 'b1', 'dev'), ...agentLaunch('tu2', 'b2', 'tester'), endTurn('Lancei dois.'), notif('b1', 'completed', 'ok'), endTurn('Um terminou, falta o outro.')],
  // comando em segundo plano (formato antigo sem toolUseResult): rodando
  'comando-rodando': [user('roda'), toolUse('tu1', 'PowerShell', { command: 'x', run_in_background: true }), toolRes('tu1', 'Command running in background with ID: c9zz. Output is being written to: y', null), endTurn('Rodando em segundo plano.')],
  'comando-terminou': [user('roda'), ...cmdLaunch('tu1', 'c1'), endTurn('Rodando.'), notif('c1', 'completed', 'Background command completed (exit code 0)'), endTurn('Terminou o comando.')],
  // evento de Monitor (sem <status>) nao encerra nada, e o Monitor nao segura o chat
  'so-monitor': [user('vigia'), toolUse('tu1', 'Monitor', { command: 'x' }), toolRes('tu1', 'Monitor started (task m1, expires in 10m)', { taskId: 'm1', timeoutMs: 600000 }), endTurn('Vigiando.')],
  // aviso enfileirado no meio de um turno (formato real): queue-operation + attachment.queued_command
  'aviso-enfileirado': [user('roda'), ...cmdLaunch('tu1', 'q1'), toolUse('tu2', 'Read', { file_path: 'x' }),
    { type: 'queue-operation', operation: 'enqueue', timestamp: ts(), content: '<task-notification>\n<task-id>q1</task-id>\n<tool-use-id>tu1</tool-use-id>\n<status>completed</status>\n<summary>Background command done</summary>\n</task-notification>' },
    { type: 'attachment', timestamp: ts(), attachment: { type: 'queued_command', prompt: '<task-notification>\n<task-id>q1</task-id>\n<status>completed</status>\n</task-notification>', commandMode: 'task-notification' } },
    toolRes('tu2', 'conteudo', null), endTurn('Pronto.')],
  // dois avisos na mesma linha: o regex nao pode misturar o id de um com o status do outro
  'dois-avisos-mesma-linha': [user('roda'), ...cmdLaunch('tu1', 'r1'), ...cmdLaunch('tu2', 'r2'), endTurn('Rodando dois.'),
    { type: 'queue-operation', operation: 'enqueue', timestamp: ts(), content: '<task-notification><task-id>r1</task-id><summary>evento</summary></task-notification> <task-notification><task-id>r2</task-id><status>completed</status></task-notification>' },
    endTurn('Um terminou.')],
  // bug real: comando comum cuja SAIDA contem o texto de lancamento (ex.: grep nos transcripts) nao e segundo plano
  'saida-cita-o-texto': [user('procura'), toolUse('tu1', 'Bash', { command: 'grep ...' }),
    toolRes('tu1', '[{"result": "Command running in background with ID: zz9. Output is being written to: x"}]', { stdout: '[{"result": "Command running in background with ID: zz9"}]', stderr: '', interrupted: false }),
    toolUse('tu2', 'Bash', { command: 'grep ...' }),
    toolRes('tu2', 'linha 1\nAsync agent launched successfully.\nagentId: zz8', { stdout: 'x', stderr: '', interrupted: false }),
    endTurn('Achei.')],
  // bug real: comando parado com TaskStop nao manda <task-notification>; o fim vem so no resultado do TaskStop
  'comando-parado-taskstop': [user('roda'), ...cmdLaunch('tu1', 's1'), endTurn('Rodando.'),
    toolUse('tu2', 'TaskStop', { task_id: 's1' }),
    toolRes('tu2', '{"message":"Successfully stopped task: s1 (sleep 100)","task_id":"s1","task_type":"local_bash"}', { message: 'Successfully stopped task: s1 (sleep 100)', task_id: 's1', task_type: 'local_bash' }),
    endTurn('Parei o comando.')],
  // agente parado com TaskStop, sem toolUseResult (o id vem do input da chamada)
  'agente-parado-taskstop': [user('faz'), ...agentLaunch('tu1', 's2', 'dev'), endTurn('Lancei.'),
    toolUse('tu2', 'TaskStop', { task_id: 's2' }), toolRes('tu2', '{"message":"Successfully stopped task: s2"}', null), endTurn('Parei o agente.')],
  // formato antigo: KillShell com shell_id
  'comando-parado-killshell': [user('roda'), ...cmdLaunch('tu1', 's3'), endTurn('Rodando.'),
    toolUse('tu2', 'KillShell', { shell_id: 's3' }), toolRes('tu2', 'Successfully killed shell: s3', null), endTurn('Parei.')],
  // parar falhou (ex.: id errado): o comando continua pendente
  'parar-falhou': [user('roda'), ...cmdLaunch('tu1', 's4'), endTurn('Rodando.'),
    toolUse('tu2', 'TaskStop', { task_id: 's4' }),
    { type: 'user', timestamp: ts(), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu2', content: 'No task found with ID: s4', is_error: true }] } },
    endTurn('Nao consegui parar.')],
  // chat normal sem nada em segundo plano
  'normal': [user('oi'), endTurn('oi!')],
};
for (const [nome, linhas] of Object.entries(cenarios)) {
  n = 0;
  fs.writeFileSync(path.join(proj, `${nome}.jsonl`), linhas.map((l) => JSON.stringify(l)).join('\n') + '\n');
}

const esperado = {
  'agente-rodando': ['working', /segundo plano: 1 agente$/],
  'agente-terminou': ['done'],
  'agente-falhou': ['done'],
  'dois-agentes-um-ok': ['working', /1 agente$/],
  'comando-rodando': ['working', /1 comando$/],
  'comando-terminou': ['done'],
  'so-monitor': ['done'],
  'aviso-enfileirado': ['done'],
  'dois-avisos-mesma-linha': ['working', /1 comando$/],
  'saida-cita-o-texto': ['done'],
  'comando-parado-taskstop': ['done'],
  'agente-parado-taskstop': ['done'],
  'comando-parado-killshell': ['done'],
  'parar-falhou': ['working', /1 comando$/],
  'normal': ['done'],
};

const port = 43000 + Math.floor(Math.random() * 1000);
const srv = spawn(process.execPath, [path.join(base, 'server.mjs'), '--port', String(port)], { stdio: ['ignore', 'pipe', 'pipe'] });
let log = ''; srv.stdout.on('data', (d) => { log += d; }); srv.stderr.on('data', (d) => { log += d; });
let data = null;
for (let i = 0; i < 40 && !data; i++) {
  await new Promise((r) => setTimeout(r, 250));
  try { data = await (await fetch(`http://127.0.0.1:${port}/api/sessions?days=30`)).json(); } catch { data = null; }
}
srv.kill();
if (!data) { console.log('servidor nao respondeu\n' + log); process.exit(1); }
const sessions = new Map();
for (const p of data.projects) for (const s of p.sessions) sessions.set(s.id, s);
let falhas = 0;
for (const [nome, [code, rx]] of Object.entries(esperado)) {
  const s = sessions.get(nome);
  const st = s && s.status;
  const ok = st && st.code === code && (!rx || rx.test(st.label));
  if (!ok) falhas++;
  console.log(`${ok ? 'OK  ' : 'FALHA'} ${nome.padEnd(20)} -> ${st ? `${st.code} / ${st.label}` : '(sessao nao encontrada)'}`);
}
fs.rmSync(base, { recursive: true, force: true });
console.log(falhas ? `\n${falhas} falha(s)` : '\ntodos os cenarios passaram');
process.exit(falhas ? 1 : 0);

