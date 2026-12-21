// Constantes comuns do servidor do MonitorIA: argumentos de linha de comando e pastas.

import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { identidade } from '../porta.mjs';

export const args = process.argv.slice(2);
export const arg = (name, def) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : def;
};
export const LAN = args.includes('--lan');
export const DAYS = Number(arg('days', 3));
export const DEFAULT_DIR = path.join(os.homedir(), '.claude');
export const CLAUDE_DIR = process.env.CLAUDE_CONFIG_DIR || DEFAULT_DIR;
export const HERE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const ID_SERVIDOR = identidade(HERE);
