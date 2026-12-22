import { spawn } from 'node:child_process';
export function command(provider, model) {
  if (!['codex', 'claude'].includes(provider)) throw new Error('Unknown provider');
  if (typeof model !== 'string' || !/^[a-zA-Z0-9._:/-]{0,120}$/.test(model) || model.startsWith('-')) throw new Error('Invalid model');
  const args = provider === 'codex'
    ? ['exec', '--json', '--ephemeral', '--skip-git-repo-check', '--sandbox', 'read-only', '-c', 'approval_policy="never"', '-c', 'features.shell_tool=false', '-']
    : ['-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--no-session-persistence', '--tools', '', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}', '--setting-sources', '', '--permission-mode', 'dontAsk'];
  if (model) args.push('--model', model);
  return { bin: provider, args };
}
export function extract(event, provider) {
  if (provider === 'codex' && event.type === 'item.completed' && event.item?.type === 'agent_message') return event.item.text;
  if (provider === 'claude' && event.type === 'stream_event' && event.event?.delta?.type === 'text_delta') return event.event.delta.text;
  return '';
}
export function runAI({ provider, model, prompt, cwd, send, signal, spawnProcess = spawn }) {
  const {bin, args} = command(provider, model);
  const child = spawnProcess(bin, args, { cwd, stdio: ['pipe', 'pipe', 'pipe'], detached: process.platform !== 'win32', env: process.env });
  let buffer = '', stderr = '', finished = false, gotText = false;
  const kill = () => { try { process.kill(-child.pid, 'SIGTERM'); } catch { child.kill(); } };
  const finish = (error) => { if (finished) return; finished = true; clearTimeout(timer); signal?.removeEventListener('abort', abort); send(error ? {type:'error', message:error} : {type:'done'}); };
  const abort = () => { kill(); finish('Generation stopped.'); };
  const timer = setTimeout(() => { kill(); finish('Generation timed out after 10 minutes.'); }, 600000);
  signal?.addEventListener('abort', abort, {once:true});
  const parse = line => { if(finished)return; try { const e = JSON.parse(line); const text = extract(e, provider); if (text) {gotText = true; send({type:'text', text});} if (e.type === 'result' && e.is_error) finish(e.result || e.errors?.join('\n') || 'Claude failed'); else if (e.type === 'result' && !gotText && e.result) {gotText=true;send({type:'text',text:e.result});} if (e.type === 'error' || e.type === 'turn.failed') finish(e.message || e.error?.message || 'Provider failed'); } catch {} };
  child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
  child.stdout.on('data', chunk => { buffer += chunk; let i; while ((i = buffer.indexOf('\n')) >= 0) { parse(buffer.slice(0,i)); buffer = buffer.slice(i+1); } });
  child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-4000); });
  child.on('error', e => finish(`Could not start ${provider}: ${e.message}`));
  child.on('close', code => { if(buffer.trim()) parse(buffer); finish(code === 0 && gotText ? null : stderr || `${provider} exited ${code} without a response. Check CLI sign-in and model access.`); });
  child.stdin.on('error', () => {}); child.stdin.end(prompt);
  return child;
}
