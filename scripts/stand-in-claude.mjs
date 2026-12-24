#!/usr/bin/env node
// What a test instance runs in place of Claude Code (scripts/ui-entry.cjs, src/main/testInstance.ts): its master and its
// workers start, take their messages and answer one fixed line. Nothing leaves the computer, no account is used and no
// conversation is written. `!topic {"id":"disk","awaiting_user":true,"question":"..."}` in a message to the master is a
// call of its topic tool, which the hub reads in the reply: questions to the user can be tried. It speaks the part of
// the Agent SDK's protocol (one JSON object per line) the hub needs.
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';

const REPLY = 'Instance de test : aucun agent réel ne tourne ici, ce message n’est parti nulle part.';
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const model = (value, displayName, resolvedModel) => ({ value, displayName, description: displayName, resolvedModel, supportsEffort: true, supportedEffortLevels: EFFORTS });
const MODELS = [model('default', 'Default', 'claude-opus-5-6'), model('opus', 'Opus', 'claude-opus-5-6'), model('sonnet', 'Sonnet', 'claude-sonnet-5-6'), model('haiku', 'Haiku', 'claude-haiku-5-5')];

/**
 * The topic calls a message asks for (`!topic {json}`, wherever they are: an answer to a card goes on one line), as the
 * master would make them. Not those quoted in the hub's summary (shared/passation.ts): with no conversation written, each
 * start sends the old instructions again in it, and what was answered would be asked again.
 */
const topicCalls = (content) => {
  const text = typeof content === 'string' ? content : (content ?? []).map((b) => b.text ?? '').join('\n');
  return [...text.replace(/<hub-handoff>[\s\S]*?<\/hub-handoff>/g, '').matchAll(/!topic (\{[^{}]*\})/g)].flatMap(([, json]) => {
    try {
      return [{ type: 'tool_use', id: `toolu_${randomUUID()}`, name: 'mcp__hub__topic', input: JSON.parse(json) }];
    } catch {
      return [];
    }
  });
};

const args = process.argv.slice(2);
const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : (args.find((a) => a.startsWith(`${name}=`))?.slice(name.length + 1) ?? ''));
const say = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);

if (args.includes('--version')) console.log('99.0.0 (stand-in)');
else if (args.includes('auth') && args.includes('status')) console.log(JSON.stringify({ loggedIn: true, apiProvider: 'firstParty', email: 'test@example.com', subscriptionType: 'max' }));
else if (option('--input-format') === 'stream-json') session();

function session() {
  const session_id = option('--session-id') || option('--resume') || randomUUID();
  const chosen = option('--model') || MODELS[0].resolvedModel;
  let mode = option('--permission-mode') || 'default';
  // One answer for every request: each one reads its own fields of it.
  const answer = () => ({
    commands: [],
    agents: [],
    output_style: 'default',
    available_output_styles: ['default'],
    models: MODELS,
    account: {},
    mode,
    mcpServers: [],
    totalTokens: 0,
    maxTokens: 200_000,
    model: chosen,
    session: { total_cost_usd: 0, model_usage: {} },
  });
  createInterface({ input: process.stdin }).on('line', (line) => {
    const message = line.trim() ? JSON.parse(line) : {};
    if (message.type === 'control_request') {
      if (message.request.subtype === 'set_permission_mode') mode = message.request.mode;
      say({ type: 'control_response', response: { subtype: 'success', request_id: message.request_id, response: answer() } });
    } else if (message.type === 'user') {
      say({ type: 'system', subtype: 'init', uuid: randomUUID(), session_id, model: chosen, permissionMode: mode, cwd: process.cwd(), tools: [], mcp_servers: [], slash_commands: [] });
      say({ ...message, uuid: message.uuid ?? randomUUID(), session_id, isReplay: true });
      const reply = (content) => say({ type: 'assistant', uuid: randomUUID(), session_id, parent_tool_use_id: null, message: { role: 'assistant', model: chosen, content, usage: {} } });
      const calls = topicCalls(message.message?.content);
      if (calls.length > 0) {
        reply(calls);
        say({ type: 'user', uuid: randomUUID(), session_id, parent_tool_use_id: null, message: { role: 'user', content: calls.map((c) => ({ type: 'tool_result', tool_use_id: c.id, content: 'ok' })) } });
      }
      reply([{ type: 'text', text: REPLY }]);
      say({ type: 'result', subtype: 'success', uuid: randomUUID(), session_id, is_error: false, result: REPLY, num_turns: 1, duration_ms: 0, duration_api_ms: 0, total_cost_usd: 0, usage: {}, modelUsage: {}, permission_denials: [] });
    }
  });
}
