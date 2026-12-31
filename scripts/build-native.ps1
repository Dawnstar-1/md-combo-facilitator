param(
    [string]$OutDir = ""
)

$ErrorActionPreference = "Stop"

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$RepoRoot = Split-Path -Parent $ScriptDir
$NativeDir = Join-Path $RepoRoot "native"

if ([string]::IsNullOrWhiteSpace($OutDir)) {
    $OutDir = $NativeDir
}

if (-not (Test-Path $OutDir)) {
    New-Item -ItemType Directory -Path $OutDir -Force | Out-Null
}

$CscCandidates = @(
    "C:\Windows\Microsoft.NET\Framework\v4.0.30319\csc.exe",
    "C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
)

$Csc = $CscCandidates | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $Csc) {
    Write-Error "ERROR: .NET Framework 4.x csc.exe not found."
    exit 1
}

Write-Host "Using compiler: $Csc"
Write-Host "Output directory: $OutDir"

$Targets = @(
    @{
        Name = "ocg_live_solver_v4_5.exe"
        Source = "OcgLiveSolverV4.cs"
        Platform = "x86"
    },
    @{
        Name = "ocg_going_second_v3_3.exe"
        Source = "OcgGoingSecondSolverV3.cs"
        Platform = "x86"
    },
    @{
        Name = "az_trainer.exe"
        Source = "AzTrainer.cs"
        Platform = "anycpu"
    },
    @{
        Name = "ocg_full_duel_arena_v1.exe"
        Source = "OcgFullDuelArena.cs"
        Platform = "x86"
    }
)

foreach ($t in $Targets) {
    $SrcPath = Join-Path $NativeDir $t.Source
    $OutPath = Join-Path $OutDir $t.Name
    if (-not (Test-Path $SrcPath)) {
        Write-Error "ERROR: Missing source file: $SrcPath"
        exit 1
    }
    Write-Host "Compiling $($t.Name) ($($t.Platform))..."
    & $Csc /nologo /optimize+ "/platform:$($t.Platform)" /r:System.Web.Extensions.dll "/out:$OutPath" $SrcPath
    if ($LASTEXITCODE -ne 0) {
        Write-Error "ERROR: Compilation failed for $($t.Name) (exit=$LASTEXITCODE)"
        exit $LASTEXITCODE
    }
    $Item = Get-Item $OutPath
    Write-Host ("  OK: {0} ({1:N1} KB)" -f $Item.FullName, ($Item.Length / 1KB))
}

Write-Host "All native binaries built successfully."
