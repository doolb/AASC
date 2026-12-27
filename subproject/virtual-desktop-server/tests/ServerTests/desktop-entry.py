"""只接受自测脚本建立的 Xvnc。比较固定样本，不输出获得的文本。"""
import os
import sys
from pathlib import Path

root = os.environ.get("VD_TEST_ISOLATED_X11", "")
pid = int(os.environ.get("VD_TEST_X_PID", "0"))
if not root.startswith("/tmp/vd-test-display.") or pid <= 1 or os.environ.get("XAUTHORITY") != root + "/auth":
    sys.exit(1)
args = Path(f"/proc/{pid}/cmdline").read_bytes().split(b"\x00")
if not all(item.encode() in args for item in (os.environ["DISPLAY"], root + "/rfb", "-rfbport", "-1")):
    sys.exit(1)
os.environ.update(GDK_BACKEND="x11", GTK_IM_MODULE="gtk-im-context-simple", NO_AT_BRIDGE="1",
                  GSETTINGS_BACKEND="memory", DBUS_SESSION_BUS_ADDRESS="disabled:")
import gi
gi.require_version("Gtk", "3.0")
gi.require_version("Gdk", "3.0")
from gi.repository import Gdk, GLib, Gtk

window = Gtk.Window()
box = Gtk.Entry()
window.add(box)
window.show_all()
window.get_window().focus(Gdk.CURRENT_TIME)
box.grab_focus()
focused = False
matched = False

def observe():
    global focused, matched
    if not focused and box.has_focus():
        focused = True
        print("focused", flush=True)
        GLib.timeout_add_seconds(12, Gtk.main_quit)
    if box.get_text() == "桌面 Aasc 42 · 拼音🙂":
        matched = True
        GLib.timeout_add(200, Gtk.main_quit)
        return False
    return True

GLib.timeout_add(50, observe)
GLib.timeout_add_seconds(35, Gtk.main_quit)
Gtk.main()
if not matched or box.get_text() != "桌面 Aasc 42 · 拼音🙂":
    print("GTK 输入验证未通过，收到字符数", len(box.get_text()), file=sys.stderr)
    sys.exit(2)
print("match", flush=True)
