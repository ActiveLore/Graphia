#!/usr/bin/env python3
"""
Builds Graphia's bundled fonts from Google's font repository (github.com/google/fonts).

For each font in FONTS below it downloads the regular weight, pins variable fonts to
weight 400, keeps only Latin characters (Western and Central/Eastern European), and
writes fonts/<slug>.js holding the woff2 as base64. Fonts are stored as .js so they
also load when index.html is opened straight from disk, where Chrome blocks font files.

It also writes fonts/fonts.js (the list shown in the Text dialog) and copies each
font's licence to fonts/licenses/.

To add a font: add it to FONTS (the folder name is the one used in google/fonts),
then run:  python3 fonts/build-fonts.py      (needs: pip install fonttools brotli)
Set GITHUB_TOKEN to avoid GitHub's limit of 60 unauthenticated API requests an hour.
"""
import base64, io, json, os, re, sys, urllib.request
from fontTools.ttLib import TTFont
from fontTools import subset
from fontTools.varLib import instancer

HERE = os.path.dirname(os.path.abspath(__file__))

# (display name, google/fonts folder, category)
FONTS = [
    ('Roboto', 'roboto', 'Sans-serif'),
    ('Open Sans', 'opensans', 'Sans-serif'),
    ('Montserrat', 'montserrat', 'Sans-serif'),
    ('Lato', 'lato', 'Sans-serif'),
    ('Poppins', 'poppins', 'Sans-serif'),
    ('Raleway', 'raleway', 'Sans-serif'),
    ('Oswald', 'oswald', 'Sans-serif'),
    ('Nunito', 'nunito', 'Sans-serif'),
    ('Inter', 'inter', 'Sans-serif'),
    ('Work Sans', 'worksans', 'Sans-serif'),
    ('Playfair Display', 'playfairdisplay', 'Serif'),
    ('Merriweather', 'merriweather', 'Serif'),
    ('Lora', 'lora', 'Serif'),
    ('EB Garamond', 'ebgaramond', 'Serif'),
    ('Cormorant Garamond', 'cormorantgaramond', 'Serif'),
    ('Libre Baskerville', 'librebaskerville', 'Serif'),
    ('Crimson Text', 'crimsontext', 'Serif'),
    ('Bebas Neue', 'bebasneue', 'Display'),
    ('Lobster', 'lobster', 'Display'),
    ('Abril Fatface', 'abrilfatface', 'Display'),
    ('Righteous', 'righteous', 'Display'),
    ('Alfa Slab One', 'alfaslabone', 'Display'),
    ('Bungee', 'bungee', 'Display'),
    ('Cinzel', 'cinzel', 'Display'),
    ('Permanent Marker', 'permanentmarker', 'Display'),
    ('Press Start 2P', 'pressstart2p', 'Display'),
    ('Monoton', 'monoton', 'Display'),
    ('Pacifico', 'pacifico', 'Handwriting'),
    ('Dancing Script', 'dancingscript', 'Handwriting'),
    ('Caveat', 'caveat', 'Handwriting'),
    ('Great Vibes', 'greatvibes', 'Handwriting'),
    ('Satisfy', 'satisfy', 'Handwriting'),
    ('Shadows Into Light', 'shadowsintolight', 'Handwriting'),
    ('Indie Flower', 'indieflower', 'Handwriting'),
    ('Amatic SC', 'amaticsc', 'Handwriting'),
    ('Sacramento', 'sacramento', 'Handwriting'),
    ('Roboto Mono', 'robotomono', 'Monospace'),
    ('Space Mono', 'spacemono', 'Monospace'),
    ('JetBrains Mono', 'jetbrainsmono', 'Monospace'),
    ('Fira Code', 'firacode', 'Monospace'),
]

