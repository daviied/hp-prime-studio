"""Desktop stand-in for the HP Prime ``hpprime`` module.

On the calculator, ``hpprime`` is the bridge between MicroPython and the
Prime's graphics/keyboard/PPL subsystem. This package exposes the same names
so that code written for the calculator imports, type-checks and runs on a
PC. It does not emulate the screen: drawing calls are accepted and validated
but draw nothing, and input functions report "nothing pressed".

Graphics conventions (same as the calculator):
  * ``G`` is a graphic-object number 0-9. ``G0`` is the 320x240 screen.
  * Functions without a suffix take pixel coordinates (origin top-left).
  * ``*_c`` variants take Cartesian coordinates of the current plot window.
  * Colors are 0xRRGGBB integers (e.g. 0xFF0000 is red).

Set the environment variable ``HPPRIME_TRACE=1`` (or call
``hpprime_stub.trace(True)``) to print every call, which is handy for
checking what your program would draw. See ``hpprime_stub`` for hooks that
let you script ``eval``/``keyboard``/``mouse`` results in tests.
"""

import re as _re
import sys as _sys
import time as _time

import hpprime_stub as _stub

__all__ = [
    "arc", "arc_c", "blit", "blit_c", "circle", "circle_c", "dimgrob",
    "dimgrob_c", "eval", "fillrect", "fillrect_c", "get_cartesian", "grob",
    "grob_c", "grobh", "grobh_c", "grobw", "grobw_c", "keyboard", "line",
    "line_c", "mouse", "pixon", "pixon_c", "rect", "rect_c", "set_cartesian",
    "strblit", "strblit_c", "textout", "textout_c",
]

SCREEN_W = 320
SCREEN_H = 240

# Only the sizes of graphic objects are tracked, so grobw/grobh return what a
# program set with dimgrob. No pixels are stored.
_grob_sizes = {0: (SCREEN_W, SCREEN_H)}
for _g in range(1, 10):
    _grob_sizes[_g] = (SCREEN_W, SCREEN_H)

# Default Cartesian window of the Prime's function plot.
_cartesian = [-15.9, 15.9, -10.9, 10.9]

_start = _time.monotonic()


def _check_g(g):
    if not isinstance(g, int) or not 0 <= g <= 9:
        raise ValueError("graphic object must be an int 0-9, got %r" % (g,))


def _check_color(c):
    if not isinstance(c, int):
        raise TypeError("color must be an int like 0xRRGGBB, got %r" % (c,))


def _log(name, *args):
    _stub._record(name, args)


# ---------------------------------------------------------------- drawing

def pixon(g, x, y, color):
    """Set pixel (x, y) of graphic ``g`` to ``color``."""
    _check_g(g); _check_color(color)
    _log("pixon", g, x, y, color)


def pixon_c(g, x, y, color):
    """Cartesian-coordinate version of :func:`pixon`."""
    _check_g(g); _check_color(color)
    _log("pixon_c", g, x, y, color)


def line(g, x1, y1, x2, y2, color):
    """Draw a line from (x1, y1) to (x2, y2)."""
    _check_g(g); _check_color(color)
    _log("line", g, x1, y1, x2, y2, color)


def line_c(g, x1, y1, x2, y2, color):
    """Cartesian-coordinate version of :func:`line`."""
    _check_g(g); _check_color(color)
    _log("line_c", g, x1, y1, x2, y2, color)


def rect(g, x, y, w, h, edge_color, fill_color=None):
    """Draw a w x h rectangle at (x, y), optionally filled."""
    _check_g(g); _check_color(edge_color)
    if fill_color is not None:
        _check_color(fill_color)
    _log("rect", g, x, y, w, h, edge_color, fill_color)


def rect_c(g, x, y, w, h, edge_color, fill_color=None):
    """Cartesian-coordinate version of :func:`rect`."""
    _check_g(g); _check_color(edge_color)
    _log("rect_c", g, x, y, w, h, edge_color, fill_color)


