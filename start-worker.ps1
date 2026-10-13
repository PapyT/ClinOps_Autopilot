param([Alias("SetupHospital")][switch]$SetupOrganisation)
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
    throw 'Install and start Docker Desktop, then run this launcher again.'
}
docker info *> $null
if ($LASTEXITCODE -ne 0) { throw 'Start Docker Desktop and wait until its engine is running.' }
docker compose version *> $null
if ($LASTEXITCODE -ne 0) { throw 'Docker Compose is required. Update Docker Desktop.' }

$previousKey = $env:SUPABASE_SERVICE_ROLE_KEY
$code = 0
try {
    if (-not $previousKey) {
        $secret = Read-Host 'Paste the ClinOps Supabase service-role key (hidden)' -AsSecureString
        $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secret)
        try { $env:SUPABASE_SERVICE_ROLE_KEY = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer) }
        finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer); $secret.Dispose() }
    }
    if ([string]::IsNullOrWhiteSpace($env:SUPABASE_SERVICE_ROLE_KEY)) { throw 'The server key is required.' }
    # Forward locally configured hospital credentials without exposing their values in command arguments.
    $channelArgs = @()
    Get-ChildItem Env: | Where-Object { $_.Name -match '^CLINOPS_[A-F0-9]{32}_' } | ForEach-Object {
        $channelArgs += @('--env', $_.Name)
    }
    $channelArgs += @('--env', 'CLINOPS_MEDIA_HOSTS=lookaside.fbsbx.com,api.telegram.org')
    if ($env:CLINOPS_GATEWAY_HOSTS) { $channelArgs += @('--env', 'CLINOPS_GATEWAY_HOSTS') }
    if ($SetupOrganisation) {
        $organisation = Read-Host 'Organisation name'
        $city = Read-Host 'City'
        $adminName = Read-Host 'Administrator name'
        $login = Read-Host 'Administrator login name'
        if (-not $organisation -or -not $adminName -or -not $login) { throw 'Organisation, administrator and login names are required.' }
        docker compose -f compose.worker.yaml run --rm --build @channelArgs worker python -m portal.bootstrap --organisation "$organisation" --city "$city" --admin-name "$adminName" --login "$login"
    } else {
        Write-Host 'Worker running. Keep this window open during testing. Press Ctrl+C to stop.'
        docker compose -f compose.worker.yaml run --rm --build @channelArgs worker
    }
    $code = $LASTEXITCODE
} finally {
    $env:SUPABASE_SERVICE_ROLE_KEY = $previousKey
}
if ($code -ne 0) { throw "Worker command exited with code $code. Check the error above." }
