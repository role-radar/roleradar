"""Derive GitHub/web assets from the RoleRadar master PNGs. Usage: python cut_brand.py <brand_dir>"""
import sys, os
from PIL import Image

B = sys.argv[1]
NAVY = (8, 22, 48)  # #081630, sampled from the generated masters
out = os.path.join(B, "export"); os.makedirs(out, exist_ok=True)

def bbox_light(im, thr=90):
    g = im.convert("L")
    px = g.load(); w, h = g.size
    xs = [x for x in range(w) if any(px[x, y] > thr for y in range(0, h, 2))]
    ys = [y for y in range(h) if any(px[x, y] > thr for x in range(0, w, 2))]
    return (min(xs), min(ys), max(xs) + 1, max(ys) + 1)

def square_pad(im, size, margin=0.14, bg=NAVY):
    l, t, r, b = bbox_light(im)
    crop = im.crop((l, t, r, b))
    side = int(max(crop.size) / (1 - 2 * margin))
    canvas = Image.new("RGB", (side, side), bg)
    canvas.paste(crop, ((side - crop.width) // 2, (side - crop.height) // 2))
    return canvas.resize((size, size), Image.LANCZOS)

# 1. Mark -> avatar, favicons, apple touch
mark = Image.open(os.path.join(B, "roleradar-mark.png")).convert("RGB")
square_pad(mark, 1024).save(os.path.join(out, "avatar-1024.png"))
square_pad(mark, 512).save(os.path.join(out, "avatar-512.png"))
square_pad(mark, 180, margin=0.12).save(os.path.join(out, "apple-touch-icon-180.png"))
square_pad(mark, 192, margin=0.12).save(os.path.join(out, "icon-192.png"))
fav = [square_pad(mark, s, margin=0.08) for s in (16, 32, 48)]
fav[0].save(os.path.join(out, "favicon.ico"), sizes=[(16, 16), (32, 32), (48, 48)], append_images=fav[1:])
square_pad(mark, 32, margin=0.08).save(os.path.join(out, "favicon-32.png"))

# 2. Wordmark -> README banner and social preview (1280x640)
wm = Image.open(os.path.join(B, "roleradar-wordmark.png")).convert("RGB")
l, t, r, b = bbox_light(wm); wmc = wm.crop((l, t, r, b))
def fit(im, W, H, margin=0.18):
    scale = min(W * (1 - 2 * margin) / im.width, H * (1 - 2 * margin) / im.height)
    r = im.resize((int(im.width * scale), int(im.height * scale)), Image.LANCZOS)
    c = Image.new("RGB", (W, H), NAVY); c.paste(r, ((W - r.width) // 2, (H - r.height) // 2)); return c
fit(wmc, 1280, 640).save(os.path.join(out, "social-preview-1280x640.png"))
fit(wmc, 1600, 400, margin=0.10).save(os.path.join(out, "readme-banner-1600x400.png"))

# 3. Icon sheet -> individual icons by column segmentation per row band
sheet = Image.open(os.path.join(B, "roleradar-icon-sheet.png")).convert("RGB")
g = sheet.convert("L"); px = g.load(); W, H = g.size
def rows_bands(thr=90, gap=25):
    ys = [y for y in range(H) if any(px[x, y] > thr for x in range(0, W, 2))]
    bands, start, prev = [], ys[0], ys[0]
    for y in ys[1:]:
        if y - prev > gap: bands.append((start, prev + 1)); start = y
        prev = y
    bands.append((start, prev + 1)); return bands
def cols_in(band, thr=90, gap=40):
    y0, y1 = band
    xs = [x for x in range(W) if any(px[x, y] > thr for y in range(y0, y1, 2))]
    segs, start, prev = [], xs[0], xs[0]
    for x in xs[1:]:
        if x - prev > gap: segs.append((start, prev + 1)); start = x
        prev = x
    segs.append((start, prev + 1)); return segs
bands = rows_bands()
names = {
    0: ["mark-large", "mark-64", "mark-16"],
    1: ["tile-outline-square", "tile-outline-circle", "tile-filled-blue"],
    2: ["icon-signal", "icon-saved", "icon-filter", "icon-notify", "icon-feed", "icon-settings"],
}
icons = os.path.join(out, "icons"); os.makedirs(icons, exist_ok=True)
report = []
for i, band in enumerate(bands[:3]):
    segs = cols_in(band)
    for j, (x0, x1) in enumerate(segs):
        name = names.get(i, [])[j] if j < len(names.get(i, [])) else f"row{i}-{j}"
        crop = sheet.crop((x0, band[0], x1, band[1]))
        square_pad(crop, 256, margin=0.12).save(os.path.join(icons, f"{name}-256.png"))
        if name.startswith("icon-"):
            square_pad(crop, 64, margin=0.12).save(os.path.join(icons, f"{name}-64.png"))
        report.append((i, j, name, x1 - x0, band[1] - band[0]))
print("bands", bands)
for r in report: print(r)
print("done ->", out)
