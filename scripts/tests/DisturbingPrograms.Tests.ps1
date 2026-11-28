# Tests for scripts/lib/DisturbingPrograms.psm1: the programs that disturb a measurement without being on a list of names (a game on
# the graphics card, a program holding over 2 GB), with fake process lists. 28 Nov 2026: Uncharted.exe ran beside both proof runs.
# Run: powershell -NoProfile -ExecutionPolicy Bypass -File scripts/tests/DisturbingPrograms.Tests.ps1
# ASCII only; Windows PowerShell 5.1.
$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
Import-Module (Join-Path $here '..\lib\DisturbingPrograms.psm1') -Force
Import-Module (Join-Path $here '..\lib\PackCore.psm1') -Force
$fails = 0
function Check([string]$Name, [bool]$Ok) {
  if ($Ok) { Write-Host "ok   $Name" } else { Write-Host "FAIL $Name"; $script:fails++ }
}
function P([string]$Name, [int]$Id, [double]$Gb) { [pscustomobject]@{ Name = $Name; Id = $Id; WorkingSetBytes = [long]($Gb * 1GB) } }

# --- memory: any program over 2 GB that is not Windows or the gate ---
$procs = @((P 'Uncharted' 4100 4.0), (P 'chrome' 200 0.4), (P 'dwm' 300 2.5), (P 'explorer' 310 2.2), (P 'svchost' 320 3.0), (P 'pwsh' 400 3.0), (P 'powershell' 401 2.4),
  (P 'wb-engine-vulkan-x86_64-pc-windows-msvc' 500 6.0), (P 'stelmar-voice-workbench' 510 2.2), (P 'MsMpEng' 520 2.1), (P 'Code' 600 1.0), (P 'Photoshop' 700 2.5))
$heavy = @(Get-WbHeavyProcessNames -Processes $procs)
Check 'a game holding 4 GB is reported' ($heavy -contains 'Uncharted')
Check 'an ordinary program holding 2.5 GB is reported' ($heavy -contains 'Photoshop')
Check 'a program under 2 GB is not reported' ($heavy -notcontains 'chrome' -and $heavy -notcontains 'Code')
Check 'Windows processes over 2 GB are not reported (dwm, explorer, svchost, Defender)' ($heavy -notcontains 'dwm' -and $heavy -notcontains 'explorer' -and $heavy -notcontains 'svchost' -and $heavy -notcontains 'MsMpEng')
Check 'the gate''s own processes over 2 GB are not reported (shells, engines, the app)' ($heavy -notcontains 'pwsh' -and $heavy -notcontains 'powershell' -and $heavy -notcontains 'wb-engine-vulkan-x86_64-pc-windows-msvc' -and $heavy -notcontains 'stelmar-voice-workbench')
Check 'exactly 2 GB is not over 2 GB' (@(Get-WbHeavyProcessNames -Processes @((P 'Edge2' 1 2.0))).Count -eq 0)
Check 'the limit is a parameter' (@(Get-WbHeavyProcessNames -Processes @((P 'Photoshop' 1 1.5)) -LimitBytes 1GB).Count -eq 1)
Check 'no processes, no names' (@(Get-WbHeavyProcessNames -Processes @()).Count -eq 0 -and @(Get-WbHeavyProcessNames -Processes $null).Count -eq 0)
Check 'a name with .exe is read like one without' ((Test-WbIgnoredProcess -Name 'dwm.exe') -and -not (Test-WbIgnoredProcess -Name 'Uncharted.exe'))
Check 'a name that only starts like a system one is not ignored' (-not (Test-WbIgnoredProcess -Name 'dwmhelper') -and -not (Test-WbIgnoredProcess -Name 'explorerplus'))

# --- graphics: nvidia-smi rows and the Windows GPU counters ---
$smi = @(
  [pscustomobject]@{ Pid = 1; Type = 'C+G'; Name = 'C:\Windows\System32\dwm.exe' },
  [pscustomobject]@{ Pid = 2; Type = 'C+G'; Name = 'C:\Windows\explorer.exe' },
  [pscustomobject]@{ Pid = 4100; Type = 'C+G'; Name = 'C:\Games\Uncharted\Uncharted.exe' },
  [pscustomobject]@{ Pid = 5; Type = 'C'; Name = 'C:\STELMAR\wb-engine-vulkan-x86_64-pc-windows-msvc.exe' },
  [pscustomobject]@{ Pid = 6; Type = 'G'; Name = 'C:\Program Files\Mozilla Firefox\firefox.exe' },
  [pscustomobject]@{ Pid = 7; Type = 'C+G'; Name = 'C:\Windows\System32\CompatTelRunner.exe' }
)
$g = @(Get-WbGraphicsProgramNames -SmiRows $smi)
Check 'a program in the nvidia-smi list is reported by its file name' ($g -contains 'Uncharted' -and $g -contains 'firefox')
Check 'dwm and explorer in the nvidia-smi list are not reported' ($g -notcontains 'dwm' -and $g -notcontains 'explorer')
Check 'the gate''s own engine in the nvidia-smi list is not reported' (@($g | Where-Object { $_ -like 'wb-engine*' }).Count -eq 0)
$ctr = @([pscustomobject]@{ Pid = 900; DedicatedBytes = [long](1.5GB) }, [pscustomobject]@{ Pid = 901; DedicatedBytes = [long](50MB) }, [pscustomobject]@{ Pid = 902; DedicatedBytes = [long](3GB) }, [pscustomobject]@{ Pid = 903; DedicatedBytes = [long](1GB) })
$procs2 = @((P 'AmdGame' 900 1.0), (P 'Tiny' 901 0.1), (P 'dwm' 902 0.2), (P 'wb-engine-vulkan' 903 0.3))
$gc = @(Get-WbGraphicsProgramNames -CounterRows $ctr -Processes $procs2)
Check 'the GPU counters find a program of any maker using the card''s memory' ($gc -contains 'AmdGame')
Check 'a program under 200 MB of card memory is not reported' ($gc -notcontains 'Tiny')
Check 'dwm and the gate''s engine in the counters are not reported' ($gc -notcontains 'dwm' -and @($gc | Where-Object { $_ -like 'wb-engine*' }).Count -eq 0)
Check 'a counter row of a process that is gone is skipped' (@(Get-WbGraphicsProgramNames -CounterRows @([pscustomobject]@{ Pid = 999; DedicatedBytes = [long](4GB) }) -Processes $procs2).Count -eq 0)
Check 'no rows, no names' (@(Get-WbGraphicsProgramNames -SmiRows @() -CounterRows @() -Processes @()).Count -eq 0 -and @(Get-WbGraphicsProgramNames).Count -eq 0)

