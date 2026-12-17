@echo off
cd /d "%~dp0\native"
if not exist node_modules call npm install
npm start
