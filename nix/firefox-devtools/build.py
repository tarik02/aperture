import argparse
import base64
import configparser
import io
import json
from pathlib import Path
import re
import shutil
import struct
import subprocess
import xml.etree.ElementTree as ET
from zipfile import ZipFile

HERE = Path(__file__).resolve().parent
DEVTOOLS = 'chrome/devtools/'
MODULES = DEVTOOLS + 'modules/devtools/'
LOCALES = 'chrome/en-US/locale/en-US/devtools/'


def urls(text, prefix):
    text = text.replace('chrome://devtools/', prefix)
    text = text.replace('chrome://devtools-jsonview-styles/content/', prefix + 'content/jsonview/css/')
    text = text.replace('resource://devtools-shared-images/', prefix + 'skin/images/')
    for icon, fallback in {'edit-copy': 'copy', 'developer': 'tool-inspector',
                           'experiments': 'settings', 'badge-blue': 'info-tiny'}.items():
        text = text.replace(f'chrome://global/skin/icons/{icon}.svg', f'{prefix}skin/images/{fallback}.svg')
    return text


def stylesheet(text, prefix, browser):
    # CSS variables can be used in a different stylesheet, with a different URL base.
    def inline_icon(match):
        path = match[2].replace('chrome://devtools/', DEVTOOLS)
        path = path.replace('resource://devtools-shared-images/', MODULES + 'shared/images/')
        svg = icon(browser.read(path).decode())
        return match[1] + 'url(data:image/svg+xml;base64,' + base64.b64encode(svg.encode()).decode() + ')'

    text = re.sub(r'(--[\w-]+:\s*)url\("?((?:chrome|resource)://[^)"]+\.svg)"?\)', inline_icon, text)
    text = re.sub(r'@import "chrome://global/[^";]+";', '', urls(text, prefix))
    for old, new in {'-moz-locale-dir': 'dir', '-moz-focusring': 'focus-visible',
                     '-moz-selection': 'selection', '-moz-fit-content': 'fit-content',
                     '-moz-max-content': 'max-content', '-moz-ui-invalid': 'user-invalid',
                     'font: message-box': 'font: 11px system-ui, sans-serif'}.items():
        text = text.replace(old, new)
    return text


def icon(text):
    text = text.replace('context-fill-opacity', '1')
    return re.sub(r'context-(?:fill|stroke)(?: ([^";]+))?', lambda m: m[1] or '#4a4a4f', text)


def from_xul(text):
    root = ET.fromstring(text)
    page = ET.Element('html', root.attrib)
    head = ET.SubElement(page, 'head')
    body = ET.SubElement(page, 'body', {'class': 'xul-window theme-body'})
    for node in root.iter():
        ns, _, tag = node.tag.rpartition('}')
        node.tag = tag
        if tag == 'link':
            head.append(node)
        elif ns.endswith('.xul') and tag in ('box', 'vbox', 'hbox', 'splitter', 'spacer', 'tooltip'):
            node.tag = 'div'
            node.set('data-xul', tag)
    body.extend(n for n in root if n.tag not in ('linkset', 'link', 'script'))
    notice = re.search(r'<!-- This Source Code Form.*?-->', text, re.S)
    return (notice[0] + '\n' if notice else '') + ET.tostring(page, encoding='unicode', method='html')


def page(text, prefix, entries):
    if '<window' in text:
        text = from_xul(text)
    text = re.sub(r'<\?.*?\?>|<!doctype[^>]*>', '', text, flags=re.S | re.I)
    text = re.sub(r'<script\b[^>]*(?:/>|>.*?</script>)', '', text, flags=re.S)
    text = re.sub(r'<meta\b[^>]*>|<link\b[^>]*(?:chrome://(?:global|browser)/|rel="localization")[^>]*>', '', text)
    text = re.sub(r'<(?!input\b|link\b)([\w:-]+)([^<>]*?)/>', r'<\1\2></\1>', text)
    text = re.sub(r'<html\b([^>]*)>', lambda m: '<html lang="en-US" dir="ltr" class="theme-light" platform="linux"' +
                  re.sub(r'\s+(?:dir|xmlns|force-theme)=["\'][^"\']*["\']', '', m[1]) + '>', text)
    head = ['<meta charset="utf-8">', '<meta name="referrer" content="no-referrer">',
            '<script src="chrome://devtools/strings.js"></script>',
            '<script src="chrome://devtools/localize.js"></script>']
    styles = ['<link rel="stylesheet" href="chrome://devtools/skin/light-theme.css">',
              '<link rel="stylesheet" href="chrome://devtools/chromium.css">']
    scripts = ''.join(f'<script src="chrome://devtools/{name}"></script>\n' for name in entries)
    text = text.replace('<head>', '<head>\n' + '\n'.join(head))
    text = text.replace('</head>', '\n'.join(styles) + '\n</head>')
    text = text.replace('</body>', scripts + '</body>')
    return '<!doctype html>\n' + urls(text, prefix).strip() + '\n'


def strings(browser):
    messages = {}
    for path in sorted(browser.namelist()):
        if not path.startswith('localization/en-US/devtools/') or not path.endswith('.ftl'):
            continue
        for line in browser.read(path).decode().splitlines():
            if not line or line.startswith('#'):
                continue
            if match := re.match(r'^([\w-]+)\s*=\s*(.*)', line):
                field = 'value'
                messages[match[1]] = current = {field: match[2]}
            elif match := re.match(r'^\s+\.([\w-]+)\s*=\s*(.*)', line):
                field = match[1]
                current[field] = match[2]
            else:
                current[field] = (current[field] + '\n' + line.strip()).strip()
    for label in ('Undo', 'Cut', 'Copy', 'Paste', 'Delete', 'Select All'):
        key = 'text-action-' + label.lower().replace(' ', '-')
        messages.setdefault(key, {'value': '', 'label': label})
    props = browser.read(LOCALES + 'client/inspector.properties').decode()
    labels = dict(re.findall(r'^([^#\s=]+)=(.*)$', props, re.M))
    return 'window.devtoolsStrings = ' + json.dumps({'messages': messages, 'labels': labels}, ensure_ascii=False) + ';\n'


