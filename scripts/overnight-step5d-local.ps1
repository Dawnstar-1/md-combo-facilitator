# Crash-safe, wake-locked Step 5D Local Overnight Co-Training Runner (3 generations)
# Windows PowerShell 5.1 compatible. Disjoint seeds from Cloud step5d-cotrain so datasets can be pooled!
# NEVER overwrites data/models/universal-az-*.best.json.
# Safe to stop anytime with Ctrl+C (normal Windows sleep policy is restored in finally).
#
# Usage:
#   powershell -ExecutionPolicy Bypass -File scripts\overnight-step5d-local.ps1

$ErrorActionPreference = "Continue"
$RepoRoot = Resolve-Path (Join-Path $PSScriptRoot "..")
Set-Location $RepoRoot

$LogDir = Join-Path $RepoRoot "data\models"
if (-not (Test-Path $LogDir)) {
  New-Item -ItemType Directory -Path $LogDir -Force | Out-Null
}
$LogFile = Join-Path $LogDir "overnight-step5d-local.log"

Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class SleepGuard5D {
  [DllImport("kernel32.dll", CharSet = CharSet.Auto, SetLastError = true)]
  public static extern uint SetThreadExecutionState(uint esFlags);
}
"@ -ErrorAction SilentlyContinue

function Write-Log {
  param([string]$Message)
  $stamp = Get-Date -Format "yyyy-MM-dd HH:mm:ss"
  $line = "[$stamp] $Message"
  Write-Host $line
  Add-Content -Path $LogFile -Value $line -Encoding UTF8
}

function Read-Manifest {
  param([string]$Path)
  return (Get-Content -Path $Path -Raw | ConvertFrom-Json)
}

$ActiveG1 = "data/models/universal-az-g1.best.json"
$ActiveG2 = "data/models/universal-az-g2.best.json"
$ActiveReact = ""
$ActiveReactMode = "chokepoint"
$PrevFiltered = @()

