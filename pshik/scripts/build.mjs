// Сборка статического сайта для GitHub Pages: dist/ = web/ + контракт + vendor.
// Запуск: node scripts/build.mjs  (переменная GITHUB_REPOSITORY подставляет ссылку на репозиторий)
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {compile} from './compile.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const web = path.join(root, 'web');
const dist = path.join(root, 'dist');

function copyDir(from, to, skip) {
  fs.mkdirSync(to, {recursive: true});
  for (const entry of fs.readdirSync(from, {withFileTypes: true})) {
    const src = path.join(from, entry.name);
    const dst = path.join(to, entry.name);
    if (skip(src)) continue;
    if (entry.isDirectory()) copyDir(src, dst, skip);
    else fs.copyFileSync(src, dst);
  }
}

function pkgFile(pkg, rel) {
  const file = path.join(root, 'node_modules', pkg, rel);
  if (!fs.existsSync(file)) throw new Error(`Не найден ${pkg}/${rel} — выполните pnpm install`);
  return file;
}

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, {withFileTypes: true})) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

const artifact = await compile();
fs.rmSync(dist, {recursive: true, force: true});
copyDir(web, dist, (p) => path.basename(p) === 'package.json' || path.basename(p) === '.DS_Store');

const vendor = path.join(dist, 'vendor');
fs.mkdirSync(vendor, {recursive: true});
fs.copyFileSync(pkgFile('jsqr', 'dist/jsQR.js'), path.join(vendor, 'jsQR.js'));
fs.copyFileSync(pkgFile('jsqr', 'LICENSE'), path.join(vendor, 'jsQR.LICENSE.txt'));
fs.copyFileSync(pkgFile('ethers', 'dist/ethers.umd.min.js'), path.join(vendor, 'ethers.umd.min.js'));
fs.copyFileSync(pkgFile('ethers', 'LICENSE.md'), path.join(vendor, 'ethers.LICENSE.md'));
fs.copyFileSync(pkgFile('ganache', 'dist/web/ganache.min.js'), path.join(vendor, 'ganache.min.js'));
const ganacheLicense = pkgFile('ganache', 'dist/web/ganache.min.js.LICENSE.txt');
fs.copyFileSync(ganacheLicense, path.join(vendor, 'ganache.min.js.LICENSE.txt'));

fs.writeFileSync(path.join(dist, 'contract.json'), JSON.stringify({
  contractName: artifact.contractName, compiler: artifact.compiler, evmVersion: artifact.evmVersion,
  sourceHash: artifact.sourceHash, abi: artifact.abi, bytecode: artifact.bytecode,
}));

const hash = createHash('sha256');
for (const f of walk(dist).sort()) hash.update(path.relative(dist, f)).update(fs.readFileSync(f));
const version = hash.digest('hex').slice(0, 12);
const repo = process.env.GITHUB_REPOSITORY ? `https://github.com/${process.env.GITHUB_REPOSITORY}` : '';
const indexFile = path.join(dist, 'index.html');
const html = fs.readFileSync(indexFile, 'utf8').replaceAll('__VERSION__', version).replaceAll('__REPO__', repo);
fs.writeFileSync(indexFile, html);
fs.writeFileSync(path.join(dist, '404.html'), '<!DOCTYPE html><meta charset="utf-8"><title>Пшик</title><script>location.replace(location.pathname.replace(/[^/]*$/, "") + "#/")</script>');
fs.writeFileSync(path.join(dist, '.nojekyll'), '');
fs.writeFileSync(path.join(dist, 'version.json'), JSON.stringify({version, contract: artifact.sourceHash, built: new Date().toISOString()}));

const size = walk(dist).reduce((s, f) => s + fs.statSync(f).size, 0);
console.log(`dist/ готов: версия ${version}, ${walk(dist).length} файлов, ${(size / 1048576).toFixed(1)} МБ${repo ? ', репозиторий ' + repo : ''}`);
