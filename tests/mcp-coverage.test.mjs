// 清单即验收数据。显式列出每个标识，防止新方法或新命令被通配规则默认为已开放。
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';

const root = resolve(import.meta.dirname, '..');
const read = path => readFileSync(resolve(root, path), 'utf8');
const spec = JSON.parse(read('backend/web/openapi.json'));
const schemas = spec.components.schemas;
const doc = read('docs/plan/makokara-mcp-coverage.md');

function names(cell) {
  return cell.split('、').map(item => {
    const match = item.match(/^`([^`]+)`$/u);
    assert.ok(match, `请用行内代码逐项列出标识：${cell}`);
    return match[1];
  });
}

function inventory() {
  const tables = { HTTP: new Map(), 工程命令: new Map(), 库命令: new Map(), GUI: new Map() };
  let table;
  for (const line of doc.split(/\r?\n/u)) {
    if (!line.startsWith('|')) continue;
    const cells = line.slice(1, -1).split('|').map(s => s.trim());
    const [keys, status, tools, description] = cells;
    if (status === '状态') {
      table = tables[keys];
      assert.ok(table instanceof Map, `未知覆盖表：${keys}`);
      continue;
    }
    if (keys === '---') continue;
    assert.ok(cells.length === 4 && description && table, `清单行格式错误：${line}`);
    const exposed = ['直接', '组合', '部分'].includes(status);
    assert.ok(exposed || ['宿主', '用户', '缺口'].includes(status), `未分类：${line}`);
    if (exposed) assert.ok(names(tools).every(tool => /^mako_\w+$/u.test(tool)), line);
    else assert.equal(tools, '—', line);
    for (const key of names(keys)) {
      assert.ok(!table.has(key), `重复登记：${key}`);
      table.set(key, { status, tools });
    }
  }
  return tables;
}

const coverage = inventory();

function check(label, expected, actual) {
  const wanted = new Set(expected);
  const found = new Set(actual);
  assert.equal(wanted.size, expected.length, `${label} 来源含重复标识`);
  const missing = [...wanted].filter(k => !found.has(k));
  const stale = [...found].filter(k => !wanted.has(k));
  assert.deepEqual({ missing, stale }, { missing: [], stale: [] }, `${label} 变更后请更新 docs/plan/makokara-mcp-coverage.md`);
}

test('MCP 覆盖清单逐项匹配冻结 HTTP 方法与路径', t => {
  const expected = [];
  const verbs = ['get', 'head', 'post', 'put', 'patch', 'delete', 'trace', 'options'];
  for (const [path, entry] of Object.entries(spec.paths)) {
    for (const verb of Object.keys(entry).filter(k => verbs.includes(k))) {
      expected.push(verb.toUpperCase() + ' ' + path);
    }
  }
  const paths = [...coverage.HTTP.keys()].map(key => {
    const [verb, path] = key.split(' ');
    assert.ok(/^[A-Z]+ (?:P(?:\/\S+)?|\/\S+)$/u.test(key), key);
    return verb + ' /api/v1' + path.replace(/^P/u, '/project-sessions/{id}');
  });
  assert.equal(new Set(paths).size, paths.length, '同一方法和路径只能登记一次');
  check('HTTP', expected, paths);
  const counts = Object.groupBy([...coverage.HTTP.values()], row => row.status);
  const totals = Object.entries(counts).map(([status, rows]) => status + ' ' + rows.length).join('、');
  t.diagnostic(`合同 ${spec.info.version}，${paths.length} 个方法，${Object.keys(spec.paths).length} 个路径，${totals}`);
});

// 同一模板命令的静态定义与完整定义共享一个 type。
function commandTypes(name) {
  return schemas[name].oneOf.map(ref => {
    const schema = schemas[ref.$ref.split('/').at(-1)];
    const variants = schema.properties?.type ? [schema] : schema.oneOf;
    const types = new Set(variants.map(v => v.properties.type.const));
    assert.equal(types.size, 1, ref.$ref);
    const [type] = types;
    assert.ok(type, ref.$ref);
    return type;
  });
}

test('MCP 清单区分批次子项、外层批次和单独命令，并覆盖两种库命令', t => {
  const project = commandTypes('ProjectCommandDtoInput');
  const edits = commandTypes('ProjectEditDtoInput');
  const standalone = project.filter(key => key !== 'project.applyEdits' && !edits.includes(key));
  const commands = coverage.工程命令;
  check('工程命令', project, commands.keys());
  for (const key of edits) assert.deepEqual(commands.get(key), { status: '直接', tools: '`mako_edit`' }, key);
  assert.deepEqual(commands.get('project.applyEdits'), { status: '组合', tools: '`mako_edit`' });
  for (const key of standalone) assert.deepEqual(commands.get(key), { status: '直接', tools: '`mako_command`' }, key);
  // The registry has an explicit allowlist for non-batch commands. Merely adding an entry
  // to the Markdown table must not make an unavailable standalone command pass this gate.
  const registry = read('backend/src/MakoKaraGenerator.Backend.Hosting/ProjectSessionRegistry.cs');
  const allowlist = registry.match(/\bSupportsDelegatedStandaloneCommand\([^)]*\)\s*=>\s*type\s+is\s+([^;]+);/u)?.[1];
  assert.ok(allowlist, '请核对宿主独立命令允许列表');
  check('宿主独立命令', [...allowlist.matchAll(/"([^"]+)"/gu)].map(m => m[1]), standalone);
  const libraries = [
    ...commandTypes('TemplateLibraryCommandDtoInput').map(key => 'template.' + key),
    ...commandTypes('ScriptConfigurationCommandDtoInput').map(key => 'configuration.' + key),
  ];
  check('库命令', libraries, coverage.库命令.keys());
  for (const key of libraries) {
    const tool = key.startsWith('template.') ? '`mako_template_write`' : '`mako_configuration_write`';
    assert.equal(coverage.库命令.get(key).tools, tool, key);
  }
  t.diagnostic(`${project.length} 个工程命令，含 ${edits.length} 个批次子项、1 个外层批次及 ${standalone.length} 个独立命令，另有 ${libraries.length} 个库命令`);
});

test('MCP 清单与宿主声明的工具一致，新增与移除均需更新', t => {
  const dir = 'backend/src/MakoKaraGenerator.Backend.Server/Mcp';
  const tools = [];
  for (const file of readdirSync(resolve(root, dir), { recursive: true }).filter(f => f.endsWith('.cs'))) {
    const source = read(dir + '/' + file);
    for (const match of source.matchAll(/\[\s*McpServerTool(?:Attribute)?\s*\(([^)]*)\)/gu)) {
      const name = match[1].match(/\bName\s*=\s*"([^"]+)"/u)?.[1];
      assert.ok(name, `无法核对工具名称：${file}`);
      tools.push(name);
    }
  }
  const mapped = Object.values(coverage).flatMap(table =>
    [...table.values()].flatMap(row => row.tools === '—' ? [] : names(row.tools)));
  check('MCP 工具', tools, mapped);
  check('MCP 工具引用', tools, [...doc.matchAll(/`(mako_\w+)`/gu)].map(m => m[1]));
  t.diagnostic(`${tools.length} 个 MCP 工具`);
});

// 根测试在未安装前端依赖的 CI 中执行。仅核对源码中声明的动作集，不依赖本地化文本。
test('MCP 清单覆盖 GUI 入口、批注决策和桌面桥接', t => {
  const actions = [];
  const add = (prefix, ids) => {
    assert.ok(ids.length, `请核对 ${prefix} 动作声明`);
    actions.push(...ids.map(id => prefix + '.' + id));
  };
  const bar = read('frontend/src/editor/shell/AppBar.tsx');
  const union = (file, name) => {
    const source = read('frontend/src/editor/' + file);
    const type = source.match(new RegExp(`export type ${name}\\s*=([^;]+);`, 'u'))?.[1];
    assert.ok(type, name);
    return [...type.matchAll(/['"]([^'"]+)['"]/gu)].map(m => m[1]);
  };
  add('page', union('shell/AppBar.tsx', 'Page'));
  add('page', union('shell/AppBar.tsx', 'EditPage'));
  add('menu', [...bar.matchAll(/<MenuItem\b[^>]*?\bid=['"]([^'"]+)['"]/gu)].map(m => m[1]));
  add('settings', union('shell/AppSettings.tsx', 'AppSettingsTab'));
  add('market', union('market/market-view-state.ts', 'MarketTab'));
  add('line', union('lyrics/line-actions.tsx', 'LineAction'));
  add('phonetics', union('phonetics/planner.ts', 'PhoneticsAction'));
  add('draft', union('library/author-draft-store.ts', 'DraftTab'));
  add('review', schemas.ReviewChangeRequest.properties.action.enum);
  add('request', schemas.McpUserRequestDto.properties.action.enum);
  const methods = (file, name) => {
    const body = read(file).split('interface ' + name + ' {')[1]?.split('\n}')[0];
    assert.ok(body, name);
    return [...body.matchAll(/^\s+(\w+)\??\(/gmu)].map(m => m[1]);
  };
  add('files', methods('frontend/src/vite-env.d.ts', 'DesktopProjectFiles'));
  add('links', methods('frontend/src/vite-env.d.ts', 'DesktopMarketBridge'));
  add('preview', methods('frontend/src/protocol/gpu-preview.ts', 'DesktopPreviewBridge'));
  check('GUI', actions, coverage.GUI.keys());
  t.diagnostic(`${actions.length} 个 GUI 标识`);
});
