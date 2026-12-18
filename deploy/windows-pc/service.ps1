param([ValidateSet('fastify','proxy','telegram')][string]$Mode)
$ErrorActionPreference='Stop'
$base=$PSScriptRoot
$log=Join-Path $base 'logs'
$app=Join-Path $base 'release-dec18'
$node='C:\Program Files\nodejs\node.exe'
$py=Join-Path $base '.venv\Scripts\python.exe'
if($Mode -eq 'proxy'){ Set-Location $base; & $node proxy.mjs *>> (Join-Path $log 'proxy.log'); exit $LASTEXITCODE }
$botkeys='HACK_COIN_BACKEND','TELEGRAM_BOT_TOKEN','HACK_COIN_API_URL','HACK_COIN_API_TOKEN','PSH_TELEGRAM_ORIGIN','TELEGRAM_LOGIN_PORT','TELEGRAM_LOGIN_SECRET','PSH_TELEGRAM_LINK_TOKEN'
$serverkeys='DATABASE_URL','PSH_LOCAL_DATA','HACK_COIN_API_TOKEN','PSH_TELEGRAM_LINK_TOKEN','PSH_PUBLIC_ORIGIN','PORT','PSH_LISTEN','LOG_LEVEL','PSH_CHAT_URL','PSH_CHAT_TOKEN','PSH_ARBITER_MCP_TOKEN','PSH_ISSUER_TOKEN','PSH_AUDITOR_TOKEN'
$keys=if($Mode -eq 'telegram'){$botkeys}else{$serverkeys}
foreach($line in Get-Content (Join-Path $base 'runtime.env')){
 if($line -match '^([A-Z0-9_]+)=(.*)$' -and $keys -contains $Matches[1]){[Environment]::SetEnvironmentVariable($Matches[1],$Matches[2],'Process')}
}
if($Mode -eq 'telegram'){$env:TELEGRAM_LOCAL_RELAY='1'}
Set-Location $app
$env:PYTHONUTF8='1'
if($Mode -eq 'fastify'){
    $pg='C:\Program Files\PostgreSQL\17\bin'
    $data=Join-Path $base 'pgdata'
    & "$pg\pg_ctl.exe" status -D $data *> $null
    if($LASTEXITCODE -eq 3){ & "$pg\pg_ctl.exe" start -D $data -l (Join-Path $log 'postgres.log') -w -t 25 }
    if($LASTEXITCODE -ne 0){throw 'Postgres not ready'}
    if(!$env:PSH_LOCAL_DATA -or !(Test-Path "$env:PSH_LOCAL_DATA\chain-identity.json")){throw 'Chain unavailable'}
    $env:PSH_IMPORT_PYTHON=$py
    $env:PSH_REVIEW_MODE='roles'
    $env:PSH_ARBITER_URL=$null
    $process=Start-Process $node -WorkingDirectory $app -ArgumentList 'pshik/server/main.mjs' -RedirectStandardOutput "$log\fastify-dec18.log" -RedirectStandardError "$log\fastify-dec18-error.log" -PassThru -WindowStyle Hidden
}else{
    $process=Start-Process $py -WorkingDirectory $app -ArgumentList '-B','-m','tg_bot' -RedirectStandardOutput "$log\telegram-dec18-out.log" -RedirectStandardError "$log\telegram-dec18.log" -PassThru -WindowStyle Hidden
}
$process.WaitForExit()
exit $process.ExitCode
