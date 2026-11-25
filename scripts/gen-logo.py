#!/usr/bin/env python3
"""Bake the Lens on Demand mark into the copies that cannot use the SVG.

`apps/backend/public/logo/mark.svg` (on black) and `mark-light.svg` (on white) are the
approved artwork and the single source of truth. Everything below is derived from them
and must not be hand-edited:

    apps/backend/public/logo/favicon.svg         the mark on a black rounded square
    apps/backend/public/logo/favicon-light.svg   the same icon on a white plate
    apps/backend/public/logo/favicon-32.png      browser tab
    apps/backend/public/logo/favicon-180.png     apple-touch icon, opaque plate
    apps/backend/public/logo/mark-512.png        the dark mark, 512 px wide
    apps/backend/public/logo/mark-512-light.png  the light mark, 512 px wide
    packages/widget-spec/src/boot-mark-data.ts   the glasses' boot mark, grey, 144 px

The artwork draws with rects and circles only, so this rasterises those two primitives
straight into PIL instead of pulling in a whole SVG engine; scripts/gen-digits.py bakes
the countdown digits with PIL the same way. An element this cannot draw is a hard error,
never a silent gap in the picture — if the mark ever gains paths, add a rasteriser rather
than half of one.

    python3 scripts/gen-logo.py            # rewrite the generated files
    python3 scripts/gen-logo.py --proof    # also print an ASCII proof of the boot mark
"""

import sys
from pathlib import Path
from xml.etree import ElementTree

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
LOGO = ROOT / "apps" / "backend" / "public" / "logo"
BOOT_DATA = ROOT / "packages" / "widget-spec" / "src" / "boot-mark-data.ts"

# The boot mark is 144 px wide on a 576 px canvas: centred in the body band with room
# either side. The SDK caps an image container at 288 x 144.
BOOT_WIDTH = 144
# The 16 shades scripts/gen-digits.py bakes the digits at. An image reaches the glass
# through the same quantiser, so the mark's greens land on the nearest rung.
LEVELS = 16
LEVEL_CHARS = "0123456789abcdef"
COUNT_CHARS = "".join(chr(c) for c in range(33, 127) if c not in (39, 92))
# Rasterise big and downsample, so a 32 px favicon keeps the 512 px shapes.
SUPERSAMPLE = 8


def parse_color(value):
    if value is None or value == "none":
        return None
    if value.startswith("#") and len(value) == 4:  # #abc is #aabbcc
        value = "#" + "".join(ch * 2 for ch in value[1:])
    if not value.startswith("#") or len(value) != 7:
        raise SystemExit(f"unsupported colour {value!r}: the mark uses #rgb, #rrggbb or none")
    return tuple(int(value[i:i + 2], 16) for i in (1, 3, 5))


def read_shapes(path):
    """The viewBox and its shapes, in document order, in viewBox units."""
    root = ElementTree.parse(path).getroot()
    ns = "{http://www.w3.org/2000/svg}"
    view = root.get("viewBox")
    if not view:
        raise SystemExit(f"{path} has no viewBox")
    width, height = (float(v) for v in view.split()[2:])
    shapes = []
    for el in root:
        tag = el.tag.replace(ns, "")
        if tag in ("title", "desc"):
            continue
        shared = {
            "fill": parse_color(el.get("fill")),
            "stroke": parse_color(el.get("stroke")),
            "stroke-width": float(el.get("stroke-width", 0) or 0),
            "opacity": float(el.get("opacity", 1) or 1),
        }
        if shared["fill"] is not None:
            shared["fill-opacity"] = float(el.get("fill-opacity", 1) or 1)
        if tag == "rect":
            shapes.append({
                "kind": "rect",
                "x": float(el.get("x", 0)), "y": float(el.get("y", 0)),
                "width": float(el.get("width", 0)), "height": float(el.get("height", 0)),
                "rx": float(el.get("rx", el.get("ry", 0)) or 0),
                **shared,
            })
        elif tag == "circle":
            shapes.append({
                "kind": "circle",
                "cx": float(el.get("cx", 0)), "cy": float(el.get("cy", 0)),
                "r": float(el.get("r", 0)),
                **shared,
            })
        else:
            raise SystemExit(
                f"{path} has a <{tag}>, which this renderer does not draw. "
                "Keep the artwork to rects and circles, or add a real SVG rasteriser."
            )
    return width, height, shapes


