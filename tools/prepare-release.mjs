// Run locally after building the installer and fetching the matching Linux artifact.
// No private key, release write access or signing environment is needed in CI.
import { readFileSync, writeFileSync, mkdirSync, copyFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';

const config = JSON.parse(readFileSync('src-tauri/tauri.conf.json', 'utf8'));
const version = config.version;
assert.match(version, /^\d+\.\d+\.\d+$/);
assert.equal(version, JSON.parse(readFileSync('package.json','utf8')).version);
const key = process.env.PICO_SIGNING_KEY_PATH || join(homedir(), '.tauri', 'pico-updater.key');
assert.equal(readFileSync(key + '.pub','utf8').trim(), config.plugins.updater.pubkey,
  'The public key must match the one already installed in PicO.');
const input = process.argv[2];
assert(input, 'Usage: node tools/prepare-release.mjs path/to/PicO-x86_64.AppImage');
const dir = join('Release',version);
mkdirSync(dir, {recursive:true});
const files = [
  ['windows-x86_64','PicO-Setup-x64.exe', 'src-tauri/target/release/bundle/nsis/PicO_'+version+'_x64-setup.exe'],
  ['linux-x86_64','PicO-x86_64.AppImage',input]
];
const platforms = {};
const names = [];
for (const [platform,name,path] of files) {
  const target = join(dir,name);
  const bytes = readFileSync(path);
  if(platform.startsWith('linux')){
    assert.equal(bytes.subarray(0,4).toString('ascii'),'\x7fELF');
    assert.equal(bytes.readUInt16LE(18),62,'Expected x86_64');
    assert.equal(bytes.subarray(8,10).toString('ascii'),'AI','Expected an AppImage');
  } else assert.equal(bytes.subarray(0,2).toString(),'MZ');
  copyFileSync(path,target);
  const env = {...process.env};
  delete env.TAURI_SIGNING_PRIVATE_KEY;
  delete env.TAURI_SIGNING_PRIVATE_KEY_PATH;
  env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD ??= '';
  execFileSync(process.execPath,['node_modules/@tauri-apps/cli/tauri.js','signer','sign',
    '--private-key-path',key,'--app-version',version,target],{env,stdio:['ignore','ignore','inherit']});
  const signature = readFileSync(target+'.sig','utf8').trim();
  assert(Buffer.from(signature,'base64').toString('utf8').includes('\tversion:'+version));
  platforms[platform]={url:'https://github.com/Hubertoink/PicO/releases/download/v'+version+'/'+name,signature};
  names.push(name,name+'.sig');
}
writeFileSync(join(dir,'install-omarchy.sh'),readFileSync('scripts/install-omarchy.sh','utf8').replaceAll('\r\n','\n'));
const manifest = { version, pub_date: new Date().toISOString(), platforms };
writeFileSync(join(dir,'latest.json'),JSON.stringify(manifest,null,2)+'\n');
names.push('install-omarchy.sh','latest.json');
const hashes = names.map(name=>createHash('sha256').update(readFileSync(join(dir,name))).digest('hex')+'  '+name);
writeFileSync(join(dir,'SHA256.txt'),hashes.join('\n')+'\n');
console.log('Release '+version+' prepared in '+dir);
