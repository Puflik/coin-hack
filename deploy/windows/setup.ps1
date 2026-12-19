# Установка и запуск сервера «Пшик» (github.com/Puflik/coin-hack) с публичным адресом через Tailscale Funnel.
# Запускай двойным кликом по ЗАПУСК.bat. Скрипт можно запускать повторно, каждый шаг проверяет, сделан ли он уже.
# Значения из .env скрипт не печатает и в лог не пишет.
param([switch]$LibOnly)

$ErrorActionPreference = 'Continue'
$ProgressPreference = 'SilentlyContinue'
try {
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
} catch { }

$Root = $PSScriptRoot
$Repo = (Get-Item -LiteralPath $Root).Parent.Parent.FullName
$Log = Join-Path $Root 'setup-log.txt'
$EnvPath = Join-Path $Repo '.env'
$Utf8NoBom = New-Object System.Text.UTF8Encoding($false)
$ComposeBase = @('compose', '-f', 'compose.yaml', '-f', 'compose.agents.yaml', '-f', 'compose.public.yaml',
                 '--profile', 'telegram', '--profile', 'agent-workers')
$ProgramFilesDir = $env:ProgramFiles
if (-not $ProgramFilesDir) { $ProgramFilesDir = 'C:\Program Files' }
$DockerDesktopExe = [IO.Path]::Combine($ProgramFilesDir, 'Docker', 'Docker', 'Docker Desktop.exe')
$DockerProcesses = @('com.docker.backend', 'com.docker.proxy', 'wslrelay', 'vpnkit', 'docker')
$AgentKeys = @('PSH_CHAT_TOKEN', 'PSH_ARBITER_MCP_TOKEN', 'PSH_ISSUER_TOKEN', 'PSH_AUDITOR_TOKEN')
$TokenKeys = @('HACK_COIN_API_TOKEN', 'HACK_COIN_DEMO_ADMIN_TOKEN', 'PSH_ARBITER_TOKEN', 'PSH_TELEGRAM_LINK_TOKEN') + $AgentKeys
$RequiredKeys = @('HACK_COIN_ARBITER', 'TELEGRAM_BOT_TOKEN', 'PSH_ADMIN_LOGIN', 'PSH_ADMIN_PASSWORD', 'PSH_PUBLIC_ORIGIN') + $TokenKeys

# ---------- вспомогательные функции ----------

function Write-Log([string]$Text) {
    $stamp = Get-Date -Format 'yyyy-MM-dd HH:mm:ss'
    Add-Content -LiteralPath $Log -Value "[$stamp] $Text" -Encoding UTF8
}

function Say([string]$Text, [string]$Color = 'Gray') {
    Write-Host $Text -ForegroundColor $Color
    Write-Log $Text
}

function Finish([string]$Text) {
    Write-Host ''
    Write-Host $Text -ForegroundColor Yellow
    Write-Log "STOP: $Text"
    exit 2
}

function Update-PathFromRegistry {
    $machine = [Environment]::GetEnvironmentVariable('Path', 'Machine')
    $user = [Environment]::GetEnvironmentVariable('Path', 'User')
    if ($machine -or $user) { $env:Path = "$machine;$user" }
}

# Запускает программу, показывает вывод и пишет его в лог. Возвращает код выхода.
function Invoke-Logged([string]$Exe, [string[]]$ArgList, [string]$WorkDir, [switch]$Quiet) {
    Write-Log ("> $Exe " + ($ArgList -join ' '))
    if ($WorkDir) { Push-Location -LiteralPath $WorkDir }
    try {
        & $Exe @ArgList 2>&1 | ForEach-Object {
            $line = if ($_ -is [System.Management.Automation.ErrorRecord]) { $_.Exception.Message } else { "$_" }
            if (-not $Quiet) { Write-Host $line }
            Add-Content -LiteralPath $Log -Value $line -Encoding UTF8
        }
        $code = $LASTEXITCODE
    } finally {
        if ($WorkDir) { Pop-Location }
    }
    Write-Log "exit code $code"
    return $code
}

