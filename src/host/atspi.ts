// AT-SPI2 via Gio. Embedded to keep the single-file deployment on antiX.
import { execFile } from "node:child_process";
import type { DesktopResult } from "../main/agent/work";

export const AT_SPI = String.raw`import sys, json, subprocess, time, hashlib
from gi.repository import Gio, GLib

def active():
    xid = subprocess.check_output(["xdotool","getactivewindow"],timeout=1).strip()
    pid = subprocess.check_output(["xdotool","getwindowpid",xid],timeout=1).strip()
    return int(xid), int(pid)

def call(bus, dest, obj, iface, method, sig=None, values=()):
    params = GLib.Variant(sig, values) if sig else None
    return bus.call_sync(dest, obj, iface, method, params, None, Gio.DBusCallFlags.NONE, 350, None).unpack()

def inspect(key):
    window = active()
    session = Gio.bus_get_sync(Gio.BusType.SESSION, None)
    address, = call(session,"org.a11y.Bus","/org/a11y/bus","org.a11y.Bus","GetAddress")
    bus = Gio.DBusConnection.new_for_address_sync(address, Gio.DBusConnectionFlags.AUTHENTICATION_CLIENT | Gio.DBusConnectionFlags.MESSAGE_BUS_CONNECTION, None, None)
    root = "/org/a11y/atspi/accessible/root"
    def query(ref, method, iface="Accessible", sig=None, values=()):
        return call(bus,*ref,"org.a11y.atspi."+iface,method,sig,values)
    def children(ref):
        return query(ref,"GetChildren")[0]
    def foreground(ref):
        state = query(ref,"GetState")[0][0]
        return bool(state & (1<<1)) and bool(state & (1<<25))
    items = []
    for app in children(("org.a11y.atspi.Registry",root))[:96]:
        try:
            pid, = call(bus,"org.freedesktop.DBus","/org/freedesktop/DBus","org.freedesktop.DBus","GetConnectionUnixProcessID","(s)",(app[0],))
            if pid != window[1]: continue
            windows = [w for w in children(app)[:32] if w[0]==app[0] and foreground(w)]
        except GLib.Error:
            continue
        if len(windows)!=1: continue
        top = windows[0]
        queue = [top]
        for ref in queue:
            if len(items)>=48 or time.monotonic()-start>3: break
            if ref[0]!=app[0]: continue
            activating = False
            try:
                role, = query(ref,"GetRoleName")
                if role in ("password text","entry","text","terminal"): continue
                state = query(ref,"GetState")[0][0]
                if ref!=top and not state & (1<<25): continue
                if role in ("push button","button","menu item","page tab","radio button","check box","toggle button","link","list item") and state & (1<<8) and state & (1<<30):
                    name, = call(bus,*ref,"org.freedesktop.DBus.Properties","Get","(ss)",("org.a11y.atspi.Accessible","Name"))
                    if not name.strip() or len(name)>100 or not name.isprintable(): continue
                    actions, = query(ref,"GetActions","Action")
                    for i in range(min(len(actions),8)):
                        action, = query(ref,"GetName","Action","(i)",(i,))
                        if action.lower() not in ("click","press","activate","select","toggle"): continue
                        token = hashlib.sha256(repr((window,top,ref,role,name,i,action)).encode()).hexdigest()
                        if key == token:
                            if active()!=window or not foreground(top): raise RuntimeError()
                            # A failed call may still have taken effect. Never retry it.
                            activating = True
                            success, = query(ref,"DoAction","Action","(i)",(i,))
                            return {"activated":bool(success)}
                        items.append(dict(name=name,kind=role,key=token))
                        break
                elif len(queue)<240:
                    queue.extend(children(ref)[:240-len(queue)])
            except GLib.Error:
                if activating: raise
        break
    if key or active()!=window: raise RuntimeError()
    return {"items":items}

start = time.monotonic()
print(json.dumps(inspect(json.load(sys.stdin).get("key"))))`;

export function atspi(env: NodeJS.ProcessEnv, key: string | undefined, signal: AbortSignal): Promise<DesktopResult> {
  return new Promise((resolve, reject) => {
    const proc = execFile("python3", ["-I", "-c", AT_SPI],
      { env, timeout: 5000, signal, maxBuffer: 128 * 1024, encoding: "utf8" }, (err, stdout) => {
        if (err) return reject(new Error("AT-SPI no disponible"));
        try { resolve(JSON.parse(stdout)); } catch { reject(new Error("Respuesta de AT-SPI inválida")); }
      });
    proc.stdin?.on("error", reject);
    proc.stdin?.end(JSON.stringify({ key }));
  });
}
