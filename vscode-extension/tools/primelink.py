#!/usr/bin/env python3
"""primelink - talk to an HP Prime over USB HID.

    python primelink.py list                 # find calculators
    python primelink.py info                 # handshake + calculator info
    python primelink.py send MyApp.hpappdir  # send an app (EXPERIMENTAL)
    python primelink.py send MyApp.hpappdir --dump packets.bin   # no USB

Needs the hidapi binding:  pip install hidapi

Protocol notes. The calculator starts in the legacy protocol (v1). The host
asks for the calculator info (command 0xFA), then switches to the framed V2
protocol with the packet FF EC 00 00 00 00 00 00. In V2 a message is split
into HID reports: the first is [01][message id u32le][size u32le][<=1015
bytes]; the rest are [sequence][<=1023 bytes]. The calculator answers each
message with an ACK report [FE 01 seq 00 position u32le message id u32le].
This follows the open-source PrimeDev project (github.com/BeatSkip/PrimeDev)
and libhpcalcs (github.com/debrouxl/hplp). File transfer *to* the
calculator is not documented by HP and has not been verified on every
firmware, which is why `send` is marked experimental. Make a backup with
the Connectivity Kit before relying on it.
"""

import argparse
import json
import os
import sys
import time
import zlib

VID = 0x03F0
MODELS = {0x0441: "HP Prime (G1)", 0x1541: "HP Prime (rev C)", 0x2441: "HP Prime G2"}

CMD_INFO = 0xFA
CMD_FILE = 0xF7

TYPE_APP = 0x02
TYPE_APPNOTE = 0x07
TYPE_APPPRGM = 0x08

FIRST_CHUNK = 1015
NEXT_CHUNK = 1023


class LinkError(Exception):
    pass


# ------------------------------------------------------------------ CRC

def _crc_table():
    table = []
    for i in range(256):
        crc = i << 8
        for _ in range(8):
            crc = ((crc << 1) ^ 0x1021) if crc & 0x8000 else (crc << 1)
        table.append(crc & 0xFFFF)
    return table


_CRC_TABLE = _crc_table()


def crc16(data):
    """CRC-16/CCITT (XModem form, initial value 0), as used by the Prime."""
    crc = 0
    for b in data:
        crc = (_CRC_TABLE[((crc >> 8) ^ b) & 0xFF] ^ (crc << 8)) & 0xFFFF
    return crc


# ------------------------------------------------------- file payloads

def file_packet(ftype, name, data, compress=False):
    """Wrap one calculator file in a 0xF7 transfer payload.

    Uncompressed layout (libhpcalcs):
        F7 01 [size u32be] [type] [name len] [crc16 le] [name utf16le] [data]
    where size counts everything after the first 6 bytes and the CRC covers
    the first `size` bytes with the CRC field zeroed.

    Compressed layout (PrimeDev): F7 03 [len u32be] [crc16 le] 00 00 [zlib].
    """
    nm = name.encode("utf-16-le")
    if len(nm) > 255:
        raise LinkError("file name too long: %s" % name)
    if not compress:
        size = 4 + len(nm) + len(data)
        pkt = bytearray([CMD_FILE, 0x01]) + size.to_bytes(4, "big")
        pkt += bytes([ftype, len(nm), 0, 0]) + nm + data
        crc = crc16(pkt[:size])
        pkt[8] = crc & 0xFF
        pkt[9] = crc >> 8
        return bytes(pkt)
    inner = bytes([ftype, len(nm)]) + nm + data
    inner = (len(inner)).to_bytes(4, "big") + inner
    z = zlib.compress(inner)
    pkt = bytearray([CMD_FILE, 0x03]) + (len(z) + 4).to_bytes(4, "big") + bytes(4) + z
    crc = crc16(pkt[:len(z) + 4])
    pkt[6] = crc & 0xFF
    pkt[7] = crc >> 8
    return bytes(pkt)


def read_appdir(path):
    """Load a <Name>.hpappdir folder into (name, hpapp, note, prgm, files)."""
    path = os.path.abspath(path)
    base = os.path.basename(path.rstrip("\\/"))
    if not base.endswith(".hpappdir"):
        raise LinkError("expected a <Name>.hpappdir folder, got %s" % path)
    name = base[: -len(".hpappdir")]

    def read(fn, required=True):
        p = os.path.join(path, fn)
        if not os.path.exists(p):
            if required:
                raise LinkError("missing %s" % fn)
            return b""
        with open(p, "rb") as f:
            return f.read()

    hpapp = read(name + ".hpapp")
    note = read(name + ".hpappnote", False)
    prgm = read(name + ".hpappprgm", False)
    files = []
    for fn in sorted(os.listdir(path)):
        if fn.startswith(name + ".hpapp") or os.path.isdir(os.path.join(path, fn)):
            continue
        files.append((fn, read(fn)))
    return name, hpapp, note, prgm, files