# То же, но открывает в браузере ссылки входа Tailscale, которые печатает сама программа.
function Invoke-WithTailscaleLinks([string]$Exe, [string[]]$ArgList) {
    Write-Log ("> $Exe " + ($ArgList -join ' '))
    $opened = @{}
    & $Exe @ArgList 2>&1 | ForEach-Object {
        $line = if ($_ -is [System.Management.Automation.ErrorRecord]) { $_.Exception.Message } else { "$_" }
        Write-Host $line
        Add-Content -LiteralPath $Log -Value $line -Encoding UTF8
        foreach ($m in [regex]::Matches($line, 'https://login\.tailscale\.com/[^\s"''<>]+')) {
            if (-not $opened.ContainsKey($m.Value)) {
                $opened[$m.Value] = $true
                Start-Process $m.Value
            }
        }
    }
    $code = $LASTEXITCODE
    Write-Log "exit code $code"
    return $code
}

function New-Secret {
    $bytes = New-Object byte[] 32
    $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
    $rng.GetBytes($bytes)
    $rng.Dispose()
    return -join ($bytes | ForEach-Object { $_.ToString('x2') })
}

# Читает .env. Если Блокнот сохранил файл с BOM или в UTF-16, пересохраняет в UTF-8 без BOM.
function Read-EnvFile([string]$Path) {
    $bytes = [IO.File]::ReadAllBytes($Path)
    $text = [IO.File]::ReadAllText($Path)
    $utf8Bom = $bytes.Length -ge 3 -and $bytes[0] -eq 0xEF -and $bytes[1] -eq 0xBB -and $bytes[2] -eq 0xBF
    $utf16 = $bytes.Length -ge 2 -and (($bytes[0] -eq 0xFF -and $bytes[1] -eq 0xFE) -or ($bytes[0] -eq 0xFE -and $bytes[1] -eq 0xFF))
    if ($utf8Bom -or $utf16) {
        [IO.File]::WriteAllText($Path, $text, $Utf8NoBom)
        Write-Log '.env пересохранён в UTF-8 без BOM'
    }
    return $text
}

function Get-EnvMap([string]$Text) {
    $map = New-Object System.Collections.Hashtable
    $dups = New-Object System.Collections.Generic.List[string]
    foreach ($raw in ($Text -split "`r?`n")) {
        $line = $raw.Trim()
        if ($line -eq '' -or $line.StartsWith('#')) { continue }
        if ($line -match '^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$') {
            $key = $Matches[1]
            $value = $Matches[2].Trim()
            if ($value.Length -ge 2 -and (($value.StartsWith('"') -and $value.EndsWith('"')) -or ($value.StartsWith("'") -and $value.EndsWith("'")))) {
                $value = $value.Substring(1, $value.Length - 2)
            }
            if ($map.ContainsKey($key)) { $dups.Add($key) }
            $map[$key] = $value
        }
    }
    return @{ Map = $map; Duplicates = $dups }
}

function Set-EnvValue([string]$Path, [string]$Key, [string]$Value) {
    $text = [IO.File]::ReadAllText($Path)
    $pattern = '(?m)^[ \t]*' + [regex]::Escape($Key) + '[ \t]*=[^\r\n]*'
    $replacement = ($Key + '=' + $Value).Replace('$', '$$')
    if ([regex]::IsMatch($text, $pattern)) {
        $text = [regex]::Replace($text, $pattern, $replacement)
    } else {
        if ($text.Length -gt 0 -and -not $text.EndsWith("`n")) { $text += "`r`n" }
        $text += "$Key=$Value`r`n"
    }
    [IO.File]::WriteAllText($Path, $text, $Utf8NoBom)
}