$SuiteStart = Get-Date
[void][SleepGuard5D]::SetThreadExecutionState(0x80000001)
try {
  Write-Log "=== STEP 5D OVERNIGHT LOCAL CO-TRAINING START (Wake-Lock ON, Log=$LogFile) ==="

  $Gens = @(
    @{ Label = "local-gen1"; Duels = 128; Eps = "0.22"; Seed = 20279901; GateSeed = 20279501 },
    @{ Label = "local-gen2"; Duels = 128; Eps = "0.16"; Seed = 20289901; GateSeed = 20289501 },
    @{ Label = "local-gen3"; Duels = 160; Eps = "0.12"; Seed = 20299901; GateSeed = 20299501 }
  )

  foreach ($g in $Gens) {
    $lbl = $g.Label
    $dataDir = "data/models/step5d-$lbl-data"
    $outDir  = "data/models/step5d-$lbl"
    $colMd   = "data/models/step5d-$lbl-collect.md"

    # Collect
    $gStart = Get-Date
    Write-Log ("--- [{0}] COLLECT {1} duels (seed={2}, eps={3}, react={4}) ---" -f $lbl, $g.Duels, $g.Seed, $g.Eps, $ActiveReactMode)
    $colArgs = @(
      "scripts/run-real-solver-arena.mjs",
      "--duels", [string]$g.Duels,
      "--lanes", "2",
      "--threads-per-worker", "4",
      "--g1-ms", "5500",
      "--g1-recovery-ms", "3000",
      "--g2-ms", "2500",
      "--g3-ms", "2500",
      "--max-turns", "7",
      "--react-mode", $ActiveReactMode,
      "--explore-eps", $g.Eps,
      "--cf-budget", "4",
      "--seed", [string]$g.Seed,
      "--g1-model", $ActiveG1,
      "--g2-model", $ActiveG2,
      "--export-dir", $dataDir,
      "--out", $colMd
    )
    if ($ActiveReact -ne "") {
      $colArgs += @("--react-model", $ActiveReact)
    }
    & node @($colArgs) 2>&1 | Tee-Object -FilePath $LogFile -Append
    $cExit = $LASTEXITCODE
    $cMin = [math]::Round(((Get-Date) - $gStart).TotalMinutes, 1)
    Write-Log ("--- [{0}] COLLECT DONE | exit={1} | elapsed={2}m ---" -f $lbl, $cExit, $cMin)
    if ($cExit -ne 0) {
      Write-Log ("ABORT [{0}]: collection failed with exit={1}" -f $lbl, $cExit)
      break
    }

    # Train & Gate
    $tStart = Get-Date
    Write-Log ("--- [{0}] TRAIN & GATE (Meta=16 pairs, Unseen=12 pairs) ---" -f $lbl)
    $baseReactArg = if ($ActiveReact -ne "") { $ActiveReact } else { "fresh" }
    $tgArgs = @(
      "scripts/step5d-train-and-gate.mjs",
      "--label", $lbl,
      "--in-dirs", $dataDir,
      "--out-dir", $outDir,
      "--base-g1", $ActiveG1,
      "--base-g2", $ActiveG2,
      "--base-react", $baseReactArg,
      "--lanes", "2",
      "--threads-per-worker", "4",
      "--meta-pairs", "16",
      "--unseen-pairs", "12",
      "--eval-g1-ms", "4000",
      "--eval-g1-rec-ms", "2000",
      "--eval-g2-ms", "2000",
      "--eval-g3-ms", "2000",
      "--seed", [string]$g.GateSeed
    )
    if ($PrevFiltered.Count -gt 0) {
      $tgArgs += @("--replay-dirs", ($PrevFiltered -join ","), "--replay-frac", "0.5")
    }
    & node @($tgArgs) 2>&1 | Tee-Object -FilePath $LogFile -Append
    $tExit = $LASTEXITCODE
    $tMin = [math]::Round(((Get-Date) - $tStart).TotalMinutes, 1)
    Write-Log ("--- [{0}] TRAIN & GATE DONE | exit={1} | elapsed={2}m ---" -f $lbl, $tExit, $tMin)
    if ($tExit -ne 0) {
      Write-Log ("ABORT [{0}]: train-and-gate failed with exit={1}" -f $lbl, $tExit)
      break
    }

    $manifestPath = Join-Path $RepoRoot ($outDir + "\gate-manifest.json")
    if (Test-Path $manifestPath) {
      $m = Read-Manifest $manifestPath
      $ActiveG1 = [string]$m.activeG1
      $ActiveG2 = [string]$m.activeG2
      $ActiveReact = [string]$m.activeReact
      $ActiveReactMode = [string]$m.activeReactMode
      $PrevFiltered += ([string]$m.filteredDir)
      Write-Log ("[{0}] Active next gen: G1={1} | G2={2} | React={3} ({4})" -f $lbl, $ActiveG1, $ActiveG2, $(if ($ActiveReact) { $ActiveReact } else { "chokepoint" }), $ActiveReactMode)
    }
  }

  # Final 32-duel proof on fixed benchmark seed=20278001
  Write-Log ("--- [FINAL PROOF32] seed=20278001 | G1={0} | G2={1} | React={2} ({3}) ---" -f $ActiveG1, $ActiveG2, $(if ($ActiveReact) { $ActiveReact } else { "chokepoint" }), $ActiveReactMode)
  $pfArgs = @(
    "scripts/run-real-solver-arena.mjs",
    "--duels", "32",
    "--lanes", "2",
    "--threads-per-worker", "4",
    "--g1-ms", "5500",
    "--g1-recovery-ms", "3000",
    "--g2-ms", "2500",
    "--g3-ms", "2500",
    "--max-turns", "7",
    "--react-mode", $ActiveReactMode,
    "--seed", "20278001",
    "--g1-model", $ActiveG1,
    "--g2-model", $ActiveG2,
    "--out", "data/models/step5d-local-final-proof32.md"
  )
  if ($ActiveReact -ne "") {
    $pfArgs += @("--react-model", $ActiveReact)
  }
  & node @($pfArgs) 2>&1 | Tee-Object -FilePath $LogFile -Append

  $TotalMin = [math]::Round(((Get-Date) - $SuiteStart).TotalMinutes, 1)
  Write-Log "=== STEP 5D OVERNIGHT LOCAL CO-TRAINING COMPLETE (total=${TotalMin}m) ==="
}
finally {
  [void][SleepGuard5D]::SetThreadExecutionState(0x80000000)
  Write-Log "Wake-Lock released (normal Windows sleep policy restored)."
}
