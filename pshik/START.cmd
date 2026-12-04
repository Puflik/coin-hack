@echo off
cd /d "%~dp0"
where node >nul 2>nul || if exist "%USERPROFILE%\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe" set "PATH=%USERPROFILE%\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin;%PATH%"
where node >nul 2>nul || (echo Install Node.js 24 and run again. & pause & exit /b 1)
if not exist "node_modules\ganache\package.json" (
  where pnpm >nul 2>nul
  if not errorlevel 1 (
    call pnpm install --frozen-lockfile
  ) else (
    echo pnpm not found - installing dependencies via npx ^(first run needs internet^)...
    call npx --yes pnpm@10.12.1 install --frozen-lockfile
  )
  if errorlevel 1 (pause & exit /b 1)
)
node scripts\build.mjs
if errorlevel 1 (pause & exit /b 1)
node scripts\local.mjs
pause
