param([ValidateSet("model","chat")][string]$Mode)
$ErrorActionPreference='Stop'
$root=$PSScriptRoot
$base=$root
$allowed = @('LOCAL_LLM_API_KEY','LOCAL_LLM_URL','LOCAL_LLM_MODEL','LOCAL_LLM_CONCURRENCY','LOCAL_LLM_WAIT_SECONDS','LOCAL_LLM_DISABLE_THINKING','PSH_CHAT_TOKEN','QWEN_DIR','QWEN_MODEL','QWEN_CTX_SIZE','QWEN_PARALLEL','QWEN_MOE_CACHE_MIB')
foreach($line in Get-Content (Join-Path $base 'runtime.env')) {
 if($line -match '^([A-Z0-9_]+)=(.*)$' -and $allowed -contains $Matches[1]) { [Environment]::SetEnvironmentVariable($Matches[1],$Matches[2],'Process') }
}
$log=Join-Path $root 'logs'
$key=Join-Path $root 'chat-private\model.key'
if($Mode -eq 'model'){
  [IO.File]::WriteAllText($key,$env:LOCAL_LLM_API_KEY,(New-Object Text.UTF8Encoding($false)))
  $q=$env:QWEN_DIR
  $exe=Join-Path $q 'build-cuda\bin\Release\llama-server.exe'
  $argv=@('--model',$env:QWEN_MODEL,'--alias','pshik-qwen','--host','127.0.0.1','--port','8091','--ctx-size',$env:QWEN_CTX_SIZE,'--parallel',$env:QWEN_PARALLEL,'--n-gpu-layers','auto','--lazy-mode','auto','--cpu-moe','--moe-cache-mib',$env:QWEN_MOE_CACHE_MIB,'--cache-type-k','q4_0','--cache-type-v','q4_0','--flash-attn','on','--no-webui','--reasoning','off','--api-key-file',$key)
  $cwd=$q
} else {
  $exe=Join-Path $root '.venv\Scripts\python.exe'
  $cwd=Join-Path $root 'app'
  $env:HACK_COIN_ARBITER='local'
  $env:PSH_ARBITER_TOKEN=$env:PSH_CHAT_TOKEN
  Remove-Item Env:PSH_CHAT_TOKEN
  $env:HACK_COIN_API_TOKEN=[guid]::NewGuid().ToString('N')+[guid]::NewGuid().ToString('N')
  $env:HACK_COIN_DEMO_ADMIN_TOKEN=[guid]::NewGuid().ToString('N')+[guid]::NewGuid().ToString('N')
  $argv=@((Join-Path $root 'chat-pc.py'))
}
$p=Start-Process -FilePath $exe -WorkingDirectory $cwd -ArgumentList $argv -RedirectStandardOutput (Join-Path $log "$Mode-out.log") -RedirectStandardError (Join-Path $log "$Mode-err.log") -PassThru -WindowStyle Hidden
$p.WaitForExit()
exit $p.ExitCode
