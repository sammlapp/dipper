# Prepare a GitHub Actions Windows runner for Azure Artifact Signing: install Microsoft's
# signing client, put signtool on PATH, and write a Tauri config overlay whose signCommand
# signs with them. Tauri then signs every file it bundles (see `tauri build --config`).
#
# The overlay is generated here rather than kept in tauri.conf.json so that local and
# unsigned builds never call the signing service.
#
# Requires AZURE_SIGNING_ENDPOINT, AZURE_SIGNING_ACCOUNT and AZURE_SIGNING_CERTIFICATE_PROFILE.
# The build step needs AZURE_CLIENT_ID, AZURE_TENANT_ID and AZURE_CLIENT_SECRET, which the
# signing client reads through its environment credential.
# Sets WINDOWS_SIGN_CONFIG to the path of the overlay for later steps.
$ErrorActionPreference = 'Stop'

$SigningClientVersion = '1.0.151'
$TimestampUrl = 'http://timestamp.acs.microsoft.com'

foreach ($name in 'AZURE_SIGNING_ENDPOINT', 'AZURE_SIGNING_ACCOUNT', 'AZURE_SIGNING_CERTIFICATE_PROFILE') {
    if (-not [Environment]::GetEnvironmentVariable($name)) {
        throw "$name is not set. Add it under Settings > Secrets and variables > Actions > Variables."
    }
}

$signingDir = Join-Path $env:RUNNER_TEMP 'artifact-signing'
nuget install Microsoft.ArtifactSigning.Client -Version $SigningClientVersion -ExcludeVersion -OutputDirectory $signingDir -NonInteractive
if ($LASTEXITCODE -ne 0) {
    throw "Failed to install Microsoft.ArtifactSigning.Client $SigningClientVersion"
}
$dlib = Join-Path $signingDir 'Microsoft.ArtifactSigning.Client\bin\x64\Azure.CodeSigning.Dlib.dll'

# signCommand calls signtool by name: its install path contains spaces, which do not survive
# the shell that runs the command for the NSIS uninstaller.
$signtool = Get-ChildItem "${env:ProgramFiles(x86)}\Windows Kits\10\bin\*\x64\signtool.exe" |
    Sort-Object { [version]$_.Directory.Parent.Name } |
    Select-Object -Last 1
if (-not $signtool) {
    throw 'signtool.exe not found in the Windows SDK'
}
$signtool.DirectoryName | Add-Content $env:GITHUB_PATH

$metadataPath = Join-Path $signingDir 'metadata.json'
@{
    Endpoint               = $env:AZURE_SIGNING_ENDPOINT
    CodeSigningAccountName = $env:AZURE_SIGNING_ACCOUNT
    CertificateProfileName = $env:AZURE_SIGNING_CERTIFICATE_PROFILE
    ExcludeCredentials     = @(
        'ManagedIdentityCredential',
        'WorkloadIdentityCredential',
        'SharedTokenCacheCredential',
        'VisualStudioCredential',
        'VisualStudioCodeCredential',
        'AzurePowerShellCredential',
        'AzureDeveloperCliCredential',
        'InteractiveBrowserCredential'
    )
} | ConvertTo-Json | Set-Content $metadataPath

# Only the NSIS installer is distributed, so skip the MSI: each file signed uses up quota.
$overlayPath = Join-Path $signingDir 'tauri.signing.conf.json'
@{
    bundle = @{
        targets = @('nsis')
        windows = @{
            signCommand = @{
                cmd  = 'signtool'
                args = @(
                    'sign', '/v', '/fd', 'SHA256', '/tr', $TimestampUrl, '/td', 'SHA256',
                    '/dlib', $dlib, '/dmdf', $metadataPath, '%1'
                )
            }
        }
    }
} | ConvertTo-Json -Depth 5 | Set-Content $overlayPath

"WINDOWS_SIGN_CONFIG=$overlayPath" | Add-Content $env:GITHUB_ENV
