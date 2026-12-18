$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName PresentationFramework
$form = New-Object System.Windows.Window
$form.Title = 'Lemo UI test'
$form.Width = 260
$form.Height = 140
$layout = New-Object System.Windows.Controls.StackPanel
$form.Content = $layout
$button = New-Object System.Windows.Controls.Button
$button.Content = 'LemoTestActivate'
$button.Add_Click({ $button.Content = 'LemoTestSuccess' })
[void]$layout.Children.Add($button)
$secret = New-Object System.Windows.Controls.PasswordBox
$secret.Password = 'ExcludedFixture'
[void]$layout.Children.Add($secret)
function Invoke-LemoTestUI($payload) {
    $child = New-Object System.Diagnostics.Process
    $child.StartInfo.FileName = 'powershell.exe'
    # Restrict the test to our own form even when another window has focus.
    $source = Get-Content -LiteralPath (Join-Path $PSScriptRoot '..\resources\windows-ui.ps1') -Raw
    $source = $source.Replace('[LemoForeground]::GetForegroundWindow()', "([IntPtr]$windowId)")
    $child.StartInfo.Arguments = '-NoProfile -NonInteractive -STA -EncodedCommand ' + [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($source))
    $child.StartInfo.UseShellExecute = $false
    $child.StartInfo.CreateNoWindow = $true
    $child.StartInfo.RedirectStandardInput = $true
    $child.StartInfo.RedirectStandardOutput = $true
    $child.StartInfo.RedirectStandardError = $true
    $child.StartInfo.StandardOutputEncoding = [Text.Encoding]::UTF8
    [void]$form.Activate()
    [System.Windows.Forms.Application]::DoEvents()
    [void]$child.Start()
    $child.StandardInput.WriteLine(($payload | ConvertTo-Json -Compress))
    $child.StandardInput.Close()
    $result = $child.StandardOutput.ReadToEndAsync()
    $errorText = $child.StandardError.ReadToEndAsync()
    $timer = [Diagnostics.Stopwatch]::StartNew()
    while (-not $child.WaitForExit(10)) {
        [System.Windows.Forms.Application]::DoEvents()
        if ($timer.ElapsedMilliseconds -gt 6000) { $child.Kill(); throw 'Timeout' }
    }
    [System.Windows.Forms.Application]::DoEvents()
    if ($child.ExitCode) { throw $errorText.Result }
    if ($result.Result.Contains('ExcludedFixture')) { throw 'Password field exposed' }
    return $result.Result | ConvertFrom-Json
}
try {
    $form.Show()
    $windowId = (New-Object System.Windows.Interop.WindowInteropHelper($form)).Handle
    $list = Invoke-LemoTestUI @{}
    $target = $list.items | Where-Object { $_.name -ceq 'LemoTestActivate' }
    if (!$target.key) { throw ("Control missing. Kinds " + ($list.items.kind -join ",")) }
    $reply = Invoke-LemoTestUI @{key=$target.key}
    if (!$reply.activated -or $button.Content -ne 'LemoTestSuccess') { throw 'Activation failed' }
    $check = Invoke-LemoTestUI @{}
    if ($check.items.name -notcontains 'LemoTestSuccess') { throw 'Verification failed' }
    try { Invoke-LemoTestUI @{key=$target.key}; throw 'Stale ref accepted' }
    catch { if ($_.Exception.Message -notmatch 'Changed') { throw } }
    Write-Output 'ok: inspection, activation, verification, stale reference and password exclusion'
} finally { $form.Close() }
