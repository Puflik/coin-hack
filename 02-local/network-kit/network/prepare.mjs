import fs from 'node:fs';
import path from 'node:path';
import { isIPv4 } from 'node:net';
import { computeAddress, encodeRlp, SigningKey, ZeroHash } from 'ethers';

const [inventory, target] = process.argv.slice(2);
if (!target || !inventory) throw Error('Укажите inventory.json и новую папку результата');
const nodes = JSON.parse(fs.readFileSync(inventory, 'utf8'));
if (!Array.isArray(nodes) || nodes.length !== 4) throw Error('Нужны четыре узла');
const peers = [], validators = [], hosts = new Set();
for (const { host, publicKey } of nodes) {
  if (!isIPv4(host) || !/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host) || hosts.has(host)) throw Error('Нужны разные частные IPv4');
  if (!/^[\da-f]{128}$/i.test(publicKey)) throw Error('Ожидался открытый ключ без префикса, 128 hex');
  const pub = SigningKey.computePublicKey('0x04' + publicKey, false);
  const address = computeAddress(pub).toLowerCase();
  if (validators.includes(address)) throw Error('Ключи повторяются');
  hosts.add(host);
  validators.push(address);
  peers.push('enode://' + pub.slice(4) + '@' + host + ':30303');
}
validators.sort();
const genesis = JSON.parse(fs.readFileSync(new URL('./qbft.json', import.meta.url)));
genesis.extraData = encodeRlp([ZeroHash, validators, [], '0x', []]);
const write = (dir, name, value) => fs.writeFileSync(path.join(dir,name), JSON.stringify(value,null,2) + '\n');
fs.mkdirSync(target);
write(target, 'identity.json', { chainId: genesis.config.chainId, validators, extraData: genesis.extraData });
for (const [i, node] of nodes.entries()) {
  const dir = path.join(target, 'validator-' + (i+1));
  fs.mkdirSync(dir);
  write(dir,'genesis.json',genesis);
  write(dir,'static-nodes.json',peers.filter((_, n) => n !== i));
  fs.writeFileSync(path.join(dir,'permissions.toml'), 'nodes-allowlist=' + JSON.stringify(peers) + '\n');
  write(dir, 'compose.json', {name:'pshik', services:{besu:{
    image:'hyperledger/besu:24.12.0', restart:'unless-stopped', network_mode:'host',
    volumes:['ledger:/var/lib/besu','./genesis.json:/config/genesis.json:ro',
      './static-nodes.json:/var/lib/besu/static-nodes.json:ro','./permissions.toml:/config/permissions.toml:ro',
      '/etc/pshik/key:/config/key:ro'],
    logging:{driver:'json-file',options:{'max-size':'20m','max-file':'5'}},
    command:['--data-path=/var/lib/besu','--genesis-file=/config/genesis.json','--node-private-key-file=/config/key',
      '--network-id=734901','--nat-method=NONE','--p2p-host='+node.host,'--p2p-interface='+node.host,'--discovery-enabled=false',
      '--permissions-nodes-config-file-enabled=true','--permissions-nodes-config-file=/config/permissions.toml',
      '--min-gas-price=0','--rpc-http-enabled','--rpc-http-host=127.0.0.1','--rpc-http-api=ETH,NET,QBFT']
  }}, volumes:{ledger:{}}});
}
console.log('Подготовлены четыре комплекта и общая identity.json');
