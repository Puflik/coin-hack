// Компиляция LeafEconomy.sol (solc 0.8.28, EVM berlin) в build/LeafEconomy.json.
// Используется сборкой сайта и тестами; при неизменном исходнике берётся кэш.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {fileURLToPath, pathToFileURL} from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = path.join(root, 'contracts', 'LeafEconomy.sol');
const output = path.join(root, 'build', 'LeafEconomy.json');

export async function compile({force = false} = {}) {
  const content = fs.readFileSync(source, 'utf8');
  const sourceHash = createHash('sha256').update(content).digest('hex');
  if (!force && fs.existsSync(output)) {
    const cached = JSON.parse(fs.readFileSync(output, 'utf8'));
    if (cached.sourceHash === sourceHash) return cached;
  }
  const {default: solc} = await import('solc');
  const input = {
    language: 'Solidity',
    sources: {'LeafEconomy.sol': {content}},
    settings: {
      optimizer: {enabled: true, runs: 200},
      evmVersion: 'berlin',
      outputSelection: {'*': {'*': ['abi', 'evm.bytecode.object', 'evm.deployedBytecode.object']}},
    },
  };
  const result = JSON.parse(solc.compile(JSON.stringify(input)));
  const errors = (result.errors || []).filter((e) => e.severity === 'error');
  if (errors.length) throw new Error(errors.map((e) => e.formattedMessage).join('\n'));
  for (const w of result.errors || []) if (w.severity !== 'error') console.warn(w.formattedMessage);
  const c = result.contracts['LeafEconomy.sol'].LeafEconomy;
  const runtimeSize = c.evm.deployedBytecode.object.length / 2;
  if (runtimeSize > 24576) throw new Error(`Контракт ${runtimeSize} байт превышает лимит EIP-170`);
  const artifact = {
    contractName: 'LeafEconomy',
    compiler: solc.version(),
    evmVersion: 'berlin',
    sourceHash,
    runtimeSize,
    abi: c.abi,
    bytecode: '0x' + c.evm.bytecode.object,
  };
  fs.mkdirSync(path.dirname(output), {recursive: true});
  fs.writeFileSync(output, JSON.stringify(artifact));
  return artifact;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const a = await compile({force: process.argv.includes('--force')});
  console.log(`LeafEconomy: ${a.runtimeSize} байт runtime, ${a.abi.length} элементов ABI, ${a.compiler}`);
}
