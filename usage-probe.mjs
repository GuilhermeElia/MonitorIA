// Pede à CLI do Claude Code o uso do plano (sessão 5h / semana), pelo mesmo canal que a extensão do VS Code usa.
// Não manda mensagem para o modelo (sem custo). A autenticação fica com a própria CLI.
// Uso: node usage-probe.mjs  -> imprime o JSON da resposta
import { spawn } from 'node:child_process';

// configDir: pasta de configuração da conta (CLAUDE_CONFIG_DIR). null = conta padrão (~/.claude, sem a variável).
export function probeUsage({ timeoutMs = 25_000, configDir = null, exe = 'claude' } = {}) {
  return new Promise((resolve, reject) => {
    const env = { ...process.env, CLAUDE_CODE_ENTRYPOINT: 'chat-monitor' };
    if (configDir) env.CLAUDE_CONFIG_DIR = configDir; else delete env.CLAUDE_CONFIG_DIR;
    const child = spawn(exe, ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--no-session-persistence'], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      env,
    });
    const id = `usage-${Date.now()}`;
    let buf = '';
    let done = false;
    const finish = (err, val) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { child.stdin.end(); } catch { /* já fechado */ }
      setTimeout(() => { try { child.kill(); } catch { /* já saiu */ } }, 500);
      if (err) reject(err); else resolve(val);
    };
    const timer = setTimeout(() => finish(new Error('Tempo esgotado esperando a CLI')), timeoutMs);
    child.on('error', (e) => finish(e));
    child.on('exit', (code) => finish(new Error(`CLI saiu (código ${code}) sem responder`)));
    child.stdout.on('data', (d) => {
      buf += d.toString('utf8');
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        let o; try { o = JSON.parse(line); } catch { continue; }
        if (o.type === 'control_response' && o.response && o.response.request_id === id) {
          if (o.response.subtype === 'error') finish(new Error(o.response.error || 'erro da CLI'));
          else finish(null, o.response.response);
        }
      }
    });
    child.stdin.write(JSON.stringify({ type: 'control_request', request_id: id, request: { subtype: 'get_usage' } }) + '\n');
  });
}

if (process.argv[1] && process.argv[1].endsWith('usage-probe.mjs')) {
  probeUsage({ configDir: process.argv[2] || null }).then((r) => console.log(JSON.stringify(r, null, 2)), (e) => { console.error('Falhou:', e.message); process.exit(1); });
}
