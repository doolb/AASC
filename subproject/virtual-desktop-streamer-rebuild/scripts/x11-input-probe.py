"""实机观测窗。只观察本窗口收到的 X11 事件，绝不抓取全局按键或记录按键内容。"""
import signal
import socket
import time
import tkinter as tk


def run_probe():
    root = tk.Tk()
    root.title("Virtual Desktop | X11 input probe")
    root.attributes("-fullscreen", True)
    canvas = tk.Canvas(root, bg="#102338", highlightthickness=0)
    canvas.pack(expand=True, fill="both")
    w, h = root.winfo_screenwidth(), root.winfo_screenheight()
    counts = dict(down=0, up=0, press=0, release=0, motion=0)
    font = "DejaVu Sans Mono"

    def label(x, y, size, color, value=""):
        return canvas.create_text(x*w, y*h, anchor="w", font=(font, int(size*h/1080), "bold"), fill=color, text=value)

    label(.10, .19, 30, "#64dbc7", f"{socket.gethostname()}   /   Linux X11   /   {w} x {h}")
    clock = label(.09, .38, 104, "#f3f4eb")
    canvas.create_rectangle(.10*w, .545*h, .90*w, .555*h, fill="#304960", width=0)
    marker = canvas.create_oval(0, 0, 0, 0, fill="#ffbc74", width=0)
    keys = label(.10, .71, 30, "#f3f4eb")
    mouse = label(.10, .81, 30, "#f3f4eb")
    label(.10, .93, 16, "#99b1c8", "LIVE DESKTOP     /     XTEST EVENT COUNTS     /     ESC TO CLOSE")

    def handle(kind):
        counts[kind] += 1
        if kind != "motion":
            print(time.monotonic_ns(), kind, counts[kind], flush=True)

    def draw():
        now = time.time_ns() // 1_000_000
        value = time.strftime("%H:%M:%S", time.localtime(now // 1000))
        canvas.itemconfigure(clock, text=f"{value}.{now % 1000:03d}")
        x, y = w * (.10 + .8 * (now % 2000) / 2000), h * .55
        canvas.coords(marker, x - 16, y - 16, x + 16, y + 16)
        canvas.itemconfigure(keys, text="KEYBOARD   down {down:4}   up {up:4}".format(**counts))
        canvas.itemconfigure(mouse, text="POINTER   press {press:4}   up {release:4}   move {motion:5}".format(**counts))
        root.after(16, draw)

    for event, kind in (("KeyPress", "down"), ("KeyRelease", "up"), ("Motion", "motion"),
                        ("ButtonPress", "press"), ("ButtonRelease", "release")):
        root.bind("<" + event + ">", lambda _, what=kind: handle(what))
    root.bind("<Escape>", lambda _: root.destroy())
    signal.signal(signal.SIGTERM, lambda *_: root.after_idle(root.destroy))
    root.after(200, root.focus_force)
    draw()
    root.mainloop()


if __name__ == "__main__":
    run_probe()
