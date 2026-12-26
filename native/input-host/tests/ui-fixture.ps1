# Ventana de prueba para src/ui_tests.rs y, con -Activate, para scripts/test-windows-ui.mjs.
# Sin -Activate no toma el foco al abrirse.
# Escribe por stdout su hwnd y luego una línea JSON por cada cambio que ve la propia app: así la prueba
# comprueba el efecto sin fiarse de lo que responde el helper. Se cierra al cerrarse stdin (o a los 40 s).
param([switch]$Activate)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false
Add-Type -AssemblyName PresentationFramework
[xml]$xaml = @'
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
        xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
        Title="Lemo UI test" Width="300" Height="430" ShowActivated="False" ShowInTaskbar="False">
  <StackPanel>
    <Button x:Name="save" Content="Guardar"/>
    <CheckBox x:Name="check" Content="Avisos"/>
    <ToggleButton x:Name="bold" Content="Negrita"/>
    <ComboBox x:Name="combo" AutomationProperties.Name="Idioma">
      <ComboBoxItem Content="Frances"/>
      <ComboBoxItem Content="Aleman"/>
    </ComboBox>
    <Label x:Name="label" Content="Ciudad"/>
    <TextBox x:Name="city" AutomationProperties.LabeledBy="{Binding ElementName=label}"/>
    <TextBox x:Name="telefono"/>
    <TextBox x:Name="notes" AutomationProperties.Name="Notas" Text="CONTENIDO-PRIVADO"/>
    <TextBox x:Name="leaky" AutomationProperties.Name="VALOR-COMO-NOMBRE" Text="VALOR-COMO-NOMBRE"/>
    <TextBox x:Name="short" AutomationProperties.Name="Codigo postal" MaxLength="5"/>
    <TextBox x:Name="multi" AutomationProperties.Name="Direccion" AcceptsReturn="True" Height="40"/>
    <TextBox AutomationProperties.Name="Solo lectura" IsReadOnly="True"/>
    <TextBox AutomationProperties.Name="Desactivado" IsEnabled="False"/>
    <PasswordBox x:Name="secret" AutomationProperties.Name="Clave" Password="CLAVE-PRIVADA"/>
  </StackPanel>
</Window>
'@
$window = [Windows.Markup.XamlReader]::Load((New-Object System.Xml.XmlNodeReader $xaml))
function Get-Part($name) { $window.FindName($name) }
function Write-Event($what, $value) {
    [Console]::WriteLine((ConvertTo-Json -Compress @{ what = $what; value = $value }))
}
(Get-Part save).Add_Click({ Write-Event 'save' $true })
# Marcar por UI Automation lanza Checked/Unchecked, no Click (asi es WPF).
foreach ($toggle in 'check', 'bold') {
    (Get-Part $toggle).Add_Checked({ Write-Event $this.Name $true })
    (Get-Part $toggle).Add_Unchecked({ Write-Event $this.Name $false })
}
(Get-Part combo).Add_SelectionChanged({ Write-Event 'combo' ([string](Get-Part combo).SelectedItem.Content) })
(Get-Part city).Add_TextChanged({ Write-Event 'city' (Get-Part city).Text })
(Get-Part notes).Add_TextChanged({ Write-Event 'notes' (Get-Part notes).Text })
(Get-Part short).Add_TextChanged({ Write-Event 'short' (Get-Part short).Text })
(Get-Part multi).Add_TextChanged({ Write-Event 'multi' (Get-Part multi).Text })
(Get-Part secret).Add_PasswordChanged({ Write-Event 'secret' $true })
if ($Activate) {
    $window.ShowActivated = $true
    $window.Topmost = $true
    (Get-Part city).Add_GotKeyboardFocus({ Write-Event 'focus' 'city' })
}
$window.Add_ContentRendered({
    if ($Activate) { [void]$window.Activate() }
    [Console]::WriteLine((New-Object System.Windows.Interop.WindowInteropHelper($window)).Handle.ToInt64())
})
$closed = [Console]::OpenStandardInput().ReadAsync((New-Object byte[] 1), 0, 1)
$started = [Diagnostics.Stopwatch]::StartNew()
$timer = New-Object System.Windows.Threading.DispatcherTimer
$timer.Interval = [TimeSpan]::FromMilliseconds(100)
$timer.Add_Tick({ if ($closed.IsCompleted -or $started.Elapsed.TotalSeconds -gt 40) { $window.Close() } })
$timer.Start()
[void]$window.ShowDialog()