def app_payloads(appdir, compress=False):
    """Transfer payloads for an app: the APP record, then its program."""
    name, hpapp, note, prgm, files = read_appdir(appdir)
    body = bytearray()
    body += len(hpapp).to_bytes(4, "big") + hpapp
    body += len(note).to_bytes(4, "big") + note
    body += bytes([0, 0, 0, 2, 0, 0])          # start of the attached-files list
    for fn, data in files:
        nm = fn.encode("utf-16-le")
        body += (len(nm) + 2 + len(data)).to_bytes(4, "big") + nm + b"\x00\x00" + data
    out = [("APP " + name, file_packet(TYPE_APP, name, bytes(body), compress))]
    if prgm:
        out.append(("APPPRGM " + name, file_packet(TYPE_APPPRGM, name, prgm, compress)))
    return name, out


# --------------------------------------------------------------- HID

def _hid():
    try:
        import hid  # pip install hidapi
    except ImportError:
        raise LinkError("Python module 'hid' not found. Run: pip install hidapi")
    return hid


def enumerate_prime():
    hid = _hid()
    found = []
    for d in hid.enumerate(VID, 0):
        pid = d.get("product_id")
        if pid in MODELS:
            found.append({
                "model": MODELS[pid], "product_id": pid,
                "product": d.get("product_string") or "",
                "serial": d.get("serial_number") or "",
                "path": d.get("path"),
            })
    return found


class Prime:
    def __init__(self, verbose=False):
        found = enumerate_prime()
        if not found:
            raise LinkError("No HP Prime found on USB. Is it plugged in and on? "
                            "Close the Connectivity Kit, which holds the device open.")
        self.info = found[0]
        self.report = 1024 if self.info["product_id"] == 0x2441 else 64
        self.verbose = verbose
        self.msg_id = 1
        hid = _hid()
        if hasattr(hid, "device"):             # hidapi (cython)
            self.dev = hid.device()
            self.dev.open_path(self.info["path"])
            self._write = lambda b: self.dev.write(b)
            self._read = lambda n, t: bytes(self.dev.read(n, t))
        else:                                  # pyhidapi (ctypes)
            self.dev = hid.Device(path=self.info["path"])
            self._write = lambda b: self.dev.write(bytes(b))
            self._read = lambda n, t: self.dev.read(n, t) or b""

    def close(self):
        try:
            self.dev.close()
        except Exception:
            pass

    def _log(self, *a):
        if self.verbose:
            print(*a, file=sys.stderr)

    def write_report(self, data):
        if len(data) > self.report:
            raise LinkError("report too large")
        buf = bytes([0]) + bytes(data) + bytes(self.report - len(data))
        self._log("> %s" % bytes(data[:16]).hex())
        if self._write(buf) < 0:
            raise LinkError("USB write failed")

    def read_report(self, timeout_ms=2000):
        data = self._read(self.report + 1, timeout_ms)
        if data:
            self._log("< %s" % data[:16].hex())
        return data

    # -- legacy (v1) handshake ---------------------------------------
    def handshake(self):
        self.write_report(bytes([0x00, CMD_INFO, 0, 0, 0, 0, 0, 0]))
        info = bytearray()
        deadline = time.time() + 5
        expected = None
        while time.time() < deadline:
            r = self.read_report(1000)
            if not r:
                continue
            if expected is None:
                if r[0] != 0x00 or r[1] != CMD_INFO:
                    continue
                expected = int.from_bytes(r[3:7], "big")
                info += r[7:]
            else:
                info += r[1:]
            if len(info) >= expected:
                break
        if expected is None:
            raise LinkError("Calculator did not answer the info request.")
        info = bytes(info[:expected])
        # switch to the V2 framed protocol
        self.write_report(bytes([0xFF, 0xEC, 0, 0, 0, 0, 0, 0]))
        time.sleep(0.05)
        return info

    # -- V2 messages --------------------------------------------------
    def send_message(self, payload, timeout_s=10):
        mid = self.msg_id
        self.msg_id += 1
        frames = [bytes([1]) + mid.to_bytes(4, "little") + len(payload).to_bytes(4, "little")
                  + payload[:FIRST_CHUNK]]
        pos, seq = FIRST_CHUNK, 2
        while pos < len(payload):
            if seq >= 0xFE:
                raise LinkError("message too large for one transfer (%d bytes)" % len(payload))
            frames.append(bytes([seq]) + payload[pos:pos + NEXT_CHUNK])
            pos += NEXT_CHUNK
            seq += 1
        for f in frames:
            self.write_report(f)
        deadline = time.time() + timeout_s
        while time.time() < deadline:
            r = self.read_report(500)
            if not r or r[0] != 0xFE:
                continue
            ack_id = int.from_bytes(r[8:12], "little")
            if r[1] == 0x01 and ack_id == mid:
                return True
            if r[1] == 0x00:
                resend = r[2]
                self._log("NACK, resending from frame %d" % resend)
                for f in frames[max(resend - 1, 0):]:
                    self.write_report(f)
        raise LinkError("No acknowledgement from the calculator (message %d)." % mid)


