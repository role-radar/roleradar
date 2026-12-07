# RoleRadar brand system

One idea: **a radar that is also an R.** Two or three thin arcs, open on one side, and a single blue dot — the one signal worth noticing. Everything else (icons, tiles, banners) is built from the same two parts: the arc and the dot.

Mood: thoughtful, deep, calm. Closer to a research lab than to a startup. No hype, no glow, no gradients.

## Palette

| Token | Hex | Use |
|---|---|---|
| `navy` | `#0A1A33` | Background of everything. The generated masters sample at `#081630`; treat `#0A1A33` as canonical for web, the difference is invisible. |
| `ice` | `#CFE3FF` | Mark, wordmark, icon strokes on navy. |
| `signal` | `#3B82F6` | The dot. Also the filled app tile and the single accent in UI (one per screen). |
| `slate` | `#94A3B8` | Secondary text, dim states, disabled icons. |
| `white` | `#F8FAFC` | Mark on the `signal` tile only. |

Rules: navy is the only background. The dot is the only place `signal` appears inside the mark. Never add a second accent colour.

## The mark

- Geometry: outer arc ~270°, inner arc ~200°, both open to the bottom-right; the R's stem starts where the inner arc ends; the dot sits in the bowl of the R.
- Stroke: one weight everywhere. At 512 px the stroke is ~30 px; scale proportionally.
- Clear space: at least one stroke-width ×3 on every side. The avatar export uses 14% padding.
- Minimum size: 24 px for the full mark. Below that use the simplified version (two arcs + dot, no R) from `export/icons/mark-16-256.png`. Tab-size favicon of the small mark with a heavier stroke (3.2 on a 32 grid): `export/favicon-small.svg`, `favicon-small-32.png`, `apple-touch-icon-small-180.png` (2026-12-07, used by the Job_US package site).
- Backgrounds: navy (default), `signal` tile with white mark, or outlined square/circle tile on navy. Never on white or photos; if a light background is forced, use the navy tile.

## Wordmark

`Role` + mark-as-R + `adar`. Geometric grotesque, medium weight, tight tracking. Web substitute: **Inter** at weight 500 with `letter-spacing: -0.02em`. Do not set the wordmark in any other font, do not outline it, do not stack it.

## Icon language

Every product icon = the arc pair + the dot + one simple object below or beside it (bookmark, funnel, bell, list, gear). Same stroke, same corner radius, same navy background. Six exist (`export/icons/icon-*.png`): signal, saved, filter, notify, feed, settings. New icons follow the same recipe; if an object cannot be drawn in one stroke weight, it is the wrong object.

## Don'ts

- No gradients, glow, shadows, 3D, textures.
- No extra colours, no colour-coded states beyond `signal` / `slate`.
- No radar sweep animation in static assets; motion is allowed in UI only as a single slow sweep on empty states.
- No text inside image assets. Names live in HTML and READMEs.
- Do not redraw the R; do not rotate the arcs.

## Voice

RoleRadar talks like a careful colleague who reads job boards so you don't have to. Short sentences, concrete facts, one recommendation at a time.

Do: say what was found and why it matters ("New: Implementation Consultant at Ramp, remote US, scored 8/10"). Do: show counts and sources. Do: admit uncertainty ("not scored: API error").
Don't: use hype ("amazing opportunity"). Don't: pretend silence means quality. Don't: address the user in third person.

## Files

```
brand/
  roleradar-mark.png            master mark, 1254×1254, navy background   (generated 2026-11-02)
  roleradar-wordmark.png        master wordmark, 2172×724
  roleradar-icon-sheet.png      master sheet: mark sizes, tiles, 6 icons
  source-github-avatar-draft.png  early avatar draft, kept for reference
  tools/cut_brand.py            regenerates export/ from the three masters (needs Pillow)
  export/
    avatar-1024.png, avatar-512.png      GitHub org / repo avatar
    social-preview-1280x640.png          GitHub social preview, OG image
    readme-banner-1600x400.png           README header
    favicon.ico (16/32/48), favicon-32.png, apple-touch-icon-180.png, icon-192.png
    favicon-small.svg, favicon-small-32.png, apple-touch-icon-small-180.png   small mark (two arcs + dot) for tab size
    icons/                               mark-large/64/16, tile-outline-square/circle, tile-filled-blue, icon-* (256 and 64)
```

Masters are raster. Before the mark goes into anything that scales (site header, app icon), trace it to SVG once (Figma or vectorizer.ai) and keep the SVG here as `roleradar-mark.svg`. Until then, the 1024 export is the ceiling.

Regenerate exports:

```bash
python3 -m venv .venv && .venv/bin/pip install pillow
.venv/bin/python brand/tools/cut_brand.py brand
```
