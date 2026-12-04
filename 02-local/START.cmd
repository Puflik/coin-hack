@echo off
cd /d "%~dp0"
where node >nul 2>nul || if exist "%USERPROFILE%\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe" set "PATH=%USERPROFILE%\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin;%PATH%"
where node >nul 2>nul || (echo Install Node.js 24 and run again. & pause & exit /b 1)
if not exist "node_modules\ganache\package.json" (
  call pnpm install --frozen-lockfile
  if errorlevel 1 (pause & exit /b 1)
)
node scripts\build.mjs
if errorlevel 1 (pause & exit /b 1)
node scripts\local.mjs
pause

