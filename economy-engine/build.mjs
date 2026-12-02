import fs from 'node:fs';
import solc from 'solc';
const src=new URL('./LeafEconomy.sol',import.meta.url);
const result=JSON.parse(solc.compile(JSON.stringify({language:'Solidity',sources:{'LeafEconomy.sol':{content:fs.readFileSync(src,'utf8')}},settings:{optimizer:{enabled:true,runs:200},evmVersion:'berlin',outputSelection:{'*':{'*':['abi','evm.bytecode.object']}}}})));
if(result.errors?.some(e=>e.severity==='error'))throw Error(result.errors.map(e=>e.formattedMessage).join('\n'));
fs.writeFileSync(new URL('./artifact.json',src),JSON.stringify(result.contracts['LeafEconomy.sol'].LeafEconomy));