# Latin + Latin-1 + Latin Extended-A, common punctuation, euro, trademark, arrows
UNICODES = ('U+0000-00FF,U+0100-017F,U+0192,U+0218-021B,U+02BB-02BC,U+02C6,U+02C7,U+02D8-02DD,'
            'U+1E9E,U+2000-206F,U+20AC,U+20B9,U+2122,U+2190-2193,U+2212,U+2215,U+FEFF,U+FFFD')

API = 'https://api.github.com/repos/google/fonts/contents/'
RAW = 'https://raw.githubusercontent.com/google/fonts/main/'


def get(url):
    req = urllib.request.Request(url, headers={'User-Agent': 'graphia-font-builder'})
    token = os.environ.get('GITHUB_TOKEN')
    if token and url.startswith(API):
        req.add_header('Authorization', 'Bearer ' + token)
    with urllib.request.urlopen(req, timeout=60) as r:
        return r.read()


def find_font_dir(folder):
    for lic in ('ofl', 'apache', 'ufl'):
        try:
            return lic, json.loads(get(API + lic + '/' + folder))
        except urllib.error.HTTPError as e:
            if e.code != 404:
                raise
    raise SystemExit(f'{folder}: not found in google/fonts')


def pick_regular(files):
    names = [f['name'] for f in files if f['name'].endswith('.ttf') and 'Italic' not in f['name']]
    for n in names:
        if n.endswith('-Regular.ttf'):
            return n, False
    for n in names:
        if '[' in n:
            return n, True
    if len(names) == 1:
        return names[0], False
    raise SystemExit(f'no regular style among {names}')


def build(name, folder, category):
    slug = re.sub(r'[^a-z0-9]+', '-', name.lower()).strip('-')
    lic, files = find_font_dir(folder)
    fname, variable = pick_regular(files)
    font = TTFont(io.BytesIO(get(RAW + f'{lic}/{folder}/{fname}')))

    if variable:
        axes = {a.axisTag: a.defaultValue for a in font['fvar'].axes}
        if 'wght' in axes:
            axes['wght'] = 400
        font = instancer.instantiateVariableFont(font, axes)

    opts = subset.Options()
    opts.flavor = 'woff2'
    opts.layout_features = ['*']      # keep kerning and ligatures
    opts.name_IDs = ['*']             # keep copyright and licence fields
    opts.name_languages = ['*']
    opts.notdef_outline = True
    sub = subset.Subsetter(opts)
    sub.populate(unicodes=subset.parse_unicodes(UNICODES))
    sub.subset(font)
    out = io.BytesIO()
    font.flavor = 'woff2'
    font.save(out)
    data = out.getvalue()

    b64 = base64.b64encode(data).decode()
    with open(os.path.join(HERE, slug + '.js'), 'w') as f:
        f.write(f'/* {name}, from Google Fonts. Licence: fonts/licenses/{slug}.txt */\n')
        f.write(f'(window.GRAPHIA_FONT_DATA = window.GRAPHIA_FONT_DATA || {{}})[{json.dumps(name)}] = "{b64}";\n')

    lic_file = {'ofl': 'OFL.txt', 'apache': 'LICENSE.txt', 'ufl': 'UFL.txt'}[lic]
    os.makedirs(os.path.join(HERE, 'licenses'), exist_ok=True)
    with open(os.path.join(HERE, 'licenses', slug + '.txt'), 'wb') as f:
        f.write(get(RAW + f'{lic}/{folder}/{lic_file}'))

    print(f'{name:22} {fname:40} {len(data)//1024:4} KB  {lic.upper()}')
    return {'name': name, 'category': category, 'file': slug + '.js', 'license': lic.upper()}


def main():
    entries = [build(*f) for f in FONTS]
    with open(os.path.join(HERE, 'fonts.js'), 'w') as f:
        f.write('/* Graphia bundled fonts (generated by fonts/build-fonts.py, do not edit by hand).\n'
                '   Each font file is only loaded when the font is used. */\n')
        f.write('window.GRAPHIA_FONTS = ' + json.dumps(entries, indent=1) + ';\n')
    print(f'{len(entries)} fonts written')


if __name__ == '__main__':
    main()
