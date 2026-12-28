## Tollium
- `<chips>` with a `backgroundcolor` now choose white or dark text by APCA contrast instead of by the colour's
  brightness (HSV value). Saturated colours such as `#d6444b`, `#ff0000` or `#0000ff` and mid greys (`#808080` to
  `#a3a3a3`) now get white text, and inverted chip text is `#fff` instead of `#ebebeb`. Check chips whose colours
  were picked to work with the old text colour. An empty `backgroundcolor` no longer throws but shows the default
  chip colour.

## Graphics
- `mod::platform/lib/graphics.whlib` has new functions to compare colours: `GfxGetRelativeLuminance` and
  `GfxGetWCAGContrastRatio` (WCAG 2 contrast ratio), `GfxGetAPCAContrast` (APCA lightness contrast of text on a
  background) and `GfxPreferLightText` (whether white text is more readable than black on a background colour).
