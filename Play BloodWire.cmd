@echo off
setlocal
cd /d "%~dp0"
node cli.mjs dev template --open
if errorlevel 1 pause
