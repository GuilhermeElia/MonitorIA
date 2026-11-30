import { poll } from './common.js';

const WIN_KEY = 'panelWindowId';
const BOUNDS_KEY = 'panelBounds';

async function openFloating() {
  const { [WIN_KEY]: id } = await chrome.storage.session.get(WIN_KEY);
  if (typeof id === 'number') {
    try {
      await chrome.windows.update(id, { focused: true, state: 'normal' });
      return;
    } catch {
      // janela foi fechada: cria outra
    }
  }
  const { [BOUNDS_KEY]: saved } = await chrome.storage.local.get(BOUNDS_KEY);
  let bounds = saved;
  if (!bounds) {
    const w = 440, h = 760;
    let left, top;
    try {
      const cur = await chrome.windows.getLastFocused();
      if (typeof cur.left === 'number' && typeof cur.width === 'number') left = cur.left + cur.width - w - 16;
      if (typeof cur.top === 'number') top = cur.top + 80;
    } catch { /* sem janela focada: usa o padrão do Chrome */ }
    bounds = { width: w, height: h, left, top };
  }
  const win = await chrome.windows.create({ url: chrome.runtime.getURL('panel.html'), type: 'popup', focused: true, ...bounds });
  if (win && typeof win.id === 'number') await chrome.storage.session.set({ [WIN_KEY]: win.id });
}

const CMD_KEY = 'commandWindowId';
const CODE_URL = 'https://claude.ai/code';

// Janelinha do claude.ai/code (Remote Control), encostada à esquerda da janelinha de status.
async function openCommand() {
  const { [CMD_KEY]: id } = await chrome.storage.session.get(CMD_KEY);
  if (typeof id === 'number') {
    try { await chrome.windows.update(id, { focused: true, state: 'normal' }); return; } catch { /* fechada */ }
  }
  const w = 480, h = 760;
  let left, top;
  const { [WIN_KEY]: pid } = await chrome.storage.session.get(WIN_KEY);
  if (typeof pid === 'number') {
    try {
      const p = await chrome.windows.get(pid);
      if (typeof p.left === 'number') left = Math.max(0, p.left - w - 8);
      if (typeof p.top === 'number') top = p.top;
    } catch { /* sem janelinha de status */ }
  }
  const win = await chrome.windows.create({ url: CODE_URL, type: 'popup', focused: true, width: w, height: h, left, top });
  if (win && typeof win.id === 'number') await chrome.storage.session.set({ [CMD_KEY]: win.id });
}

chrome.runtime.onMessage.addListener((msg, sender) => {
  // só aceita pedidos das páginas da própria extensão
  if (sender.id !== chrome.runtime.id || !msg || msg.type !== 'open-command') return;
  openCommand();
});

chrome.action.onClicked.addListener(() => { openFloating(); });
chrome.notifications.onClicked.addListener((nid) => { chrome.notifications.clear(nid); openFloating(); });

chrome.windows.onBoundsChanged.addListener(async (win) => {
  const { [WIN_KEY]: id } = await chrome.storage.session.get(WIN_KEY);
  if (win.id !== id) return;
  await chrome.storage.local.set({ [BOUNDS_KEY]: { width: win.width, height: win.height, left: win.left, top: win.top } });
});
chrome.windows.onRemoved.addListener(async (wid) => {
  const { [WIN_KEY]: id } = await chrome.storage.session.get(WIN_KEY);
  if (wid === id) await chrome.storage.session.remove(WIN_KEY);
  const { [CMD_KEY]: cid } = await chrome.storage.session.get(CMD_KEY);
  if (wid === cid) await chrome.storage.session.remove(CMD_KEY);
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === 'sidepanel' && tab && typeof tab.windowId === 'number') {
    chrome.sidePanel.open({ windowId: tab.windowId });
  } else if (info.menuItemId === 'floating') {
    openFloating();
  } else if (info.menuItemId === 'command') {
    openCommand();
  }
});

function setup() {
  chrome.alarms.create('poll', { periodInMinutes: 0.5 });
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: 'floating', title: 'Abrir janelinha solta', contexts: ['action'] });
    chrome.contextMenus.create({ id: 'command', title: 'Comandar chats (claude.ai/code)', contexts: ['action'] });
    chrome.contextMenus.create({ id: 'sidepanel', title: 'Abrir no painel lateral do Chrome', contexts: ['action'] });
  });
  poll();
}
chrome.runtime.onInstalled.addListener(setup);
chrome.runtime.onStartup.addListener(setup);
chrome.alarms.onAlarm.addListener((a) => { if (a.name === 'poll') poll(); });
