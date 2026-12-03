'use strict';
// Turning any image into an app icon PNG (38x38 on the Prime by default).

const fs = require('fs');
const { execFile } = require('child_process');

// Scales the image to fit `size` x `size`, keeping its proportions, centred
// on a transparent square. Uses Windows' built-in System.Drawing, so PNG,
// JPG, GIF, BMP and TIFF all work without installing anything.
const PS_SCRIPT = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$size = [int]$env:HPP_SIZE
$src = [System.Drawing.Image]::FromFile($env:HPP_SRC)
try {
  $scale = [Math]::Min($size / $src.Width, $size / $src.Height)
  $w = [Math]::Max(1, [int][Math]::Round($src.Width * $scale))
  $h = [Math]::Max(1, [int][Math]::Round($src.Height * $scale))
  $bmp = New-Object System.Drawing.Bitmap($size, $size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.Clear([System.Drawing.Color]::Transparent)
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
  $g.DrawImage($src, [int](($size - $w) / 2), [int](($size - $h) / 2), $w, $h)
  $g.Dispose()
  $bmp.Save($env:HPP_DEST, [System.Drawing.Imaging.ImageFormat]::Png)
  $bmp.Dispose()
  "{0}x{1}" -f $src.Width, $src.Height
} finally { $src.Dispose() }
`;

function pngSize(buf) {
  if (buf.length < 24 || buf.subarray(1, 4).toString() !== 'PNG') return null;
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

// Convert `src` into a `size` x `size` PNG at `dest`. Resolves with the
// original dimensions, e.g. "512x512".
function convertIcon(src, dest, size) {
  if (process.platform !== 'win32') {
    // No converter elsewhere: accept a PNG that is already the right size.
    const dim = pngSize(fs.readFileSync(src));
    if (!dim) return Promise.reject(new Error('Choose a PNG image.'));
    if (dim.width !== size || dim.height !== size) {
      return Promise.reject(new Error(`Resize the image to ${size}x${size} first (it is ${dim.width}x${dim.height}).`));
    }
    fs.copyFileSync(src, dest);
    return Promise.resolve(`${dim.width}x${dim.height}`);
  }
  const tmp = `${dest}.tmp.png`;
  return new Promise((resolve, reject) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', PS_SCRIPT], {
      windowsHide: true,
      timeout: 30000,
      env: Object.assign({}, process.env, { HPP_SRC: src, HPP_DEST: tmp, HPP_SIZE: String(size) }),
    }, (err, stdout, stderr) => {
      if (err || !fs.existsSync(tmp)) {
        try { fs.rmSync(tmp, { force: true }); } catch (_) { /* nothing to clean */ }
        const msg = (stderr || '').split(/\r?\n/).find((l) => l.trim()) || (err && err.message) || 'conversion failed';
        reject(new Error(/out of memory|parameter is not valid/i.test(msg)
          ? 'That file is not an image Windows can read.' : msg.trim()));
        return;
      }
      fs.renameSync(tmp, dest);
      resolve((stdout || '').trim());
    });
  });
}

module.exports = { convertIcon, pngSize };
