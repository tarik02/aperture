#!/usr/bin/python3
"""One WebKit network session and a separate undecorated Wayland window per view."""

import base64
import itertools
import json
import os
from pathlib import Path
import socket
import sys
import uuid

import gi

gi.require_version("Gtk", "4.0")
gi.require_version("GdkWayland", "4.0")
gi.require_version("WebKit", "6.0")
from gi.repository import GdkWayland, GLib, Gtk, WebKit

shared = Path(sys.argv[1])
options, features = map(json.loads, sys.argv[2:])
profile = Path("/profile")
state = profile / "windows.json"
listener = socket.socket(socket.AF_UNIX)
listener.bind(str(shared / "webkit.sock"))
listener.listen(1)
channel, _ = listener.accept()
listener.close()
os.environ["WEBKIT_INSPECTOR_HTTP_SERVER"] = "127.0.0.1:9222"
Gtk.init()
Gtk.Settings.get_default().set_property("gtk-xft-dpi", 96 * 1024)
loop = GLib.MainLoop()
network = WebKit.NetworkSession.new(str(profile / "data"), str(profile / "cache"))
network.set_proxy_settings(
    WebKit.NetworkProxyMode.CUSTOM,
    WebKit.NetworkProxySettings.new("socks5://127.0.0.1:1080", []),
)
network.get_cookie_manager().set_persistent_storage(
    str(profile / "cookies.sqlite"), WebKit.CookiePersistentStorage.SQLITE
)
windows = {}
requests = {}
serial = itertools.count(1)
page_script = """(() => {
    const bind = name => payload => window.webkit.messageHandlers[name].postMessage(payload);
    const apertureMenu = bind("apertureMenu");
    const apertureTyping = bind("apertureTyping");
    const apertureDragTarget = bind("apertureDragTarget");
""" + Path("/etc/pages.js").read_text() + "})();"


def send(message):
    channel.sendall(json.dumps(message, ensure_ascii=False).encode() + b"\n")


def committed_uri(view):
    if not view.is_loading():
        return None
    item = view.get_back_forward_list().get_current_item()
    return item.get_uri()[:65536] if item else ""


def publish(*_):
    send({
        "views": [
            {
                "id": key,
                "page": view.get_page_id(),
                "load": view.load_phase,
                "navigation": view.navigation,
                "title": (view.get_title() or "")[:4096],
                "url": (view.get_uri() or "")[:65536],
                "committed": committed_uri(view),
                "opener": opener,
                "back": view.can_go_back(),
                "forward": view.can_go_forward(),
            }
            for key, (_, view, opener) in windows.items()
        ],
        "requests": [
            {"id": i, "target": key, "multiple": request.get_select_multiple()}
            for i, (key, request) in requests.items()
        ],
    })


def download_started(_, download):
    if not features["downloads"]:
        download.cancel()
        return

    def destination(item, suggested):
        folder = Path("/files/downloads")
        name = Path(suggested).name.lstrip(".") or "download"
        dest = folder / name
        if dest.exists():
            dest = folder / f"{uuid.uuid4()}-{name}"
        item.set_destination(str(dest))
        return True

    def finished(item):
        send({"saved": {"filepath": item.get_destination(), "url": item.get_request().get_uri()}})

    done = download.connect("finished", finished)
    download.connect("failed", lambda item, _: item.disconnect(done))
    download.connect("decide-destination", destination)


network.connect("download-started", download_started)


def choose(view, request, key):
    if features["uploads"]:
        requests[next(serial)] = (key, request)
        publish()
    else:
        request.cancel()
    return True


def cancel_requests(key):
    for i, (target, request) in list(requests.items()):
        if target == key:
            del requests[i]
            request.cancel()


def close(key):
    entry = windows.pop(key, None)
    if entry is None:
        return
    cancel_requests(key)
    entry[0].destroy()
    publish()


def load_phase(view, phase, detail=None):
    view.load_phase = phase
    # Keep the command's outcome even if WebKit immediately loads its error page.
    nav = view.navigation
    if nav and (
        nav["phase"] == "started"
        or (nav["phase"] == "pending" and phase in ("started", "fragment"))
    ):
        nav.update(phase=phase, detail=detail)
    publish()


def load_failed(view, event, _, error):
    if event != WebKit.LoadEvent.COMMITTED:
        aborted = error.matches(
            WebKit.NetworkError.quark(), WebKit.NetworkError.CANCELLED
        ) or error.matches(
            WebKit.PolicyError.quark(), WebKit.PolicyError.FRAME_LOAD_INTERRUPTED_BY_POLICY_CHANGE
        )
        load_phase(view, "aborted" if aborted else "failed", error.message[:4096])
    return False


def loading_changed(view, _):
    if not view.is_loading() and view.navigation and view.navigation["phase"] == "pending":
        load_phase(view, "fragment")


def binding_called(_, value, key, name):
    if key not in windows or not value.is_string():
        return
    payload = value.to_string()
    if len(payload) <= 1024 * 1024:
        send({"target": key, "binding": name, "payload": payload})


