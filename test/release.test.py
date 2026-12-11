import json
from pathlib import Path, PurePosixPath
import stat
import subprocess
import sys
import tempfile
import unittest
import zipfile

ROOT = Path(__file__).resolve().parent.parent
SCRIPT = ROOT / 'scripts/package-release.py'
NAME = 'ibos-daily-departures'
VERSION = '0.5.0'
GENERIC_FILES = {
    '.agents/plugins/marketplace.json',
    '.antigravity-plugin/plugin.json',
    'Open in Codex.html',
    'README.md',
    'THIRD_PARTY_NOTICES.txt',
    'dist/ibos.mjs',
    'gemini-extension.json',
    'mcp.json',
    'mcp_config.json',
    'plugin.json',
    'skills/ibos-daily-report/SKILL.md',
    *{'grok-build/' + NAME + '/' + path for path in (
        'README.md', 'THIRD_PARTY_NOTICES.txt', 'dist/ibos.mjs', 'mcp.json',
        'plugin.json', 'skills/ibos-daily-report/SKILL.md',
    )},
}
MCPB_FILES = {'README.md', 'THIRD_PARTY_NOTICES.txt', 'dist/ibos.mjs', 'manifest.json'}
CLOUD_NAME = 'ibos-cloud-report.zip'
CLOUD_TEMPLATE_FILES = {
    '.github/workflows/ibos-report.yml', 'README.md', 'package.json', 'package-lock.json', 'report.mjs',
}
CLOUD_SHARED_FILES = {'src/dates.mjs', 'src/live-departures.mjs'}


def json_entry(archive, name):
    return json.loads(archive.read(name))


