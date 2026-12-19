@echo off
setlocal
cd /d "%~dp0"
node scripts/orbit-start.mjs --dev