# Проверяет настройки. Возвращает список проблем с названиями ключей, без значений.
function Test-EnvMap($m) {
    $problems = New-Object System.Collections.Generic.List[string]
    foreach ($key in $RequiredKeys) {
        if (-not $m[$key]) { $problems.Add("нет значения $key") }
    }
    $mode = "$($m['HACK_COIN_ARBITER'])".ToLower()
    switch ($mode) {
        'gigachat' { if (-not $m['GIGACHAT_CREDENTIALS']) { $problems.Add('нет значения GIGACHAT_CREDENTIALS') } }
        'cloudru' { if (-not $m['CLOUDRU_API_KEY']) { $problems.Add('нет значения CLOUDRU_API_KEY') } }
        'local' { if (-not $m['LOCAL_LLM_URL']) { $problems.Add('нет значения LOCAL_LLM_URL') } }
        'stub' { }
        '' { }
        default { $problems.Add('HACK_COIN_ARBITER должен быть gigachat, cloudru, local или stub') }
    }
    foreach ($key in $TokenKeys) {
        if ($m[$key] -and $m[$key].Length -lt 32) { $problems.Add("$key короче 32 символов") }
    }
    $seen = New-Object System.Collections.Hashtable
    foreach ($key in $TokenKeys) {
        $value = $m[$key]
        if (-not $value) { continue }
        if ($seen.ContainsKey($value)) { $problems.Add("$key совпадает с $($seen[$value]), нужны разные значения") }
        else { $seen[$value] = $key }
    }
    if ($m['TELEGRAM_BOT_TOKEN'] -and $m['TELEGRAM_BOT_TOKEN'] -notmatch '^\d+:[A-Za-z0-9_-]{30,}$') {
        $problems.Add('TELEGRAM_BOT_TOKEN не похож на токен от BotFather')
    }
    if ($m['PSH_ADMIN_PASSWORD'] -and ($m['PSH_ADMIN_PASSWORD'].Length -lt 12 -or $m['PSH_ADMIN_PASSWORD'].Length -gt 128)) {
        $problems.Add('PSH_ADMIN_PASSWORD должен быть длиной от 12 до 128 символов')
    }
    return ,$problems
}

function Find-Tailscale {
    $cmd = Get-Command tailscale -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    $path = [IO.Path]::Combine($ProgramFilesDir, 'Tailscale', 'tailscale.exe')
    if (Test-Path -LiteralPath $path) { return $path }
    return $null
}

function Get-TailscaleStatus([string]$Exe) {
    $raw = (& $Exe status --json 2>$null | Out-String)
    if (-not $raw.Trim()) { return $null }
    try { return ($raw | ConvertFrom-Json) } catch { return $null }
}

# Запускает программу без окна и ждёт не дольше TimeoutSec. Возвращает код выхода, -999 при таймауте.
function Invoke-Hidden([string]$File, [string]$Arguments, [int]$TimeoutSec = 20) {
    try {
        $psi = New-Object System.Diagnostics.ProcessStartInfo
        $psi.FileName = $File
        $psi.Arguments = $Arguments
        $psi.UseShellExecute = $false
        $psi.RedirectStandardOutput = $true
        $psi.RedirectStandardError = $true
        $psi.CreateNoWindow = $true
        $proc = [System.Diagnostics.Process]::Start($psi)
        $null = $proc.StandardOutput.ReadToEndAsync()
        $null = $proc.StandardError.ReadToEndAsync()
        if (-not $proc.WaitForExit($TimeoutSec * 1000)) {
            try { $proc.Kill() } catch { }
            return -999
        }
        return $proc.ExitCode
    } catch {
        return -998
    }
}

# docker info с таймаутом: пока движок не поднят, команда может висеть бесконечно.
function Test-DockerReady([int]$TimeoutSec = 20) {
    $cmd = Get-Command docker -ErrorAction SilentlyContinue
    if (-not $cmd) { return $false }
    return ((Invoke-Hidden $cmd.Source 'info' $TimeoutSec) -eq 0)
}

function Test-WslInstalled {
    $win = $env:WINDIR
    if (-not $win) { $win = 'C:\Windows' }
    $wsl = [IO.Path]::Combine($win, 'System32', 'wsl.exe')
    if (-not (Test-Path -LiteralPath $wsl)) { return $false }
    $code = Invoke-Hidden $wsl '--version' 30
    Write-Log "wsl --version: код $code"
    return ($code -eq 0)
}

