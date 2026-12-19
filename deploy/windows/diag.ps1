$ErrorActionPreference = 'Continue'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$Root = $PSScriptRoot
$Repo = (Get-Item -LiteralPath $Root).Parent.Parent.FullName
$Out = Join-Path $Root 'diag-log.txt'
$c = @('compose', '-f', 'compose.yaml', '-f', 'compose.agents.yaml', '-f', 'compose.public.yaml', '--profile', 'telegram', '--profile', 'agent-workers')
Set-Location -LiteralPath $Repo
$lines = New-Object System.Collections.Generic.List[string]
function Run([string[]]$a) {
    $lines.Add('===== docker ' + ($a -join ' '))
    & docker @a 2>&1 | ForEach-Object {
        if ($_ -is [System.Management.Automation.ErrorRecord]) { $lines.Add($_.Exception.Message) } else { $lines.Add("$_") }
    }
}
Run ($c + @('ps', '-a', '--format', 'table {{.Service}}\t{{.Status}}'))
Run ($c + @('logs', '--tail', '120', '--no-color', '--timestamps', 'telegram'))
Run ($c + @('logs', '--tail', '40', '--no-color', 'pshik'))
[IO.File]::WriteAllLines($Out, $lines, (New-Object Text.UTF8Encoding($false)))
Write-Host 'Готово, лог сохранён в diag-log.txt. Можно закрыть окно.' -ForegroundColor Green
