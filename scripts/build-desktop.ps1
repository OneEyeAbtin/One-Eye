# Build ONE-EYE Web Frontend + Native Rust Tauri v2 Desktop Executable (Windows)
$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $PSScriptRoot

Write-Host "==> 1/2 Building React / TypeScript / Three.js frontend..." -ForegroundColor Cyan
Push-Location "$RepoRoot\frontend"
npm ci
npm run build
Pop-Location

Write-Host "==> 2/2 Compiling native Rust desktop app (Tauri v2)..." -ForegroundColor Cyan
Push-Location "$RepoRoot\desktop-rust\src-tauri"
cargo build --release
Pop-Location

Write-Host "Build complete! Output executable:" -ForegroundColor Green
Get-Item "$RepoRoot\desktop-rust\target\release\one-eye.exe" | Select-Object FullName, Length