# Запускает PowerShell-код с правами администратора (окно UAC). Возвращает код выхода, -2 если отказались.
function Invoke-Elevated([string]$Inner) {
    $encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($Inner))
    try {
        $proc = Start-Process -FilePath 'powershell.exe' -Verb RunAs -Wait -PassThru `
            -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', $encoded)
        return $proc.ExitCode
    } catch {
        Write-Log ('UAC: ' + $_.Exception.Message)
        return -2
    }
}

function Install-Wsl {
    $logLiteral = $Log.Replace("'", "''")
    $inner = @"
Write-Host 'Устанавливаю WSL для Docker, это займёт пару минут. Окно закроется само.' -ForegroundColor Cyan
& wsl.exe --install --no-distribution
`$code = `$LASTEXITCODE
Add-Content -LiteralPath '$logLiteral' -Value ('[admin] wsl --install --no-distribution: код ' + `$code) -Encoding UTF8
Start-Sleep -Seconds 5
exit `$code
"@
    return (Invoke-Elevated $inner)
}

function Get-VmpState {
    # 1 = включён, 2 = выключен, 3 = отсутствует, -1 = не удалось узнать
    try {
        $feature = Get-CimInstance -ClassName Win32_OptionalFeature -Filter "Name='VirtualMachinePlatform'" -ErrorAction Stop
        if ($feature) { return [int]$feature.InstallState }
    } catch { }
    return -1
}

# Включает компонент Windows «Платформа виртуальной машины» с правами администратора (окно UAC).
function Enable-VirtualMachinePlatform {
    $logLiteral = $Log.Replace("'", "''")
    $inner = @"
`$ErrorActionPreference = 'Stop'
try {
    `$r = Enable-WindowsOptionalFeature -Online -FeatureName VirtualMachinePlatform -NoRestart
    Add-Content -LiteralPath '$logLiteral' -Value ('[admin] VirtualMachinePlatform включён, RestartNeeded=' + `$r.RestartNeeded) -Encoding UTF8
    exit 0
} catch {
    Add-Content -LiteralPath '$logLiteral' -Value ('[admin] ошибка: ' + `$_.Exception.Message) -Encoding UTF8
    exit 1
}
"@
    $encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($inner))
    try {
        $proc = Start-Process -FilePath 'powershell.exe' -Verb RunAs -Wait -PassThru `
            -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', $encoded)
        return $proc.ExitCode
    } catch {
        Write-Log ('UAC: ' + $_.Exception.Message)
        return -2
    }
}

function Get-PortOwner([int]$Port) {
    try {
        $conn = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction Stop | Select-Object -First 1
        $proc = Get-Process -Id $conn.OwningProcess -ErrorAction SilentlyContinue
        if ($proc) { return $proc.ProcessName }
        return "PID $($conn.OwningProcess)"
    } catch {
        return $null
    }
}

function Wait-Http([string]$Url, [int]$Seconds) {
    $deadline = (Get-Date).AddSeconds($Seconds)
    do {
        try {
            $response = Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec 10
            if ($response.StatusCode -ge 200 -and $response.StatusCode -lt 400) { return $response }
        } catch { }
        Start-Sleep -Seconds 5
    } while ((Get-Date) -lt $deadline)
    return $null
}

if ($LibOnly) { return }

# ---------- основной сценарий ----------

Write-Log '================ запуск setup.ps1 ================'
Say '=== Пшик: установка и запуск сервера ===' 'Cyan'
Write-Log ('Windows ' + [Environment]::OSVersion.Version + ', PowerShell ' + $PSVersionTable.PSVersion)

# 1. Программы: Docker Desktop, Tailscale
Update-PathFromRegistry
$missing = @()
if (-not (Get-Command docker -ErrorAction SilentlyContinue) -and -not (Test-Path -LiteralPath $DockerDesktopExe)) { $missing += 'Docker.DockerDesktop' }
if (-not (Find-Tailscale)) { $missing += 'Tailscale.Tailscale' }
Write-Log ('Не хватает программ: ' + ($(if ($missing.Count) { $missing -join ', ' } else { 'нет' })))
$dockerJustInstalled = $false
if ($missing.Count -gt 0) {
    if ((Read-Host "Установить через winget ($missing)? Введите YES") -cne 'YES') { Finish 'Установка отменена.' }
    if (-not (Get-Command winget -ErrorAction SilentlyContinue)) {
        Finish ('Не найден winget. Установи вручную: ' + ($missing -join ', ') + '. Потом снова запусти ЗАПУСК.bat.')
    }
    foreach ($id in $missing) {
        Say "Устанавливаю $id. Если Windows спросит разрешение, нажми «Да». Если winget спросит про условия, ответь Y." 'Cyan'
        & winget install --exact --id $id --source winget
        Write-Log "winget ${id}: код $LASTEXITCODE"
    }
    Update-PathFromRegistry
    if ($missing -contains 'Docker.DockerDesktop') { $dockerJustInstalled = $true }
}
$tsExe = Find-Tailscale
if (-not $tsExe) { Finish 'Tailscale не установился. Установи его с tailscale.com/download и снова запусти ЗАПУСК.bat.' }
Say 'Программы на месте.' 'Green'

