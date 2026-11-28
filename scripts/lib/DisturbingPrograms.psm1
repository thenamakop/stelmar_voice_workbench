# Programs that disturb a measurement without being on a list of names: a game or any other program that uses the graphics chip,
# and any program that holds a lot of memory. Found on 28 Nov 2026: Uncharted.exe ran from 05:04 and held about 4 GB of RAM and the
# graphics card while both proof runs of the Phase 5 pack ran, so their times and one second reference were not valid; no name
# list had it. Pure functions (the callers pass the process list and the graphics rows, so tests use fake ones), plus two readers.
# Windows PowerShell 5.1, ASCII only.
Set-StrictMode -Version 2

# Windows' own processes (and the graphics drivers' background services): never reported.
$script:SystemRx = '^(system|idle|registry|secure system|memory compression|smss|csrss|wininit|winlogon|services|lsass|lsm|svchost|dwm|explorer|fontdrvhost|sihost|taskhostw|ctfmon|runtimebroker|searchhost|searchindexer|searchapp|shellexperiencehost|startmenuexperiencehost|textinputhost|lockapp|audiodg|wudfhost|dllhost|wmiprvse|msmpeng|nissrv|securityhealthservice|securityhealthsystray|spoolsv|vmmem|vmmemwsl|vmcompute|nvcontainer|nvdisplay\.container|nvidia-smi|nvidia web helper|nvoawrapper|nvtelemetrycontainer|amdrsserv|amdow|cncmd|radeonsoftware|igfxem|igfxhk|igfxtray|igfxcuiservice|widgets|widgetservice|applicationframehost|systemsettings|msedgewebview2|backgroundtaskhost|smartscreen|userinit|ngciso|sgrmbroker|unsecapp|wslhost|wsl|wslservice)$'
# The gate and the tools that run it (not part of what disturbs it): the shells, the build tools, the engines and the app.
# Development tools are listed here on purpose: a browser or an editor over 2 GB is NOT, and is reported.
$script:GateRx = '^(powershell|pwsh|cmd|conhost|openconsole|windowsterminal|cargo|rustc|rust-analyzer|link|cl|cmake|ninja|msbuild|nvcc|git|python|python3|node|claude|wb-.*|stelmar.*|kill_real.*|vbcable.*|vbaudio.*)$'

# Pure. $true for a process the check never reports. The name has no ".exe".
function Test-WbIgnoredProcess {
  param([Parameter(Mandatory = $true)] [AllowEmptyString()] [string]$Name)
  $n = ($Name -replace '\.exe$', '').Trim().ToLowerInvariant()
  if (-not $n) { return $true }
  ($n -match $script:SystemRx) -or ($n -match $script:GateRx)
}

# Pure. Processes holding more than $LimitBytes of working set that are not ignored.
#   $Processes: objects with Name, and WorkingSetBytes (as Get-WbLiveProcesses makes them).
function Get-WbHeavyProcessNames {
  param([AllowEmptyCollection()] [AllowNull()] [object[]]$Processes, [long]$LimitBytes = 2GB)
  @(@($Processes) | Where-Object { $null -ne $_ -and [long]$_.WorkingSetBytes -gt $LimitBytes -and -not (Test-WbIgnoredProcess -Name ([string]$_.Name)) } |
      ForEach-Object { ([string]$_.Name -replace '\.exe$', '') } | Sort-Object -Unique)
}

# Pure. The names of the programs the graphics chips list, not ignored.
#   $SmiRows: nvidia-smi's process rows (lib\GpuOverlap.psm1 ConvertFrom-WbNvidiaSmi: Pid, Type, Name where Name is a path or a name).
#   $CounterRows: "GPU Process Memory" counter rows of any maker (AMD, Intel, NVIDIA), as objects with Pid and DedicatedBytes;
#   $Processes maps a pid to a name. A counter row counts at $CounterLimitBytes of dedicated memory or more.
function Get-WbGraphicsProgramNames {
  param(
    [AllowEmptyCollection()] [AllowNull()] [object[]]$SmiRows,
    [AllowEmptyCollection()] [AllowNull()] [object[]]$CounterRows,
    [AllowEmptyCollection()] [AllowNull()] [object[]]$Processes,
    [long]$CounterLimitBytes = 200MB
  )
  $names = New-Object System.Collections.Generic.List[string]
  foreach ($r in @($SmiRows)) {
    if ($null -eq $r) { continue }
    $leaf = ([string]$r.Name -split '[\\/]')[-1] -replace '\.exe$', ''
    if (-not (Test-WbIgnoredProcess -Name $leaf)) { $names.Add($leaf) }
  }
  $byPid = @{}
  foreach ($p in @($Processes)) { if ($null -ne $p -and $p.PSObject.Properties['Id']) { $byPid[[int]$p.Id] = [string]$p.Name } }
  foreach ($c in @($CounterRows)) {
    if ($null -eq $c -or [long]$c.DedicatedBytes -lt $CounterLimitBytes) { continue }
    $nm = $(if ($byPid.ContainsKey([int]$c.Pid)) { $byPid[[int]$c.Pid] } else { '' })
    if ($nm -and -not (Test-WbIgnoredProcess -Name $nm)) { $names.Add(($nm -replace '\.exe$', '')) }
  }
  @($names.ToArray() | Sort-Object -Unique)
}

