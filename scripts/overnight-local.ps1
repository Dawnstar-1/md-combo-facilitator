# Crash-safe, wake-locked overnight local runner (~5.5-7h total on 6 workers)
# Windows PowerShell 5.1 compatible. Safe to stop anytime with Ctrl+C (sleep policy is restored in finally).
# Usage:
#   powershell -ExecutionPolicy Bypass -File scripts\overnight-local.ps1

$ErrorActionPreference = "Continue"
$RepoRoot = Resolve-Path (Join-Path $PSScriptRoot "..")
Set-Location $RepoRoot

$LogDir = Join-Path $RepoRoot "data\models"
if (-not (Test-Path $LogDir)) {
  New-Item -ItemType Directory -Path $LogDir -Force | Out-Null
}
$LogFile = Join-Path $LogDir "overnight-local.log"

Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class SleepGuard {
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

$Jobs = @(
  @{
    Name = "1/4 Deep Unchained Brew (unchained-s4-deep)"
    Est  = "~1.5-2h"
    Args = @(
      "scripts/brew-deck.mjs",
      "--core", "Unchained Soul of Shyama:2+,Unchained Twins - Sarama:1+,Unchained Twins - Rakea:1+,Unchained Twins - Aruha:1+,Unchained Soul Lord of Yama:1+,D/D/D Wave High King Caesar:1+,Reincarnation of the Unchained:2+",
      "--name", "unchained-s4-deep",
      "--fair-only", "--max-shells", "10",
      "--hands", "16", "--ms", "6000", "--fair-evo-rounds", "5", "--island-elites", "3",
      "--playoff-warmup-gens", "4", "--playoff-warmup-hands", "10", "--playoff-warmup-ms", "4500",
      "--benchmark-meta", "meta-dc-dec2026-unchained-fiendsmith,meta-mdm-dec2026-unchained-pure-impulse",
      "--threads", "6", "--workers", "6"
    )
  },
  @{
    Name = "2/4 Deep Synchron Brew (synchron-s4-deep)"
    Est  = "~2-2.5h"
    Args = @(
      "scripts/brew-deck.mjs",
      "--core", "Junk Synchron:1+,Junk Meister:1+,Synchro Fellowship:1+,Assault Synchron:1+,Junk Speeder:1+",
      "--name", "synchron-s4-deep",
      "--fair-only", "--max-shells", "10",
      "--hands", "16", "--ms", "7000", "--fair-evo-rounds", "5", "--island-elites", "3",
      "--playoff-warmup-gens", "4", "--playoff-warmup-hands", "10", "--playoff-warmup-ms", "4500",
      "--benchmark-meta", "meta-dc-dec2026-synchron-ftk",
      "--threads", "6", "--workers", "6"
    )
  },
  @{
    Name = "3/4 Fixed-Seed Scoreboard: Unchained (seed=20261229)"
    Est  = "~40-50m"
    Args = @(
      "scripts/benchmark-vs-meta.mjs",
      "--decks", "unchained-s4-deep-brew,unchained-s2-brew,meta-dc-dec2026-unchained-fiendsmith,meta-mdm-dec2026-unchained-pure-impulse",
      "--seed", "20261229", "--hands", "24", "--ms", "5000",
      "--warmup-gens", "3", "--warmup-hands", "8", "--warmup-ms", "4000",
      "--threads", "6", "--workers", "6",
      "--out", "data/models/overnight-scoreboard-unchained.md"
    )
  },
  @{
    Name = "4/4 Fixed-Seed Scoreboard: Synchron (seed=20261229)"
    Est  = "~35-45m"
    Args = @(
      "scripts/benchmark-vs-meta.mjs",
      "--decks", "synchron-s4-deep-brew,synchron-s2-brew,meta-dc-dec2026-synchron-ftk",
      "--seed", "20261229", "--hands", "24", "--ms", "5000",
      "--warmup-gens", "3", "--warmup-hands", "8", "--warmup-ms", "4000",
      "--threads", "6", "--workers", "6",
      "--out", "data/models/overnight-scoreboard-synchron.md"
    )
  }
)

$Results = @()
$SuiteStart = Get-Date

# ES_CONTINUOUS (0x80000000) | ES_SYSTEM_REQUIRED (0x00000001) — keeps system awake; screen may still turn off
[void][SleepGuard]::SetThreadExecutionState(0x80000001)
try {
  Write-Log "=== OVERNIGHT LOCAL RUNNER START (Wake-Lock ON, Log=$LogFile) ==="
  foreach ($job in $Jobs) {
    $jStart = Get-Date
    Write-Log ("--- START {0} (est. {1}) ---" -f $job.Name, $job.Est)
    Write-Log ("CMD: node " + ($job.Args -join " "))
    & node @($job.Args) 2>&1 | Tee-Object -FilePath $LogFile -Append
    $exitCode = $LASTEXITCODE
    $elapsedMin = [math]::Round(((Get-Date) - $jStart).TotalMinutes, 1)
    Write-Log ("--- END {0} | exit={1} | elapsed={2}m ---" -f $job.Name, $exitCode, $elapsedMin)
    $Results += [PSCustomObject]@{
      Job      = $job.Name
      ExitCode = $exitCode
      Minutes  = $elapsedMin
    }
  }

  $TotalMin = [math]::Round(((Get-Date) - $SuiteStart).TotalMinutes, 1)
  Write-Log "=== OVERNIGHT LOCAL RUNNER COMPLETE (total=${TotalMin}m) ==="
  Write-Host ""
  $Results | Format-Table -AutoSize
  ($Results | Format-Table -AutoSize | Out-String) | Add-Content -Path $LogFile -Encoding UTF8
}
finally {
  [void][SleepGuard]::SetThreadExecutionState(0x80000000)
  Write-Log "Wake-Lock released (normal Windows sleep policy restored)."
}
