[CmdletBinding()]
param(
    [Parameter(Mandatory)] [string] $BackupDirectory,
    [ValidatePattern('^[A-Za-z0-9_-]+$')] [string] $PgService = 'nexus-backup',
    [switch] $Plan
)

$ErrorActionPreference = 'Stop'
if (-not [System.IO.Path]::IsPathFullyQualified($BackupDirectory)) {
    throw 'Use an absolute backup directory on a protected drive.'
}
$destination = [System.IO.Path]::GetFullPath($BackupDirectory)
$workspace = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
$workspacePrefix = $workspace.TrimEnd([System.IO.Path]::DirectorySeparatorChar) + [System.IO.Path]::DirectorySeparatorChar
if ($destination.Equals($workspace, [System.StringComparison]::OrdinalIgnoreCase) -or
    $destination.StartsWith($workspacePrefix, [System.StringComparison]::OrdinalIgnoreCase)) {
    throw 'Keep database backups outside the source repository.'
}

if ($Plan) {
    Write-Output "Would save a custom PostgreSQL archive in $destination using the $PgService connection profile."
    return
}

$pgDump = Get-Command pg_dump -CommandType Application -ErrorAction Stop
$pgRestore = Get-Command pg_restore -CommandType Application -ErrorAction Stop
New-Item -ItemType Directory -Path $destination -Force | Out-Null
$label = [DateTime]::UtcNow.ToString('yyyyMMddTHHmmssZ')
$suffix = [Guid]::NewGuid().ToString('N').Substring(0, 8)
$archive = Join-Path $destination "nexus-ai-$label-$suffix.dump"
$staging = "$archive.partial"

try {
    & $pgDump.Source --no-password --format=custom "--dbname=service=$PgService" "--file=$staging"
    if ($LASTEXITCODE -ne 0) { throw 'PostgreSQL export failed. No backup was published.' }
    & $pgRestore.Source --list $staging | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'The exported archive could not be read. No backup was published.' }
    Move-Item -LiteralPath $staging -Destination $archive
    Write-Output "Verified backup archive: $archive"
} finally {
    if (Test-Path -LiteralPath $staging) { Remove-Item -LiteralPath $staging -Force }
}