# Pure. The labelled names the pack prompt and the quiet check show: "Uncharted (graphics, over 2 GB RAM)". The label has no
# numbers, so the same program has the same text on every look and the wait for it to close can compare lists.
function Get-WbDisturbingProgramNames {
  param(
    [AllowEmptyCollection()] [AllowNull()] [object[]]$Processes,
    [AllowEmptyCollection()] [AllowNull()] [object[]]$SmiRows,
    [AllowEmptyCollection()] [AllowNull()] [object[]]$CounterRows,
    [long]$LimitBytes = 2GB
  )
  $heavy = @(Get-WbHeavyProcessNames -Processes $Processes -LimitBytes $LimitBytes)
  $gfx = @(Get-WbGraphicsProgramNames -SmiRows $SmiRows -CounterRows $CounterRows -Processes $Processes)
  $all = @(@($heavy) + @($gfx) | Sort-Object -Unique)
  @($all | ForEach-Object {
      $why = @()
      if ($gfx -contains $_) { $why += 'graphics' }
      if ($heavy -contains $_) { $why += ('over {0} GB RAM' -f [int]($LimitBytes / 1GB)) }
      '{0} ({1})' -f $_, ($why -join ', ')
    })
}

# The processes now: Name (no ".exe"), Id and WorkingSetBytes.
function Get-WbLiveProcesses {
  @(Get-Process -ErrorAction SilentlyContinue | ForEach-Object { [pscustomobject]@{ Name = $_.ProcessName; Id = $_.Id; WorkingSetBytes = [long]$_.WorkingSet64 } })
}

# The graphics rows now. nvidia-smi's process table where nvidia-smi exists (parsed by lib\GpuOverlap.psm1) and the "GPU Process
# Memory" counters of Windows (any maker). Each source that is not there gives no rows; nothing here throws.
function Get-WbLiveGraphicsRows {
  $smi = @()
  try {
    $exe = Get-Command 'nvidia-smi' -ErrorAction SilentlyContinue
    if ($exe) {
      Import-Module (Join-Path $PSScriptRoot 'GpuOverlap.psm1')
      Import-Module (Join-Path $PSScriptRoot 'GateRun.psm1')
      $q = Invoke-WbNative -FilePath $exe.Source
      $smi = @(ConvertFrom-WbNvidiaSmi -Lines @($q.Output | ForEach-Object { "$_" }))
    }
  } catch { $smi = @() }
  $counters = @()
  try {
    $s = (Get-Counter -Counter '\GPU Process Memory(*)\Dedicated Usage' -ErrorAction Stop).CounterSamples
    $best = @{}
    foreach ($c in @($s)) {
      if ($c.InstanceName -match '^pid_(\d+)_') {
        $procId = [int]$Matches[1]
        if (-not $best.ContainsKey($procId) -or [long]$c.CookedValue -gt $best[$procId]) { $best[$procId] = [long]$c.CookedValue }
      }
    }
    $counters = @($best.Keys | ForEach-Object { [pscustomobject]@{ Pid = [int]$_; DedicatedBytes = [long]$best[$_] } })
  } catch { $counters = @() }
  [pscustomobject]@{ Smi = @($smi); Counters = @($counters) }
}

# The disturbing programs now (labelled names). Never throws.
function Get-WbRunningDisturbingPrograms {
  try {
    $p = @(Get-WbLiveProcesses)
    $g = Get-WbLiveGraphicsRows
    return @(Get-WbDisturbingProgramNames -Processes $p -SmiRows @($g.Smi) -CounterRows @($g.Counters))
  } catch { return @() }
}

Export-ModuleMember -Function Test-WbIgnoredProcess, Get-WbHeavyProcessNames, Get-WbGraphicsProgramNames, Get-WbDisturbingProgramNames, Get-WbLiveProcesses, Get-WbLiveGraphicsRows, Get-WbRunningDisturbingPrograms
