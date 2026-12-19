#!/usr/bin/env python3
"""
生成 Windows 应用图标（圆角）：
  源图：build/icon-mac.png（已带 macOS 风格圆角 + 透明底 + 边距，512x512 RGBA）
  输出：
    build/icon.png —— 运行时窗口/任务栏图标（BrowserWindow icon）
    build/icon.ico —— electron-builder 写入 exe 资源与 .lnk 的图标
                      （16/24/32/48/64/128/256，全部为未压缩 32bpp DIB，
                       不用 PNG 压缩：老版本 Explorer 对 PNG 压缩的 ICO 兼容性差）

用法：python3 scripts/make-win-icons.py
"""
import struct
from PIL import Image

ROOT = __file__.rsplit('/', 2)[0]
SRC = f'{ROOT}/build/icon-mac.png'
ICO_OUT = f'{ROOT}/build/icon.ico'
PNG_OUT = f'{ROOT}/build/icon.png'
SIZES = [16, 24, 32, 48, 64, 128, 256]


def dib_entry(img: Image.Image) -> bytes:
    """RGBA PNG → ICO 的 DIB 数据（BITMAPINFOHEADER + BGRA XOR + 1bpp AND mask）"""
    w, h = img.size
    px = img.load()
    # XOR：BGRA，自底向上
    xor = bytearray()
    for y in range(h - 1, -1, -1):
        for x in range(w):
            r, g, b, a = px[x, y]
            xor += struct.pack('BBBB', b, g, r, a)
    # AND mask：1bpp，自底向上，每行按 32 位对齐；1 = 透明
    stride = ((w + 31) // 32) * 4
    and_mask = bytearray()
    for y in range(h - 1, -1, -1):
        row = bytearray(stride)
        for x in range(w):
            if px[x, y][3] == 0:
                row[x // 8] |= 0x80 >> (x % 8)
        and_mask += row
    header = struct.pack(
        '<IiiHHIIiiII', 40, w, h * 2, 1, 32, 0, len(xor) + len(and_mask), 0, 0, 0, 0
    )
    return header + bytes(xor) + bytes(and_mask)


def build_ico(src: Image.Image) -> None:
    images = [(s, src.resize((s, s), Image.LANCZOS)) for s in SIZES]
    blobs = [dib_entry(img) for _, img in images]
    out = bytearray()
    out += struct.pack('<HHH', 0, 1, len(SIZES))
    offset = 6 + 16 * len(SIZES)
    entries = bytearray()
    for s, blob in zip(SIZES, blobs):
        entries += struct.pack(
            '<BBBBHHII', s % 256, s % 256, 0, 0, 1, 32, len(blob), offset
        )
        offset += len(blob)
    out += entries
    for blob in blobs:
        out += blob
    with open(ICO_OUT, 'wb') as f:
        f.write(bytes(out))
    print(f'ico -> {ICO_OUT} ({len(out)} bytes, sizes={SIZES})')


def main() -> None:
    src = Image.open(SRC).convert('RGBA')
    if src.size != (512, 512):
        src = src.resize((512, 512), Image.LANCZOS)
    # icon.png：运行时窗口/任务栏图标（Windows/Linux），与 ico 同一套圆角图
    src.save(PNG_OUT)
    print(f'png -> {PNG_OUT} ({src.size[0]}x{src.size[1]})')
    build_ico(src)

    # 自检：重新解析结构 + PIL 能否读取
    d = open(ICO_OUT, 'rb').read()
    _, typ, cnt = struct.unpack('<HHH', d[:6])
    assert typ == 1 and cnt == len(SIZES), 'ICONDIR 头错误'
    for i, s in enumerate(SIZES):
        off = 6 + i * 16
        wb, hb, _, _, planes, bc, size, o = struct.unpack('<BBBBHHII', d[off:off + 16])
        assert (wb or 256) == s and (hb or 256) == s and planes == 1 and bc == 32
        blob = d[o:o + size]
        assert blob[:4] != b'\x89PNG', '不应是 PNG 压缩'
        bi = struct.unpack('<IiiHHIIiiII', blob[:40])
        assert bi[0] == 40 and bi[5] == 0, '必须 BITMAPINFOHEADER/BI_RGB 未压缩'
    first = Image.open(ICO_OUT)
    print(f'self-check ok: entries={cnt}, PIL reads first={first.size} {first.mode}')


if __name__ == '__main__':
    main()
