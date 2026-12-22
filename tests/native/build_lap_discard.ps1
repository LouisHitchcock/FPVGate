$ErrorActionPreference = 'Stop'
$repoPath = (Resolve-Path "$PSScriptRoot/../..").Path
$buildPath = Join-Path $repoPath '.pio/lap-discard-test'
New-Item -ItemType Directory -Force $buildPath | Out-Null
Copy-Item "$PSScriptRoot/stubs/*" $buildPath -Recurse -Force
Copy-Item "$repoPath/lib/C5LINK/c5multipilot.h", "$repoPath/lib/C5LINK/c5multipilot.cpp", "$repoPath/lib/C5LINK/jump_reject.h", "$repoPath/lib/C5LINK/rssi_filter.h", "$repoPath/lib/C5LINK/rssi_median.h" $buildPath -Force
& g++ -std=c++17 -O1 -Wall -Wextra -I $buildPath "$buildPath/c5multipilot.cpp" "$PSScriptRoot/c5_lap_discard.cpp" -o "$buildPath/c5-lap-discard.exe"
if ($LASTEXITCODE -ne 0) { throw 'Native build failed' }
& "$buildPath/c5-lap-discard.exe"
if ($LASTEXITCODE -ne 0) { throw 'Native tests failed' }
