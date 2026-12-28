#!/usr/bin/env python3
"""Draw img/grain.webp, the dark grey behind the panels. Needs numpy and Pillow."""
import pathlib

import numpy as np
from PIL import Image

SIZE = 512
GREY = 18      # overall brightness, 0-255
SHARE = 0.35   # how much of the surface has a grain on it: lower is more spaced out
STRENGTH = 5.5
BLUR = 0.45    # softens each grain, in pixels

rng = np.random.default_rng(7)
grains = np.where(rng.random((SIZE, SIZE)) < SHARE, rng.standard_normal((SIZE, SIZE)), 0)
f = np.fft.fftfreq(SIZE)  # blurring this way wraps round, so the tile has no seams
soft = np.exp(-2 * (np.pi * BLUR) ** 2 * (f[:, None] ** 2 + f[None] ** 2))
pixels = GREY + STRENGTH * np.fft.ifft2(np.fft.fft2(grains) * soft).real
out = pathlib.Path(__file__).resolve().parent.parent / "img" / "grain.webp"
Image.fromarray(np.clip(pixels.round(), 0, 255).astype("uint8")).convert("RGB").save(out, lossless=True, method=6)
print(f"mean {pixels.mean():.1f}, spread {pixels.std():.1f}, {out.stat().st_size // 1024} KB")
