// Called only by mcp-codemode.test.ts with a fresh temporary HOME and an isolated Server project.
// Use Pi's native extensions and tool pipeline. No provider credentials or inference are needed.
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const [sdkFile, endpoint, expectedProject] = process.argv.slice(2);
const cwd = process.cwd();
const agentDir = join(cwd, 'agent');
assert(cwd === process.env.HOME && agentDir === process.env.PI_CODING_AGENT_DIR);
assert.match(endpoint, /^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
await mkdir(agentDir, { mode: 0o700 });
await writeFile(join(agentDir, 'mcp.json'), JSON.stringify({ mcpServers: { mako: { url: endpoint } } }), { flag: 'wx' });
const pi = await import(pathToFileURL(sdkFile).href);
const settingsManager = pi.SettingsManager.create(cwd, agentDir);
const resourceLoader = new pi.DefaultResourceLoader({
  cwd, agentDir, settingsManager,
  noSkills: true, noContextFiles: true, noPromptTemplates: true, noThemes: true,
  extensionFactories: [pi.createCodemodeExtension({ mode: 'on' }), pi.createMcpExtension()],
});
await resourceLoader.reload();
const { session } = await pi.createAgentSession({
  cwd, agentDir, resourceLoader, settingsManager, sessionManager: pi.SessionManager.inMemory(),
});
try {
  await session.bindExtensions({});
  const deadline = Date.now() + 20_000;
  while (!session.getAllTools().some(tool => tool.name === 'mcp__mako__mako_attach') && Date.now() < deadline)
    await sleep(100);
  const codemode = session.agent.state.tools.find(tool => tool.name === 'codemode');
  assert(codemode, 'Pi did not activate CodeMode');
  const code = `
    const apiInfo = await api("mako");
    if (!JSON.stringify(apiInfo).includes('mako_attach')) throw new Error('Missing MakoKara namespace');
    const call = async (name, args = {}) => {
      const result = await tools['mcp__mako__' + name](args);
      if (result.isError || !result.structuredContent) throw new Error(name + ' failed');
      return result.structuredContent;
    };
    const { bindingId, project, skill } = await call('mako_attach');
    if (project.projectSessionId !== ${JSON.stringify(expectedProject)}) throw new Error('Unexpected project');
    const manifest = await call('mako_help', { topic: 'manifest' });
    if (!skill.version || manifest.version !== skill.version || manifest.files.length < 2)
      throw new Error('Invalid Skill manifest');
    const resource = await tools.read_mcp_resource({ server: 'mako', uri: skill.uri });
    if (!JSON.stringify(resource).includes('name: makokara')) throw new Error('Missing Skill resource');
    const deployed = await call('mako_capabilities', { bindingId });
    if (!deployed.allowLibrary || deployed.allowNetwork || deployed.allowSave) throw new Error('Unexpected authority');
    const catalog = await call('mako_describe', { bindingId });
    if (!catalog.standaloneCommandTypes.includes('history.undo') ||
        !catalog.libraryCommandTypes.includes('configuration.create')) throw new Error('Missing command schemas');
    const base = { bindingId, expectedRevision: project.projectRevision };
    await call('mako_describe', { bindingId, commandType: 'project.rename' });
    const { roundId } = await call('mako_round_begin', { ...base, operationId: 'pi-begin' });
    const sdk = await call('mako_describe', { bindingId, sdkQuery: 'BeatClock.Phase', exact: true });
    if (sdk.results[0]?.apiRequirement !== 'sdk.api.2.10.r1') throw new Error('SDK declaration missing');
    const round = { ...base, roundId };
    const draft = await call('mako_draft_write', { ...round, action: 'scaffold', template: 'graph',
      name: 'PiGraph', operationId: 'pi-scaffold' });
    const target = { bindingId, draftId: draft.draftId, expectedDraftRevision: draft.draftRevision,
      sourceRevision: draft.sourceRevision };
    const inspection = await call('mako_draft_read', { ...target, view: 'inspect' });
    if (!inspection.structureValid || draft.canCompile) throw new Error('Bad declarative scaffold');
    const asset = await call('mako_draft_write', { ...round, ...target, action: 'export', operationId: 'pi-export' });
    if (!asset.assetId) throw new Error('Missing exported asset');
    const changed = await call('mako_edit', { ...base, roundId, operationId: 'pi-edit',
      edits: [{ type: 'project.rename', name: 'CodeMode verified' }] });
    const undone = await call('mako_command', { bindingId, roundId, expectedRevision: changed.projectRevision,
      operationId: 'pi-undo', command: { type: 'history.undo' } });
    const redone = await call('mako_command', { bindingId, roundId, expectedRevision: undone.projectRevision,
      operationId: 'pi-redo', command: { type: 'history.redo' } });
    if ((await call('mako_status', { bindingId })).project.name !== 'CodeMode verified') throw new Error('Redo failed');
    const frame = await tools.mcp__mako__mako_frame({ bindingId, expectedRevision: redone.projectRevision,
      timeUs: '0', renderBackend: 'cpu', width: 320, height: 180 });
    image(frame.content.find(item => item.type === 'image'));
    const review = await call('mako_round_publish', { bindingId, roundId, expectedRevision: redone.projectRevision,
      operationId: 'pi-handback', renderBackend: 'cpu' });
    if (!review.preview || review.state !== 'pending' || review.film) throw new Error('Unexpected handback');
    return 'verified-native-codemode';
  `;
  // Pi validates nested tool calls against their issuing assistant message.
  // Supply the test call in memory, leaving MCP discovery and execution to Pi itself.
  const id = 'mako-verification';
  const args = { code };
  session.agent.state.messages.push({
    role: 'assistant', timestamp: Date.now(), stopReason: 'toolUse',
    content: [{ type: 'toolCall', id, name: 'codemode', arguments: args }],
  });
  const result = await codemode.execute(id, args);
  const report = result.content.filter(item => item.type === 'text').map(item => item.text).join('\n');
  assert(report.includes('verified-native-codemode'), report.slice(0, 480));
  assert(result.content.some(item => item.type === 'image' && item.mimeType === 'image/png'));
  console.log('CodeMode verified');
} finally {
  session.dispose();
}