def draw_shape(pen, shape, s, offset=(0.0, 0.0), scale=1.0):
    """One shape into a pen whose unit is `s` device px per viewBox px."""
    ox, oy = offset

    def at(value, axis):
        return (value * scale + (ox if axis == "x" else oy)) * s

    fill = shape["fill"] + (round(255 * shape.get("fill-opacity", 1)),) if shape["fill"] else None
    stroke = shape["stroke"] + (round(255 * shape.get("opacity", 1)),) if shape["stroke"] else None
    stroke_px = max(1, round(shape["stroke-width"] * scale * s)) if stroke else 0

    if shape["kind"] == "rect":
        # SVG strokes sit centred on the shape's edge; PIL insets them, so the outline
        # box grows by half a stroke to put the ink where the artwork says.
        half = stroke_px / 2
        box = [at(shape["x"], "x") - half, at(shape["y"], "y") - half,
               at(shape["x"] + shape["width"], "x") + half, at(shape["y"] + shape["height"], "y") + half]
        radius = shape["rx"] * scale * s + half
        if fill:
            pen.rounded_rectangle(box, radius=radius, fill=fill)
        if stroke:
            pen.rounded_rectangle(box, radius=radius, outline=stroke, width=stroke_px)
    else:
        box = [at(shape["cx"] - shape["r"], "x"), at(shape["cy"] - shape["r"], "y"),
               at(shape["cx"] + shape["r"], "x"), at(shape["cy"] + shape["r"], "y")]
        if fill:
            pen.ellipse(box, fill=fill)
        if stroke:
            pen.ellipse(box, outline=stroke, width=stroke_px)


def draw_shapes(view, shapes, width, background=None, *, skip_background=False, offset=(0.0, 0.0), scale=1.0):
    """The shapes rasterised `width` px wide, supersampled and downsampled.

    `skip_background` drops a shape that covers the whole canvas (the dark artwork's black
    plate), so the favicon can supply its own plate. `offset`/`scale` place the artwork in
    a larger canvas, in viewBox units.
    """
    canvas = Image.new("RGBA", (round(width * SUPERSAMPLE), round(view[1] / view[0] * width * SUPERSAMPLE)),
                       background or (0, 0, 0, 0))
    s = width * SUPERSAMPLE / view[0]
    for shape in shapes:
        if skip_background and covers(shape, view):
            continue
        # Each shape on its own layer, so a translucent one blends with the ink under it
        # the way the artwork means it to.
        layer = Image.new("RGBA", canvas.size, (0, 0, 0, 0))
        draw_shape(ImageDraw.Draw(layer), shape, s, offset, scale)
        if shape["opacity"] < 1:
            alpha = layer.getchannel("A").point(lambda v: round(v * shape["opacity"]))
            layer.putalpha(alpha)
        canvas.alpha_composite(layer)
    return canvas.resize((round(width), round(view[1] / view[0] * width)), Image.LANCZOS)


def covers(shape, view):
    """Is this shape the artwork's whole background?"""
    return (
        shape["kind"] == "rect" and not shape["stroke"]
        and shape["x"] <= 0 and shape["y"] <= 0
        and shape["x"] + shape["width"] >= view[0] and shape["y"] + shape["height"] >= view[1]
    )


def render_svg(path, width, background=None, **kwargs):
    view_w, view_h, shapes = read_shapes(path)
    return draw_shapes((view_w, view_h), shapes, width, background, **kwargs)


def save(image, name):
    out = LOGO / name
    image.save(out, optimize=True)
    print(f"wrote {out.relative_to(ROOT)} ({out.stat().st_size} bytes, {image.size[0]}x{image.size[1]})")


