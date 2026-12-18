# Read only named, visible controls of the foreground window, never text values.
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding $false
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes,WindowsBase
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class LemoForeground {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
}
'@
$request = [Console]::ReadLine() | ConvertFrom-Json
$handle = [LemoForeground]::GetForegroundWindow()
if ($handle -eq [IntPtr]::Zero) { throw 'No window' }
$root = [System.Windows.Automation.AutomationElement]::FromHandle($handle)
$walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
$queue = New-Object System.Collections.Queue
$queue.Enqueue($root)
$items = New-Object System.Collections.ArrayList
$budget = 300
while ($queue.Count -and $items.Count -lt 48) {
    $element = $queue.Dequeue()
    $info = $element.Current
    if ($info.IsPassword -or $info.IsOffscreen) { continue }
    $kind = $info.ControlType.ProgrammaticName.Split('.')[-1]
    if ($kind -in @('Button','MenuItem','TabItem','ListItem','Hyperlink','RadioButton','CheckBox','ComboBox') -and $info.IsEnabled) {
        $name = ($info.Name -replace '[\x00-\x1f]', ' ').Trim()
        if ($name.Length -gt 0 -and $name.Length -le 100) {
            $pattern = $null
            $action = ''
            if ($element.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$pattern)) {
                $action = 'Invoke'
            } elseif ($element.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$pattern)) {
                $action = 'Select'
            }
            if ($action) {
                $key = "$handle/$($info.ProcessId)/$($element.GetRuntimeId() -join '.')/$kind/$action/$name"
                if ($request.key -and $request.key -ceq $key) {
                    if ([LemoForeground]::GetForegroundWindow() -ne $handle) { throw 'Changed' }
                    if ($action -eq 'Invoke') { $pattern.Invoke() } else { $pattern.Select() }
                    [Console]::WriteLine('{"activated":true}')
                    exit 0
                }
                [void]$items.Add(@{key=$key;name=$name;kind=$kind})
            }
        }
    }
    if ($budget -gt 0 -and $kind -ne 'Edit') {
        $child = $walker.GetFirstChild($element)
        while ($child -and $budget -gt 0) {
            $queue.Enqueue($child)
            $budget--
            $child = $walker.GetNextSibling($child)
        }
    }
}
if ($request.key -or [LemoForeground]::GetForegroundWindow() -ne $handle) { throw 'Changed' }
[Console]::WriteLine((ConvertTo-Json -Compress -Depth 4 -InputObject @{items=$items.ToArray()}))