# 3. Tailscale: вход и публичный адрес
$ts = Get-TailscaleStatus $tsExe
if (-not $ts -or $ts.BackendState -ne 'Running') {
    Say 'Нужно войти в Tailscale. Откроется браузер: войди (Google, Microsoft или GitHub) и подтверди это устройство.' 'Cyan'
    $null = Invoke-WithTailscaleLinks $tsExe @('up')
    Start-Sleep -Seconds 3
    $ts = Get-TailscaleStatus $tsExe
}
if (-not $ts -or $ts.BackendState -ne 'Running') {
    Finish 'Tailscale не подключён. Нажми на значок Tailscale возле часов, выбери Log in, войди и снова запусти ЗАПУСК.bat.'
}
$dnsName = ''
if ($ts.Self -and $ts.Self.DNSName) { $dnsName = "$($ts.Self.DNSName)".TrimEnd('.') }
if ($dnsName -notmatch '\.ts\.net$') {
    Start-Process 'https://login.tailscale.com/admin/dns'
    Finish 'В Tailscale выключен MagicDNS. На открывшейся странице включи MagicDNS и HTTPS Certificates, потом снова запусти ЗАПУСК.bat.'
}
$PublicOrigin = "https://$dnsName"
Say "Публичный адрес: $PublicOrigin" 'Green'

