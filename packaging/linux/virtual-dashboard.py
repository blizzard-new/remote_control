"""Run the host page on the user's virtual desktop. Read its private URL over stdin."""
import sys

import gi
gi.require_version("Gtk", "3.0")
gi.require_version("WebKit2", "4.1")
from gi.repository import Gtk, WebKit2

window = Gtk.Window(title="Uniway Remote")
window.set_default_size(900, 640)
web = WebKit2.WebView()
window.add(web)
window.connect("destroy", Gtk.main_quit)
web.connect("web-process-terminated", lambda *_: Gtk.main_quit())
url = sys.stdin.readline().strip()
if not url.startswith("http://127.0.0.1:"):
    raise SystemExit("Missing local host URL")
web.load_uri(url)
window.show_all()
window.iconify()
Gtk.main()