def assets(browser, output):
    pages = {
        'framework/toolbox.xhtml': ['lexer.js', 'toolbox.js', 'host.js'],
        'inspector/index.xhtml': ['panel.js'],
        'inspector/markup/markup.html': ['panel.js'],
        'webconsole/index.html': ['panel.js', 'codemirror.bundle.js'],
        'netmonitor/index.html': ['panel.js', 'netmonitor.js'],
        'debugger/index.html': ['panel.js', 'debugger.js'],
        'shared/sourceeditor/codemirror/cmiframe.html': ['panel.js', 'codemirror.bundle.js'],
    }
    for name, scripts in pages.items():
        text = browser.read(DEVTOOLS + 'content/' + name).decode()
        dest = 'devtools_app.html' if name == 'framework/toolbox.xhtml' else 'content/' + name.replace('.xhtml', '.html')
        path = output / dest
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(page(text, '../' * dest.count('/'), scripts))

    roots = {
        DEVTOOLS + 'skin/': 'skin/',
        DEVTOOLS + 'content/': 'content/',
        MODULES + 'shared/images/': 'skin/images/',
        MODULES + 'client/jsonview/css/': 'content/jsonview/css/',
    }
    for name in sorted(browser.namelist()):
        for source, target in roots.items():
            if not name.startswith(source):
                continue
            dest = target + name.removeprefix(source)
            path = output / dest
            if path.suffix not in ('.css', '.svg', '.png', '.gif', '.woff', '.woff2'):
                continue
            path.parent.mkdir(parents=True, exist_ok=True)
            data = browser.read(name)
            if path.suffix == '.css':
                path.write_text(stylesheet(data.decode(), '../' * dest.count('/'), browser))
            elif path.suffix == '.svg':
                path.write_text(icon(data.decode()))
            else:
                path.write_bytes(data)

    (output / 'strings.js').write_text(strings(browser))
    for name in ('localize.js', 'lexer.js', 'panel.js', 'chromium.css'):
        shutil.copyfile(HERE / name, output / name)
    scripts = {
        'debugger.js': DEVTOOLS + 'content/debugger/index.js',
        'netmonitor.js': MODULES + 'client/netmonitor/initializer.js',
        'codemirror.bundle.js': DEVTOOLS + 'content/shared/sourceeditor/codemirror/codemirror.bundle.js',
    }
    for dest, name in scripts.items():
        (output / dest).write_bytes(browser.read(name))
    for worker in ('parser', 'pretty-print', 'search'):
        name = worker + '-worker.js'
        (output / name).write_bytes(browser.read(MODULES + 'client/debugger/dist/' + name))


def compile_modules(runtime, browser, output, version):
    sources = {}
    raw = {'chrome://branding/locale/brand.properties':
           browser.read('chrome/en-US/locale/branding/brand.properties').decode()}
    for path in sorted(browser.namelist()):
        if path.startswith(LOCALES) and path.endswith('.properties'):
            name = Path(path)
            raw[f'devtools/{name.parent.name}/locales/{name.name}'] = browser.read(path).decode()
        if path.startswith(MODULES) and path.endswith(('.mjs', '.js', '.json')):
            module = path.removeprefix(MODULES)
            if module.startswith(('client/', 'shared/')):
                sources['devtools/' + module] = browser.read(path).decode()
    for path in ('chrome/toolkit/content/global/bindings/colorpicker-common.mjs', 'modules/BinarySearch.sys.mjs'):
        sources[Path(path).name] = runtime.read(path).decode()

    tracer = browser.read(MODULES + 'server/actors/tracer.js').decode()
    sources['devtools/server/actors/tracer.js'] = re.search(r'exports.TRACER_FIELDS_INDEXES = \{.*?\n\};', tracer, re.S)[0]
    payload = {
        'sources': sources,
        'raw': raw,
        'version': version,
        'prefs': [runtime.read('greprefs.js').decode(), browser.read('defaults/preferences/firefox.js').decode()],
    }
    subprocess.run(['node', HERE / 'compile.mjs', output], input=json.dumps(payload).encode(), check=True)


def omni(path):
    with path.open('rb') as file:
        if file.read(8)[4:] != b'PK\x01\x02':
            return ZipFile(path)
        # Mozilla's optimized JAR puts its directory first. zipfile expects it at the end.
        file.seek(-22, 2)
        end = file.tell()
        footer = bytearray(file.read())
        size, offset = struct.unpack_from('<II', footer, 12)
        struct.pack_into('<I', footer, 16, end)
        file.seek(0)
        archive = io.BytesIO()
        archive.write(file.read(end))
        file.seek(offset)
        archive.write(file.read(size))
        archive.write(footer)
        return ZipFile(archive)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('firefox', type=Path)
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    config = configparser.ConfigParser(interpolation=None)
    config.read(args.firefox / 'application.ini')
    with omni(args.firefox / 'omni.ja') as runtime, omni(args.firefox / 'browser/omni.ja') as browser:
        assets(browser, args.output)
        compile_modules(runtime, browser, args.output, config.get('App', 'Version', fallback=''))


if __name__ == '__main__':
    main()
