"""Regenerate bounded-admission fixtures; Pillow is needed only for the small oriented/animated files."""
import binascii
from pathlib import Path
import struct
import zlib
from PIL import Image

ROOT = Path(__file__).resolve().parent


def chunk(kind, value):
    return (struct.pack('>I', len(value)) + kind + value +
            struct.pack('>I', binascii.crc32(kind + value) & 0xffffffff))


# Stream one scanline at a time; never allocate the 64-million-pixel image.
encoder = zlib.compressobj(6)
row = b'\0' + b'\xff' * 8000
pieces = [encoder.compress(row) for _ in range(8000)]
pieces.append(encoder.flush())
png = (b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', 8000, 8000, 8, 0, 0, 0, 0)) +
       chunk(b'IDAT', b''.join(pieces)) + chunk(b'IEND', b''))
(ROOT / 'oversized-mask.png').write_bytes(png)
with Image.new('RGB', (128, 256), 'white') as image:
    exif = Image.Exif(); exif[274] = 6
    image.save(ROOT / 'oriented-mask.jpg', exif=exif)
with Image.new('L', (256, 256), 100) as first, Image.new('L', (256, 256), 200) as second:
    first.save(ROOT / 'animated-mask.png', save_all=True, append_images=[second], duration=100)
