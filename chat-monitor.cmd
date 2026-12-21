@echo off
rem Sobe o servidor do monitor (o endereco aparece abaixo: a porta e escolhida por usuario). Use "chat-monitor.cmd --lan" para acessar pelo celular.
cd /d "%~dp0"
node server.mjs %*