def fillrect(g, x, y, w, h, edge_color, fill_color):
    """Draw a filled w x h rectangle at (x, y).

    Clearing the screen is ``fillrect(0, 0, 0, 320, 240, bg, bg)``.
    """
    _check_g(g); _check_color(edge_color); _check_color(fill_color)
    _log("fillrect", g, x, y, w, h, edge_color, fill_color)


def fillrect_c(g, x, y, w, h, edge_color, fill_color):
    """Cartesian-coordinate version of :func:`fillrect`."""
    _check_g(g); _check_color(edge_color); _check_color(fill_color)
    _log("fillrect_c", g, x, y, w, h, edge_color, fill_color)


def circle(g, x, y, r, color):
    """Draw a circle of radius r centred on (x, y)."""
    _check_g(g); _check_color(color)
    _log("circle", g, x, y, r, color)


def circle_c(g, x, y, r, color):
    """Cartesian-coordinate version of :func:`circle`."""
    _check_g(g); _check_color(color)
    _log("circle_c", g, x, y, r, color)


def arc(g, x, y, r, a1, a2, color):
    """Draw an arc of radius r centred on (x, y) from angle a1 to a2."""
    _check_g(g); _check_color(color)
    _log("arc", g, x, y, r, a1, a2, color)


def arc_c(g, x, y, r, a1, a2, color):
    """Cartesian-coordinate version of :func:`arc`."""
    _check_g(g); _check_color(color)
    _log("arc_c", g, x, y, r, a1, a2, color)


def textout(g, x, y, text, color):
    """Draw ``text`` with its top-left corner at (x, y).

    Returns the x coordinate just past the text. The desktop stand-in
    estimates this with the Prime's small font (about 7 px per character).
    The background is not erased; use ``fillrect`` first if needed.
    """
    _check_g(g); _check_color(color)
    _log("textout", g, x, y, text, color)
    return int(x) + 7 * len(str(text))


def textout_c(g, x, y, text, color):
    """Cartesian-coordinate version of :func:`textout`."""
    _check_g(g); _check_color(color)
    _log("textout_c", g, x, y, text, color)
    return x


# --------------------------------------------------------- graphic objects

def dimgrob(g, w, h, color):
    """Resize graphic ``g`` to w x h pixels and fill it with ``color``."""
    _check_g(g); _check_color(color)
    if g == 0:
        raise ValueError("G0 is the screen and cannot be resized")
    _grob_sizes[g] = (int(w), int(h))
    _log("dimgrob", g, w, h, color)


def dimgrob_c(g, w, h, color):
    """Cartesian-size version of :func:`dimgrob`."""
    dimgrob(g, w, h, color)


def grob(g, *args):
    """Create graphic ``g`` from data (wraps PPL GROB). Accepted, no-op."""
    _check_g(g)
    _log("grob", g, *args)


def grob_c(g, *args):
    """Cartesian version of :func:`grob`. Accepted, no-op."""
    _check_g(g)
    _log("grob_c", g, *args)


def grobw(g):
    """Width in pixels of graphic ``g``."""
    _check_g(g)
    return _grob_sizes[g][0]


def grobh(g):
    """Height in pixels of graphic ``g``."""
    _check_g(g)
    return _grob_sizes[g][1]


def grobw_c(g):
    """Width of graphic ``g`` in Cartesian units."""
    _check_g(g)
    return (_cartesian[1] - _cartesian[0]) * _grob_sizes[g][0] / SCREEN_W


def grobh_c(g):
    """Height of graphic ``g`` in Cartesian units."""
    _check_g(g)
    return (_cartesian[3] - _cartesian[2]) * _grob_sizes[g][1] / SCREEN_H


def blit(g_dst, x, y, g_src, *src_rect):
    """Copy graphic ``g_src`` (or a sub-rectangle) into ``g_dst`` at (x, y).

    ``src_rect`` may be ``x1, y1, x2, y2`` and an optional transparent color.
    """
    _check_g(g_dst); _check_g(g_src)
    _log("blit", g_dst, x, y, g_src, *src_rect)