# 4. Настройки .env
if (-not (Test-Path -LiteralPath $EnvPath)) {
    Copy-Item -LiteralPath (Join-Path $Repo '.env.example') -Destination $EnvPath
    foreach ($key in ($TokenKeys + 'PSH_POSTGRES_PASSWORD')) { Set-EnvValue $EnvPath $key (New-Secret) }
    Set-EnvValue $EnvPath 'PSH_PUBLIC_ORIGIN' $PublicOrigin
    Start-Process -FilePath 'notepad.exe' -ArgumentList ('"' + $EnvPath + '"')
    Finish 'Открыл файл .env в Блокноте. Заполни данные администратора, Telegram и выбранной модели, сохрани (Ctrl+S), закрой Блокнот и снова запусти ЗАПУСК.bat.'
}
$parsed = Get-EnvMap (Read-EnvFile $EnvPath)
$envMap = $parsed.Map
if ($envMap['PSH_PUBLIC_ORIGIN'] -ne $PublicOrigin) {
    Set-EnvValue $EnvPath 'PSH_PUBLIC_ORIGIN' $PublicOrigin
    $envMap['PSH_PUBLIC_ORIGIN'] = $PublicOrigin
    Say 'Обновил PSH_PUBLIC_ORIGIN в .env.' 'Cyan'
}
if ($envMap['TELEGRAM_LOGIN_SECRET'] -and $envMap['PSH_TELEGRAM_ORIGIN'] -ne $PublicOrigin) {
    Set-EnvValue $EnvPath 'PSH_TELEGRAM_ORIGIN' $PublicOrigin
    $envMap['PSH_TELEGRAM_ORIGIN'] = $PublicOrigin
    Say 'Включил вход через Telegram: PSH_TELEGRAM_ORIGIN = публичный адрес.' 'Cyan'
}
if ($envMap['TELEGRAM_LOGIN_SECRET'] -and $envMap['TELEGRAM_LOGIN_SECRET'] -eq $envMap['TELEGRAM_BOT_TOKEN']) {
    Finish 'В TELEGRAM_LOGIN_SECRET вставлен токен бота. Нужен Client Secret из раздела Login Widget в BotFather, это другое значение.'
}
foreach ($key in $AgentKeys) {
    if (-not $envMap[$key]) {
        $value = New-Secret
        Set-EnvValue $EnvPath $key $value
        $envMap[$key] = $value
        Write-Log "$key создан"
    }
}
if ($parsed.Duplicates.Count -gt 0) {
    Say ('В .env есть повторы, берётся последнее значение: ' + (($parsed.Duplicates | Select-Object -Unique) -join ', ')) 'Yellow'
}
$problems = Test-EnvMap $envMap
if ($problems.Count -gt 0) {
    foreach ($p in $problems) { Say "  - $p" 'Red' }
    Start-Process -FilePath 'notepad.exe' -ArgumentList ('"' + $EnvPath + '"')
    Finish 'В .env не хватает настроек (список выше). Исправь в Блокноте, сохрани и снова запусти ЗАПУСК.bat.'
}
if (-not $envMap['PSH_POSTGRES_PASSWORD'] -or $envMap['PSH_POSTGRES_PASSWORD'] -eq 'pshik-dev') { Finish 'Укажи уникальный пароль PostgreSQL.' }
if ($envMap['FRONTEND_PORT'] -and $envMap['FRONTEND_PORT'] -ne '3000') { Finish 'Funnel требует FRONTEND_PORT=3000.' }
Say 'Настройки .env в порядке.' 'Green'
# 5. Docker
Update-PathFromRegistry
if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
    $dockerBin = [IO.Path]::Combine($ProgramFilesDir, 'Docker', 'Docker', 'resources', 'bin')
    if (Test-Path -LiteralPath $dockerBin) { $env:Path = "$dockerBin;$env:Path" }
}
Say 'Проверяю WSL...' 'Cyan'
if (-not (Test-WslInstalled)) {
    $wslMarker = Join-Path $Root 'wsl-installed.txt'
    $boot = (Get-CimInstance Win32_OperatingSystem).LastBootUpTime
    if ((Test-Path -LiteralPath $wslMarker) -and ((Get-Item -LiteralPath $wslMarker).LastWriteTime -gt $boot)) {
        Finish 'WSL уже поставлен, осталось перезагрузить ПК. Перезагрузи, открой Docker Desktop и снова запусти ЗАПУСК.bat.'
    }
    Say 'WSL не установлен, ставлю его (wsl --install). Windows спросит разрешение, нажми «Да».' 'Cyan'
    $code = Install-Wsl
    Write-Log "Install-Wsl: код $code"
    if ($code -eq -2) { Finish 'Без прав администратора WSL не поставить. Запусти ЗАПУСК.bat снова и в окне Windows нажми «Да».' }
    if (@(0, 3010, 1641, -2147021886) -notcontains $code) {
        Finish 'Не получилось установить WSL. Проверь setup-log.txt.'
    }
    Set-Content -LiteralPath $wslMarker -Value (Get-Date -Format o) -Encoding UTF8
    Finish 'WSL установлен. Перезагрузи компьютер, после перезагрузки открой Docker Desktop и снова запусти ЗАПУСК.bat.'
}
Say 'WSL на месте.' 'Green'
Say 'Проверяю компонент виртуализации Windows...' 'Cyan'
$vmp = Get-VmpState
    $cpu = Get-CimInstance Win32_Processor -ErrorAction SilentlyContinue | Select-Object -First 1
    $cs = Get-CimInstance Win32_ComputerSystem -ErrorAction SilentlyContinue
    Write-Log ("VirtualMachinePlatform=$vmp, VirtualizationFirmwareEnabled=$($cpu.VirtualizationFirmwareEnabled), HypervisorPresent=$($cs.HypervisorPresent)")
    if ($vmp -eq 3) { Finish 'В этой версии Windows нет компонента «Платформа виртуальной машины».' }
    if ($vmp -eq 2) {
        $marker = Join-Path $Root 'vmp-enabled.txt'
        $boot = (Get-CimInstance Win32_OperatingSystem).LastBootUpTime
        if ((Test-Path -LiteralPath $marker) -and ((Get-Item -LiteralPath $marker).LastWriteTime -gt $boot)) {
            Finish 'Компонент виртуализации уже включён, осталось перезагрузить ПК. Перезагрузи, открой Docker Desktop и снова запусти ЗАПУСК.bat.'
        }
        if ($cpu -and $cpu.VirtualizationFirmwareEnabled -eq $false -and -not $cs.HypervisorPresent) {
            Say 'Внимание: похоже, в BIOS выключена виртуализация (Intel VT-x или AMD SVM). Если после перезагрузки Docker не заработает, её нужно включить в BIOS.' 'Yellow'
        }
        Say 'Включаю компонент Windows «Платформа виртуальной машины» для Docker. Windows спросит разрешение, нажми «Да».' 'Cyan'
        $code = Enable-VirtualMachinePlatform
        Write-Log "Enable-VirtualMachinePlatform: код $code"
        if ($code -eq -2) { Finish 'Без прав администратора компонент не включить. Запусти ЗАПУСК.bat снова и в окне Windows нажми «Да».' }
        if ($code -ne 0) { Finish 'Не удалось включить компонент. Проверь setup-log.txt.' }
        Set-Content -LiteralPath $marker -Value (Get-Date -Format o) -Encoding UTF8
        Finish 'Компонент включён. Теперь перезагрузи компьютер, после перезагрузки открой Docker Desktop и снова запусти ЗАПУСК.bat.'
    }
