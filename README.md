# HP Prime Studio

Tools for making Python apps for the HP Prime G2 on a PC:

* `vscode-extension/`: a VS Code extension that creates apps, adds files to them, runs them on the PC and sends them to the calculator.
* `python/`: `hpprime-desktop`, a PC copy of the calculator's `hpprime` module. Code that imports `hpprime` runs on the PC as is.
* `vscode-extension/tools/primelink.py`: a command-line USB tool that the extension also uses.
* `examples/Bounce/`: a two-file sample app.

## Install

```bash
python package_extension.py
code --install-extension dist/hp-prime-studio-0.1.0.vsix
pip install hidapi            # only needed for sending over USB
pip install -e python         # optional: hpprime for scripts outside VS Code
```

## Workflow

1. In VS Code, click the **HP Prime** icon on the left edge of the window, then **Create App**.
2. Write code in `src/main.py`. Add modules with **HP Prime: Add Python File to App**. IntelliSense knows `hpprime`.
3. Press **Ctrl+Alt+R** to run the app on the PC. Each `hpprime` call is printed, so you can see what it would draw.
4. Plug in the calculator. Once the status bar shows it as connected, press **Ctrl+Alt+U** (or 🚀) to send the app over USB.

## Shared code

Put constants and classes that several apps use in a `shared/` folder (**Create Shared Folder** in the Apps panel menu). They're copied into every app that lists the folder in `prime.json` `"shared"`, so `from constants import *` works in each app on the calculator. Subfolders of `shared/` are libraries that apps opt in to (**New Library Folder**), and **Set Shared Folder Location...** puts the shared folder anywhere, e.g. a parent folder used by several workspaces.

## CalcVault

The **CalcVault** view lists your CalcVault calculators and shows each one as HP Prime Python, ready to copy. The web app itself opens in a VS Code panel. See [vscode-extension/README.md](vscode-extension/README.md#calcvault).

## Remote use

Run VS Code's tunnel on the Windows PC that has your code and the Virtual Calculator. From any other computer, the emulator shows in a VS Code panel and takes your clicks and keys. See [vscode-extension/README.md](vscode-extension/README.md#remote-use-vs-code-tunnel).

## How sending works

| Target | Status |
|---|---|
| USB (default) | **Experimental.** Talks to the Prime G2 directly over USB HID. The Connectivity Kit isn't needed; close it while sending. |
| Virtual Calculator | Send and receive. Copies `<Name>.hpappdir` to and from `Documents/HP Prime/Calculators/Prime`, closing the emulator first (so it saves) and reopening it. |
| Connectivity Kit | Fallback only (right-click an app). Copies into `Documents/HP Connectivity Kit/Content`. |

The USB transfer format comes from community reverse-engineering, mainly [PrimeDev](https://github.com/BeatSkip/PrimeDev) and [libhpcalcs](https://github.com/debrouxl/hplp). It has not been tested against a real calculator. Back up the calculator with the Connectivity Kit before relying on it. If a send isn't accepted, try:

```bash
python vscode-extension/tools/primelink.py -v info
python vscode-extension/tools/primelink.py -v send "MyGame/build/MyGame.hpappdir"
python vscode-extension/tools/primelink.py -v send "MyGame/build/MyGame.hpappdir" --compress
```

`-v` logs every USB report.

## App file format

A Python-based app is a folder `<Name>.hpappdir` containing:

* `<Name>.hpapp`: app state. Byte 20 is the base app (`0x15` = Python).
* `<Name>.hpappprgm`: binary symbolic-view data. Its "Main" entry is left empty so the Prime runs `main.py`. The format is documented in `vscode-extension/lib/hpapp.js`.
* `<Name>.hpappnote`: the note, UTF-16LE.
* `*.py` and `icon.png`: copied from `src/` and the project folder.
