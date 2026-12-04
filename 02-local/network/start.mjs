// Закрытая сеть пилота: четыре валидатора Hyperledger Besu (QBFT, блок 2 с, газ 0).
// Требуется Docker. Ключи и genesis создаются один раз в network/besu/ (не коммитятся).
import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

process.chdir(path.dirname(fileURLToPath(import.meta.url)));
const image = 'hyperledger/besu:24.12.0';
const docker = (...args) => execFileSync('docker', args, {stdio: 'inherit'});

if (!fs.existsSync('besu/genesis.json')) {
  docker('run', '--rm', '-v', process.cwd() + ':/work', image, 'operator', 'generate-blockchain-config',
    '--config-file=/work/qbft.json', '--to=/work/besu', '--private-key-file-name=key');
}
const keys = fs.readdirSync('besu/keys').sort();
if (keys.length !== 4) throw new Error('Ожидалось четыре ключа валидаторов');
const peers = keys.map((key, i) => {
  const pub = fs.readFileSync(`besu/keys/${key}/key.pub`, 'utf8').trim().replace(/^0x/, '');
  if (!/^[a-f0-9]{128}$/i.test(pub)) throw new Error('Некорректный открытый ключ валидатора');
  return `enode://${pub}@172.29.73.${10 + i}:30303`;
});
const services = {};
const volumes = {};
for (const [i, key] of keys.entries()) {
  const name = `validator${i + 1}`;
  const dir = `./besu/keys/${key}`;
  volumes[name] = {};
  fs.writeFileSync(`${dir}/static-nodes.json`, JSON.stringify(peers.filter((p) => p !== peers[i])));
  fs.writeFileSync(`${dir}/permissions.toml`, 'nodes-allowlist=' + JSON.stringify(peers));
  services[name] = {
    image,
    volumes: [`${name}:/var/lib/besu`, `${dir}:/config:ro`, './besu/genesis.json:/genesis.json:ro'],
    networks: {psh: {ipv4_address: `172.29.73.${10 + i}`}},
    command: ['--data-path=/var/lib/besu', '--node-private-key-file=/config/key', '--genesis-file=/genesis.json',
      `--p2p-host=172.29.73.${10 + i}`, '--discovery-enabled=false', '--static-nodes-file=/config/static-nodes.json',
      '--permissions-nodes-config-file-enabled', '--permissions-nodes-config-file=/config/permissions.toml',
      '--min-gas-price=0', ...(i === 0 ? ['--rpc-http-enabled', '--rpc-http-host=0.0.0.0', '--rpc-http-api=ETH,NET,QBFT'] : [])],
  };
  if (i === 0) services[name].ports = ['127.0.0.1:8545:8545'];
}
fs.writeFileSync('besu/compose.json', JSON.stringify({name: 'psh', services, volumes, networks: {psh: {ipam: {config: [{subnet: '172.29.73.0/24'}]}}}}, null, 2));
docker('compose', '-f', 'besu/compose.json', 'up', '-d');
console.log('Besu QBFT запущен: RPC http://127.0.0.1:8545 (chainId 734901)');