def write_icon_svg(art: str, plate_fill: str, name: str, plate: float = 512, share: float = 0.75):
    """One icon: the artwork on a rounded square plate of its own, so the square — not
    the browser or the toolbar behind it — is the background. The wide artwork has no
    interior left at 20 px, so every place that draws it small draws this form."""
    view_w, view_h, shapes = read_shapes(LOGO / art)
    # The artwork fills `share` of the plate's width whatever its own viewBox is, so the
    # icon is the same picture whether the mark is 64 or 640 units wide.
    scale = plate * share / view_w
    left = (plate - view_w * scale) / 2
    top = (plate - view_h * scale) / 2
    body = "\n".join(
        shape_markup(shape, offset=(left, top), scale=scale)
        for shape in shapes if not covers(shape, (view_w, view_h))
    )
    source = f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {plate:g} {plate:g}" width="{plate:g}" height="{plate:g}">
  <!-- Generated by scripts/gen-logo.py from {art}. Do not edit. -->
  <rect width="{plate:g}" height="{plate:g}" rx="{plate * 0.219:g}" fill="{plate_fill}"/>
{body}
</svg>
'''
    (LOGO / name).write_text(source)
    print(f"wrote {(LOGO / name).relative_to(ROOT)} ({len(source)} bytes)")


def shape_markup(shape, offset=(0.0, 0.0), scale=1.0):
    """One shape back to SVG, placed at `offset` and `scale` in the plate's units."""
    ox, oy = offset

    def n(value):
        return f"{round(value, 3):g}"

    def p(value, axis):
        return n(value * scale + (ox if axis == "x" else oy))

    opacity = shape["opacity"] if shape["opacity"] < 1 else None
    if shape["kind"] == "rect":
        attrs = [
            f'x="{p(shape["x"], "x")}"', f'y="{p(shape["y"], "y")}"',
            f'width="{n(shape["width"] * scale)}"', f'height="{n(shape["height"] * scale)}"',
            f'rx="{n(shape["rx"] * scale)}"',
        ]
        if shape["fill"]:
            attrs.append(f'fill="{hexof(shape["fill"])}"')
            if shape.get("fill-opacity", 1) < 1:
                attrs.append(f'fill-opacity="{n(shape["fill-opacity"])}"')
        else:
            attrs.append('fill="none"')
        if shape["stroke"]:
            attrs += [f'stroke="{hexof(shape["stroke"])}"', f'stroke-width="{n(shape["stroke-width"] * scale)}"']
        return f"  <rect {' '.join(attrs)}{f' opacity=\"{n(opacity)}\"' if opacity else ''}/>"
    attrs = [
        f'cx="{p(shape["cx"], "x")}"', f'cy="{p(shape["cy"], "y")}"', f'r="{n(shape["r"] * scale)}"',
        f'fill="{hexof(shape["fill"])}"',
    ]
    return f"  <circle {' '.join(attrs)}{f' opacity=\"{n(opacity)}\"' if opacity else ''}/>"


def hexof(color):
    return "#{:02x}{:02x}{:02x}".format(*color[:3])


def boot_mark():
    """The mark as one grey byte per pixel: its green channel over black, which is what
    the panel shows. The lens's greens ARE the brightness ladder, and an image reaches
    the glass as 16 shades, so #00e600 lands on 238 and #008300 on 136 — the nearest
    rung of the same quantiser scripts/gen-digits.py uses."""
    art = render_svg(LOGO / "mark.svg", BOOT_WIDTH, background=(0, 0, 0, 255)).convert("RGB")
    grey = Image.new("L", art.size)
    grey.putdata([pixel[1] for pixel in art.getdata()])
    return grey, art


def encode_row(values):
    runs = []
    for value in values:
        level = round(value / 255 * (LEVELS - 1))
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
    return "".join(out)


def write_boot_data(grey, levels):
    width, height = grey.size
    if width > 288 or height > 144:
        raise SystemExit(f"boot mark {width}x{height} is past the SDK's 288x144 image cap")
    pixels = list(grey.getdata())
    rows = [encode_row(pixels[y * width:(y + 1) * width]) for y in range(height)]
    rungs = sorted({round(v / 255 * (LEVELS - 1)) * 255 // (LEVELS - 1) for v in pixels if v})
    body = "\n".join(f"  '{row}'," for row in rows)
    source = f'''/**
 * The glasses' boot mark, baked by scripts/gen-logo.py from
 * apps/backend/public/logo/mark.svg. Do not edit.
 *
 * {LEVELS} greyscale levels, {width} px wide on a {width} x {height} frame: the artwork's own 2:1.
 * Ink is the green channel of the artwork over black, because the lens's greens are
 * the panel's brightness steps, not decoration; the shades in use are {", ".join(str(v) for v in rungs)}.
 * The boot page draws it centred in the body band for about 700 ms (boot.ts). Rows are
 * runs: a level character ("0" darkest to "f" brightest) then a count character, as in
 * digits-data.ts.
 */
export const BOOT_MARK_BITMAP = {{ width: {width}, height: {height}, levels: {LEVELS} }} as const;

export const BOOT_MARK_ROWS: readonly string[] = [
{body}
];
'''
    BOOT_DATA.write_text(source)
    print(f"wrote {BOOT_DATA.relative_to(ROOT)} ({len(source)} bytes, {width}x{height}, shades {rungs})")


def proof(grey):
    shade = " .:-=+*#%@"
    rows = list(grey.getdata())
    width, height = grey.size
    for y in range(0, height, 2):
        print("|" + "".join(shade[min(9, rows[y * width + x] * 9 // 255)] for x in range(0, width)) + "|")


def main() -> None:
    save(render_svg(LOGO / "mark.svg", 512), "mark-512.png")
    save(render_svg(LOGO / "mark-light.svg", 512), "mark-512-light.png")

    # The dark icon is the favicon; the light one is what a light theme draws. Both come
    # from the artwork, so the small form never drifts from the wide one.
    write_icon_svg("mark.svg", "#000", "favicon.svg")
    write_icon_svg("mark-light.svg", "#ffffff", "favicon-light.svg")
    view_w, view_h, shapes = read_shapes(LOGO / "favicon.svg")
    # The plate is opaque, so a favicon is one black square wherever a tab bar puts it and
    # the mark inside never depends on the browser's theme.
    save(draw_shapes((view_w, view_h), shapes, 32), "favicon-32.png")
    # Apple draws its own mask over a 180 icon and anything transparent comes out white,
    # so its corners are black here rather than cut.
    save(draw_shapes((view_w, view_h), shapes, 180, background=(0, 0, 0, 255)), "favicon-180.png")

    grey, _ = boot_mark()
    write_boot_data(grey, LEVELS)
    if "--proof" in sys.argv:
        proof(grey)


if __name__ == "__main__":
    main()
