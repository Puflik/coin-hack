// Compatibility endpoint for the original three-tool arbiter clients.
import { serve } from './agents/stdio.mjs';

await serve('legacy', process.env.PSH_ARBITER_TOKEN, (name, {report_id,...decision}) => {
  const path = 'arbiter/cases' + (report_id ? '/' + encodeURIComponent(report_id) : '');
  return name === 'submit_recommendation'
    ? {path:path+'/recommendation',body:{...decision,source:'external'}}
    : {path};
}, 30000);
