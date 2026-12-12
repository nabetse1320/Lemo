# Auxiliar de reconocimiento de voz de Windows (WinRT) para Lemo. PowerShell 5.1.
# Proceso largo: lee órdenes por stdin ("listen", "stop", "quit") y responde por stdout con una
# línea JSON por mensaje, en UTF-8 sin BOM. Ver src/main/stt/windows.ts.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)

function Send-Line($obj) {
  [Console]::Out.Write((ConvertTo-Json -InputObject $obj -Compress) + "`n")
  [Console]::Out.Flush()
}

# Concatena los mensajes de toda la cadena de excepciones (AggregateException, InnerException...).
function Get-ErrorChain($ex) {
  $parts = @()
  $e = $ex
  while ($null -ne $e) {
    $parts += [string]$e.Message
    $e = $e.InnerException
  }
  return ($parts -join ' | ')
}

function Test-PrivacyError($ex) {
  return ((Get-ErrorChain $ex) -match 'privacy policy was not accepted')
}

try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $asTaskMethod = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' })[0]

  $asCancellableTaskMethod = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 2 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' -and $_.GetParameters()[1].ParameterType -eq [System.Threading.CancellationToken] })[0]

  function Start-WinTask($op, [Type]$resultType) {
    return $asTaskMethod.MakeGenericMethod($resultType).Invoke($null, @($op))
  }

  $null = [Windows.Media.SpeechRecognition.SpeechRecognizer, Windows.Media.SpeechRecognition, ContentType = WindowsRuntime]
  $null = [Windows.Media.SpeechRecognition.SpeechRecognitionResult, Windows.Media.SpeechRecognition, ContentType = WindowsRuntime]
  $null = [Windows.Media.SpeechRecognition.SpeechRecognitionCompilationResult, Windows.Media.SpeechRecognition, ContentType = WindowsRuntime]
  $null = [Windows.Globalization.Language, Windows.Globalization, ContentType = WindowsRuntime]

  # Idioma: el del sistema si es español; si no, un idioma español de los disponibles; si no, el del sistema.
  $lang = [Windows.Media.SpeechRecognition.SpeechRecognizer]::SystemSpeechLanguage
  if (-not $lang.LanguageTag.StartsWith('es')) {
    foreach ($candidate in [Windows.Media.SpeechRecognition.SpeechRecognizer]::SupportedTopicLanguages) {
      if ($candidate.LanguageTag.StartsWith('es')) { $lang = $candidate; break }
    }
  }

  $rec = New-Object Windows.Media.SpeechRecognition.SpeechRecognizer ($lang)
  # Ojo: con más de ~6 s el reconocedor de Windows falla (se cuelga o devuelve UserCanceled/Unknown).
  $rec.Timeouts.InitialSilenceTimeout = [TimeSpan]::FromSeconds(5)
  $rec.Timeouts.EndSilenceTimeout = [TimeSpan]::FromSeconds(0.9)

  # Sin restricciones: se usa la gramática de dictado predeterminada.
  $compile = Start-WinTask ($rec.CompileConstraintsAsync()) ([Windows.Media.SpeechRecognition.SpeechRecognitionCompilationResult])
  $compile.Wait()
  if ($compile.Result.Status.ToString() -ne 'Success') {
    throw ('No se pudo preparar la gramática de dictado (' + $compile.Result.Status.ToString() + ').')
  }
} catch {
  $code = 'unavailable'
  if (Test-PrivacyError $_.Exception) { $code = 'privacy' }
  Send-Line @{ type = 'fatal'; code = $code; message = ('No se pudo iniciar el reconocedor de voz de Windows: ' + (Get-ErrorChain $_.Exception)) }
  exit 0
}

Send-Line @{ type = 'ready'; language = [string]$lang.LanguageTag }

