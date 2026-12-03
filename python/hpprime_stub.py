"""Controls for the desktop ``hpprime`` stand-in. Does not exist on the Prime.

Import this only from PC-side test code, never from code that ships to the
calculator::

    import hpprime_stub
    hpprime_stub.trace(True)                 # print every hpprime call
    hpprime_stub.on_eval("CHOOSE", lambda expr: 2)   # fake a menu answer
    hpprime_stub.set_keyboard(1 << 4)        # pretend key 4 is held
    hpprime_stub.calls()                     # list of (name, args) recorded
"""

import os
import sys

_trace = os.environ.get("HPPRIME_TRACE", "") not in ("", "0")
_warn_unknown = os.environ.get("HPPRIME_WARN", "") not in ("", "0")
_calls = []
_record_calls = False
_eval_handlers = []
_keys = 0
_touch = ([], [])


def trace(enabled=True):
    """Print each hpprime call to stderr as it happens."""
    global _trace
    _trace = enabled


def warn_unknown_eval(enabled=True):
    """Warn when ``eval`` gets an expression the stand-in can't answer."""
    global _warn_unknown
    _warn_unknown = enabled


def record(enabled=True):
    """Start (or stop) keeping a list of calls, readable with :func:`calls`."""
    global _record_calls
    _record_calls = enabled


def calls():
    """Recorded ``(name, args)`` tuples since :func:`record` / :func:`reset`."""
    return list(_calls)


def reset():
    """Clear recorded calls, eval handlers, keys and touches."""
    global _keys, _touch
    del _calls[:]
    del _eval_handlers[:]
    _keys = 0
    _touch = ([], [])


def on_eval(prefix, handler):
    """Answer ``hpprime.eval`` calls whose text starts with ``prefix``.

    Matching ignores case and leading spaces. ``handler(expr)`` returns the
    value ``eval`` should give back. Later handlers win over earlier ones.
    """
    _eval_handlers.insert(0, (prefix.strip().lower(), handler))


def set_keyboard(mask):
    """Value returned by ``hpprime.keyboard()`` (bit n = key n held)."""
    global _keys
    _keys = int(mask)


def set_mouse(finger1=None, finger2=None):
    """Value returned by ``hpprime.mouse()``; each finger is a list or None."""
    global _touch
    _touch = (list(finger1 or []), list(finger2 or []))


# ---- used by hpprime ----------------------------------------------------

def _record(name, args):
    if _record_calls:
        _calls.append((name, tuple(args)))
    if _trace:
        print("[hpprime] %s(%s)" % (name, ", ".join(repr(a) for a in args)),
              file=sys.stderr)


def _custom_eval(expr):
    low = expr.strip().lower()
    for prefix, handler in _eval_handlers:
        if low.startswith(prefix):
            return True, handler(expr)
    return False, None


def _keyboard():
    return _keys


def _mouse():
    return [list(_touch[0]), list(_touch[1])]
