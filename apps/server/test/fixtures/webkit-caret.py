# Where WebKit draws the caret, as it tells input methods: the only way to ask it without a screen.
# Runs WebKitGTK on a headless display (broadwayd). argv: a script for the page, then JSON
# [[name, text, arrow-lefts], ...]. Prints one JSON line a case: the caret's x. Then it stays until
# it's stopped, or its stdin ends.
import json, resource, sys
import gi
gi.require_version('Gdk', '3.0')
gi.require_version('Gtk', '3.0')
gi.require_version('WebKit2', '4.1')
from gi.repository import Gdk, GLib, Gtk, WebKit2

resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
SCRIPT, CASES = sys.argv[1], json.loads(sys.argv[2])
PAGE = '''<!doctype html><body style="margin:0"><textarea rows=3 placeholder="Message Codex" style="box-sizing:border-box;
width:400px;border:0;margin:0;padding:0 10px;outline:0;font:20px sans-serif;line-height:30px;resize:none;unicode-bidi:plaintext;text-align:start"></textarea>'''


class Input(WebKit2.InputMethodContext):
    area = None
    heard = False

    # WebKit says a box takes what's typed. Till then it drops letters, though the page says the box has the keyboard.
    def do_notify_focus_in(self):
        self.heard = True

    def do_notify_focus_out(self):
        self.heard = False

    def do_notify_cursor_area(self, x, y, w, h):
        self.area = (x, y)


# The headless display has no font scale of its own, and the page's would be negative.
Gtk.Settings.get_default().set_property('gtk-xft-dpi', 96 * 1024)
window = Gtk.Window()
window.set_default_size(420, 200)
view, typing, loop = WebKit2.WebView(), Input(), GLib.MainLoop()
window.add(view)
view.set_input_method_context(typing)
window.show_all()
window.present()


def wait(ms):
    GLib.timeout_add(ms, lambda: (loop.quit(), False)[1])
    loop.run()


def run(js, ms=150):
    view.run_javascript(js, None, None)
    wait(ms)


def until(so, why):
    for _ in range(400):
        if so():
            return
        wait(25)
    sys.exit(why)


# Until the page has all of `text`, and has drawn it: on a busy machine that is long after the last letter.
DRAWN = '''(() => { const a = document.querySelector('textarea'); const look = () => a.value.length === %d
  ? requestAnimationFrame(() => requestAnimationFrame(() => { document.title = %s; })) : setTimeout(look, 10); look(); })()'''


def drawn(name, text):
    view.run_javascript(DRAWN % (len(text), json.dumps(name)), None, None)
    until(lambda: view.get_title() == name, 'the page never had all of %r' % text)
    # The caret's place comes on its own after that: where it is once it stops moving.
    area = None
    while area != typing.area:
        area = typing.area
        wait(200)


def focus(widget):
    event = Gdk.Event.new(Gdk.EventType.FOCUS_CHANGE)
    event.focus_change.window = window.get_window()
    event.focus_change.in_ = 1
    widget.send_focus_change(event)


loaded = view.connect('load-changed', lambda _, e: e == WebKit2.LoadEvent.FINISHED and loop.quit())
for name, text, back in CASES:
    typing.heard = False
    view.load_html(PAGE, 'http://localhost/')
    loop.run()
    view.grab_focus()
    focus(window)
    focus(view)
    run(SCRIPT + ";document.querySelector('textarea').focus();0")
    until(lambda: typing.heard, 'WebKit never took the box for one to type in')
    # Typed, a letter at a time, as a keyboard's are.
    for letter in text:
        typing.emit('committed', letter)
        wait(15)
    drawn(name, text)
    if back:
        run("{const a=document.querySelector('textarea');const n=a.value.length-%d;a.setSelectionRange(n,n)}" % back)
        drawn(name + ', moved', text)
    wait(200)
    print(json.dumps({'name': name, 'x': typing.area[0] if typing.area else None}), flush=True)

# broadwayd (GTK 3.24) aborts when a client leaves it: the test stops it first, then this.
sys.stdin.read()
