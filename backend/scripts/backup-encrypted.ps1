[CmdletBinding(DefaultParameterSetName = 'Backup')]
param(
    [Parameter(Mandatory)] [string] $PgBin,
    [Parameter(Mandatory, ParameterSetName = 'Backup')] [string] $BackupDirectory,
    [Parameter(Mandatory, ParameterSetName = 'Backup')] [string] $ServiceFile,
    [Parameter(Mandatory, ParameterSetName = 'Backup')] [string] $CredentialFile,
    [Parameter(ParameterSetName = 'Backup')] [ValidatePattern('^[A-Za-z0-9_-]+$')] [string] $PgService = 'nexus-backup',
    [Parameter(Mandatory, ParameterSetName = 'Verify')] [string] $VerifyArchive
)

$ErrorActionPreference = 'Stop'
if ($PSVersionTable.PSEdition -eq 'Desktop') {
    Add-Type -AssemblyName System.Security
} else {
    Add-Type -AssemblyName System.Security.Cryptography.ProtectedData
}
$scope = [System.Security.Cryptography.DataProtectionScope]::CurrentUser

function Start-PgProcess([string] $Executable, [string[]] $Arguments, [switch] $InputPipe, [hashtable] $Environment) {
    $start = [Diagnostics.ProcessStartInfo]::new((Join-Path $PgBin $Executable))
    $start.UseShellExecute = $false
    $start.CreateNoWindow = $true
    $start.RedirectStandardInput = $InputPipe.IsPresent
    $start.RedirectStandardOutput = $true
    $start.RedirectStandardError = $true
    # These arguments contain only fixed switches and the validated service name.
    $start.Arguments = $Arguments -join ' '
    foreach ($pair in $Environment.GetEnumerator()) { $start.EnvironmentVariables[$pair.Key] = $pair.Value }
    return [Diagnostics.Process]::Start($start)
}

function Test-Archive([byte[]] $Archive) {
    if ($Archive.Length -eq 0) { throw 'Archive is empty.' }
    # --list can close stdin as soon as it reads the table of contents.
    # Rendering the full archive to the Windows null device exercises every data block.
    $process = Start-PgProcess 'pg_restore.exe' @('--file=NUL', '--exit-on-error') -InputPipe -Environment @{}
    try {
        $discarded = $process.StandardOutput.ReadToEndAsync()
        $diagnostic = $process.StandardError.ReadToEndAsync()
        $process.StandardInput.BaseStream.Write($Archive, 0, $Archive.Length)
        $process.StandardInput.Close()
        $process.WaitForExit()
        $null = $discarded.GetAwaiter().GetResult()
        if ($process.ExitCode -ne 0) {
            throw "pg_restore could not read the archive: $($diagnostic.GetAwaiter().GetResult().Trim())"
        }
    } finally { $process.Dispose() }
}

if ($PSCmdlet.ParameterSetName -eq 'Verify') {
    $archive = [Security.Cryptography.ProtectedData]::Unprotect([IO.File]::ReadAllBytes($VerifyArchive), $null, $scope)
    try { Test-Archive $archive }
    finally { [Array]::Clear($archive, 0, $archive.Length) }
    Write-Output 'Verified encrypted PostgreSQL archive.'
    return
}

$destination = (Resolve-Path -LiteralPath $BackupDirectory).Path
$workspace = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../..')).Path.TrimEnd('\', '/')
if ($destination -eq $workspace -or $destination.StartsWith($workspace + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) {
    throw 'Keep encrypted backups outside the working repository.'
}
if ([IO.File]::GetAttributes($destination) -band [IO.FileAttributes]::ReparsePoint) {
    throw 'The backup destination must be a local directory rather than a symlink or junction.'
}

$passwordBytes = [Security.Cryptography.ProtectedData]::Unprotect([IO.File]::ReadAllBytes($CredentialFile), $null, $scope)
$output = [IO.MemoryStream]::new()
try {
    $process = Start-PgProcess 'pg_dump.exe' @('--no-password', '--format=custom', "--dbname=service=$PgService") -Environment @{
        PGSERVICEFILE = (Resolve-Path -LiteralPath $ServiceFile).Path
        PGPASSWORD = [Text.Encoding]::UTF8.GetString($passwordBytes)
    }
    try {
        $diagnostic = $process.StandardError.ReadToEndAsync()
        $process.StandardOutput.BaseStream.CopyTo($output)
        $process.WaitForExit()
        if ($process.ExitCode -ne 0) { throw "PostgreSQL export failed: $($diagnostic.GetAwaiter().GetResult().Trim())" }
    } finally { $process.Dispose() }

    $archive = $output.ToArray()
    try {
        Test-Archive $archive
        $encrypted = [Security.Cryptography.ProtectedData]::Protect($archive, $null, $scope)
    } finally { [Array]::Clear($archive, 0, $archive.Length) }

    $timestamp = [DateTime]::UtcNow.ToString('yyyyMMddTHHmmssZ')
    $id = [Guid]::NewGuid().ToString('N').Substring(0, 8)
    $target = Join-Path $destination "nexus-ai-$timestamp-$id.dump.dpapi"
    $partial = "$target.partial"
    try {
        [IO.File]::WriteAllBytes($partial, $encrypted)
        Move-Item -LiteralPath $partial -Destination $target
    } finally {
        if (Test-Path -LiteralPath $partial) { Remove-Item -LiteralPath $partial }
    }
    Write-Output "Verified encrypted PostgreSQL archive: $target"
} finally {
    [Array]::Clear($passwordBytes, 0, $passwordBytes.Length)
    $buffer = $output.GetBuffer()
    [Array]::Clear($buffer, 0, $buffer.Length)
    $output.Dispose()
}
