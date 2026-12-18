$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding $false
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false

# Lemo input helper.
# Protocol: one JSON request per line on stdin, one JSON reply per line on stdout.
# Coordinates are physical (DPI-aware) pixels; the Electron side does the scaling.

$source = @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Threading;
using System.Drawing;
using System.Drawing.Imaging;

public static class LemoInput
{
    [DllImport("user32.dll")]
    private static extern int GetSystemMetrics(int index);

    public static string Frame(int w, int h, int width, int height)
    {
        if (w != GetSystemMetrics(0) || h != GetSystemMetrics(1) ||
            width < 1 || height < 1 || width > 1366 || height > 1366)
            throw new InvalidOperationException("Display changed");
        using (var full = new Bitmap(w, h, PixelFormat.Format24bppRgb))
        using (var small = new Bitmap(width, height, PixelFormat.Format24bppRgb))
        using (var output = new System.IO.MemoryStream())
        {
            using (var graphics = Graphics.FromImage(full))
                graphics.CopyFromScreen(0, 0, 0, 0, full.Size, CopyPixelOperation.SourceCopy);
            using (var graphics = Graphics.FromImage(small))
                graphics.DrawImage(full, 0, 0, width, height);
            small.Save(output, ImageFormat.Jpeg);
            return Convert.ToBase64String(output.ToArray());
        }
    }

    private const uint INPUT_MOUSE = 0;
    private const uint INPUT_KEYBOARD = 1;

    private const uint MOUSEEVENTF_LEFTDOWN = 0x0002;
    private const uint MOUSEEVENTF_LEFTUP = 0x0004;
    private const uint MOUSEEVENTF_RIGHTDOWN = 0x0008;
    private const uint MOUSEEVENTF_RIGHTUP = 0x0010;
    private const uint MOUSEEVENTF_MIDDLEDOWN = 0x0020;
    private const uint MOUSEEVENTF_MIDDLEUP = 0x0040;
    private const uint MOUSEEVENTF_WHEEL = 0x0800;
    private const uint MOUSEEVENTF_HWHEEL = 0x1000;

    private const uint KEYEVENTF_EXTENDEDKEY = 0x0001;
    private const uint KEYEVENTF_KEYUP = 0x0002;
    private const uint KEYEVENTF_UNICODE = 0x0004;

    private const int VK_RETURN = 0x0D;
    private const int VK_TAB = 0x09;

