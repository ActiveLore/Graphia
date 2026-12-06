# Bundled fonts

Free fonts from [Google Fonts](https://fonts.google.com), taken from Google's repository
[github.com/google/fonts](https://github.com/google/fonts) and shipped with Graphia, so the
editor never contacts Google and works offline.

- `fonts.js` lists the fonts shown in the Text dialog.
- `<name>.js` holds one font (regular weight, Latin characters, woff2 as base64). It is
  loaded only when the font is first used. Fonts are kept as `.js` rather than `.woff2`
  so they also load when `index.html` is opened straight from disk.
- `licenses/` has each font's licence. All are SIL Open Font License 1.1, except
  Permanent Marker and Satisfy (Apache License 2.0). Both allow bundling them with Graphia.

To add or change fonts, edit the `FONTS` list in `build-fonts.py` and run
`python3 fonts/build-fonts.py` (needs `pip install fonttools brotli`).