# Resultado de un RecognizeAsync terminado (o cancelado) -> línea "result".
function Send-ListenResult($task, [bool]$stopRequested) {
  if ($task.IsFaulted) {
    if (Test-PrivacyError $task.Exception) {
      Send-Line @{ type = 'result'; status = 'privacy'; text = ''; message = 'Reconocimiento de voz en línea desactivado.' }
    } else {
      Send-Line @{ type = 'result'; status = 'error'; text = ''; message = ('Fallo al escuchar: ' + (Get-ErrorChain $task.Exception)) }
    }
    return
  }
  if ($task.IsCanceled) {
    Send-Line @{ type = 'result'; status = 'cancelled'; text = '' }
    return
  }
  $r = $task.Result
  $status = $r.Status.ToString()
  $text = ([string]$r.Text).Trim()
  if ($stopRequested -and $status -ne 'Success') {
    Send-Line @{ type = 'result'; status = 'cancelled'; text = '' }
  } elseif ($status -eq 'Success' -and $text -ne '') {
    Send-Line @{ type = 'result'; status = 'ok'; text = $text }
  } elseif ($status -eq 'Success' -or $status -eq 'TimeoutExceeded' -or $status -eq 'PauseLimitExceeded') {
    Send-Line @{ type = 'result'; status = 'silence'; text = '' }
  } else {
    Send-Line @{ type = 'result'; status = 'error'; text = ''; reason = $status; message = ('Windows no pudo reconocer la voz (estado: ' + $status + ').') }
  }
}

$reader = New-Object System.IO.StreamReader([Console]::OpenStandardInput(), [System.Text.Encoding]::UTF8)
$readTask = $reader.ReadLineAsync()
$recTask = $null
$recOp = $null
$cancelSource = $null
$stopRequested = $false
$running = $true

while ($running) {
  try {
    $waitList = @($readTask)
    if ($null -ne $recTask) { $waitList += $recTask }
    [void][System.Threading.Tasks.Task]::WaitAny([System.Threading.Tasks.Task[]]$waitList, 100)

    if ($null -ne $recTask -and $recTask.IsCompleted) {
      Send-ListenResult $recTask $stopRequested
      $recTask = $null
      $recOp = $null
      if ($null -ne $cancelSource) { $cancelSource.Dispose(); $cancelSource = $null }
      $stopRequested = $false
    }

    if ($readTask.IsCompleted) {
      $line = $readTask.Result
      if ($null -eq $line) {
        # EOF: Lemo cerró el proceso.
        $running = $false
      } else {
        $readTask = $reader.ReadLineAsync()
        $cmd = $line.Trim()
        if ($cmd -eq 'quit') {
          $running = $false
        } elseif ($cmd -eq 'listen') {
          if ($null -eq $recTask) {
            try {
              $recOp = $rec.RecognizeAsync()
              $cancelSource = New-Object System.Threading.CancellationTokenSource
              $recTask = $asCancellableTaskMethod.MakeGenericMethod([Windows.Media.SpeechRecognition.SpeechRecognitionResult]).Invoke($null, @($recOp, $cancelSource.Token))
            } catch {
              # RecognizeAsync puede lanzar de forma síncrona (p. ej. privacidad sin aceptar).
              if (Test-PrivacyError $_.Exception) {
                Send-Line @{ type = 'result'; status = 'privacy'; text = ''; message = 'Reconocimiento de voz en línea desactivado.' }
              } else {
                Send-Line @{ type = 'result'; status = 'error'; text = ''; message = ('No pude empezar a escuchar: ' + (Get-ErrorChain $_.Exception)) }
              }
              $recTask = $null
              $recOp = $null
              if ($null -ne $cancelSource) { $cancelSource.Dispose(); $cancelSource = $null }
            }
          }
        } elseif ($cmd -eq 'stop') {
          if ($null -ne $recOp) {
            $stopRequested = $true
            $cancelSource.Cancel()
          }
        }
      }
    }
  } catch {
    # El auxiliar no debe morir en silencio: si había una escucha, se informa y se sigue.
    [Console]::Error.WriteLine('stt-windows: ' + (Get-ErrorChain $_.Exception))
    if ($null -ne $recTask) {
      Send-Line @{ type = 'result'; status = 'error'; text = ''; message = 'Fallo inesperado al escuchar.' }
      $recTask = $null
      $recOp = $null
      $stopRequested = $false
    }
  }
}

exit 0