def blit_c(g_dst, x, y, g_src, *src_rect):
    """Cartesian-coordinate version of :func:`blit`."""
    _check_g(g_dst); _check_g(g_src)
    _log("blit_c", g_dst, x, y, g_src, *src_rect)


def strblit(g_dst, x, y, w, h, g_src, *src_rect):
    """Stretch-copy ``g_src`` into a w x h box at (x, y) of ``g_dst``."""
    _check_g(g_dst); _check_g(g_src)
    _log("strblit", g_dst, x, y, w, h, g_src, *src_rect)


def strblit_c(g_dst, x, y, w, h, g_src, *src_rect):
    """Cartesian-coordinate version of :func:`strblit`."""
    _check_g(g_dst); _check_g(g_src)
    _log("strblit_c", g_dst, x, y, w, h, g_src, *src_rect)


def set_cartesian(xmin, xmax, ymin, ymax):
    """Set the Cartesian window used by the ``*_c`` functions."""
    _cartesian[:] = [xmin, xmax, ymin, ymax]
    _log("set_cartesian", xmin, xmax, ymin, ymax)


def get_cartesian():
    """Return the Cartesian window as ``[xmin, xmax, ymin, ymax]``."""
    return list(_cartesian)


# ------------------------------------------------------------------ input

def keyboard():
    """Bitmask of the keys held down right now (bit n = key number n).

    On the PC this is always 0 unless a test sets it with
    ``hpprime_stub.set_keyboard``.
    """
    return _stub._keyboard()


def mouse():
    """Touch state as two lists, one per finger.

    Each list is ``[x, y, x_orig, y_orig, type]``, or empty if that finger
    is not touching. On the PC no finger is ever down unless a test sets one
    with ``hpprime_stub.set_mouse``.
    """
    return _stub._mouse()


# ---------------------------------------------------------- eval (PPL/CAS)

_rgb_re = _re.compile(r"^\s*rgb\s*\(\s*([^,]+),([^,]+),([^,)]+)(?:,([^)]+))?\)\s*$", _re.I)
_wait_re = _re.compile(r"^\s*wait\s*\(\s*([^)]*)\)\s*$", _re.I)


def eval(expr):
    """Evaluate a PPL expression on the calculator and return its result.

    There is no PPL interpreter on the PC. A handful of common expressions
    return sensible values so programs keep running:

      ``ticks``          milliseconds since the program started
      ``getkey``         -1 (no key pressed)
      ``mouse(1)``...    -1 (no touch)
      ``RGB(r,g,b)``     the 0xRRGGBB integer
      ``WAIT(t)``        sleeps t seconds (``WAIT(0)``/``WAIT()`` return -1
                         at once instead of waiting for a key)

    Anything else returns 0. Use ``hpprime_stub.on_eval`` to supply your own
    results, for example to fake an ``INPUT`` or ``CHOOSE`` answer in a test.
    """
    if not isinstance(expr, str):
        raise TypeError("eval() expects a PPL expression string")
    _log("eval", expr)
    handled, value = _stub._custom_eval(expr)
    if handled:
        return value

    e = expr.strip()
    low = e.lower()
    if low == "ticks":
        return int((_time.monotonic() - _start) * 1000)
    if low in ("getkey", "getkey()"):
        return -1
    if _re.match(r"^mouse\s*\(\s*\d\s*\)$", low):
        return -1
    if low in ("mouse", "mouse()"):
        return [[], []]
    m = _rgb_re.match(e)
    if m:
        try:
            r, g, b = (_num(v) & 0xFF for v in m.group(1, 2, 3))
            return (r << 16) | (g << 8) | b
        except Exception:
            pass
    m = _wait_re.match(e)
    if m:
        arg = m.group(1).strip()
        try:
            secs = float(arg) if arg else 0.0
        except ValueError:
            secs = 0.0
        if secs > 0:
            _time.sleep(secs)
            return 0
        return -1
    if _stub._warn_unknown:
        print("[hpprime] eval(%r) has no PC equivalent; returning 0" % expr,
              file=_sys.stderr)
    return 0


def _num(s):
    s = s.strip()
    try:
        return int(s, 0)
    except ValueError:
        return int(float(s))
