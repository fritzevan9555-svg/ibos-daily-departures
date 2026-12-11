#!/usr/bin/env python3
"""Build release archives from the checked-in plugin bundle and cloud starter."""

import argparse
import json
from pathlib import Path
import stat
import zipfile

ROOT = Path(__file__).resolve().parent.parent
NAME = 'ibos-daily-departures'
PLUGIN = Path('plugins') / NAME
CLOUD = Path('cloud-report')
CLOUD_FILES = (
    '.github/workflows/ibos-report.yml',
    'README.md',
    'package.json',
    'package-lock.json',
    'report.mjs',
)
SHARED_REPORT_FILES = ('src/dates.mjs', 'src/live-departures.mjs')
EXPECTED_VERSION = '0.5.0'
TIMESTAMP = (1980, 1, 1, 0, 0, 0)


def read_source(relative):
    """Read only regular, explicitly named files without following symlinks."""
    current = ROOT
    for part in relative.parts:
        current = current / part
        if current.is_symlink():
            raise ValueError('Source contains a symlink: ' + str(relative))
    if not current.is_file():
        raise ValueError('Source is not a regular file: ' + str(relative))
    return current.read_bytes()


def encode_json(value):
    return (json.dumps(value, indent=2, ensure_ascii=False) + '\n').encode('utf-8')


def write_archive(path, entries):
    with zipfile.ZipFile(path, 'w', compression=zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
        for name in sorted(entries):
            info = zipfile.ZipInfo(name, TIMESTAMP)
            info.create_system = 3
            info.external_attr = (stat.S_IFREG | 0o644) << 16
            info.compress_type = zipfile.ZIP_DEFLATED
            archive.writestr(info, entries[name], compress_type=zipfile.ZIP_DEFLATED, compresslevel=9)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output-dir', type=Path, default=ROOT / 'release')
    args = parser.parse_args()

    package = json.loads(read_source(Path('package.json')))
    plugin = json.loads(read_source(PLUGIN / 'plugin.json'))
    antigravity = json.loads(read_source(PLUGIN / '.antigravity-plugin/plugin.json'))
    version = package['version']
    for manifest in (package, plugin, antigravity):
        if manifest['name'] != NAME or manifest['version'] != version or version != EXPECTED_VERSION:
            raise ValueError('Package and plugin names and versions must match the release')

    marketplace = json.loads(read_source(Path('.agents/plugins/marketplace.json')))
    if len(marketplace['plugins']) != 1 or marketplace['plugins'][0]['name'] != NAME:
        raise ValueError('Unexpected repository marketplace configuration')
    marketplace['plugins'][0]['source'] = {'source': 'local', 'path': './'}

    common = {
        'README.md': read_source(Path('README.md')),
        'THIRD_PARTY_NOTICES.txt': read_source(PLUGIN / 'THIRD_PARTY_NOTICES.txt'),
        'dist/ibos.mjs': read_source(PLUGIN / 'dist/ibos.mjs'),
    }
    mcpb_manifest = {
        'manifest_version': '0.3',
        'name': NAME,
        'display_name': 'iBOS Daily Departures',
        'version': version,
        'description': plugin['description'],
        'author': {'name': 'fritzevan9555-svg'},
        'tools': [
            {'name': 'list_live_departures', 'description': 'Read the daily departure report.'},
            {'name': 'list_ibos_admin_sections', 'description': 'Check the admin sections available to your account.'},
            {'name': 'prepare_ibos_trip', 'description': 'Fill an iBOS trip draft for you to review and save.'},
            {'name': 'browse_ibos_admin', 'description': 'Browse visible records in a standard iBOS admin section.'},
            {'name': 'inspect_ibos_form', 'description': 'Inspect visible create, edit, or delete forms and their field choices.'},
            {'name': 'save_ibos_trip', 'description': 'Save a dated trip after approval in the host MCP form.'},
            {'name': 'apply_ibos_admin_action', 'description': 'Submit a supported create, edit, or single-record delete after approval in the host MCP form.'},
            {'name': 'open_ibos_workspace', 'description': 'Open the signed-in iBOS browser workspace for the current account.'},
            {'name': 'inspect_ibos_workspace', 'description': 'Inspect visible iBOS controls in the current workspace.'},
            {'name': 'operate_ibos_workspace', 'description': 'Operate one visible iBOS control, respond to a supported dialog, upload one local file, or export one file to an approved directory after MCP approval.'},
            {'name': 'handoff_ibos_workspace', 'description': 'Hand the current iBOS workspace to the user in Ego Browser for manual steps.'},
            {'name': 'close_ibos_workspace', 'description': 'Close the current iBOS workspace.'},
            {'name': 'search_ibos_admin', 'description': 'Search a bounded number of standard iBOS admin list pages and resume with a continuation.'},
            {'name': 'apply_ibos_bulk_actions', 'description': 'Approve a fully previewed batch of supported iBOS admin changes and report the outcome of each item.'},
        ],
        'server': {
            'type': 'node',
            'entry_point': 'dist/ibos.mjs',
            'mcp_config': {'command': 'node', 'args': ['${__dirname}/dist/ibos.mjs', 'mcp']},
        },
        'compatibility': {'platforms': ['darwin', 'win32'], 'runtimes': {'node': '>=22.0.0'}},
    }
    gemini_manifest = {
        'name': NAME,
        'version': version,
        'mcpServers': {
            NAME: {'command': 'node', 'args': ['${extensionPath}/dist/ibos.mjs', 'mcp']},
        },
    }
    skill = read_source(PLUGIN / 'skills/ibos-daily-report/SKILL.md')
    grok_mcp = json.loads(read_source(PLUGIN / 'mcp.json'))
    grok_server = grok_mcp['mcpServers'][NAME]
    grok_server['args'][0] = '${CURSOR_PLUGIN_ROOT}/dist/ibos.mjs'
    grok_server['cwd'] = '${CURSOR_PLUGIN_ROOT}'
    grok = {
        **common,
        'mcp.json': encode_json(grok_mcp),
        'plugin.json': read_source(PLUGIN / 'plugin.json'),
        'skills/ibos-daily-report/SKILL.md': skill,
    }
    generic = {
        **common,
        '.agents/plugins/marketplace.json': encode_json(marketplace),
        '.antigravity-plugin/plugin.json': read_source(PLUGIN / '.antigravity-plugin/plugin.json'),
        'Open in Codex.html': read_source(Path('packaging/Open in Codex.html')),
        'gemini-extension.json': encode_json(gemini_manifest),
        'mcp.json': read_source(PLUGIN / 'mcp.json'),
        'mcp_config.json': read_source(PLUGIN / 'mcp_config.json'),
        'plugin.json': read_source(PLUGIN / 'plugin.json'),
        'skills/ibos-daily-report/SKILL.md': skill,
        **{'grok-build/' + NAME + '/' + name: body for name, body in grok.items()},
    }
    cloud = {name: read_source(CLOUD / name) for name in CLOUD_FILES}
    cloud.update({name: read_source(Path(name)) for name in SHARED_REPORT_FILES})
    args.output_dir.mkdir(parents=True, exist_ok=True)
    write_archive(args.output_dir / (NAME + '.zip'), generic)
    write_archive(args.output_dir / (NAME + '.mcpb'), {**common, 'manifest.json': encode_json(mcpb_manifest)})
    write_archive(args.output_dir / 'ibos-cloud-report.zip', cloud)
    print('Built release assets in ' + str(args.output_dir))


if __name__ == '__main__':
    main()
