# A private, synthetic COM object with its own test-only GUID. This never
# registers Outlook.Application, starts Outlook, or accesses an Outlook profile.
$ErrorActionPreference = 'Stop'
Add-Type -Path (Join-Path $PSScriptRoot 'ClassicOutlookFixture.cs')
$cookie = [QuickFillTest.Server]::Start()
try {
    $output = cargo test --locked --manifest-path native/windows/Cargo.toml --bin quickfill-host -- classic::automation::synthetic_com_inbox --exact --ignored
    $exit = $LASTEXITCODE
    $output | Write-Output
    if ($exit -ne 0 -or ($output -join ' ') -notmatch '1 passed') { throw 'Synthetic Outlook COM check failed' }
} finally {
    [QuickFillTest.Server]::Stop($cookie)
}
