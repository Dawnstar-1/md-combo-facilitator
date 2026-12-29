@echo off
title MD Combo Facilitator - Instant Decklist Analyzer & Atlas Builder
cd /d "%~dp0"
if "%~1"=="" (
  echo.
  echo Drag-and-drop a .ydk, .json, or .txt decklist onto analyze-deck.bat
  echo OR run: analyze-deck.bat "path\to\deck.ydk" --name "My Build"
  echo OR run: analyze-deck.bat "ydke://..." --name "My Build"
  echo.
  pause
  exit /b 1
)
node scripts\analyze-deck.mjs %*
pause
