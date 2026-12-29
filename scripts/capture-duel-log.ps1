# Master Duel — Automatic Duel Log Scroller & Screenshot Stitcher
# Open a Duel Replay (or end of match) in Master Duel with the right-hand Duel Log panel open,
# then run this script in PowerShell. It scrolls to the top, captures every frame, and stops automatically!
#
# Usage:
#   powershell -ExecutionPolicy Bypass -File scripts\capture-duel-log.ps1
#   powershell -ExecutionPolicy Bypass -File scripts\capture-duel-log.ps1 -Name "13int_through_ash" -Direction up

param(
    [string]$Name = "",
    [ValidateSet("up", "down")]
    [string]$Direction = "up",
    [int]$ScrollNotches = 12,     # ~70% page jump per step (fast + safe overlap for deduplication)
    [int]$DelayMs = 300,          # Wait for Unity smooth scroll to settle
    [int]$MaxFrames = 120         # Safety cap — stops automatically at top/bottom (or press Q)
)

Add-Type -AssemblyName System.Windows.Forms, System.Drawing

Add-Type @"
using System;
using System.Runtime.InteropServices;

public static class MdWin32 {
    [StructLayout(LayoutKind.Sequential)]
    public struct RECT { public int Left, Top, Right, Bottom; }

    [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
    [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
    [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, int dx, int dy, int dwData, UIntPtr dwExtraInfo);

    public const uint MOUSEEVENTF_WHEEL = 0x0800;
}
"@

[MdWin32]::SetProcessDPIAware() | Out-Null

# Locate Master Duel window
$mdProc = Get-Process -Name "masterduel" -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero } | Select-Object -First 1
if (-not $mdProc) {
    Write-Host "ERROR: Master Duel window not found! Make sure Master Duel is open with the Duel Log panel visible." -ForegroundColor Red
    exit 1
}

$hwnd = $mdProc.MainWindowHandle
$ts = Get-Date -Format "yyyyMMdd_HHmmss"
$folderName = if ($Name) { "${Name}_${ts}" } else { "log_${ts}" }
$root = Split-Path -Parent $PSScriptRoot
$outDir = Join-Path $root "data\replays\$folderName"
New-Item -ItemType Directory -Force -Path $outDir | Out-Null

Write-Host "=== MASTER DUEL LOG AUTO-CAPTURER ===" -ForegroundColor Cyan
Write-Host "Target folder: $outDir"
Write-Host "Focusing Master Duel in 2 seconds... (Don't move your mouse!)" -ForegroundColor Yellow
Start-Sleep -Seconds 2

[MdWin32]::ShowWindow($hwnd, 9) | Out-Null # SW_RESTORE
[MdWin32]::SetForegroundWindow($hwnd) | Out-Null
Start-Sleep -Milliseconds 400

$rect = New-Object MdWin32+RECT
[MdWin32]::GetWindowRect($hwnd, [ref]$rect) | Out-Null
$winW = $rect.Right - $rect.Left
$winH = $rect.Bottom - $rect.Top

if ($winW -lt 400 -or $winH -lt 300) {
    Write-Host "ERROR: Master Duel window appears minimized ($winW x $winH). Restore it first!" -ForegroundColor Red
    exit 1
}

# Tight crop to Master Duel's right-hand Duel Log panel (zero background motion interference!)
$logX = $rect.Left + [int]($winW * 0.815)
$logY = $rect.Top  + [int]($winH * 0.115)
$logW = [int]($winW * 0.175)
$logH = [int]($winH * 0.780)

# Place cursor in the middle of the Duel Log panel so wheel events scroll it
$cursorX = $logX + [int]($logW * 0.50)
$cursorY = $logY + [int]($logH * 0.50)
[MdWin32]::SetCursorPos($cursorX, $cursorY) | Out-Null
Start-Sleep -Milliseconds 200

function Capture-LogRegion([int]$x, [int]$y, [int]$w, [int]$h) {
    $bmp = New-Object System.Drawing.Bitmap($w, $h)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.CopyFromScreen($x, $y, 0, 0, (New-Object System.Drawing.Size($w, $h)))
    $g.Dispose()
    return $bmp
}

function Compare-Bitmaps([System.Drawing.Bitmap]$a, [System.Drawing.Bitmap]$b) {
    if ($null -eq $a -or $null -eq $b) { return 1.0 }
    # Sample interior text/card column (12%..86% W, 8%..92% H) with high delta (>80)
    # so semi-transparent background field animations & card foil shimmer stay well below 5%
    $x0 = [int]($a.Width * 0.12);  $x1 = [int]($a.Width * 0.86)
    $y0 = [int]($a.Height * 0.08); $y1 = [int]($a.Height * 0.92)
    $stepX = [Math]::Max(4, [int](($x1 - $x0) / 36))
    $stepY = [Math]::Max(4, [int](($y1 - $y0) / 56))
    $diff = 0; $total = 0
    for ($yy = $y0; $yy -lt $y1; $yy += $stepY) {
        for ($xx = $x0; $xx -lt $x1; $xx += $stepX) {
            $pa = $a.GetPixel($xx, $yy)
            $pb = $b.GetPixel($xx, $yy)
            $d = [Math]::Abs([int]$pa.R - [int]$pb.R) + [Math]::Abs([int]$pa.G - [int]$pb.G) + [Math]::Abs([int]$pa.B - [int]$pb.B)
            if ($d -gt 80) { $diff++ }
            $total++
        }
    }
    if ($total -eq 0) { return 1.0 }
    return [double]$diff / [double]$total
}

$frames = New-Object System.Collections.Generic.List[string]
$prevBmp = $null
$sameCount = 0

Write-Host "Capturing Duel Log ($logW x $logH) scrolling $Direction (stops <5% diff x3 or Q)..." -ForegroundColor Green

$i = 0
while ($true) {
    $i++
    if ($MaxFrames -gt 0 -and $i -gt $MaxFrames) {
        Write-Host "Reached safety -MaxFrames limit ($MaxFrames). Stopping." -ForegroundColor Yellow
        break
    }
    if ([Console]::KeyAvailable) {
        $k = [Console]::ReadKey($true)
        if ($k.Key -eq [ConsoleKey]::Q -or $k.Key -eq [ConsoleKey]::Escape) {
            Write-Host "Manual stop ($($k.Key)) pressed. Finishing capture..." -ForegroundColor Yellow
            break
        }
    }

    $bmp = Capture-LogRegion $logX $logY $logW $logH
    if ($null -ne $prevBmp) {
        $change = Compare-Bitmaps $prevBmp $bmp
        if ($change -lt 0.05) {
            $sameCount++
            $bmp.Dispose()
            Write-Host ("  End check {0}/3 (diff={1:P1})" -f $sameCount, $change) -ForegroundColor DarkYellow
            if ($sameCount -ge 3) {
                Write-Host "Reached the $(if ($Direction -eq 'up') { 'TOP' } else { 'BOTTOM' }) of the Duel Log! Stopping." -ForegroundColor Cyan
                break
            }
        } else {
            $sameCount = 0
            $fPath = Join-Path $outDir ("frame_{0:D4}.png" -f ($frames.Count + 1))
            $bmp.Save($fPath, [System.Drawing.Imaging.ImageFormat]::Png)
            $frames.Add($fPath)
            $prevBmp.Dispose()
            $prevBmp = $bmp
            Write-Host ("  Saved frame_{0:D4}.png (diff={1:P1})" -f $frames.Count, $change)
        }
    } else {
        $fPath = Join-Path $outDir "frame_0001.png"
        $bmp.Save($fPath, [System.Drawing.Imaging.ImageFormat]::Png)
        $frames.Add($fPath)
        $prevBmp = $bmp
        Write-Host "  Saved frame_0001.png (initial)"
    }

    # Send multiple individual wheel clicks (Unity clamps a single large wheel delta!)
    [MdWin32]::SetCursorPos($cursorX, $cursorY) | Out-Null
    $singleClick = if ($Direction -eq "up") { 120 } else { -120 }
    for ($sc = 0; $sc -lt $ScrollNotches; $sc++) {
        [MdWin32]::mouse_event([MdWin32]::MOUSEEVENTF_WHEEL, 0, 0, $singleClick, [UIntPtr]::Zero)
        Start-Sleep -Milliseconds 18
    }
    Start-Sleep -Milliseconds $DelayMs
}

if ($null -ne $prevBmp) { $prevBmp.Dispose() }

# Build a compact side-by-side contact sheet (4 columns per row) in chronological order (top-to-bottom of log)
if ($frames.Count -gt 0) {
    $ordered = $frames.ToArray()
    if ($Direction -eq "up") { [Array]::Reverse($ordered) }
    $sheetPath = Join-Path $outDir "duel_log_sheet.png"
    try {
        $cols = [Math]::Min(4, $ordered.Length)
        $rows = [int][Math]::Ceiling($ordered.Length / [double]$cols)
        $scale = 0.65
        if (($rows * [int]($logH * $scale)) -gt 24000) {
            $scale = [Math]::Max(0.20, 24000.0 / ($rows * [double]$logH))
        }
        $thumbW = [Math]::Max(40, [int]($logW * $scale))
        $thumbH = [Math]::Max(40, [int]($logH * $scale))
        $sheet = New-Object System.Drawing.Bitmap(($cols * $thumbW), ($rows * $thumbH))
        $sg = [System.Drawing.Graphics]::FromImage($sheet)
        $sg.Clear([System.Drawing.Color]::Black)
        for ($idx = 0; $idx -lt $ordered.Length; $idx++) {
            $img = [System.Drawing.Image]::FromFile($ordered[$idx])
            $cx = ($idx % $cols) * $thumbW
            $cy = [int][Math]::Floor($idx / $cols) * $thumbH
            $sg.DrawImage($img, $cx, $cy, $thumbW, $thumbH)
            $img.Dispose()
        }
        $sg.Dispose()
        $sheet.Save($sheetPath, [System.Drawing.Imaging.ImageFormat]::Png)
        $sheet.Dispose()
    } catch {
        Write-Host "  (Contact sheet skipped for very long replay: $($_.Exception.Message))" -ForegroundColor Yellow
        $sheetPath = "(skipped)"
    }

    Write-Host "`nDONE! Captured $($frames.Count) Duel Log frames." -ForegroundColor Green
    Write-Host "  Frames folder:  $outDir"
    Write-Host "  Contact sheet:  $sheetPath"

    # Automatic built-in Windows OCR -> chronological plaintext duel_log.txt!
    try {
        Write-Host "Running built-in Windows OCR to generate duel_log.txt..." -ForegroundColor Cyan
        Add-Type -AssemblyName System.Runtime.WindowsRuntime
        $null = [Windows.Storage.StorageFile, Windows.Storage, ContentType=WindowsRuntime]
        $null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType=WindowsRuntime]
        $null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType=WindowsRuntime]
        $asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' })[0]
        function Await-WinRT($op, $resultType) {
            $m = $asTaskGeneric.MakeGenericMethod($resultType)
            $t = $m.Invoke($null, @($op))
            $t.Wait()
            return $t.Result
        }
        $ocrEngine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
        if ($null -ne $ocrEngine) {
            $allLines = New-Object System.Collections.Generic.List[string]
            $prevWindow = New-Object System.Collections.Generic.List[string]
            foreach ($fp in $ordered) {
                $sf = Await-WinRT ([Windows.Storage.StorageFile]::GetFileFromPathAsync($fp)) ([Windows.Storage.StorageFile])
                $stream = Await-WinRT ($sf.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
                $dec = Await-WinRT ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
                $sbmp = Await-WinRT ($dec.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
                $res = Await-WinRT ($ocrEngine.RecognizeAsync($sbmp)) ([Windows.Media.Ocr.OcrResult])
                $stream.Dispose()
                $frameLines = @($res.Lines | ForEach-Object { $_.Text.Trim() } | Where-Object { $_.Length -gt 0 })
                # Deduplicate overlap against previous frame
                $skip = 0
                if ($prevWindow.Count -gt 0 -and $frameLines.Count -gt 0) {
                    $maxOv = [Math]::Min($prevWindow.Count, $frameLines.Count)
                    for ($ov = $maxOv; $ov -ge 2; $ov--) {
                        $match = $true
                        for ($k = 0; $k -lt $ov; $k++) {
                            if ($prevWindow[$prevWindow.Count - $ov + $k] -ne $frameLines[$k]) { $match = $false; break }
                        }
                        if ($match) { $skip = $ov; break }
                    }
                }
                for ($li = $skip; $li -lt $frameLines.Count; $li++) {
                    $allLines.Add($frameLines[$li])
                }
                $prevWindow.Clear()
                foreach ($fl in $frameLines) { $prevWindow.Add($fl) }
            }
            $txtPath = Join-Path $outDir "duel_log.txt"
            [System.IO.File]::WriteAllLines($txtPath, $allLines)
            Write-Host "  Plaintext OCR:  $txtPath ($($allLines.Count) lines)" -ForegroundColor Green
            $parser = Join-Path $PSScriptRoot "parse-duel-log.mjs"
            if (Test-Path $parser) {
                & node $parser $outDir
            }
        }
    } catch {
        Write-Host "  (OCR skipped: $($_.Exception.Message))" -ForegroundColor Yellow
    }
}
