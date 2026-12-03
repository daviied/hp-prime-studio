# hpprime-desktop

A PC copy of the HP Prime's `hpprime` Python module. The same code imports and runs on a laptop as on the calculator. Drawing calls are checked (graphic number 0–9, integer colors) but draw nothing. Input functions report that nothing is pressed.

```bash
pip install -e .
```

```python
from hpprime import *

fillrect(0, 0, 0, 320, 240, 0xFFFFFF, 0xFFFFFF)   # clear the screen
textout(0, 10, 10, "Hello", 0x000000)
t = eval("ticks")
```

All 31 names from the calculator's module are present: `arc`, `blit`, `circle`, `dimgrob`, `eval`, `fillrect`, `get_cartesian`, `grob`, `grobh`, `grobw`, `keyboard`, `line`, `mouse`, `pixon`, `rect`, `set_cartesian`, `strblit` and `textout`, plus the `_c` (Cartesian) variants where the Prime has them.

## Seeing what your program does

```bash
HPPRIME_TRACE=1 python main.py      # prints each hpprime call
HPPRIME_WARN=1  python main.py      # warns on eval() strings it can't answer
```

## Testing with fake input

`hpprime_stub` exists only on the PC. Use it from test code, never from code that goes on the calculator.

```python
import hpprime_stub
hpprime_stub.on_eval("CHOOSE", lambda e: 2)   # menu answer
hpprime_stub.set_keyboard(1 << 30)            # hold key 30 (Enter)
hpprime_stub.record(); ...; hpprime_stub.calls()
```

`eval()` answers a few common PPL expressions itself: `ticks`, `getkey` (returns -1), `mouse(n)` (returns -1), `RGB(r,g,b)` and `WAIT(t)`. Everything else returns 0 unless you register a handler.
