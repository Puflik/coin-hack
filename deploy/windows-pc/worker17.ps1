param([ValidateSet('arbiter','issuer','auditor')][string]$Role)
$ErrorActionPreference='Stop'
$base=$PSScriptRoot
$allowed = @('HACK_COIN_API_URL', $(switch($Role) { arbiter {'PSH_ARBITER_MCP_TOKEN'} issuer {'PSH_ISSUER_TOKEN'} auditor {'PSH_AUDITOR_TOKEN'} }))
foreach($line in Get-Content (Join-Path $base 'runtime.env')) {
 if($line -match '^([A-Z0-9_]+)=(.*)$' -and $allowed -contains $Matches[1]) { [Environment]::SetEnvironmentVariable($Matches[1],$Matches[2],'Process') }
}
$env:PSH_MCP_TOKEN = switch($Role) { arbiter {$env:PSH_ARBITER_MCP_TOKEN} issuer {$env:PSH_ISSUER_TOKEN} auditor {$env:PSH_AUDITOR_TOKEN} }

$env:PYTHONUTF8='1'
$interval=if($Role -eq 'auditor'){120}else{15}
Set-Location "$base\release-dec18"
$process=Start-Process "$base\.venv\Scripts\python.exe" -WorkingDirectory "$base\release-dec18" -ArgumentList '-B','-m','arbiter_demo.fastify',$Role,'--workers','3','--apply','--interval',$interval -RedirectStandardOutput "$base\logs\worker-$Role.log" -RedirectStandardError "$base\logs\worker-$Role-error.log" -PassThru -WindowStyle Hidden
$process.WaitForExit()
exit $process.ExitCode
