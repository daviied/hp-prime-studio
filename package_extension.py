"""Bundle the hpprime library into the extension and build a .vsix.

    python package_extension.py

Writes dist/hp-prime-studio-<version>.vsix, installable with
    code --install-extension dist/hp-prime-studio-<version>.vsix
No Node.js or vsce needed: a .vsix is a zip with a small manifest.
"""

import json
import os
import shutil
import zipfile

ROOT = os.path.dirname(os.path.abspath(__file__))
if os.name == "nt" and not ROOT.startswith("\\\\?\\"):
    ROOT = "\\\\?\\" + ROOT     # allow paths longer than 260 characters
EXT = os.path.join(ROOT, "vscode-extension")
LIB = os.path.join(ROOT, "python")


def sync_python_lib():
    dest = os.path.join(EXT, "python")
    shutil.rmtree(dest, ignore_errors=True)
    shutil.copytree(os.path.join(LIB, "hpprime"), os.path.join(dest, "hpprime"),
                    ignore=shutil.ignore_patterns("__pycache__"))
    shutil.copy2(os.path.join(LIB, "hpprime_stub.py"), dest)


def manifest(pkg):
    return f"""<?xml version="1.0" encoding="utf-8"?>
<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011">
  <Metadata>
    <Identity Language="en-US" Id="{pkg['name']}" Version="{pkg['version']}" Publisher="{pkg['publisher']}"/>
    <DisplayName>{pkg['displayName']}</DisplayName>
    <Description xml:space="preserve">{pkg['description']}</Description>
    <Categories>{','.join(pkg['categories'])}</Categories>
    <Properties>
      <Property Id="Microsoft.VisualStudio.Code.Engine" Value="{pkg['engines']['vscode']}"/>
      <Property Id="Microsoft.VisualStudio.Code.ExtensionKind" Value="workspace"/>
    </Properties>
  </Metadata>
  <Installation>
    <InstallationTarget Id="Microsoft.VisualStudio.Code"/>
  </Installation>
  <Dependencies/>
  <Assets>
    <Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true"/>
    <Asset Type="Microsoft.VisualStudio.Services.Content.Details" Path="extension/README.md" Addressable="true"/>
  </Assets>
</PackageManifest>
"""


CONTENT_TYPES = """<?xml version="1.0" encoding="utf-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension=".json" ContentType="application/json"/>
  <Default Extension=".js" ContentType="application/javascript"/>
  <Default Extension=".md" ContentType="text/markdown"/>
  <Default Extension=".py" ContentType="text/plain"/>
  <Default Extension=".typed" ContentType="text/plain"/>
  <Default Extension=".svg" ContentType="image/svg+xml"/>
  <Default Extension=".hpapp" ContentType="application/octet-stream"/>
  <Default Extension=".vsixmanifest" ContentType="text/xml"/>
</Types>
"""


def build_vsix():
    with open(os.path.join(EXT, "package.json"), encoding="utf-8") as f:
        pkg = json.load(f)
    os.makedirs(os.path.join(ROOT, "dist"), exist_ok=True)
    out = os.path.join(ROOT, "dist", f"{pkg['name']}-{pkg['version']}.vsix")
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("extension.vsixmanifest", manifest(pkg))
        z.writestr("[Content_Types].xml", CONTENT_TYPES)
        for dirpath, dirnames, filenames in os.walk(EXT):
            dirnames[:] = [d for d in dirnames if d not in ("__pycache__", ".vscode", "node_modules")]
            for fn in filenames:
                abs_path = os.path.join(dirpath, fn)
                rel = os.path.relpath(abs_path, EXT).replace(os.sep, "/")
                z.write(abs_path, "extension/" + rel)
    return out


if __name__ == "__main__":
    sync_python_lib()
    print("Built", build_vsix())