if ($vmp -eq 1 -and $cs -and $cs.HypervisorPresent -eq $false) {
    if ($cpu -and $cpu.VirtualizationFirmwareEnabled -eq $false) {
        Finish 'В BIOS выключена виртуализация (Intel VT-x или AMD SVM). Включи её в BIOS, загрузи Windows и снова запусти ЗАПУСК.bat.'
    }
    $rebootMarker = Join-Path $Root 'reboot-requested.txt'
    $boot = (Get-CimInstance Win32_OperatingSystem).LastBootUpTime
    if ((Test-Path -LiteralPath $rebootMarker) -and ((Get-Item -LiteralPath $rebootMarker).LastWriteTime -lt $boot)) {
        Finish 'Компонент включён и ПК перезагружен, но гипервизор Windows не запустился. Проверь setup-log.txt.'
    }
    Set-Content -LiteralPath $rebootMarker -Value (Get-Date -Format o) -Encoding UTF8
    Finish 'Компонент виртуализации включён, но заработает только после перезагрузки. Перезагрузи ПК, после этого открой Docker Desktop и снова запусти ЗАПУСК.bat.'
}
Say 'Компонент виртуализации работает. Проверяю Docker...' 'Cyan'
if (-not (Test-DockerReady)) {
    if ($dockerJustInstalled) {
        Finish 'Docker Desktop установлен. Перезагрузи компьютер, открой Docker Desktop, нажми Accept в соглашении (вход в аккаунт можно пропустить), дождись надписи Engine running и снова запусти ЗАПУСК.bat.'
    }
    if (Test-Path -LiteralPath $DockerDesktopExe) {
        Say 'Запускаю Docker Desktop, жду до 4 минут...' 'Cyan'
        Start-Process -FilePath $DockerDesktopExe
        $deadline = (Get-Date).AddMinutes(4)
        while (-not (Test-DockerReady) -and (Get-Date) -lt $deadline) { Start-Sleep -Seconds 5 }
    }
}
if (-not (Test-DockerReady)) {
    Finish 'Docker не запущен. Открой Docker Desktop, прими соглашение (Accept), дождись надписи Engine running и снова запусти ЗАПУСК.bat. Если просит обновить WSL, соглашайся.'
}
$serverOs = (& docker version --format '{{.Server.Os}}' 2>$null | Out-String).Trim()
Write-Log "Docker server OS: $serverOs"
if ($serverOs -eq 'windows') {
    Finish 'Docker в режиме Windows-контейнеров. Правый клик по значку кита возле часов, Switch to Linux containers, потом снова запусти ЗАПУСК.bat.'
}
Say 'Docker работает.' 'Green'

# 6. Порты, если стек ещё не запущен
Push-Location -LiteralPath $Repo
$running = (& docker @ComposeBase ps --status running -q 2>$null | Out-String).Trim()
Pop-Location
if (-not $running) {
    $pgPort = 5432
    if ($envMap['PSH_POSTGRES_PORT']) { $pgPort = [int]$envMap['PSH_POSTGRES_PORT'] }
    $owner = Get-PortOwner $pgPort
    if ($owner -and $DockerProcesses -notcontains $owner) {
        $newPort = 55432
        while (Get-PortOwner $newPort) { $newPort++ }
        Set-EnvValue $EnvPath 'PSH_POSTGRES_PORT' "$newPort"
        Say "Порт $pgPort занят ($owner), база будет на порту $newPort." 'Yellow'
    }
    foreach ($port in @(3000, 4184)) {
        $owner = Get-PortOwner $port
        if ($owner -and $DockerProcesses -notcontains $owner) {
            Finish "Порт $port занят программой $owner. Закрой её и снова запусти ЗАПУСК.bat."
        }
    }
}

