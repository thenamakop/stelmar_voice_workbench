# Gate detector-cost (information only, no bar): what does the language detector cost on THIS laptop's processor?
# `wb-engine detect` runs the detector alone on every chunk of a clip, with no decoding. The gate runs it on
# bench-codeswitch.wav on the processor (the portable avx2 build, at the laptop's batch thread count, one less than
# the physical cores) twice: with the small q5_0 model in front of Hinglish q8_0 (the pair the system check chooses
# for a graphics card of under 6 GB) and with large-v3-turbo q5_0 (the detector of the other setups). It records
# elapsed seconds (the engine's own clock, model load included), the chunks detected, the real-time factor and the
# peak working set. The numbers to compare with are Part E of docs/evidence/phase-5/fit-and-fallback.txt (Legion,
# emu-low: turbo 344 s, small 59 s for the 129 s clip).
# -Quick: each model once. Full: each model twice, both reported. No engine change, no new bar: the result is INFO.
# Windows PowerShell 5.1, ASCII only.
param([string]$CtxFile, [string]$ResultFile)
$ErrorActionPreference = 'Stop'
$lib = Join-Path $PSScriptRoot '..\..\lib'
Import-Module (Join-Path $lib 'PackCore.psm1') -Force
Import-Module (Join-Path $lib 'PackGate.psm1') -Force
$ctx = Read-PackCtx -CtxFile $CtxFile
Initialize-PackGate -Ctx $ctx
Import-Module (Join-Path $lib 'GateRun.psm1') -Force
Import-Module (Join-Path $lib 'Redact.psm1') -Force
Import-Module (Join-Path $lib 'SpeedTable.psm1') -Force
$paths = Get-PackPaths -Ctx $ctx

