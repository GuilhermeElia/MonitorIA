@echo off
rem Abre o painel de chats do Claude Code. Use "chat-monitor.cmd --lan" para acessar pelo celular.
cd /d "%~dp0"
start "" http://localhost:4317/
node server.mjs %*