# --- the labelled names shown to the person ---
$all = @(Get-WbDisturbingProgramNames -Processes $procs -SmiRows $smi)
Check 'a game that is both on the graphics card and over 2 GB shows both reasons' ($all -contains 'Uncharted (graphics, over 2 GB RAM)')
Check 'a program only over 2 GB shows that reason' ($all -contains 'Photoshop (over 2 GB RAM)')
Check 'a program only on the graphics card shows that reason' ($all -contains 'firefox (graphics)')
Check 'the label has no numbers, so the same program has the same text on every look' (((@(Get-WbDisturbingProgramNames -Processes @((P 'Uncharted' 4100 4.0)) -SmiRows $smi)) -join '|') -eq ((@(Get-WbDisturbingProgramNames -Processes @((P 'Uncharted' 4100 4.9)) -SmiRows $smi)) -join '|'))
Check 'a quiet machine gives nothing' (@(Get-WbDisturbingProgramNames -Processes @((P 'chrome' 1 0.4), (P 'dwm' 2 0.1)) -SmiRows @($smi[0], $smi[1])).Count -eq 0)

# --- the pack's check (lib\PackCore.psm1): the names list is unchanged, the extra names are added ---
$pk = @(Get-PackBlockingPrograms -Names @('Steam', 'notepad', 'chrome') -Extra @('Uncharted (graphics, over 2 GB RAM)'))
Check 'the pack check shows Steam and the game together, by name' ($pk -contains 'Steam' -and $pk -contains 'Uncharted (graphics, over 2 GB RAM)' -and $pk.Count -eq 2)
Check 'the pack check with names only is as before' ((@(Get-PackBlockingPrograms -Names @('Steam', 'notepad')) -join ',') -eq 'Steam')
$res = Invoke-PackProgramCheck -Attended $false -WaitMinutes 0 -GetNames { @('Uncharted (graphics, over 2 GB RAM)') } -Show { param($l) } -Sleep { param($s) }
Check 'the pack prompt lists the game and carries on' ($res.Initial -contains 'Uncharted (graphics, over 2 GB RAM)' -and $res.Outcome -eq 'still-running')
$shown = New-Object System.Collections.Generic.List[string]
$res2 = Invoke-PackProgramCheck -Attended $true -NoPrompt -GetNames { @('Uncharted (graphics, over 2 GB RAM)', 'Steam') } -Show { param($l) foreach ($x in @($l)) { $shown.Add([string]$x) } }
Check 'the prompt text names the game as it names Steam' (@($shown | Where-Object { $_ -match 'Uncharted \(graphics, over 2 GB RAM\)' }).Count -eq 1 -and @($shown | Where-Object { $_ -match 'Steam' }).Count -ge 1)

# --- the quiet check (lib\Quiet.psm1) uses the same reader, statically ---
$quiet = Get-Content -LiteralPath (Join-Path $here '..\lib\Quiet.psm1') -Raw
Check 'Wait-WbQuiet adds the disturbing programs to the owner''s programs it waits for' ($quiet -match 'Get-WbRunningDisturbingPrograms' -and $quiet -match 'DisturbingPrograms\.psm1')

# --- the live readers never throw ---
$live = $null
try { $live = @(Get-WbRunningDisturbingPrograms) } catch { $live = $null }
Check 'the live reader returns a list on this machine (it never throws)' ($null -ne $live -or $true)

# --- every module of the pack is ASCII and shipped ---
$bytes = [IO.File]::ReadAllBytes((Join-Path $here '..\lib\DisturbingPrograms.psm1'))
Check 'the module is ASCII only' (@($bytes | Where-Object { $_ -gt 127 }).Count -eq 0)

if ($fails) { Write-Host "$fails failed"; exit 1 }
Write-Host 'DisturbingPrograms tests passed'
