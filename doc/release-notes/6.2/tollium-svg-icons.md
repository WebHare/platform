## Tollium
- Icons with more than one layer (IXO files and `icon1+icon2` composites) are now composed into an SVG instead of a
  PNG drawn on a canvas, so they stay sharp when zooming or on HiDPI screens. This changes some details:
  - `translatex` and `translatey` on a layer in an IXO file are now CSS pixels. They used to be applied in device
    pixels, so on HiDPI screens these layers now move twice as far as before. Check IXO files that use them.
  - The `src` of a composite icon, including the one `createTolliumImage` returns to iframe components, is now an
    SVG with an intrinsic size of up to 8 times the requested size. Show it with the returned `width` and `height`
    (or with `background-size` when using it as a CSS background), not at its natural size.
