#!/usr/bin/env python3
"""
Generate the sprite sheet used by the OpenBergMap style.

Two pattern icons (drawn as RGBA so the transparent parts let the base
fill color show through):

  scree_dots  - fine dot pattern for natural=scree (talus slopes)
  rock_hatch  - diagonal hatching for natural=bare_rock (swisstopo-style)

Outputs (written next to server.py so the static server can serve them):
  sprite.json, sprite.png        (1x)
  sprite@2x.json, sprite@2x.png  (2x, for retina screens)

Requires: pip3 install --break-system-packages pillow
"""
import json
import os

from PIL import Image, ImageDraw

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
PROJECT_DIR = os.path.dirname(SCRIPT_DIR)

# Cell sizes at 1x (pattern period in tile pixels).
# Vector tiles are rendered at 512px, so a 32px cell repeats every 32 screen
# px and a 64px cell every 64 screen px (zoom-independent).
DOTS_CELL = 32
HATCH_CELL = 64
STONE_CELL = 16

# Colors (RGBA) - warm grays that harmonise with the paper background.
DOT_COLOR = (135, 129, 118, 165)      # darker gray dots over the light scree fill
HATCH_COLOR = (100, 94, 85, 170)      # gray hatch strokes over the bare-rock fill
STONE_COLOR = (86, 82, 75, 255)       # dark warm gray boulder (matches stone outline)
STONE_FACET = (205, 200, 193, 255)    # lighter lit facet on the boulder

SS = 4  # supersampling factor for smooth antialiased shapes


def make_scree_dots(size: int) -> Image.Image:
    """Dots on a 16px grid (at 1x), every dot centered in its grid cell."""
    img = Image.new("RGBA", (size * SS, size * SS), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    S = size * SS
    r = S * 3.5 / DOTS_CELL          # dot radius, ~3.5px at 1x
    step = S // 2                    # 16px grid at 1x (2x2 dots per 32px cell)
    for gy in range(2):
        for gx in range(2):
            cx = step * gx + step // 2
            cy = step * gy + step // 2
            d.ellipse([cx - r, cy - r, cx + r, cy + r], fill=DOT_COLOR)
    return img.resize((size, size), Image.LANCZOS)


def make_rock_hatch(size: int) -> Image.Image:
    """Staggered short diagonal strokes (up-right), inset from the edges so
    the pattern tiles seamlessly."""
    img = Image.new("RGBA", (size * SS, size * SS), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    S = size * SS
    lw = max(2, round(S * 2.5 / HATCH_CELL))
    dx = S * 0.22                   # horizontal stroke extent
    dy = S * 0.22                   # vertical stroke extent (up-right)
    rows = (0.34, 0.56, 0.78)
    xs = (0.12, 0.42, 0.72)
    xs_stagger = (0.27, 0.57)
    for i, yf in enumerate(rows):
        xrow = xs_stagger if i % 2 else xs
        for xf in xrow:
            x0, y0 = xf * S, yf * S
            d.line([x0, y0, x0 + dx, y0 - dy], fill=HATCH_COLOR, width=lw)
    return img.resize((size, size), Image.LANCZOS)


def make_stone_icon(size: int) -> Image.Image:
    """Small angular boulder icon (isolated rock, swisstopo-style), drawn as a
    dark polygon with a lighter lit facet for a bit of volume."""
    img = Image.new("RGBA", (size * SS, size * SS), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    S = size * SS
    def P(xf, yf):
        return (round(xf * S), round(yf * S))
    # irregular boulder outline
    body = [P(0.30, 0.16), P(0.62, 0.10), P(0.86, 0.30), P(0.90, 0.62),
            P(0.72, 0.88), P(0.28, 0.86), P(0.12, 0.60), P(0.10, 0.32)]
    d.polygon(body, fill=STONE_COLOR)
    # lit top-left facet
    d.polygon([P(0.30, 0.16), P(0.62, 0.10), P(0.52, 0.34), P(0.28, 0.32)], fill=STONE_FACET)
    return img.resize((size, size), Image.LANCZOS)


def build(pixel_ratio: int):
    scale = pixel_ratio
    dots = make_scree_dots(DOTS_CELL * scale)
    hatch = make_rock_hatch(HATCH_CELL * scale)
    stone = make_stone_icon(STONE_CELL * scale)
    sheet = Image.new("RGBA", (dots.width + hatch.width + stone.width, max(dots.height, hatch.height, stone.height)), (0, 0, 0, 0))
    sheet.paste(dots, (0, 0))
    sheet.paste(hatch, (dots.width, 0))
    sheet.paste(stone, (dots.width + hatch.width, 0))
    # NB: each icon MUST carry its own pixelRatio (MapLibre reads it from the
    # icon entry and does NOT default to 1 for sprite-sourced images). No
    # top-level pixelRatio key: the sprite parser registers every JSON key as
    # an image, so a stray top-level key would be loaded as a broken icon.
    return sheet, {
        "scree_dots": {"x": 0, "y": 0, "width": dots.width, "height": dots.height, "pixelRatio": pixel_ratio},
        "rock_hatch": {"x": dots.width, "y": 0, "width": hatch.width, "height": hatch.height, "pixelRatio": pixel_ratio},
        "stone": {"x": dots.width + hatch.width, "y": 0, "width": stone.width, "height": stone.height, "pixelRatio": pixel_ratio},
    }


def main():
    for pixel_ratio in (1, 2):
        suffix = "" if pixel_ratio == 1 else "@2x"
        sheet, index = build(pixel_ratio)
        sheet.save(os.path.join(PROJECT_DIR, f"sprite{suffix}.png"))
        with open(os.path.join(PROJECT_DIR, f"sprite{suffix}.json"), "w") as f:
            json.dump(index, f, indent=2)
        print(f"sprite{suffix}.png  {sheet.size}  ->  sprite{suffix}.json")


if __name__ == "__main__":
    main()