# 7. Сборка и запуск
$env:BUILDKIT_PROGRESS = 'plain'
Say 'Собираю и запускаю сервер. Первый раз это 5-15 минут, окно не закрывай.' 'Cyan'
$code = Invoke-Logged 'docker' ($ComposeBase + @('up', '-d', '--build')) $Repo
if ($code -ne 0) {
    $tail = (Get-Content -LiteralPath $Log -Tail 80 -Encoding UTF8) -join "`n"
    if ($tail -match 'registry-1\.docker\.io|auth\.docker\.io|403 Forbidden|TLS handshake timeout|i/o timeout') {
        Say 'Похоже, Docker Hub недоступен из сети.' 'Red'
    }
    Finish 'Сборка или запуск не удались. Проверь setup-log.txt.'
}

# 8. Проверка
Say 'Жду, пока всё поднимется...' 'Cyan'
$apiPort = 4184
if ($envMap['PSHIK_HOST_PORT']) { $apiPort = [int]$envMap['PSHIK_HOST_PORT'] }
$health = Wait-Http "http://127.0.0.1:$apiPort/health" 300
if ($health) { Say ('API: ' + $health.Content) 'Green' } else { Say 'API пока не ответил на /health.' 'Red' }
$site = Wait-Http 'http://127.0.0.1:3000/' 240
if ($site) { Say 'Сайт локально отвечает.' 'Green' } else { Say 'Сайт локально не ответил.' 'Red' }
if (-not $site -or -not $health) { Finish 'Проверь локальный сайт и API перед публикацией.' }
if ((Read-Host 'Открыть сайт и админку в интернете через Funnel? Введите YES') -cne 'YES') { Finish 'Настройки Funnel оставлены без изменений.' }
$funnel = (& $tsExe funnel status 2>&1 | Out-String)
if (-not ($funnel -match 'Funnel on' -and $funnel -match '127\.0\.0\.1:3000')) {
    Say 'Включаю публичный доступ (Funnel). Если откроется страница Tailscale, нажми Enable и вернись сюда.' 'Cyan'
    $null = Invoke-WithTailscaleLinks $tsExe @('funnel', '--bg', '3000')
    $funnel = (& $tsExe funnel status 2>&1 | Out-String)
}
Write-Log ("funnel status: " + ($funnel -replace '\s+', ' '))
if (-not ($funnel -match 'Funnel on' -and $funnel -match '127\.0\.0\.1:3000')) {
    Finish 'Funnel не включился. На странице Tailscale нажми Enable (если не открылась, значок Tailscale, Log in), потом снова запусти ЗАПУСК.bat.'
}
if ($envMap['TELEGRAM_LOGIN_SECRET']) {
    $funnel = (& $tsExe funnel status 2>&1 | Out-String)
    if ($funnel -notmatch '/telegram\s+proxy\s+http://127\.0\.0\.1:4185/telegram') {
        Say 'Направляю /telegram/ на вход через Telegram (Funnel)...' 'Cyan'
        $null = Invoke-WithTailscaleLinks $tsExe @('funnel', '--bg', '--set-path', '/telegram', 'http://127.0.0.1:4185/telegram')
        $funnel = (& $tsExe funnel status 2>&1 | Out-String)
        Write-Log ('funnel status: ' + ($funnel -replace '\s+', ' '))
    }
}

$public = Wait-Http "$PublicOrigin/" 120
if ($public) { Say 'Публичный адрес отвечает.' 'Green' } else { Say 'Публичный адрес пока не ответил (первый сертификат иногда выдаётся пару минут).' 'Yellow' }
$null = Invoke-Logged 'docker' ($ComposeBase + @('ps', '--format', 'table {{.Service}}\t{{.Status}}')) $Repo

Write-Host ''
if (-not $public) { Finish 'Проверь доступность Funnel.' }
Say "ГОТОВО. Сайт: $PublicOrigin" 'Green'
Say "Админка: $PublicOrigin/admin (логин и пароль из .env)" 'Green'
Write-Log 'DONE'
exit 0
