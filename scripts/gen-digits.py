#!/usr/bin/env python3
"""Bake the lens's hero countdown digits into packages/widget-spec/src/digits-data.ts.

The G2 draws text at one size only (a 27 px line), so the timer's minutes are an
image container instead: a greyscale bitmap the firmware shows at its own
brightness. This script rasterises 0-9 in near-black-on-black at cap height 96
from Inter Display SemiBold (the face the browser preview already falls back to),
quantises to the display's 16 shades, and writes the glyphs as run-length rows.

    sudo apt-get install fonts-inter python3-pil
    python3 scripts/gen-digits.py            # rewrite digits-data.ts
    python3 scripts/gen-digits.py --proof    # also print an ASCII proof

Every digit shares one cell width and one baseline, so the number never shifts
sideways as it counts down. Re-run this only when the glyph metrics change; the
generated file is checked in and its size is part of the review.
"""

import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

FONT = "/usr/share/fonts/opentype/inter/InterDisplay-SemiBold.otf"
CAP_HEIGHT = 96
REFERENCE_SIZE = 200
TOP_MARGIN = 3
BOTTOM_MARGIN = 5
LEVELS = 16
OUT = Path(__file__).resolve().parent.parent / "packages" / "widget-spec" / "src" / "digits-data.ts"
LEVEL_CHARS = "0123456789abcdef"
# Counts ride in printable ASCII minus the quote and backslash, so the generated
# array needs no escaping: COUNT_CHARS[0] is a run of one pixel.
COUNT_CHARS = "".join(chr(c) for c in range(33, 127) if c not in (39, 92))


def load_font() -> ImageFont.FreeTypeFont:
    """The size at which flat-topped digits are exactly CAP_HEIGHT tall."""
    probe = ImageFont.truetype(FONT, REFERENCE_SIZE)
    box = Image.new("L", (400, 400), 0)
    ImageDraw.Draw(box).text((50, 100), "1", font=probe, fill=255)
    ink = box.getbbox()
    size = round(REFERENCE_SIZE * CAP_HEIGHT / (ink[3] - ink[1]))
    return ImageFont.truetype(FONT, size)


def ink_of(font: ImageFont.FreeTypeFont, digit: str, cell: int, height: int, baseline: int):
    scratch = Image.new("L", (cell * 3, height * 2), 0)
    ImageDraw.Draw(scratch).text((cell * 1.5, baseline), digit, font=font, fill=255, anchor="ms")
    return scratch


def rasterise(font: ImageFont.FreeTypeFont, cell: int, height: int, baseline: int, top_margin: int):
    """One greyscale row-major buffer per digit, ink centred in the cell, cap line at top_margin."""
    glyphs = {}
    ref = ink_of(font, "1", cell, height, baseline).getbbox()
    dy = top_margin - ref[1]
    for digit in "0123456789":
        scratch = ink_of(font, digit, cell, height, baseline)
        ink = scratch.getbbox()
        if ink is None:
            raise SystemExit(f"no ink for {digit}")
        glyph = Image.new("L", (cell, height), 0)
        glyph.paste(scratch, (round(cell / 2 - (ink[0] + ink[2]) / 2), dy))
        glyphs[digit] = list(glyph.getdata())
    return glyphs, top_margin + (ref[3] - ref[1])


def quantise(value: int) -> int:
    return round(value / 255 * (LEVELS - 1))


def encode(pixels: list[int], width: int, height: int) -> list[str]:
    rows = []
    for y in range(height):
        row = [quantise(v) for v in pixels[y * width:(y + 1) * width]]
        runs = []
        for level in row:
            if runs and runs[-1][0] == level:
                runs[-1][1] += 1
            else:
                runs.append([level, 1])
        out = []
        for level, count in runs:
            while count > 0:
                take = min(count, len(COUNT_CHARS))
                out.append(LEVEL_CHARS[level] + COUNT_CHARS[take - 1])
                count -= take
        rows.append("".join(out))
    return rows


def main() -> None:
    font = load_font()
    # Cell width from the widest digit at this size, plus a hair of side bearing.
    widths = []
    for digit in "0123456789":
        box = Image.new("L", (400, 400), 0)
        ImageDraw.Draw(box).text((50, 100), digit, font=font, fill=255)
        ink = box.getbbox()
        widths.append(ink[2] - ink[0])
    cell = max(widths) + 4
    cell += cell % 2
    # '1' has no overshoot: its ink top is the cap line and its bottom the baseline.
    scratch = Image.new("L", (cell * 3, 400), 0)
    ImageDraw.Draw(scratch).text((cell * 1.5, 200), "1", font=font, fill=255, anchor="ms")
    ink = scratch.getbbox()
    height = (ink[3] - ink[1]) + TOP_MARGIN + BOTTOM_MARGIN

    glyphs, baseline = rasterise(font, cell, height, 200, TOP_MARGIN)
    rows = {d: encode(pixels, cell, height) for d, pixels in glyphs.items()}

    body = "\n".join(
        f"  [\n" + "\n".join(f"    '{row}'," for row in rows[d]) + "\n  ],"
        for d in "0123456789"
    )
    source = f'''/**
 * Hero countdown digits, baked by scripts/gen-digits.py. Do not edit.
 *
 * {LEVELS} greyscale levels, Inter Display SemiBold at {CAP_HEIGHT} px cap height, one shared
 * cell and baseline so a counting number never shifts sideways. Each row is a
 * list of runs: a level character ("0" darkest to "f" brightest) followed by a
 * count character (# is one pixel, up to the alphabet's 92). See digits.ts for the decoder.
 */
export const DIGIT_BITMAP = {{ width: {cell}, height: {height}, baseline: {baseline}, levels: {LEVELS} }} as const;

export const DIGIT_ROWS: readonly (readonly string[])[] = [
{body}
];
'''
    OUT.write_text(source)
    print(f"wrote {OUT} ({len(source)} bytes, cell {cell}x{height}, baseline {baseline})")

    if "--proof" in sys.argv:
        ink = sum(1 for d in glyphs for v in glyphs[d] if v > 40)
        print(f"ink coverage {(ink / (10 * cell * height)) * 100:.1f}%")
        pixels = glyphs["8"]
        for y in range(0, height, 2):
            line = "".join(
                " .:-=+*#%@"[min(9, quantise(max(pixels[y * cell + x], pixels[(y + 1) * cell + x]) if y + 1 < height else pixels[y * cell + x]) * 9 // (LEVELS - 1))]
                for x in range(0, cell, 1)
            )
            print(f"|{line}|")


if __name__ == "__main__":
    main()