    [StructLayout(LayoutKind.Sequential)]
    public struct POINT
    {
        public int X;
        public int Y;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct MOUSEINPUT
    {
        public int dx;
        public int dy;
        public uint mouseData;
        public uint dwFlags;
        public uint time;
        public IntPtr dwExtraInfo;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct KEYBDINPUT
    {
        public ushort wVk;
        public ushort wScan;
        public uint dwFlags;
        public uint time;
        public IntPtr dwExtraInfo;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct HARDWAREINPUT
    {
        public uint uMsg;
        public ushort wParamL;
        public ushort wParamH;
    }

    [StructLayout(LayoutKind.Explicit)]
    public struct InputUnion
    {
        [FieldOffset(0)] public MOUSEINPUT mi;
        [FieldOffset(0)] public KEYBDINPUT ki;
        [FieldOffset(0)] public HARDWAREINPUT hi;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct INPUT
    {
        public uint type;
        public InputUnion U;
    }

    [DllImport("user32.dll", SetLastError = true)]
    public static extern bool SetProcessDpiAwarenessContext(IntPtr value);

    [DllImport("user32.dll", SetLastError = true)]
    public static extern bool SetProcessDPIAware();

    [DllImport("user32.dll", SetLastError = true)]
    public static extern bool SetCursorPos(int X, int Y);

    [DllImport("user32.dll", SetLastError = true)]
    public static extern bool GetCursorPos(out POINT lpPoint);

    [DllImport("user32.dll", SetLastError = true)]
    public static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);

    [DllImport("user32.dll")]
    public static extern uint MapVirtualKey(uint uCode, uint uMapType);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern short VkKeyScanW(char ch);

    // Per-monitor DPI awareness so that SetCursorPos uses physical pixels.
    public static string EnableDpiAwareness()
    {
        try
        {
            // DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 = -4
            if (SetProcessDpiAwarenessContext(new IntPtr(-4)))
            {
                return "per-monitor-v2";
            }
        }
        catch (EntryPointNotFoundException)
        {
            // Older Windows: fall through to the legacy API.
        }
        SetProcessDPIAware();
        return "system";
    }

    public static void MoveTo(int x, int y)
    {
        if (!SetCursorPos(x, y))
        {
            throw new InvalidOperationException("SetCursorPos failed (error " + Marshal.GetLastWin32Error() + ")");
        }
    }

    public static POINT CursorPosition()
    {
        POINT p;
        if (!GetCursorPos(out p))
        {
            throw new InvalidOperationException("GetCursorPos failed (error " + Marshal.GetLastWin32Error() + ")");
        }
        return p;
    }

    // Returns the virtual key in the low byte, shift/ctrl/alt in bits 8/9/10, or -1 if no key maps to ch.
    public static int VkScan(char ch)
    {
        short result = VkKeyScanW(ch);
        if (result == -1)
        {
            return -1;
        }
        return (int)(ushort)result;
    }

    public static void Button(string button, string action)
    {
        bool down = ParseAction(action);
        uint flag;
        switch (button)
        {
            case "left":
                flag = down ? MOUSEEVENTF_LEFTDOWN : MOUSEEVENTF_LEFTUP;
                break;
            case "right":
                flag = down ? MOUSEEVENTF_RIGHTDOWN : MOUSEEVENTF_RIGHTUP;
                break;
            case "middle":
                flag = down ? MOUSEEVENTF_MIDDLEDOWN : MOUSEEVENTF_MIDDLEUP;
                break;
            default:
                throw new ArgumentException("Unknown mouse button: " + button);
        }
        Send(MouseEvent(0, flag));
    }

    // Raw wheel deltas (multiples of 120). Positive dy = wheel up, positive dx = wheel right.
    public static void Wheel(int dy, int dx)
    {
        var events = new List<INPUT>();
        if (dy != 0)
        {
            events.Add(MouseEvent(unchecked((uint)dy), MOUSEEVENTF_WHEEL));
        }
        if (dx != 0)
        {
            events.Add(MouseEvent(unchecked((uint)dx), MOUSEEVENTF_HWHEEL));
        }
        if (events.Count > 0)
        {
            Send(events.ToArray());
        }
    }

    public static void Key(int vk, bool ext, string action)
    {
        bool down = ParseAction(action);
        ushort scan = (ushort)MapVirtualKey((uint)vk, 0);
        uint flags = (ext ? KEYEVENTF_EXTENDEDKEY : 0u) | (down ? 0u : KEYEVENTF_KEYUP);
        Send(KeyEvent((ushort)vk, scan, flags));
    }

    // Types text at the focused window: "\n" -> Enter, "\t" -> Tab, "\r" ignored, others as Unicode.
    public static void TypeText(string text)
    {
        if (text == null)
        {
            return;
        }
        foreach (char c in text)
        {
            if (c == '\r')
            {
                continue;
            }
            if (c == '\n')
            {
                Key(VK_RETURN, false, "down");
                Key(VK_RETURN, false, "up");
            }
            else if (c == '\t')
            {
                Key(VK_TAB, false, "down");
                Key(VK_TAB, false, "up");
            }
            else
            {
                TypeUnicode(c);
            }
            Thread.Sleep(5);
        }
    }

    private static void TypeUnicode(char c)
    {
        Send(KeyEvent(0, c, KEYEVENTF_UNICODE), KeyEvent(0, c, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP));
    }

    private static bool ParseAction(string action)
    {
        if (action == "down")
        {
            return true;
        }
        if (action == "up")
        {
            return false;
        }
        throw new ArgumentException("Unknown action: " + action);
    }

    private static INPUT MouseEvent(uint data, uint flags)
    {
        INPUT input = new INPUT();
        input.type = INPUT_MOUSE;
        input.U.mi = new MOUSEINPUT { dx = 0, dy = 0, mouseData = data, dwFlags = flags, time = 0, dwExtraInfo = IntPtr.Zero };
        return input;
    }

    private static INPUT KeyEvent(ushort vk, ushort scan, uint flags)
    {
        INPUT input = new INPUT();
        input.type = INPUT_KEYBOARD;
        input.U.ki = new KEYBDINPUT { wVk = vk, wScan = scan, dwFlags = flags, time = 0, dwExtraInfo = IntPtr.Zero };
        return input;
    }

    private static void Send(params INPUT[] inputs)
    {
        uint sent = SendInput((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(INPUT)));
        if (sent != (uint)inputs.Length)
        {
            throw new InvalidOperationException("SendInput sent " + sent + " of " + inputs.Length + " events (error " + Marshal.GetLastWin32Error() + ")");
        }
    }
}
'@

Add-Type -TypeDefinition $source -Language CSharp -ReferencedAssemblies System.Drawing
$dpiMode = [LemoInput]::EnableDpiAwareness()

function Get-ErrorMessage($err) {
    $e = $err.Exception
    while ($e.InnerException) { $e = $e.InnerException }
    return [string]$e.Message
}

function Write-Reply($obj) {
    [Console]::Out.WriteLine((ConvertTo-Json -Compress -InputObject $obj))
    [Console]::Out.Flush()
}

while (($line = [Console]::In.ReadLine()) -ne $null) {
    if ([string]::IsNullOrWhiteSpace($line)) { continue }
    $id = $null
    try {
        $req = $line | ConvertFrom-Json
        $id = $req.id
        $reply = @{ id = $id; ok = $true }
        switch ([string]$req.cmd) {
            'frame' {
                $reply.jpeg = [LemoInput]::Frame([int]$req.w, [int]$req.h, [int]$req.width, [int]$req.height)
            }
            'ping' {
                $reply.dpi = $dpiMode
            }
            'move' {
                [LemoInput]::MoveTo([int]$req.x, [int]$req.y)
            }
            'button' {
                [LemoInput]::Button([string]$req.button, [string]$req.action)
            }
            'wheel' {
                [LemoInput]::Wheel([int]$req.dy, [int]$req.dx)
            }
            'key' {
                [LemoInput]::Key([int]$req.vk, [bool]$req.ext, [string]$req.action)
            }
            'vkscan' {
                $char = [string]$req.char
                if ($char.Length -ne 1) { throw "vkscan expects exactly one character" }
                $r = [LemoInput]::VkScan($char[0])
                if ($r -lt 0) { throw "No key maps to the requested character" }
                $reply.vk = $r -band 0xFF
                $reply.shift = (($r -band 0x100) -ne 0)
                $reply.ctrl = (($r -band 0x200) -ne 0)
                $reply.alt = (($r -band 0x400) -ne 0)
            }
            'type' {
                [LemoInput]::TypeText([string]$req.text)
            }
            'cursor' {
                $p = [LemoInput]::CursorPosition()
                $reply.x = $p.X
                $reply.y = $p.Y
            }
            default {
                throw "Unknown command: $($req.cmd)"
            }
        }
        Write-Reply $reply
    } catch {
        Write-Reply @{ id = $id; ok = $false; error = (Get-ErrorMessage $_) }
    }
}
