'use strict';
// Writers for the files inside a Python-based HP Prime app (<Name>.hpappdir).
//
// .hpappprgm for a Python-based app is binary, not PPL text. Everything in it
// is a length-prefixed record: [u32le length][payload of `length` bytes].
// The layout below was decoded from apps saved by the Prime firmware.
//
//   header (48 bytes, constant)
//   [u32 len][tag be004001]                     symbolic view "Main" slot
//     [u32 len]                                 slot body
//       [u32 0x44][tag 8b004000][name, UTF-16, 64 bytes zero padded]
//       [u32 0x08][tag 85008000][00000000]
//       [u32 4+n][tag 9b00c000][source, UTF-16 + 0000]   only if non-empty
//   [u32 0x3ec][tag 8e024002]                   10 empty slots, 100 bytes each

const HEADER = Buffer.from(
  '7c618ab2feffffff00000000' +
  '0800000005ff7f0000000000' +
  '0800000005ff3f0200000000' +
  '0800000005ffbf0000000000', 'hex');

function u32(n) {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n >>> 0, 0);
  return b;
}

function record(tagHex, payload) {
  const tag = Buffer.from(tagHex, 'hex');
  return Buffer.concat([u32(tag.length + payload.length), tag, payload]);
}

function nameField(name) {
  const field = Buffer.alloc(64);
  Buffer.from(name, 'utf16le').copy(field, 0, 0, 62);
  return field;
}

function mainSlot(source) {
  const parts = [
    record('8b004000', nameField('Main')),
    record('85008000', Buffer.alloc(4)),
  ];
  if (source) {
    parts.push(record('9b00c000',
      Buffer.concat([Buffer.from(source, 'utf16le'), Buffer.alloc(2)])));
  }
  const body = Buffer.concat(parts);
  return record('be004001', Buffer.concat([u32(body.length), body]));
}

function emptySlots(count) {
  const slot = Buffer.concat([
    u32(96),
    record('8b024000', Buffer.alloc(64)),
    record('86028000', Buffer.alloc(16, 0xff)),
  ]);
  const slots = [];
  for (let i = 0; i < count; i++) slots.push(slot);
  return record('8e024002', Buffer.concat(slots));
}

// `mainSource` is the text of the app's symbolic-view "Main" entry. Leave it
// empty to let the Python app run the bundled main.py, which is how apps
// saved from the calculator's own Python app are laid out.
function buildAppProgram(mainSource) {
  return Buffer.concat([HEADER, mainSlot(mainSource || ''), emptySlots(10)]);
}

// Read back the "Main" source from a Python app's .hpappprgm. Returns
// { python: false } when the file is not in the Python-app layout (e.g. a
// PPL program), otherwise { python: true, main: '<source or empty>' }.
function parseAppProgram(buf) {
  if (buf.length < HEADER.length + 12 || !buf.subarray(0, 4).equals(HEADER.subarray(0, 4))) {
    return { python: false };
  }
  let p = HEADER.length;
  const len = buf.readUInt32LE(p);
  if (buf.subarray(p + 4, p + 8).toString('hex') !== 'be004001') return { python: false };
  const end = p + 4 + len;
  p += 12;                                   // outer length, tag, slot length
  let main = '';
  while (p + 8 <= end) {
    const rlen = buf.readUInt32LE(p);
    const tag = buf.subarray(p + 4, p + 8).toString('hex');
    if (tag === '9b00c000') {
      main = buf.subarray(p + 8, p + 4 + rlen).toString('utf16le').replace(/\0+$/, '');
    }
    p += 4 + rlen;
  }
  return { python: true, main };
}

function parseAppNote(buf) {
  return buf.toString('utf16le').replace(/^﻿/, '').replace(/\0+$/, '');
}

// Byte 20 of a .hpapp file is the base app id; 0x15 is Python.
const BASE_PYTHON = 0x15;

function baseAppId(hpapp) {
  return hpapp.length > 20 ? hpapp[20] : -1;
}

function buildAppNote(text) {
  // UTF-16LE without BOM. An empty note is stored as a single 0x0000.
  return text ? Buffer.from(text, 'utf16le') : Buffer.alloc(2);
}

module.exports = {
  buildAppProgram, buildAppNote, parseAppProgram, parseAppNote, baseAppId, BASE_PYTHON,
};
