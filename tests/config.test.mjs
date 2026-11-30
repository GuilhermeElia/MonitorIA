// Testes do config.mjs: leitura do config.json, variáveis de ambiente e escolha do prompt da fila.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { lerConfig, arquivoDoPromptDaFila, expandHome, RAIZ_MONITOR } from '../config.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'monitoria-cfg-'));
const escrever = (dir, conteudo) => {
  const f = path.join(dir, 'config.json');
  fs.writeFileSync(f, typeof conteudo === 'string' ? conteudo : JSON.stringify(conteudo));
  return f;
};

test('sem config.json: fila desligada (projeto e arquivo nulos), sem erro', () => {
  const c = lerConfig({ file: path.join(tmp(), 'config.json'), env: {} });
  assert.equal(c.projeto, null);
  assert.equal(c.filaFile, null);
  assert.equal(c.erro, null);
  assert.equal(c.tarefaAgendada, 'Fila do Claude');
});

test('projeto com ~ vira caminho absoluto e a fila fica em tarefas/fila.md', () => {
  const home = tmp();
  const c = lerConfig({ file: escrever(tmp(), { projeto: '~/MeuProjeto' }), env: {}, home });
  assert.equal(c.projeto, path.join(home, 'MeuProjeto'));
  assert.equal(c.filaFile, path.join(home, 'MeuProjeto', 'tarefas', 'fila.md'));
  assert.equal(c.tarefaAgendada, 'MeuProjeto - fila do Claude');
});

test('tarefaAgendada do config.json tem prioridade sobre o padrão', () => {
  const c = lerConfig({ file: escrever(tmp(), { projeto: 'C:/x/Proj', tarefaAgendada: 'Minha tarefa' }), env: {} });
  assert.equal(c.tarefaAgendada, 'Minha tarefa');
});

test('config.json com BOM (salvo pelo Bloco de Notas) é lido', () => {
  const c = lerConfig({ file: escrever(tmp(), '\uFEFF{"projeto":"C:/x/ComBom"}'), env: {} });
  assert.equal(path.basename(c.projeto ?? ''), 'ComBom');
  assert.equal(c.erro, null);
});

test('MONITORIA_PROJETO e FILA_FILE têm prioridade sobre o config.json', () => {
  const home = tmp();
  const env = { MONITORIA_PROJETO: '~/Outro', FILA_FILE: '~/filas/f.md' };
  const c = lerConfig({ file: escrever(tmp(), { projeto: '~/MeuProjeto' }), env, home });
  assert.equal(c.projeto, path.join(home, 'Outro'));
  assert.equal(c.filaFile, path.join(home, 'filas', 'f.md'));
});

test('CHAT_MONITOR_FILA (nome antigo) ainda vale para o arquivo da fila', () => {
  const home = tmp();
  const c = lerConfig({ file: path.join(tmp(), 'nao-existe.json'), env: { CHAT_MONITOR_FILA: '~/f.md' }, home });
  assert.equal(c.filaFile, path.join(home, 'f.md'));
  assert.equal(c.projeto, null);
});

test('config.json inválido: avisa no erro e segue sem projeto', () => {
  const c = lerConfig({ file: escrever(tmp(), '{ isso não é json'), env: {} });
  assert.match(c.erro ?? '', /config\.json inválido/);
  assert.equal(c.projeto, null);
});

test('config.json que não é objeto: erro claro', () => {
  const c = lerConfig({ file: escrever(tmp(), '[1,2]'), env: {} });
  assert.match(c.erro ?? '', /objeto JSON/);
});

test('valores vazios ou não-texto são ignorados', () => {
  const c = lerConfig({ file: escrever(tmp(), { projeto: '   ', tarefaAgendada: 5 }), env: { MONITORIA_PROJETO: '' } });
  assert.equal(c.projeto, null);
  assert.equal(c.tarefaAgendada, 'Fila do Claude');
});

test('expandHome só troca o ~ do começo', () => {
  assert.equal(expandHome('~/a', 'H'), path.join('H') + '/a');
  assert.equal(expandHome('a/~/b', 'H'), 'a/~/b');
  assert.equal(expandHome('~', 'H'), 'H');
});

test('prompt da fila: o do projeto quando existe, senão o genérico do MonitorIA', () => {
  const proj = tmp();
  const generico = path.join(RAIZ_MONITOR, 'fila', 'prompt-fila.md');
  assert.equal(arquivoDoPromptDaFila(proj), generico);
  assert.equal(arquivoDoPromptDaFila(null), generico);
  assert.ok(fs.existsSync(generico), 'o prompt genérico precisa existir no repositório');
  fs.mkdirSync(path.join(proj, 'tarefas'));
  fs.writeFileSync(path.join(proj, 'tarefas', 'prompt-fila.md'), '# próprio');
  assert.equal(arquivoDoPromptDaFila(proj), path.join(proj, 'tarefas', 'prompt-fila.md'));
});
