"""Disposable full-screen GTK fixture. No files or network access."""
import gi
import os
import secrets
gi.require_version("Gtk", "3.0")
from gi.repository import Gtk, GLib

window = Gtk.Window(title="Lemo · prueba de accesibilidad")
window.connect("destroy", Gtk.main_quit)
window.fullscreen()
box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=24)
box.set_halign(Gtk.Align.CENTER)
box.set_valign(Gtk.Align.CENTER)
window.add(box)
button = Gtk.Button(label="Validar Lemo")
box.add(button)
secret = Gtk.Entry()
secret.set_visibility(False)
secret.set_text("excluded-test-value")
box.add(secret)
def clicked(widget):
    code = secrets.token_hex(3).upper()
    widget.set_label("Verificado " + code)
    print("RESULT", code, flush=True)
    GLib.timeout_add_seconds(55, Gtk.main_quit)
button.connect("clicked", clicked)
window.show_all()
window.present()
print("READY", os.getpid(), flush=True)
GLib.timeout_add_seconds(210, Gtk.main_quit)
Gtk.main()
