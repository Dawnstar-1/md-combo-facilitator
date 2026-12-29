@echo off
title MD Combo Facilitator
cd /d "%~dp0"

echo Starting MD Combo Facilitator backend on http://127.0.0.1:3847 ...
start "MD Combo Backend" /min node "%~dp0src\server.mjs"

timeout /t 2 /nobreak >nul

echo Launching always-on-top WPF Overlay (F8 Scan / F9 Hide / F10 Click-Through)...
start "" "%~dp0native\overlay_app.exe" "http://127.0.0.1:3847" "%~dp0data\art-cache"

echo Opening Web Dashboard in your browser...
start "" "http://127.0.0.1:3847"

echo.
echo MD Combo Facilitator is running!
echo   - Press F8 in Master Duel to scan your opening hand (~230ms offline)
echo   - Single-key HUD hotkeys (auto-active in Master Duel, auto-off in other apps):
echo       Space / J / 1  = Done -^> Next Step
echo       2 / 3 / 4      = Pivot to Alternative Line
echo       A / I / D / M / N / B = Opp threw Ash / Imperm / Droll / Maxx C / Nib / Bystial
echo       U / Q          = Undo   ^|   R = Reset Turn   ^|   C = Quick Command Bar
echo       F7 = Pause/Resume Single Keys   ^|   F9 = Hide/Show   ^|   F10 = Click-Through
echo.
