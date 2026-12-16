import { serve } from './stdio.mjs';

const role = process.env.PSH_MCP_ROLE || 'arbiter';
if (!['arbiter','issuer','auditor'].includes(role)) throw Error('Unknown role');
const token = process.env.PSH_MCP_TOKEN || (role === 'arbiter' ? process.env.PSH_ARBITER_MCP_TOKEN
  : process.env['PSH_' + role.toUpperCase() + '_TOKEN']);
await serve(role, token, (name, body) => ({path:'agents/' + role + '/tools/' + name, body}));