def utf16_strings(blob, minlen=3):
    out, cur = [], []
    for i in range(0, len(blob) - 1, 2):
        ch = blob[i] | blob[i + 1] << 8
        if 32 <= ch < 0xD800:
            cur.append(chr(ch))
        else:
            if len(cur) >= minlen:
                out.append("".join(cur))
            cur = []
    if len(cur) >= minlen:
        out.append("".join(cur))
    return out


def _alive(pid):
    """True while process `pid` is running (never signals it)."""
    if os.name != "nt":
        try:
            os.kill(pid, 0)
            return True
        except ProcessLookupError:
            return False
        except PermissionError:
            return True
    import ctypes
    k32 = ctypes.windll.kernel32
    h = k32.OpenProcess(0x1000, False, pid)        # PROCESS_QUERY_LIMITED_INFORMATION
    if not h:
        return False
    code = ctypes.c_ulong()
    ok = k32.GetExitCodeProcess(h, ctypes.byref(code))
    k32.CloseHandle(h)
    return bool(ok) and code.value == 259          # STILL_ACTIVE


# ---------------------------------------------------------------- CLI

def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--json", action="store_true", help="machine-readable output")
    ap.add_argument("-v", "--verbose", action="store_true", help="log USB traffic")
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("list")
    w = sub.add_parser("watch", help="print the device list (JSON) each time it changes")
    w.add_argument("--interval", type=float, default=1.0)
    w.add_argument("--parent-pid", type=int, help="exit when this process ends")
    sub.add_parser("info")
    s = sub.add_parser("send")
    s.add_argument("appdir")
    s.add_argument("--compress", action="store_true",
                   help="use the zlib-compressed transfer format")
    s.add_argument("--dump", metavar="FILE",
                   help="write the payloads to FILE instead of sending")
    args = ap.parse_args(argv)

    def emit(obj, text):
        print(json.dumps(obj) if args.json else text)

    try:
        if args.cmd == "list":
            found = enumerate_prime()
            for d in found:
                d.pop("path", None)
            emit({"ok": True, "devices": found},
                 "\n".join("%s  %s  serial %s" % (d["model"], d["product"], d["serial"])
                           for d in found) or "No HP Prime found.")
            return 0

        if args.cmd == "watch":
            # Enumerating does not open the device, so this is safe to run
            # alongside transfers.
            last = None
            while args.parent_pid is None or _alive(args.parent_pid):
                found = enumerate_prime()
                for d in found:
                    d.pop("path", None)
                if found != last:
                    print(json.dumps({"ok": True, "devices": found}), flush=True)
                    last = found
                time.sleep(args.interval)
            return 0

        if args.cmd == "send" and args.dump:
            name, payloads = app_payloads(args.appdir, args.compress)
            with open(args.dump, "wb") as f:
                for _, p in payloads:
                    f.write(len(p).to_bytes(4, "little") + p)
            emit({"ok": True, "app": name, "payloads": [[t, len(p)] for t, p in payloads]},
                 "Wrote %d payload(s) for %s to %s" % (len(payloads), name, args.dump))
            return 0

        prime = Prime(args.verbose)
        try:
            info = prime.handshake()
            if args.cmd == "info":
                strings = utf16_strings(info)
                emit({"ok": True, "model": prime.info["model"], "strings": strings},
                     "%s\n%s" % (prime.info["model"], "\n".join(strings)))
                return 0
            name, payloads = app_payloads(args.appdir, args.compress)
            for title, p in payloads:
                if not args.json:
                    print("Sending %s (%d bytes)..." % (title, len(p)))
                prime.send_message(p)
            emit({"ok": True, "app": name}, "Sent %s to the calculator." % name)
            return 0
        finally:
            prime.close()
    except LinkError as e:
        emit({"ok": False, "error": str(e)}, "Error: %s" % e)
        return 1


if __name__ == "__main__":
    sys.exit(main())