Invoke-PackGateBody -Ctx $ctx -Id 'detector-cost' -ResultFile $ResultFile -Body {
  $quick = [bool]$ctx.quick
  $profile = [string]$ctx.profile
  $gdir = [string]$ctx.gate_dir
  $work = Join-Path $gdir 'work'
  New-Item -ItemType Directory -Force -Path $work | Out-Null
  $triple = 'x86_64-pc-windows-msvc'
  $inv = [Globalization.CultureInfo]::InvariantCulture
  $thr = 'information only: seconds, real-time factor and peak memory of the language detector alone (no decoding) on the processor, small q5_0 and large-v3-turbo q5_0, on bench-codeswitch.wav; no bar'
  if ($profile -ne 'laptop' -and (-not $paths.Emulate -or -not (Test-Path -LiteralPath $paths.Emulate))) { throw "the emulation profile $profile needs wb-emulate; it is not available" }

  $fp = Read-PackJson -Path (Join-Path ([string]$ctx.work_dir) 'fingerprint.json')
  if ($null -eq $fp) { throw 'engines-info has not run on this laptop yet (no fingerprint.json); run it first' }
  $src = Join-Path $paths.Engines "wb-engine-avx2-$triple.exe"
  if (-not (Test-Path -LiteralPath $src)) { return (New-PackResult -Id 'detector-cost' -Status 'INVALID' -Headline 'the avx2 engine is not in this pack' -Threshold $thr -Quick $quick) }
  $engDir = Join-Path $work 'engine'
  New-Item -ItemType Directory -Force -Path $engDir | Out-Null
  $procName = 'wb-engine-detector'
  $exe = Join-Path $engDir ($procName + '.exe')
  Copy-Item -LiteralPath $src -Destination $exe -Force
  $sha = (Get-FileHash -LiteralPath $exe -Algorithm SHA256).Hash.ToLowerInvariant()

  # Threads: the app's batch count (physical cores minus one). Under wb-emulate the engine sees only the emulated processors.
  $phys = [int]$fp.physical_cores
  $logical = [int]$fp.logical_processors
  if ($profile -ne 'laptop') {
    $r0 = Invoke-SpeedEngine -Exe $exe -ProcName $procName -EngineArgs @('info') -TimeoutMin 5 -WorkDir $work -Emulate $paths.Emulate -Profile $profile
    $pi = Read-SpeedEvents $r0.Out | Where-Object { $_.event -eq 'info' } | Select-Object -First 1
    if ($pi -and [int]$pi.logical_processors_allowed -ge 1) { $logical = [int]$pi.logical_processors_allowed; $phys = [math]::Min($phys, $logical) }
  }
  $threads = [math]::Max(1, $phys - 1)

  $clip = Join-Path $paths.BenchClips 'bench-codeswitch.wav'
  if (-not (Test-Path -LiteralPath $clip)) { return (New-PackResult -Id 'detector-cost' -Status 'INVALID' -Headline 'bench-codeswitch.wav is not in this pack' -Threshold $thr -Quick $quick) }
  $clipSeconds = [math]::Round(((Get-Item -LiteralPath $clip).Length - 44) / 2 / 16000, 1)
  $detectors = @(
    [pscustomobject]@{ Id = 'small-q5_0'; Name = 'small q5_0 (in front of Hinglish q8_0)' },
    [pscustomobject]@{ Id = 'large-v3-turbo-q5_0'; Name = 'large-v3-turbo q5_0' }
  )
  $reps = $(if ($quick) { 1 } else { 2 })
  $rows = New-Object System.Collections.Generic.List[object]
  $notes = New-Object System.Collections.Generic.List[string]
  Write-PackGateLog -Ctx $ctx -Message ('detector-cost: {0} detectors x {1} run(s), avx2, {2} threads, {3} s clip' -f $detectors.Count, $reps, $threads, $clipSeconds)
  Invoke-WbGate -Name 'detector-cost' -Body {
    foreach ($d in $detectors) {
      $modelFile = $null
      foreach ($m in @(Get-SpeedModels)) { if ($m.Id -eq $d.Id) { $modelFile = Join-Path $paths.Models $m.File } }
      if (-not $modelFile -or -not (Test-Path -LiteralPath $modelFile)) { $notes.Add(('{0}: the model file is not in this pack' -f $d.Id)); continue }
      for ($rep = 1; $rep -le $reps; $rep++) {
        $out = Join-Path $work 'detect.jsonl'
        $args2 = @('detect', '--file', ('"' + $clip + '"'), '--models', ('en={0},hi={0}' -f $d.Id), '--langs', 'en,hi', '--device', 'cpu', '--threads', [string]$threads,
          '--models-dir', ('"' + $paths.Models + '"'), '--out', ('"' + $out + '"'))
        Write-PackGateLog -Ctx $ctx -Message ('{0} run {1}/{2}' -f $d.Id, $rep, $reps)
        $r = Invoke-SpeedEngine -Exe $exe -ProcName $procName -EngineArgs $args2 -TimeoutMin 30 -WorkDir $work -Emulate $paths.Emulate -Profile $profile
        $done = Read-SpeedEvents $r.Out | Where-Object { $_.event -eq 'done' } | Select-Object -First 1
        $row = [ordered]@{ id = $d.Id; name = $d.Name; rep = $rep; exit = $r.Exit; wall_s = $r.Seconds; peak_ws = $r.PeakWs; ok = $false; elapsed_s = $null; chunks = $null; rtf = $null; error = $null }
        if ($done -and $r.Exit -eq 0) {
          $row.ok = $true; $row.elapsed_s = [double]$done.elapsed_s; $row.chunks = [int]$done.chunks
          if ($clipSeconds -gt 0) { $row.rtf = [math]::Round($row.elapsed_s / $clipSeconds, 3) }
        } else {
          $tail = (@($r.Err | Where-Object { "$_".Trim() } | Select-Object -Last 2) -join ' ') -replace '[\r\n]+', ' '
          $row.error = $(if ($r.TimedOut) { 'timed out after 30 minutes' } elseif ($tail) { 'exit {0}: {1}' -f $r.Exit, $tail } else { 'exit {0}, no done event' -f $r.Exit })
          $notes.Add(('{0} run {1}: {2}' -f $d.Id, $rep, $row.error))
        }
        $rows.Add([pscustomobject]$row)
        Remove-Item -LiteralPath $out -Force -ErrorAction SilentlyContinue
      }
    }
  } | Out-Null
  foreach ($f in 'cell.out', 'cell.err') { Remove-Item -LiteralPath (Join-Path $work $f) -Force -ErrorAction SilentlyContinue }

  $resFile = Join-Path $gdir 'detector-cost.json'
  Write-PackJson -Path $resFile -Value ([ordered]@{ clip = 'bench-codeswitch.wav'; clip_seconds = $clipSeconds; variant = 'avx2'; engine_sha = $sha; threads = $threads; profile = $profile; runs = @($rows.ToArray()) })

  $lines = New-Object System.Collections.Generic.List[string]
  $lines.Add('Detector cost: wb-engine detect (the language detector alone, no decoding), processor, avx2')
  $lines.Add(('machine {0}; profile {1}; engine avx2 sha256 {2}; {3} threads; clip bench-codeswitch.wav, {4} s; {5}' -f [string]$ctx.machine, $profile, $sha.Substring(0, 16), $threads, $clipSeconds.ToString('0.0', $inv), $(if ($quick) { 'quick (each once)' } else { 'full (each twice)' })))
  $lines.Add('elapsed s is the engine''s own clock and includes the model load. The comparison values (Legion, emu-low, 4 threads, 129 s clip) are in docs/evidence/phase-5/fit-and-fallback.txt Part E.')
  $lines.Add('')
  $lines.Add('detector | run | elapsed s | RTF | chunks | peak working set GiB')
  foreach ($r in @($rows.ToArray())) {
    if ($r.ok) { $lines.Add(('{0} | {1} | {2} | {3} | {4} | {5}' -f $r.id, $r.rep, $r.elapsed_s.ToString('0.0', $inv), $r.rtf.ToString('0.000', $inv), $r.chunks, ([double]$r.peak_ws / 1GB).ToString('0.00', $inv))) }
    else { $lines.Add(('{0} | {1} | not measured: {2}' -f $r.id, $r.rep, $r.error)) }
  }
  foreach ($n in @($notes.ToArray())) { $lines.Add('note: ' + $n) }
  $evidence = Join-Path $gdir 'detector-cost.txt'
  Write-WbEvidence -Path $evidence -Lines @($lines.ToArray()) -MachineLabel ([string]$ctx.machine)

  $okRows = @($rows.ToArray() | Where-Object { $_.ok })
  $parts = New-Object System.Collections.Generic.List[string]
  foreach ($d in $detectors) {
    $g = @($okRows | Where-Object { $_.id -eq $d.Id })
    if ($g.Count) {
      $med = @($g | ForEach-Object { [double]$_.elapsed_s } | Sort-Object)[[int][math]::Floor(($g.Count - 1) / 2)]
      $peak = ($g | ForEach-Object { [double]$_.peak_ws } | Measure-Object -Maximum).Maximum
      $parts.Add(('{0}: {1} s for {2} s of audio, peak {3} GiB' -f $d.Id, $med.ToString('0.0', $inv), $clipSeconds.ToString('0', $inv), ($peak / 1GB).ToString('0.00', $inv)))
    }
  }
  if ($okRows.Count -eq 0) { return (New-PackResult -Id 'detector-cost' -Status 'INVALID' -Headline ('no detector run produced a result; see ' + $evidence) -Threshold $thr -Evidence @($evidence, $resFile) -Notes @($notes.ToArray()) -Quick $quick) }
  $head = ('detector alone on the processor ({0} threads): {1}' -f $threads, ($parts -join '; '))
  New-PackResult -Id 'detector-cost' -Status 'INFO' -Headline $head -Measured ([ordered]@{ threads = $threads; clip_seconds = $clipSeconds; runs = @($rows.ToArray()) }) -Threshold $thr -Evidence @($evidence, $resFile) -Notes @($notes.ToArray()) -Quick $quick
}
