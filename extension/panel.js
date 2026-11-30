import { SERVER, poll } from './common.js';

const frame = document.getElementById('frame');
let online = null;

const visible = () => document.visibilityState === 'visible';

async function tick() {
  const data = await poll({ seen: visible() });
  const ok = !!data;
  if (ok !== online) {
    online = ok;
    document.body.classList.toggle('offline', !ok);
    // (re)carrega a tela quando o servidor volta
    if (ok) frame.src = `${SERVER}/?compact=1`;
  }
}

// botão "Comandar" da tela (iframe do servidor local) -> abre o claude.ai/code numa janelinha ao lado
window.addEventListener('message', (e) => {
  if (e.origin !== SERVER || !e.data || e.data.type !== 'open-command') return;
  chrome.runtime.sendMessage({ type: 'open-command' });
});

document.addEventListener('visibilitychange', () => { if (visible()) tick(); });
tick();
setInterval(tick, 4000);
