"""Verify the solid LZMA NSIS package against the release executable, without installing."""
import hashlib
import json
import lzma
from pathlib import Path
import struct
import zlib

release = Path('src-tauri/target/release')
binary = (release / 'pico.exe').read_bytes()
assert b'PICO_TEST' not in binary, "Test binary"
version = json.loads(Path('src-tauri/tauri.conf.json').read_text(encoding='utf-8'))['version']
package = release / 'bundle/nsis' / f'PicO_{version}_x64-setup.exe'
data = package.read_bytes()
assert data.startswith(b'MZ')
start = data.index(b'\xef\xbe\xad\xdeNullsoftInst') - 4
length = struct.unpack_from('<I', data, start + 24)[0]
assert start + length == len(data), 'NSIS length'
crc = struct.unpack_from('<I',data,len(data)-4)[0]
assert crc == zlib.crc32(data[512:-4]), 'NSIS CRC'
assert data[start+28]==0x5D
size=struct.unpack_from('<I',data,start+29)[0]
unpacked=lzma.LZMADecompressor(format=lzma.FORMAT_RAW,filters=[{"id":lzma.FILTER_LZMA1,"dict_size":size}]).decompress(data[start+33:-4],max_length=100*1024*1024)
offset=0
verified=False
while offset+4<=len(unpacked):
    length=struct.unpack_from('<I',unpacked,offset)[0]
    offset+=4
    if length==len(binary):
        # Tauri marks the bundled EXE as NSIS and restores the standalone
        # program's marker after packaging. No other change is expected.
        marker=b'TAURI_BUNDLE_TYPE_VAR_UNK'
        assert binary.count(marker)==1
        expected=binary.replace(marker,b'TAURI_BUNDLE_TYPE_VAR_NSS')
        assert expected==unpacked[offset:offset+length], 'Different application'
        verified=True
    offset+=length
assert verified and offset==len(unpacked), 'Missing application'
print('NSIS length and CRC correct. Embedded Win64 EXE matches the release with the Tauri NSIS marker.')
print(package.name,hashlib.sha256(data).hexdigest())