def create(opener=None):
    key = uuid.uuid4().hex
    win = Gtk.Window(decorated=False)
    manager = WebKit.UserContentManager()
    for name in ("apertureMenu", "apertureTyping", "apertureDragTarget"):
        manager.connect(f"script-message-received::{name}", binding_called, key, name)
        manager.register_script_message_handler(name, "aperture")
    manager.add_script(WebKit.UserScript.new_for_world(
        page_script, WebKit.UserContentInjectedFrames.ALL_FRAMES,
        WebKit.UserScriptInjectionTime.START, "aperture", None, None,
    ))
    args = {"related_view": windows[opener][1]} if opener else {"network_session": network}
    view = WebKit.WebView(user_content_manager=manager, **args)
    settings = view.get_settings()
    settings.set_enable_developer_extras(True)
    settings.set_enable_smooth_scrolling(not options["instant_scrolling"])
    settings.set_media_playback_requires_user_gesture(not options["autoplay"])
    if options["no_web_security"]:
        settings.set_disable_web_security(True)
    if os.getenv("GSK_RENDERER") == "cairo":
        settings.set_hardware_acceleration_policy(WebKit.HardwareAccelerationPolicy.NEVER)
    available = WebKit.Settings.get_all_features()
    for i in range(available.get_length()):
        feature = available.get(i)
        if feature.get_identifier() in ("StorageAPI", "FileSystem", "FileSystemWritableStream", "AccessHandle"):
            settings.set_feature_enabled(feature, True)
    view.load_phase = "finished"
    view.navigation = None
    windows[key] = (win, view, opener)
    win.set_child(view)
    win.connect("map", lambda w: GdkWayland.WaylandToplevel.set_application_id(
        w.get_surface(), "me.aperture." + key
    ))
    win.connect("close-request", lambda _: close(key) or True)
    view.connect("create", lambda *_: create(key)[1])
    view.connect("close", lambda _: close(key))
    view.connect("run-file-chooser", choose, key)
    view.connect("context-menu", lambda *_: True)
    view.connect("script-dialog", lambda *_: True)
    view.connect("notify::uri", publish)
    view.connect("notify::title", publish)
    view.connect("notify::is-loading", loading_changed)
    view.connect("load-failed", load_failed)
    view.connect("web-process-terminated", lambda *_: close(key))
    view.get_back_forward_list().connect("changed", publish)

    def changed(view, event):
        if event == WebKit.LoadEvent.STARTED:
            load_phase(view, "started")
        elif event == WebKit.LoadEvent.COMMITTED:
            cancel_requests(key)
            load_phase(view, "committed")
        elif event == WebKit.LoadEvent.FINISHED and view.load_phase == "started":
            load_phase(view, "aborted")
        elif event == WebKit.LoadEvent.FINISHED and view.load_phase == "committed":
            load_phase(view, "finished")
        else:
            publish()

    view.connect("load-changed", changed)
    if opener:
        view.connect("ready-to-show", lambda _: win.present())
    else:
        win.present()
    view.grab_focus()
    return key, view


def shutdown():
    saved = []
    for _, view, _ in windows.values():
        data = view.get_session_state().serialize().get_data()
        saved.append(base64.b64encode(data).decode())
    temp = state.with_suffix(".new")
    temp.write_text(json.dumps(saved))
    temp.replace(state)
    for win, _, _ in windows.values():
        win.destroy()
    loop.quit()


def handle(msg):
    action = msg["action"]
    if action == "open":
        key, view = create()
        view.load_uri("about:blank")
        publish()
        return key
    if action == "shutdown":
        return shutdown()
    if action == "answer":
        pending = requests.pop(msg["id"], None)
        if not pending:
            return False
        _, request = pending
        if msg["files"]:
            request.select_files(msg["files"])
        else:
            request.cancel()
        publish()
        return True
    key = msg["target"]
    if action == "close":
        return close(key)
    _, view, _ = windows[key]
    if action == "navigate":
        view.load_phase = "pending"
        view.navigation = {"id": next(serial), "phase": "pending"}
        view.load_uri(msg["url"])
        publish()
        return view.navigation["id"]
    elif action == "reload":
        view.reload()
    elif action == "traverse":
        item = view.get_back_forward_list().get_nth_item(msg["delta"])
        if item:
            view.go_to_back_forward_list_item(item)
        return item is not None
    elif action == "back":
        view.go_back()
    elif action == "forward":
        view.go_forward()
    else:
        raise ValueError("unknown command")


buffer = bytearray()


def receive(*_):
    data = channel.recv(65536)
    if not data:
        loop.quit()
        return False
    buffer.extend(data)
    while b"\n" in buffer:
        line, _, rest = buffer.partition(b"\n")
        buffer[:] = rest
        try:
            send({"result": handle(json.loads(line))})
        except Exception as error:
            send({"error": str(error)})
    return True


GLib.io_add_watch(channel.fileno(), GLib.IO_IN | GLib.IO_HUP, receive)
if options["reduced_motion"]:
    Gtk.Settings.get_default().set_property("gtk-enable-animations", False)
if state.exists():
    for encoded in json.loads(state.read_text()):
        _, view = create()
        data = GLib.Bytes.new(base64.b64decode(encoded))
        view.restore_session_state(WebKit.WebViewSessionState.new(data))
        item = view.get_back_forward_list().get_current_item()
        if item:
            view.go_to_back_forward_list_item(item)
        else:
            view.load_uri("about:blank")
if not windows:
    handle({"action": "open"})
publish()
loop.run()