class ReleaseTests(unittest.TestCase):
    def test_deterministic_archives_and_manifest_wiring(self):
        with tempfile.TemporaryDirectory() as tmp:
            target = Path(tmp)
            command = [sys.executable, str(SCRIPT), '--output-dir', str(target)]
            subprocess.run(command, cwd=ROOT, check=True, capture_output=True)
            self.assertEqual({p.name for p in target.iterdir()}, {NAME + '.zip', NAME + '.mcpb', CLOUD_NAME})
            first = {p.name: p.read_bytes() for p in target.iterdir()}
            subprocess.run(command, cwd=ROOT, check=True, capture_output=True)
            self.assertEqual(first, {p.name: p.read_bytes() for p in target.iterdir()})

            with zipfile.ZipFile(target / (NAME + '.zip')) as generic, \
                    zipfile.ZipFile(target / (NAME + '.mcpb')) as mcpb, \
                    zipfile.ZipFile(target / CLOUD_NAME) as cloud:
                archives = (
                    (generic, GENERIC_FILES), (mcpb, MCPB_FILES), (cloud, CLOUD_TEMPLATE_FILES | CLOUD_SHARED_FILES),
                )
                for archive, expected in archives:
                    self.assertEqual(set(archive.namelist()), expected)
                    self.assertEqual(archive.namelist(), sorted(expected))
                    for entry in archive.infolist():
                        path = PurePosixPath(entry.filename)
                        self.assertFalse(path.is_absolute())
                        self.assertNotIn('..', path.parts)
                        self.assertNotIn('\\', entry.filename)
                        self.assertTrue(stat.S_ISREG(entry.external_attr >> 16))
                        self.assertEqual((entry.external_attr >> 16) & 0o777, 0o644)
                        self.assertEqual(entry.date_time, (1980, 1, 1, 0, 0, 0))
                        self.assertEqual(entry.compress_type, zipfile.ZIP_DEFLATED)
                manifest = json_entry(generic, 'plugin.json')
                self.assertEqual((manifest['name'], manifest['version']), (NAME, VERSION))
                marketplace = json_entry(generic, '.agents/plugins/marketplace.json')
                self.assertEqual(marketplace['plugins'][0]['source'], {'source': 'local', 'path': './'})
                config = json_entry(generic, 'mcp.json')['mcpServers'][NAME]
                self.assertEqual(config['command'], 'node')
                self.assertEqual(config['args'], ['${PLUGIN_ROOT}/dist/ibos.mjs', 'mcp'])
                self.assertEqual(generic.read('mcp.json'), (ROOT / 'plugins' / NAME / 'mcp.json').read_bytes())
                grok_root = 'grok-build/' + NAME + '/'
                grok = json_entry(generic, grok_root + 'mcp.json')['mcpServers'][NAME]
                self.assertEqual(grok['args'], ['${CURSOR_PLUGIN_ROOT}/dist/ibos.mjs', 'mcp'])
                self.assertEqual(grok['cwd'], '${CURSOR_PLUGIN_ROOT}')
                self.assertEqual(generic.read(grok_root + 'dist/ibos.mjs'), generic.read('dist/ibos.mjs'))
                antigravity = json_entry(generic, '.antigravity-plugin/plugin.json')
                self.assertEqual((antigravity['name'], antigravity['version']), (NAME, VERSION))
                ag_config = json_entry(generic, 'mcp_config.json')['mcpServers'][NAME]
                self.assertEqual(ag_config['command'], 'node')
                self.assertEqual(ag_config['args'], ['${PLUGIN_ROOT}/dist/ibos.mjs', 'mcp'])
                gemini = json_entry(generic, 'gemini-extension.json')
                self.assertEqual((gemini['name'], gemini['version']), (NAME, VERSION))
                gemini_config = gemini['mcpServers'][NAME]
                self.assertEqual(gemini_config['command'], 'node')
                self.assertEqual(gemini_config['args'], ['${extensionPath}/dist/ibos.mjs', 'mcp'])
                bundle = json_entry(mcpb, 'manifest.json')
                self.assertEqual((bundle['manifest_version'], bundle['name'], bundle['version']), ('0.3', NAME, VERSION))
                self.assertEqual(bundle['author']['name'], 'fritzevan9555-svg')
                self.assertEqual([tool['name'] for tool in bundle['tools']], [
                    'list_live_departures',
                    'list_ibos_admin_sections',
                    'prepare_ibos_trip',
                    'browse_ibos_admin',
                    'inspect_ibos_form',
                    'save_ibos_trip',
                    'apply_ibos_admin_action',
                    'open_ibos_workspace',
                    'inspect_ibos_workspace',
                    'operate_ibos_workspace',
                    'handoff_ibos_workspace',
                    'close_ibos_workspace',
                    'search_ibos_admin',
                    'apply_ibos_bulk_actions',
                ])
                for tool in bundle['tools']:
                    self.assertTrue(tool['description'].strip())
                self.assertEqual(bundle['server'], {
                    'type': 'node', 'entry_point': 'dist/ibos.mjs',
                    'mcp_config': {'command': 'node', 'args': ['${__dirname}/dist/ibos.mjs', 'mcp']},
                })
                self.assertEqual(bundle['compatibility']['platforms'], ['darwin', 'win32'])
                self.assertEqual(bundle['compatibility']['runtimes']['node'], '>=22.0.0')
                for common in ('README.md', 'THIRD_PARTY_NOTICES.txt', 'dist/ibos.mjs'):
                    self.assertEqual(generic.read(common), mcpb.read(common))
                self.assertEqual(generic.read('THIRD_PARTY_NOTICES.txt'),
                                 (ROOT / 'plugins' / NAME / 'THIRD_PARTY_NOTICES.txt').read_bytes())
                for path in CLOUD_TEMPLATE_FILES:
                    self.assertEqual(cloud.read(path), (ROOT / 'cloud-report' / path).read_bytes())
                for path in CLOUD_SHARED_FILES:
                    self.assertEqual(cloud.read(path), (ROOT / path).read_bytes())


if __name__ == '__main__':
    unittest.main()
