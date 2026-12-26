// Windows events for the board rules (src/main/board/rules.ts). Watches only what a rule needs.
// Input:  WATCH NOTIFY|PROGRAMS|POWER 0|1, MEDIA <key>. Exits when the parent closes stdin.
// Output: NOTIFY <app name b64> <app id b64>, ACCESS <status>, OPENED|CLOSED <process b64>, POWER <percent> <ac 0|1>.
// Of a notification it only reads which app sent it, never its text.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using Windows.Foundation;
using Windows.UI.Notifications;
using Windows.UI.Notifications.Management;

class PcEvents {
    static volatile bool notify, programs, power;
    static readonly object writing = new object();
    static void Say(string line) { lock (writing) Console.WriteLine(line); }
    static string Pack(string text) { return string.IsNullOrEmpty(text) ? "-" : Convert.ToBase64String(Encoding.UTF8.GetBytes(text)); }

    static async Task<T> Wait<T>(IAsyncOperation<T> op) {
        while (op.Status == AsyncStatus.Started) await Task.Delay(8);
        return op.GetResults();
    }

    // Polling: NotificationChanged fails for apps without package identity.
    static async Task Notifications() {
        UserNotificationListener listener = null;
        HashSet<uint> seen = null;
        string access = "";
        while (true) {
            await Task.Delay(notify ? 400 : 1000);
            if (!notify) { seen = null; access = ""; continue; }
            string now;
            IReadOnlyList<UserNotification> list = null;
            try {
                if (listener == null) listener = UserNotificationListener.Current;
                now = listener.GetAccessStatus().ToString();
                if (now == "Allowed") list = await Wait(listener.GetNotificationsAsync(NotificationKinds.Toast));
            } catch (Exception ex) { now = "Error:" + ex.HResult; }
            if (now != access) { access = now; Say("ACCESS " + now); }
            if (list == null) { seen = null; continue; }
            var ids = new HashSet<uint>();
            foreach (var item in list) {
                ids.Add(item.Id);
                if (seen == null || seen.Contains(item.Id)) continue; // The first pass only learns what was there.
                string name = null, id = null;
                try { id = item.AppInfo.AppUserModelId; } catch (Exception) { }
                try { name = item.AppInfo.DisplayInfo.DisplayName; } catch (Exception) { }
                Say("NOTIFY " + Pack(name) + " " + Pack(id));
            }
            seen = ids;
        }
    }

    static void Programs() {
        HashSet<string> seen = null;
        while (true) {
            Thread.Sleep(programs ? 1500 : 1000);
            if (!programs) { seen = null; continue; }
            var now = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (var p in Process.GetProcesses()) using (p) now.Add(p.ProcessName);
            if (seen != null) {
                foreach (var name in now) if (!seen.Contains(name)) Say("OPENED " + Pack(name));
                foreach (var name in seen) if (!now.Contains(name)) Say("CLOSED " + Pack(name));
            }
            seen = now;
        }
    }

    [StructLayout(LayoutKind.Sequential)]
    struct PowerStatus { public byte Ac, Flag, Percent, Saver; public int Life, FullLife; }
    [DllImport("kernel32.dll")] static extern bool GetSystemPowerStatus(out PowerStatus status);
    [DllImport("user32.dll")] static extern void keybd_event(byte key, byte scan, uint flags, UIntPtr extra);

    static void Power() {
        string last = "";
        while (true) {
            Thread.Sleep(power ? 5000 : 1000);
            PowerStatus s;
            if (!power) { last = ""; continue; }
            if (!GetSystemPowerStatus(out s) || s.Percent > 100) continue; // 255: no battery.
            string now = "POWER " + s.Percent + " " + (s.Ac == 1 ? 1 : 0);
            if (now != last) { last = now; Say(now); }
        }
    }

    static readonly Dictionary<string, byte> Keys = new Dictionary<string, byte> {
        { "play_pause", 0xB3 }, { "next", 0xB0 }, { "previous", 0xB1 }, { "stop", 0xB2 },
        { "mute", 0xAD }, { "volume_down", 0xAE }, { "volume_up", 0xAF } };

    static void Background(ThreadStart run) { var t = new Thread(run); t.IsBackground = true; t.Start(); }

    static void Main() {
        Background(() => Notifications().GetAwaiter().GetResult());
        Background(Programs);
        Background(Power);
        string line;
        while ((line = Console.ReadLine()) != null) {
            var part = line.Split(' ');
            if (part[0] == "WATCH" && part.Length == 3) {
                bool on = part[2] == "1";
                if (part[1] == "NOTIFY") notify = on;
                if (part[1] == "PROGRAMS") programs = on;
                if (part[1] == "POWER") power = on;
            }
            byte key;
            if (part[0] == "MEDIA" && part.Length == 2 && Keys.TryGetValue(part[1], out key)) {
                keybd_event(key, 0, 1, UIntPtr.Zero); // Extended key, down and up.
                keybd_event(key, 0, 3, UIntPtr.Zero);
            }
        }
    }
}
