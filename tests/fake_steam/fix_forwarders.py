"""TEST ONLY. Zig's linker (lld, MinGW mode, 32-bit) decorates the DLL name of a .def forwarder:
"X=steam_api_real.X" becomes "_steam_api_real.X", and Windows then can't find "_steam_api_real.dll"
(the game exits with STATUS_DLL_NOT_FOUND). This drops the underscore in place: each forwarder string
moves one byte later in its slot (its export entry points one byte further). Usage: fix_forwarders.py <dll>"""
import struct
import sys

path = sys.argv[1]
d = bytearray(open(path, 'rb').read())
pe = struct.unpack_from('<I', d, 0x3c)[0]
opt = pe + 24
count = struct.unpack_from('<H', d, pe + 6)[0]
size_opt = struct.unpack_from('<H', d, pe + 20)[0]
sections = []
for k in range(count):
    o = opt + size_opt + k * 40
    vsize, va, rsize, raw = struct.unpack_from('<IIII', d, o + 8)
    sections.append((va, max(vsize, rsize), raw))


def file_offset(rva):
    for va, size, raw in sections:
        if va <= rva < va + size:
            return rva - va + raw
    raise ValueError(hex(rva))


export_rva, export_size = struct.unpack_from('<II', d, opt + 96)
e = file_offset(export_rva)
functions = file_offset(struct.unpack_from('<I', d, e + 28)[0])
fixed = 0
for i in range(struct.unpack_from('<I', d, e + 20)[0]):
    rva = struct.unpack_from('<I', d, functions + 4 * i)[0]
    if not export_rva <= rva < export_rva + export_size:
        continue  # code, not a forwarder
    s = file_offset(rva)
    if d[s:s + 16] != b'_steam_api_real.':
        continue
    end = d.index(0, s)
    d[s:end] = b'\0' + d[s + 1:end]  # "\0steam_api_real.X": the entry now starts one byte later
    struct.pack_into('<I', d, functions + 4 * i, rva + 1)
    fixed += 1
open(path, 'wb').write(bytes(d))
print(f'{fixed} forwarders fixed')
