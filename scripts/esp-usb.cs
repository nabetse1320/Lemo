// USB helper for the touch board (firmware/esp-tactil). Finds its serial port and relays its lines.
// The parent decides what each gesture does. Lines from stdin starting with "LEMO-" go to the board (its
// wireless setup, which carries secrets: never print them). Exits when the parent closes stdin.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO.Ports;
using System.Threading;
using Microsoft.Win32;

class EspUsb {
    // Native USB of the ESP32-S3, and the CH343 serial chip behind its other connector.
    static readonly string[] Ids = { "VID_303A&PID_1001&MI_00", "VID_1A86&PID_55D3" };
    const string Greeting = "LEMO-TACTIL ";
    const string Network = "LEMO-RED ";
    const string Frame = "LEMO-TRAMA "; // Commands channel (board/channel.ts), opaque here.
    const int SilenceMs = 3500; // The board talks at least once per second.

    static List<string> Ports() {
        var present = new HashSet<string>(SerialPort.GetPortNames(), StringComparer.OrdinalIgnoreCase);
        var found = new List<string>();
        foreach (var id in Ids) {
            using (var key = Registry.LocalMachine.OpenSubKey(@"SYSTEM\CurrentControlSet\Enum\USB\" + id)) {
                if (key == null) continue;
                foreach (var instance in key.GetSubKeyNames())
                    using (var p = key.OpenSubKey(instance + @"\Device Parameters")) {
                        var name = p == null ? null : p.GetValue("PortName") as string;
                        if (name != null && present.Contains(name) && !found.Contains(name)) found.Add(name);
                    }
            }
        }
        return found;
    }

    static volatile SerialPort board; // Open port, once it has greeted us.
    static readonly object writing = new object();
    static void Send(string line) {
        var port = board;
        if (port == null || !line.StartsWith("LEMO-", StringComparison.Ordinal)) return;
        try { lock (writing) port.Write(line + "\n"); } catch (Exception) { }
    }

    static string last = "";
    static void Say(string line) {
        if (line == last) return; // States only once; board lines go straight out.
        last = line;
        Console.WriteLine(line);
    }

    // True if the port turned out to be the touch board.
    static bool Relay(string name) {
        bool ours = false;
        using (var port = new SerialPort(name, 115200)) {
            port.NewLine = "\n";
            port.ReadTimeout = 250;
            port.WriteTimeout = 1000;
            port.DtrEnable = false; // DTR and RTS reset an ESP32: leave them alone.
            port.RtsEnable = false;
            port.Open();
            var clock = Stopwatch.StartNew();
            string pending = "";
            try { while (clock.ElapsedMilliseconds < SilenceMs) {
                if (port.BytesToRead == 0) {
                    if (!port.IsOpen) break;
                    Thread.Sleep(5);
                    continue;
                }
                pending += port.ReadExisting();
                int end;
                while ((end = pending.IndexOf('\n')) >= 0) {
                    var line = pending.Substring(0, end).TrimEnd('\r');
                    pending = pending.Substring(end + 1);
                    if (ours && line.StartsWith(Network, StringComparison.Ordinal)) {
                        Console.WriteLine("NET " + line.Substring(Network.Length));
                        Send("LEMO-HOLA"); // Once per second: its LED turns green while we listen.
                    }
                    if (ours && line.StartsWith(Frame, StringComparison.Ordinal)) Console.WriteLine("FRAME " + line.Substring(Frame.Length));
                    if (ours && line == "LEMO-AVISO 1") Console.WriteLine("NEWS");
                    if (!line.StartsWith(Greeting, StringComparison.Ordinal)) continue;
                    if (!ours) { ours = true; board = port; Say("READY"); }
                    clock.Restart();
                    Console.WriteLine("DATA " + line.Substring(Greeting.Length));
                }
                if (pending.Length > 2048) pending = "";
            } } finally { board = null; }
        }
        return ours;
    }

    static void Main() {
        var parent = new Thread(() => {
            string line;
            while ((line = Console.ReadLine()) != null) Send(line);
            Environment.Exit(0);
        });
        parent.IsBackground = true;
        parent.Start();
        // Ports that do not talk like the board stay free until they are unplugged.
        var foreign = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        while (true) {
            var ports = Ports();
            foreign.IntersectWith(ports);
            string state = foreign.Count > 0 ? "OTHER" : "NOT_FOUND";
            foreach (var name in ports) {
                if (foreign.Contains(name)) continue;
                try {
                    if (Relay(name)) state = "LOST";
                    else { foreign.Add(name); state = "OTHER"; }
                } catch (UnauthorizedAccessException) { state = "BUSY"; }
                catch (Exception) { state = "LOST"; }
            }
            Say(state);
            Thread.Sleep(1000);
        }
    }
}
