'use strict';

const project = 'https://github.com/m-1310/ThiccPackets';
const api = 'https://api.github.com/repos/m-1310/ThiccPackets/releases/latest';

function parseVersion(version) {
  const parts = /^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/.exec(version);
  return parts?.slice(1).map(Number);
}

async function checkUpdate(current, platform, arch, fetcher = fetch) {
  const running = parseVersion(current);
  if (!running) throw new Error('This build has an unsupported version.');
  const response = await fetcher(api, {
    redirect: 'error', signal: AbortSignal.timeout(8000), headers: { Accept: 'application/vnd.github+json' }
  });
  if (response.status === 404) return { status: 'no-release' };
  if (!response.ok) throw new Error('GitHub returned HTTP ' + response.status + '. Try again later.');
  const metadata = await response.json();
  const tag = typeof metadata.tag_name === 'string' && metadata.tag_name;
  const version = tag?.[0] === 'v' ? tag.slice(1) : '';
  const parts = parseVersion(version);
  if (!parts || metadata.draft !== false || metadata.prerelease !== false) throw new Error('GitHub did not return a stable release.');
  const difference = parts.map((part, index) => part - running[index]).find(delta => delta !== 0) || 0;
  if (difference <= 0) return { status: 'current' };
  const release = project + '/releases/tag/' + tag;
  const suffix = platform === 'win32' ? 'Windows-' + arch + '.exe'
    : platform === 'darwin' ? 'macOS-' + arch + '.dmg' : null;
  const name = suffix && 'ThiccPackets-' + version + '-' + suffix;
  const url = project + '/releases/download/' + tag + '/' + name;
  const asset = Array.isArray(metadata.assets) && metadata.assets.find(item =>
    name && item.name === name && item.state === 'uploaded' && item.browser_download_url === url);
  const sha256 = /^sha256:([a-f0-9]{64})$/i.exec(asset?.digest || '')?.[1]?.toLowerCase();
  return { status: 'available', version, release, asset: sha256 ? { name, url, sha256 } : null };
}

module.exports = { checkUpdate };
