# HP Prime Studio

Write Python apps for the HP Prime G2 in VS Code and send them to the calculator.

## Getting started

Click the **HP Prime** icon in the Activity Bar (the left edge of the window). It has two panels:

* **Apps** lists the apps in your workspace. Click **Create App** to make one. Hover over an app for ▶ (run on this PC), 🚀 (send to the calculator) and 📄 (add a Python file). Right-click it for more.
* **Calculator** shows whether a Prime is plugged in over USB, updated live.

The status bar shows the connection too, plus a 🚀 **Send to Prime** button while you're editing an app.

## Sending

**Send** goes straight to the calculator over USB. You don't need the Connectivity Kit; close it while sending, because it holds the USB connection. USB needs the `hidapi` Python package. If it's missing, the extension offers to install it.

## Shared code (constants and classes used by several apps)

Choose **Create Shared Folder** from the Apps panel's ··· menu. It makes a `shared/` folder at the top of your workspace with a starter `constants.py` and `common.py` (an example `Button` class), and offers to use it in every app. New apps use it automatically.

```python
from constants import *        # WHITE, KEY_ENTER, ...
from common import Button
```

* **How it works:** a Prime app can only import files inside itself, so shared files are copied into each app whenever it's built or sent. Each app gets the class *definition*. Apps don't share objects or variables while running.
* **Same file name in an app and in shared/:** the app's copy wins, and the build tells you so.
* **After editing a shared file:** you're offered **Send All Now**, because every app that uses it needs re-sending. You can also use 🚀 on the `shared/` row, or **Send All Apps**.
* **Which apps use it:** each app's `prime.json` has `"shared": ["../shared"]`. Right-click an app and choose **Choose Shared Folders...** to change that.
* **Libraries (subfolders):** use the new-folder button on a shared row (**New Library Folder**) to make e.g. `shared/physics/`. Each library is opt-in: pick which apps use it when you create it, or later with **Choose Shared Folders...**. The Prime has no subfolders, so a library's files are copied flat into the app; two libraries with the same file name trigger a build warning.
* **Shared folder outside the workspace:** choose **Set Shared Folder Location...** in the Apps panel's ··· menu and pick any folder, e.g. a parent folder used by several workspaces. This sets `hpprime.sharedFolder` (relative, e.g. `../shared`) and offers to update every app's `prime.json`. Move your existing files there yourself.
* **Receiving from the Virtual Calculator:** shared files stay in `shared/` and aren't duplicated into the app. You're warned if the emulator's copy differs.

## App icon

Right-click an app and choose **Set App Icon...**, then pick any PNG, JPG, GIF, BMP or TIFF. It's scaled to 38×38, the size of the Prime's built-in app icons, keeping its proportions on a transparent background, and saved as the app's `icon.png`. The sidebar shows it, and it goes to the calculator the next time you send the app. Run the command again to change or remove the icon. The size can be changed with the `hpprime.iconSize` setting.

## Deleting an app

Right-click an app in the Apps panel and choose **Delete App**. The app's folder goes to the Recycle Bin. Network drives have no Recycle Bin, so there you're asked before it's deleted permanently. If the app is also on the Virtual Calculator, you can remove it there too. The extension closes the emulator first (it saves) and reopens it, so the removal sticks. Apps on a real calculator are deleted on the calculator itself (Apps → highlight the app → Delete).

## Virtual Calculator (the emulator on your PC)

* **Send:** use the 🖥 button on an app, or **Send App to Virtual Calculator**. The emulator only reads apps when it starts and saves everything when it closes. So if it's open, the extension closes it (it saves first), installs the app, and reopens it. It asks before closing it unless you choose **Always Do This**.
* **Receive:** use the ☁ button in the Apps panel, or **Receive App from Virtual Calculator**. Pick a Python app on the emulator. If your workspace already has an app with that name, its files are replaced with the emulator's copy. Otherwise a new app folder is created. If the emulator is open, you can close it first to get changes you made inside it, or take the last saved copy.

Received apps keep their own settings in `base.hpapp`. Only Python apps can be received; PPL apps like a "None"-based program are left alone.

To make the emulator the default for 🚀 and `Ctrl+Alt+U`, set `hpprime.sendTarget` to `virtualCalculator`.

## Shortcuts

| Keys | Action |
|---|---|
| `Ctrl+Alt+R` | Run the app on this PC (prints each `hpprime` call) |
| `Ctrl+Alt+U` | Send the app to the calculator over USB |

## App layout

```
MyGame/
  prime.json     {"name": "MyGame", "entry": "main.py"}
  src/main.py    runs when the app starts
  src/*.py       other modules: import them normally
  icon.png       optional, 38x38
  note.txt       optional app note
```

The app is built as a Python-based app, the same kind the calculator makes with Apps → Python → Save. The `.hpapp` and `.hpappprgm` files come out byte-for-byte identical to ones the calculator writes. To base an app on your own saved app, put its `.hpapp` file in the project as `base.hpapp`.
