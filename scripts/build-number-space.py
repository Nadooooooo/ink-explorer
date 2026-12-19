"""Builds src/assets/fonts/ink-number-space.woff2: one blank glyph, U+202F.

French numbers group digits with a narrow no-break space. Neither Satoshi nor
Plus Jakarta Sans draws it, and browsers then fall back to half a word space.
Needs fontTools with brotli: python3 scripts/build-number-space.py
"""
from fontTools.fontBuilder import FontBuilder
from fontTools.pens.ttGlyphPen import TTGlyphPen

WIDTH = 260  # thousandths of the font size
box = TTGlyphPen(None)
for point in ((50, 0), (50, 700), (450, 700), (450, 0)):
    (box.lineTo if point != (50, 0) else box.moveTo)(point)
box.closePath()
font = FontBuilder(1000, isTTF=True)
font.setupGlyphOrder([".notdef", "uni202F"])
font.setupCharacterMap({0x202F: "uni202F"})
font.setupGlyf({".notdef": box.glyph(), "uni202F": TTGlyphPen(None).glyph()})
font.setupHorizontalMetrics({".notdef": (500, 50), "uni202F": (WIDTH, 0)})
font.setupHorizontalHeader(ascent=800, descent=-200)
font.setupNameTable({"familyName": "Ink Number Space", "styleName": "Regular"})
font.setupOS2(sTypoAscender=800, sTypoDescender=-200, usWinAscent=800, usWinDescent=200)
font.setupPost()
font.font.flavor = "woff2"
font.save("src/assets/fonts/ink-number-space.woff2")
