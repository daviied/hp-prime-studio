"""Turn a CalcVault calculator into a MicroPython program with CalcVault's own
converter (hpprime2/sync/cvsync/pyexport.py), for servers that don't have the
/api/calculators/{id}/micropython endpoint yet.

    python cvexport.py <path to hpprime2/sync>  < {"calc": ..., "tree": ...}

Prints {"ok": true, "filename": ..., "code": ...} or {"ok": false, "error": ...}.
"""
import json
import os
import sys


def main():
    sync_dir = sys.argv[1]
    if not os.path.isfile(os.path.join(sync_dir, "cvsync", "pyexport.py")):
        print(json.dumps({"ok": False, "error": "cvsync/pyexport.py not found in %s" % sync_dir}))
        return 1
    sys.path.insert(0, sync_dir)
    from cvsync import pyexport

    data = json.loads(sys.stdin.buffer.read().decode("utf-8"))
    calc, tree = data["calc"], data["tree"]
    print(json.dumps({"ok": True, "filename": pyexport.filename(calc), "code": pyexport.program(calc, tree)}))
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as e:  # report, so VS Code can show it
        print(json.dumps({"ok": False, "error": "%s: %s" % (type(e).__name__, e)}))
        sys.exit(1)
