// 冻结合同的漂移检查：手写类型中的枚举／判别联合与冻结 OpenAPI 保持一致，
// 并用 examples.json 的正反例确认测试用的 schema 校验器本身可信。

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, expectTypeOf, it } from 'vitest';
import { createPlainBlock, PLAIN_PRESETS } from '../../src/editor/text-blocks/draft';
import { marketPackageIncompatibility } from '../../src/editor/market/market-compatibility';
import { paragraphsCommand, RETENTION_POLICY_OPTIONS } from '../../src/editor/model/orchestration-properties';
import { MakoClient, MemoryIdentityStore, staticBootstrapProvider } from '../../src/client';
import {
  BACKEND_ERROR_CODES,
  CONTRACT_PRODUCT_VERSION,
  CONTRACT_VERSION,
  EXPORT_FORMATS,
  EXPORT_SPEED_PRESETS,
  EXPORT_VIDEO_ENCODERS,
  JOB_KINDS,
  JOB_STATES,
  RENDER_BACKENDS,
  STYLE_COLOR_EXPRESSION_PATHS,
  STYLE_PROPERTY_PATHS,
  TEMPLATE_PROPERTIES,
  TOKEN_TEMPLATE_PROPERTIES,
  COMPOSITE_TEMPLATE_PROPERTIES,
  generation,
  revision,
  type BasicLayoutCommandResult,
  type BasicLayoutFields,
  type CollaborationResponse,
  type EditableLyricLine,
  type EditableLyricToken,
  type ExportEncodingOptions,
  type ExportFormatCapability,
  type ExportJobInput,
  type ExportJobInputSnapshot,
  type LyricBranchSummary,
  type LyricParagraphSettings,
  type McpCreateGrantRequest,
  type McpCreateGrantResponse,
  type McpGrantDto,
  type McpPauseRequest,
  type McpUserResponseRequest,
  type McpStatusResponse,
  type MotionBlurSettings,
  type OrchestrationProgram,
  type PerformersReadModel,
  type StyleExpressionEvaluateRequest,
  type StyleExpressionEvaluateResponse,
  type StyleGradient,
  type StyleMaterial,
  type WorkshopSimulatedPerformers,
  type GpuPreviewTemplateSource,
  type TemplatePreviewInput,
  type LyricBranchRole,
  type LyricBranchTimingMode,
  type ProjectCommandType,
  type ProjectEditCommand,
  type PreviewRenderBackendInput,
  type RenderBackendsResponse,
  type ReviewChangeRequest,
  type ReviewNoteDto,
  type RubyAlignment,
  type TimingStatus,
} from '../../src/protocol';
import {
  LEAD_IN_ANIMATION_OPTIONS,
  LEAD_IN_APPEARANCE_OPTIONS,
  LEAD_IN_DIRECTION_OPTIONS,
  LEAD_IN_POSITION_OPTIONS,
  LEAD_IN_RETENTION_OPTIONS,
  LEAD_IN_SHAPE_OPTIONS,
  LEAD_IN_SIZE_OPTIONS,
  LEAD_IN_STYLE_PRESETS,
  LEAD_IN_SVG_COLOR_OPTIONS,
  LEAD_IN_VERTICAL_ALIGN_OPTIONS,
  DEFAULT_LEAD_IN_STYLE,
  createLeadInCommand,
  normalizeLeadInStylePatch,
  setProgramLeadInStyleCommand,
  updateLeadInCommand,
} from '../../src/editor/model/orchestration-lead-ins';
import { createFakeFetch, installFakeBackend, json } from '../support/fake-fetch';
import { OPENAPI_PATH, OpenApiContract } from '../support/openapi';

const contract = OpenApiContract.load();
const contractDir = new URL('../../../backend/web/', import.meta.url);
const manifest = JSON.parse(readFileSync(new URL('contract-manifest.json', contractDir), 'utf8')) as {
  contractVersion: string;
  productVersion: string;
  artifacts: Record<string, string>;
};

describe('冻结合同', () => {
  it('版本与 src/protocol 固定的版本一致', () => {
    expect(manifest.contractVersion).toBe(CONTRACT_VERSION);
    expect(examples.contractVersion).toBe(CONTRACT_VERSION);
    expect(manifest.productVersion).toBe(CONTRACT_PRODUCT_VERSION);
  });

  it('市场准入与合法的作者检查样例保持一致，包含 SDK 补丁号', () => {
    const profiles = examples.cases.filter((item) => item.schema === 'AuthorSourceInspectionResponse' && item.valid);
    expect(profiles.length).toBeGreaterThan(0);
    for (const { name, value } of profiles) {
      expect(marketPackageIncompatibility(value as Parameters<typeof marketPackageIncompatibility>[0]), name).toBeUndefined();
    }
  });

  it('合同文件的 SHA-256 与 manifest 一致（防止手改合同）', () => {
    for (const [name, sha] of Object.entries(manifest.artifacts)) {
      const local = new URL(name.replace(/^web\//, ''), contractDir);
      expect(createHash('sha256').update(readFileSync(local)).digest('hex'), name).toBe(sha);
    }
    expect(OPENAPI_PATH).toBe(fileURLToPath(new URL('openapi.json', contractDir)));
  });
});

describe('MCP 工程授权合同（1.96.0）', () => {
  const grant: McpGrantDto = {
    grantId: 'grant-example', projectSessionId: 'project-example', allowEdit: false, attached: false,
    expiresAtUtc: '2027-01-01T04:00:00Z', checkpointCount: 0, paused: false, local: false, allowLibrary: false, allowSave: false, allowNetwork: false, allowImportDirectory: false,
  };

  it('本机导入目录只接受专用句柄，授予编辑后可用且摘要不泄露句柄', () => {
    const importDirectoryHandleId = 'mcp-dir-' + 'a'.repeat(32);
    const input: McpCreateGrantRequest = {
      projectSessionId: grant.projectSessionId, allowEdit: true, importDirectoryHandleId,
      metadata: { requestId: 'upload-1', hostInstanceId: 'host', validUntilUtc: '2027-01-01T00:01:00Z' },
    };
    expect(contract.validateNamed('McpCreateGrantRequest', input)).toEqual([]);
    for (const extra of [{ allowEdit: false }, { importDirectoryHandleId: '/home' }, { importDirectoryHandleId: 'handle-1' }])
      expect(contract.validateNamed('McpCreateGrantRequest', { ...input, ...extra })).not.toEqual([]);
    const active = { ...grant, allowImportDirectory: true, allowEdit: true };
    expect(contract.validateNamed('McpGrantDto', active)).toEqual([]);
    expect(contract.validateNamed('McpGrantDto', { ...active, allowEdit: false })).not.toEqual([]);
    expect(contract.validateNamed('McpGrantDto', { ...active, importDirectoryHandleId })).not.toEqual([]);
  });

  it('接管请求只包含固定动作和工程修订，分享草稿要求库权限和完整确切标识', () => {
    const path = '/api/v1/mcp/grants/grant-example/respond';
    const pendingRequest = { requestId: 'request-1', action: 'shareDraft' as const, projectRevision: revision('2') };
    const active: McpGrantDto = { ...grant, attached: true, allowEdit: true, allowLibrary: true, pendingRequest };
    const answer: McpUserResponseRequest = {
      pendingRequestId: pendingRequest.requestId, accept: true,
      metadata: { requestId: 'gui-2', hostInstanceId: 'host', validUntilUtc: '2027-01-01T00:01:00Z' },
    };
    expect(contract.findOperation('POST', path)?.operation).toMatchObject({
      'x-capability': 'mcp.userRequests', 'x-receipt-location': 'metadata',
      requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/McpUserResponseRequest' } } } },
    });
    expect(contract.validateNamed('McpGrantDto', active)).toEqual([]);
    expect(contract.validateNamed('McpGrantDto', { ...active, allowLibrary: false })).not.toEqual([]);
    for (const extra of [{ action: 'discard' }, { projectRevision: 2 }, { path: '/outside' }]) {
      expect(contract.validateNamed('McpGrantDto', { ...active, pendingRequest: { ...pendingRequest, ...extra } })).not.toEqual([]);
    }
    const share = { ...answer, draftId: 'draft-' + 'a'.repeat(32), expectedDraftRevision: 'sha256:' + 'b'.repeat(64) };
    expect(contract.validateNamed('McpUserResponseRequest', answer)).toEqual([]);
    expect(contract.validateNamed('McpUserResponseRequest', share)).toEqual([]);
    for (const invalid of [{ ...answer, draftId: share.draftId }, { ...share, accept: false }, { ...answer, action: 'open' }]) {
      expect(contract.validateNamed('McpUserResponseRequest', invalid)).not.toEqual([]);
    }
  });

  it('要求显式选择工程和编辑权限，调用者不能替换授权人', () => {
    const request: McpCreateGrantRequest = {
      projectSessionId: grant.projectSessionId, allowEdit: grant.allowEdit,
      metadata: { requestId: 'r1', hostInstanceId: 'host', validUntilUtc: '2027-01-01T00:01:00Z' },
    };
    expect(contract.findOperation('POST', '/api/v1/mcp/grants')?.operation).toMatchObject({
      'x-capability': 'mcp.grants', 'x-receipt-location': 'metadata',
      requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/McpCreateGrantRequest' } } } },
    });
    expect(contract.validateNamed('McpCreateGrantRequest', request)).toEqual([]);
    const network = { ...request, allowEdit: true, allowNetwork: true };
    expect(contract.validateNamed('McpCreateGrantRequest', network)).not.toEqual([]);
    expect(contract.validateNamed('McpCreateGrantRequest', { ...network, allowLibrary: true })).toEqual([]);
    const write = { ...request, allowEdit: true, allowSave: true, saveTargetHandleId: 'h' };
    expect(contract.validateNamed('McpCreateGrantRequest', write)).toEqual([]);
    expect(contract.validateNamed('McpCreateGrantRequest', { ...write, allowSave: false })).not.toEqual([]);
    expect(contract.validateNamed('McpGrantDto', { ...grant, saveTargetHandleId: 'h' })).not.toEqual([]);
    for (const invalid of [{ allowSave: true }, { port: 1 }, { port: 65536 }, { port: 1234.5 }, { allowEdit: null }, { metadata: null }, { projectSessionId: '' }, { ownerClientId: 'other' }]) {
      expect(contract.validateNamed('McpCreateGrantRequest', { ...request, ...invalid })).not.toEqual([]);
    }
  });

  it('暂停和恢复均要求明确的写入状态，修订来源仅接受非负十进制字符串', () => {
    const path = '/api/v1/mcp/grants/grant-example/pause';
    const request: McpPauseRequest = {
      paused: true, metadata: { requestId: 'r2', hostInstanceId: 'host', validUntilUtc: '2027-01-01T00:01:00Z' },
    };
    expect(contract.findOperation('POST', path)?.operation).toMatchObject({
      'x-capability': 'mcp.grants', 'x-receipt-location': 'metadata',
      requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/McpPauseRequest' } } } },
    });
    for (const paused of [true, false]) {
      expect(contract.validateNamed('McpPauseRequest', { ...request, paused })).toEqual([]);
      const status: McpStatusResponse = {
        port: 27643, grants: [{ ...grant, allowEdit: true, attached: true, paused, lastEditRevision: revision('7') }], protocolVersion: '1',
      };
      expect(contract.validateResponse('POST', path, 200, status)?.issues).toEqual([]);
    }
    for (const invalid of [{ metadata: request.metadata }, { paused: true }, { ...request, allowEdit: true }]) {
      expect(contract.validateNamed('McpPauseRequest', invalid)).not.toEqual([]);
    }
    for (const lastEditRevision of [-1, 7, '-1', null]) {
      expect(contract.validateNamed('McpGrantDto', { ...grant, lastEditRevision })).not.toEqual([]);
    }
  });

  it('本机免令牌授权直接提供连接地址，凭证模式和本机模式的 token 不能混用', () => {
    const endpoint = 'http://127.0.0.1:12345/mcp';
    const local: McpGrantDto = { ...grant, local: true, endpoint, expiresAtUtc: '9999-12-31T23:59:59.9999999+00:00' };
    const receipt: McpCreateGrantResponse = { grant: local, token: '', endpoint, protocolVersion: '1' };
    expect(contract.validateNamed('McpCreateGrantResponse', receipt)).toEqual([]);
    expect(contract.validateNamed('McpCreateGrantResponse', { ...receipt, token: 'synthetic' })).not.toEqual([]);
    expect(contract.validateNamed('McpGrantDto', { ...grant, local: true })).not.toEqual([]);
    expect(contract.validateNamed('McpCreateGrantResponse', { ...receipt, grant })).not.toEqual([]);
    const request: McpCreateGrantRequest = {
      projectSessionId: grant.projectSessionId, local: true, allowLibrary: true, allowEdit: true,
      metadata: { requestId: 'r3', hostInstanceId: 'host', validUntilUtc: '2027-01-01T00:01:00Z' },
    };
    expect(contract.validateNamed('McpCreateGrantRequest', request)).toEqual([]);
    expect(contract.validateNamed('McpCreateGrantRequest', { ...request, allowEdit: false })).not.toEqual([]);
  });

  it('只有签发回执包含凭证，列举和撤销均使用无凭证摘要', () => {
    const receipt: McpCreateGrantResponse = {
      grant, token: 'synthetic-example', endpoint: 'http://127.0.0.1:12345/mcp', protocolVersion: '1',
    };
    expect(contract.validateResponse('POST', '/api/v1/mcp/grants', 201, receipt)?.issues).toEqual([]);
    const status: McpStatusResponse = { port: 27643, grants: [{ ...grant, attached: true }], protocolVersion: '1' };
    for (const [method, path] of [['GET', '/api/v1/mcp/status'], ['DELETE', '/api/v1/mcp/grants/grant-example']] as const) {
      const op = contract.findOperation(method, path)?.operation;
      expect(op).toMatchObject({ 'x-capability': 'mcp.grants', 'x-receipt-location': 'none' });
      expect(op).not.toHaveProperty('requestBody');
      expect(contract.validateResponse(method, path, 200, status)?.issues).toEqual([]);
      expect(contract.validateResponse(method, path, 200, { ...status, token: receipt.token })?.issues).not.toEqual([]);
      const leaked = { ...status, grants: [{ ...grant, token: receipt.token }] };
      expect(contract.validateResponse(method, path, 200, leaked)?.issues).not.toEqual([]);
    }
    expect(contract.findOperation('POST', '/mcp')).toBeNull();
  });
});

describe('工程审片合同（1.96.0）', () => {
  const path = '/api/v1/project-sessions/p1/collaboration';
  const note: ReviewNoteDto = {
    annotationId: 'n1', intent: 'change', scope: 'region', frameIndex: 0, text: '向上移动字幕。',
    region: { x: 0, y: 0.5, width: 1, height: 0.25 },
  };
  const request: ReviewChangeRequest = {
    roundId: 'round', expectedReviewRevision: revision('2'), action: 'draft', notes: [note],
    metadata: { requestId: 'review-draft', hostInstanceId: 'host', validUntilUtc: '2027-01-01T00:01:00Z' },
  };

  it('主动批注限定新轮次和当前工程修订，历史画面只按快照与帧号读取', () => {
    const start: ReviewChangeRequest = {
      roundId: 'c01a4bc3-40d6-4211-a0d9-740b0fb34c88', expectedReviewRevision: revision('0'),
      expectedRevision: revision('4'), action: 'start', metadata: request.metadata,
    };
    expect(contract.validateNamed('ReviewChangeRequest', start)).toEqual([]);
    expect(contract.validateNamed('ReviewChangeRequest', { ...start, expectedReviewRevision: '3' })).not.toEqual([]);
    expect(contract.validateNamed('ReviewNoteDtoInput', { ...note, tokenId: 'orphan' })).not.toEqual([]);
    const range: ReviewNoteDto = { ...note, endFrameIndex: 5 };
    for (const schema of ['ReviewNoteDtoInput', 'ReviewNoteDto']) {
      expect(contract.validateNamed(schema, range)).toEqual([]);
      expect(contract.validateNamed(schema, { ...range, endFrameIndex: 0 })).not.toEqual([]);
      expect(contract.validateNamed(schema, { ...range, frameIndex: null, region: null, scope: 'project' })).not.toEqual([]);
    }
    const frame = path + '/previews/snapshot/frames/42';
    expect(contract.findOperation('GET', frame)?.operation).toMatchObject({
      'x-capability': 'mcp.review', responses: { '200': { content: { 'image/png': { schema: { format: 'binary' } } } } },
    });
    expect(contract.findOperation('POST', frame)).toBeNull();
  });

  it('保存带帧号的归一化框选，提交时不能把未保存的新草稿一同发出', () => {
    expect(contract.findOperation('POST', path)?.operation).toMatchObject({
      'x-capability': 'mcp.review', 'x-receipt-location': 'metadata',
      requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/ReviewChangeRequest' } } } },
    });
    expect(contract.validateNamed('ReviewChangeRequest', request)).toEqual([]);
    for (const invalid of [
      { action: 'submit' }, { action: 'approve' }, { action: 'align', expectedRevision: revision('4') },
      { notes: [{ ...note, frameIndex: null }] }, { notes: Array(101).fill(note) }, { feedback: 'a'.repeat(4001) },
      { notes: [{ ...note, text: 'a'.repeat(2001) }] }, { expectedReviewRevision: 2 },
    ]) expect(contract.validateNamed('ReviewChangeRequest', { ...request, ...invalid })).not.toEqual([]);
  });

  it('读取和修改均返回带独立修订的审片轮次，媒体端点只公开 GET 和单段 Range', () => {
    const status: CollaborationResponse = {
      projectSessionId: 'p1', projectRevision: revision('4'), protocolVersion: '1', rounds: [{
        roundId: 'round', projectRevision: revision('3'), reviewRevision: revision('2'), state: 'pending',
        summary: '主歌版式', createdAtUtc: '2027-01-01T00:01:00Z', notes: [note], replies: [],
      }],
    };
    for (const method of ['GET', 'POST'] as const) {
      expect(contract.validateResponse(method, path, 200, status)?.issues).toEqual([]);
    }
    const media = path + '/media/film';
    const operation = contract.findOperation('GET', media)?.operation;
    expect(operation).toMatchObject({
      'x-capability': 'mcp.review',
      parameters: expect.arrayContaining([expect.objectContaining({ name: 'Range', in: 'header' })]),
    });
    const responses = operation?.responses as Record<string, { content?: object }>;
    for (const code of ['200', '206']) {
      expect(Object.keys(responses[code]?.content ?? {}).sort()).toEqual(['video/mp4', 'video/webm']);
    }
    expect(responses).toHaveProperty('416');
    expect(responses['416']).not.toHaveProperty('content');
    expect(responses).not.toHaveProperty('304');
    expect(contract.findOperation('HEAD', media)).toBeNull();
  });
});

describe('多格式视频导出合同（1.83.0）', () => {
  it('请求格式与逐格式能力的枚举一致，包含画布约束和文件类型', () => {
    expect(contract.schema('ExportJobRequest').properties).toMatchObject({ format: { enum: EXPORT_FORMATS } });
    expect(contract.schema('ExportTaskCapabilitiesDto').properties).toHaveProperty('formatCapabilities');
    const schema = contract.schema('ExportFormatCapabilityDto');
    expect(schema.properties).toMatchObject({ format: { enum: EXPORT_FORMATS }, videoEncoders: { items: { enum: EXPORT_VIDEO_ENCODERS } } });
    const capability: ExportFormatCapability = {
      format: 'transparentWebmVp9', videoEncoders: ['software'], supportsAudio: true, supportsQuality: true,
      requiresEvenDimensions: false, hasAlpha: true, minWidth: 1, minHeight: 1, extension: '.webm', contentType: 'video/webm',
    };
    expect(schema.required).toEqual(expect.arrayContaining(Object.keys(capability)));
    expect(contract.validate(schema, capability)).toEqual([]);
  });

  it('任务请求与快照保留编码覆盖并限制范围和互斥参数', () => {
    expectTypeOf<ExportJobInput['encodingOptions']>().toEqualTypeOf<ExportEncodingOptions | null | undefined>();
    expectTypeOf<ExportJobInputSnapshot['encodingOptions']>().toEqualTypeOf<ExportJobInput['encodingOptions']>();
    expect(contract.schema('ExportJobRequest').properties).toHaveProperty('encodingOptions');
    expect(contract.schema('BackendExportInputDto').properties).toHaveProperty('encodingOptions');
    expect(contract.schema('ExportEncodingOptionsDto').properties).toMatchObject({ speedPreset: { enum: EXPORT_SPEED_PRESETS } });
    for (const schema of ['ExportEncodingOptionsDtoInput', 'ExportEncodingOptionsDto']) {
      expect(contract.validateNamed(schema, { qualityValue: 0, speedPreset: 'slow', audioBitrateKbps: 320 })).toEqual([]);
      expect(contract.validateNamed(schema, { videoBitrateKbps: 200000 })).toEqual([]);
      expect(contract.validateNamed(schema, { qualityValue: 12, videoBitrateKbps: 2000 })).not.toEqual([]);
      expect(contract.validateNamed(schema, { audioBitrateKbps: 31 })).not.toEqual([]);
    }
  });
});

describe('字幕模板合同（1.82.0）', () => {
  it('为每个新建预设返回继承基线，并可携带稀疏样式创建字幕', () => {
    expect(contract.schema('TextBlockPresetStylesDto').required).toEqual(expect.arrayContaining([...PLAIN_PRESETS]));
    expect(contract.schema('ProjectOrchestrationResponse').required).toContain('textBlockPresetStyles');
    expect(contract.schema('ProjectOrchestrationNodeDto').properties).toHaveProperty('textBlockBaseStyle');
    expect(contract.schema('ProjectOrchestrationNodeDto').properties).toHaveProperty('newTextBlockPresetStyles');
    for (const preset of PLAIN_PRESETS) {
      const block = createPlainBlock(preset, 1080);
      block.textBlock.rows[0]!.spans[0]!.text = '示例';
      block.textBlock.style = [{ property: 'unsung.glow.opacity', value: 0.8 }];
      const schema = 'TextBlockEditDtoInput';
      expect(contract.validateNamed(schema, block)).toEqual([]);
      expect(contract.validateNamed(schema, { ...block, initialPreset: 'bad' })).not.toEqual([]);
    }
  });
});

describe('自动分段与同槽替换合同（1.79.0）', () => {
  it('程序始终返回分段字段，编辑器完整提交设置或显式关闭', () => {
    expectTypeOf<OrchestrationProgram['paragraphs']>().toEqualTypeOf<LyricParagraphSettings | null>();
    expect(contract.schema('ProjectOrchestrationProgramDto').required).toContain('paragraphs');
    const program: OrchestrationProgram = {
      id: 'program', branchId: 'primary', rootContainerId: 'root', defaultContainerId: 'default', paragraphs: null,
    };
    const schema = 'SetOrchestrationParagraphsCommandDtoInput';
    for (const patch of [{}, { gapThresholdUs: '1', leadUs: '9223372036854775807' }, null]) {
      const command = paragraphsCommand(program, patch);
      expect(contract.schema(schema)['x-capability']).toBe(`project-sessions.commands.${command.type}`);
      expect(contract.validateNamed(schema, command)).toEqual([]);
    }
  });

  it('槽位保留策略的读写枚举与编辑器选项一致', () => {
    const options = RETENTION_POLICY_OPTIONS.map((option) => option.value).sort();
    for (const name of ['ProjectOrchestrationSlotAnimationDto', 'ProjectOrchestrationSlotAnimationDtoInput']) {
      const fields = contract.schema(name).properties as Record<string, { enum: string[] }>;
      expect([...fields.retentionPolicy!.enum].sort()).toEqual(options);
    }
  });
});

describe('卡拉 OK 双行智能布局合同（1.78.0）', () => {
  it('预演与应用都接受可省略的布尔开关，并限定双行预设', () => {
    const fields: BasicLayoutFields = {
      branchId: 'primary', preset: 'KaraokeDouble', layoutName: '卡拉 OK 双行',
      slotNames: ['上', '下'], selectedSegmentName: '选中', retainedSegmentName: '保留',
    };
    expectTypeOf<BasicLayoutFields['smartAlignment']>().toEqualTypeOf<boolean | undefined>();
    for (const type of ['orchestration.previewBasicLayout', 'orchestration.applyBasicLayout']) {
      const command = { type, ...fields };
      expect(contract.validateNamed('ProjectCommandDtoInput', command)).toEqual([]);
      for (const smartAlignment of [true, false]) {
        expect(contract.validateNamed('ProjectCommandDtoInput', { ...command, smartAlignment })).toEqual([]);
      }
      for (const smartAlignment of [null, 1, 'true']) {
        expect(contract.validateNamed('ProjectCommandDtoInput', { ...command, smartAlignment })).not.toEqual([]);
      }
      expect(contract.validateNamed('ProjectCommandDtoInput', { ...command, preset: 'DoubleCentered', smartAlignment: false })).not.toEqual([]);
    }
  });

  it('预演可报告预计变化，同时保持 changed 为 false', () => {
    const result: BasicLayoutCommandResult = {
      branchId: 'primary', preset: 'KaraokeDouble', scope: 'source', affectedLines: 2, existingClips: 0,
      preservedNodes: 4, splitClips: 0, changed: false, wouldChange: true,
    };
    expect(contract.validateNamed('BasicLayoutCommandResultDto', result)).toEqual([]);
    expect(contract.validateNamed('BasicLayoutCommandResultDto', { ...result, wouldChange: null })).not.toEqual([]);
  });
});

describe('工程快门合同（1.77.0）', () => {
  const settings: MotionBlurSettings = { enabled: true, shutterAngle: 135.5, sampleCount: 8, samplePattern: 'Uniform' };
  it('工程设置、编辑和导出共享严格四字段', () => {
    expect(contract.validateNamed('CompositionDtoInput', { motionBlur: settings })).toEqual([]);
    expect(contract.validateNamed('SetMotionBlurCommandDtoInput', { type: 'composition.setMotionBlur', motionBlur: settings })).toEqual([]);
    expect(contract.validateNamed('MotionBlurSettingsDto', settings)).toEqual([]);
    for (const value of [
      { ...settings, shutterAngle: -1 }, { ...settings, shutterAngle: 361 }, { ...settings, sampleCount: 0 },
      { ...settings, sampleCount: 1.5 }, { ...settings, sampleCount: 17 }, { ...settings, samplePattern: 'random' },
      { ...settings, extra: 1 }, { enabled: false },
    ]) {
      expect(contract.validateNamed('MotionBlurSettingsDtoInput', value).length).toBeGreaterThan(0);
    }
  });
});

describe('未唱辉光与样式属性路径合同（1.50.0）', () => {
  const glow = { color: { red: 80, green: 180, blue: 255, alpha: 255 }, opacity: 0.8, blurRadiusPx: 8, spreadPx: 2 };

  it('整体写入和关闭合法，缺字段、越界及额外字段被拒绝', () => {
    for (const value of [glow, null]) {
      expect(contract.validateNamed('StyleUnsungGlowChangeDtoInput', { property: 'unsung.glow', value })).toEqual([]);
    }
    for (const value of [
      { ...glow, opacity: 1.1 }, { ...glow, blurRadiusPx: -1 }, { ...glow, spreadPx: -1 },
      { ...glow, color: '#50B4FFFF' }, { ...glow, extra: 1 }, { color: glow.color },
    ]) {
      expect(contract.validateNamed('StyleUnsungGlowChangeDtoInput', { property: 'unsung.glow', value }).length).toBeGreaterThan(0);
    }
    expect(contract.validateNamed('StyleUnsungGlowChangeDto', { property: 'unsung.glow', value: null })).toEqual([]);
    expect(contract.validateNamed('StyleUnsungGlowChangeDto', { property: 'unsung.glow', value: glow }).length).toBeGreaterThan(0);
  });

  it('恢复整体或叶覆盖使用 restore，工程层支持恢复，同批父叶并存被拒绝', () => {
    const command = { type: 'styles.restore', targets: [{ kind: 'branch', branchId: 'b' }], properties: ['unsung.glow'] };
    expect(contract.validateNamed('RestoreStylesCommandDtoInput', command)).toEqual([]);
    expect(contract.validateNamed('RestoreStylesCommandDtoInput', { ...command, properties: ['unsung.glow.blurRadiusPx'] })).toEqual([]);
    expect(contract.validateNamed('RestoreStylesCommandDtoInput', { ...command, properties: ['unsung.glow', 'unsung.glow.opacity'] }).length).toBeGreaterThan(0);
    expect(contract.validateNamed('RestoreStylesCommandDtoInput', { ...command, targets: [{ kind: 'project' }] })).toEqual([]);
  });

  it('Token 能混排字体族和字号，其他排版项仍按行设置', () => {
    const targets = [{ kind: 'token', branchId: 'b', lineId: 'l', tokenId: 't' }];
    const changes = [{ property: 'typography.fontFamilyName', value: 'Source Han Serif SC' },
      { property: 'typography.fontSizePx', value: 96 }];
    const patch = { type: 'styles.patch', targets, changes };
    expect(contract.validateNamed('PatchStylesCommandDtoInput', patch)).toEqual([]);
    expect(contract.validateNamed('RestoreStylesCommandDtoInput', {
      type: 'styles.restore', targets, properties: changes.map(change => change.property),
    })).toEqual([]);
    expect(contract.validateNamed('PatchStylesCommandDtoInput', {
      ...patch, changes: [{ property: 'typography.fontWeight', value: 700 }],
    }).length).toBeGreaterThan(0);
  });

  it('49 项属性路径及 token、composite 范围与冻结合同一致', () => {
    expect([...STYLE_PROPERTY_PATHS]).toHaveLength(49);
    expect([...STYLE_PROPERTY_PATHS].sort()).toEqual([...(contract.schema('StylePropertyPath').enum as string[])].sort());
    expect(TEMPLATE_PROPERTIES).toBe(STYLE_PROPERTY_PATHS);
    const rules = contract.schema('StaticTemplateDefinitionDto').allOf as { then: { properties: { properties: { items: { enum: string[] } } } } }[];
    expect([...TOKEN_TEMPLATE_PROPERTIES].sort()).toEqual([...rules[0]!.then.properties.properties.items.enum].sort());
    expect([...COMPOSITE_TEMPLATE_PROPERTIES].sort()).toEqual([...rules[1]!.then.properties.properties.items.enum].sort());
  });
});

/** oneOf 各分支的 type 常量。 */
function commandTypes(unionName: string): string[] {
  return (contract.schema(unionName).oneOf as { $ref: string }[]).map((b) => {
    const schema = contract.schema(b.$ref.split('/').pop()!);
    return (schema.properties as Record<string, { const: string }>).type!.const;
  });
}

describe('手写协议类型与 OpenAPI 一致', () => {
  it('BackendErrorCode 枚举完全一致', () => {
    expect([...BACKEND_ERROR_CODES].sort()).toEqual([...(contract.schema('BackendErrorCode').enum as string[])].sort());
  });

  it('JobKind／JobState 枚举完全一致', () => {
    const job = contract.schema('JobResponse').properties as Record<string, { enum: string[] }>;
    expect([...JOB_KINDS].sort()).toEqual([...job.kind!.enum].sort());
    expect([...JOB_STATES].sort()).toEqual([...job.state!.enum].sort());
  });

  it('109 种工程命令与 ProjectCommandDtoInput 的 oneOf 分支一致', () => {
    const types = commandTypes('ProjectCommandDtoInput');
    const expected = [
      'lyrics.setTimeRange',
      'history.undo',
      'history.redo',
      'audio.analysis.apply',
      'audio.analysis.clear',
      'lyrics.stampTokenStart',
      'lyrics.stampTokenEnd',
      'lyrics.clearTokenTime',
      'lyrics.nudgeTokenTime',
      'lyrics.shiftLine',
      'lyrics.setTokenTimes',
      'lyrics.setLineText',
      'lyrics.setRubyText',
      'lyrics.addLine',
      'lyrics.duplicateLine',
      'lyrics.removeLine',
      'composition.setCanvasSize',
      'composition.setFrameRate',
      'composition.setBackgroundColor',
      'composition.setMotionBlur',
      'composition.setOutputDuration',
      'composition.useLyricsEnd',
      'composition.useAudioDuration',
      'lyrics.addBranch',
      'lyrics.addTranslationBranch',
      'lyrics.configureBranch',
      'lyrics.removeBranch',
      'lyrics.linkPrimaryLine',
      'lyrics.splitToken',
      'lyrics.mergeToken',
      'lyrics.reorderToken',
      'lyrics.resplitLine',
      'lyrics.resplitBranch',
      'lyrics.importAsset',
      'lyrics.appendText',
      'styles.patch',
      'styles.restore',
      'performers.add',
      'performers.update',
      'performers.reorder',
      'performers.remove',
      'lyrics.setPerformers',
      'presetApplications.apply',
      'presetApplications.update',
      'presetApplications.setEnabled',
      'presetApplications.remove',
      'presetApplications.patchRecipeOverride',
      'presetApplications.restoreRecipeOverride',
      'presetApplications.forkToTargets',
      'orchestration.setDefaultContainer',
      'orchestration.createClip',
      'orchestration.renameClip',
      'orchestration.setClipContainer',
      'orchestration.deleteClip',
      'orchestration.previewBasicLayout',
      'orchestration.applyBasicLayout',
      'orchestration.setLayoutDefaultPlacement',
      'orchestration.setNodeGeometry',
      'orchestration.setLayoutSettings',
      'orchestration.setSlotAnimation',
      'orchestration.setProgramAnimationPolicy',
      'orchestration.setParagraphs',
      'orchestration.setStack',
      'orchestration.setTextBlocks',
      'orchestration.setProgramLeadInStyle',
      'orchestration.createLeadIn',
      'orchestration.updateLeadIn',
      'orchestration.deleteLeadIn',
      'orchestration.setLineLocalTransform',
      'orchestration.createNode',
      'orchestration.copySubtree',
      'orchestration.setNode',
      'orchestration.reparent',
      'orchestration.reorderChildren',
      'orchestration.addSlot',
      'orchestration.removeNode',
      'orchestration.reorderSlots',
      'orchestration.setLayoutKind',
      'orchestration.setLeadInGeneration',
      'orchestration.previewLeadInGeneration',
      'orchestration.applyLeadInGeneration',
      'orchestration.deleteLeadInAndExclude',
      'audio.replaceAsset',
      'audio.clear',
      'composition.setBackgroundAsset',
      'composition.clearBackground',
      'composition.setBackgroundFit',
      'composition.setBackgroundPlayback',
      'project.applyEdits',
      'project.rename',
      'lyrics.setRubySegmentTime',
      'lyrics.clearRubySegmentTime',
      'lyrics.removeRubySegment',
      'lyrics.setRubySegmentText',
      'lyrics.addRubySegment',
      'lyrics.reorderRubySegments',
      'lyrics.setRubySegmentTimes',
      'lyrics.strikeBeat',
      'lyrics.closeBeat',
      'lyrics.togglePhraseEndHint',
      'lyrics.splitLine',
      'lyrics.mergeLines',
      'lyrics.setRubySegments',
      'lyrics.applyTextDiff',
      'lyrics.clearLineTiming',
      'lyrics.clearBranchTiming',
      'orchestration.setClipMembers',
      'orchestration.splitClip',
      'orchestration.mergeClips',
    ] as const satisfies readonly ProjectCommandType[];
    expectTypeOf<(typeof expected)[number]>().toEqualTypeOf<ProjectCommandType>();
    expect(types).toHaveLength(109);
    expect(types.sort()).toEqual([...expected].sort());
  });

  it('校验无行样式查询、工程包来源与配方覆写的字段组合', () => {
    const clip = { expectedRevision: '0', targetKind: 'clip', branchId: 'b', clipId: 'c' };
    expect(contract.validateNamed('ProjectResolvedStyleQuery', clip)).toEqual([]);
    expect(contract.validateNamed('ProjectResolvedStyleQuery', { ...clip, lineId: 'l' }).length).toBeGreaterThan(0);
    const reference = { kind: 'project', packageId: 'pkg', packageRevision: 'rev', projectSessionId: 's', projectRevision: '1' };
    expect(contract.validateNamed('EffectPackageReferenceDtoInput', reference)).toEqual([]);
    expect(contract.validateNamed('EffectPackageReferenceDtoInput', { ...reference, packageAssetId: 'asset' }).length).toBeGreaterThan(0);
    const patch = { type: 'presetApplications.patchRecipeOverride', applicationId: 'app', recipeId: 'r' };
    expect(contract.validateNamed('PatchRecipeOverrideCommandDtoInput', { ...patch, enabled: false })).toEqual([]);
    expect(contract.validateNamed('PatchRecipeOverrideCommandDtoInput', patch).length).toBeGreaterThan(0);
  });

  it('project.applyEdits 能放的修改与 ProjectEditDtoInput 一致', () => {
    const excluded: Exclude<ProjectCommandType, ProjectEditCommand['type']>[] = [
      'history.undo',
      'history.redo',
      'audio.analysis.apply',
      'lyrics.importAsset',
      'audio.replaceAsset',
      'audio.clear',
      'composition.setBackgroundAsset',
      'project.applyEdits',
    ];
    const all = commandTypes('ProjectCommandDtoInput');
    expect(commandTypes('ProjectEditDtoInput').sort()).toEqual(all.filter((type) => !excluded.includes(type as never)).sort());
  });

  it('W1 读模型的枚举与 OpenAPI 一致', () => {
    const roles: LyricBranchRole[] = ['primary', 'translation', 'annotation', 'custom'];
    const modes: LyricBranchTimingMode[] = ['independent', 'followPrimary', 'none'];
    const statuses: TimingStatus[] = ['missing', 'imported', 'estimated', 'edited', 'confirmed', 'invalid'];
    const alignments: RubyAlignment[] = ['center', 'start', 'end'];
    expect([...(contract.schema('ProjectLyricBranchRole').enum as string[])].sort()).toEqual(roles.sort());
    expect([...(contract.schema('ProjectLyricTimingMode').enum as string[])].sort()).toEqual(modes.sort());
    expect([...(contract.schema('ProjectLyricTimingStatus').enum as string[])].sort()).toEqual(statuses.sort());
    expect([...(contract.schema('ProjectRubyAlignment').enum as string[])].sort()).toEqual(alignments.sort());
  });
});

describe('渲染设备（1.39.0）', () => {
  it('公开枚举只有 cpu、gpu', () => {
    const defaultBackend = (contract.schema('RenderBackendsResponse').properties as Record<string, { enum: string[] }>).defaultBackend!;
    expect([...defaultBackend.enum].sort()).toEqual([...RENDER_BACKENDS].sort());
  });

  it('手写类型的样例符合 schema', () => {
    const backends: RenderBackendsResponse = {
      defaultBackend: 'cpu',
      backends: [
        { renderBackend: 'cpu', available: true, api: 'raster', device: { device: 'Skia CPU raster' } },
        {
          renderBackend: 'gpu',
          available: false,
          api: 'vulkan',
          unavailableReason: { code: 'taskUnavailable', message: 'GPU device unavailable', field: 'renderBackend', failureCode: 'RenderBackendUnavailable', protocolVersion: '1' },
        },
      ],
    };
    expect(contract.validateNamed('RenderBackendsResponse', backends)).toEqual([]);
    const metadata = { requestId: 'preview-render-backend-1', hostInstanceId: 'host-A', validUntilUtc: '2026-10-27T00:00:00Z' };
    const input: PreviewRenderBackendInput = { expectedPreviewGeneration: generation('3'), renderBackend: 'gpu' };
    expect(contract.validateNamed('PreviewRenderBackendRequest', { ...input, metadata })).toEqual([]);
  });
});

const examples = JSON.parse(readFileSync(new URL('examples.json', contractDir), 'utf8')) as {
  contractVersion: string;
  cases: { name: string; schema: string; valid: boolean; value: unknown }[];
};

describe('演唱者与样式表达式合同（1.71.0）', () => {
  const color = { red: 255, green: 102, blue: 170, alpha: 255 };
  const source = 'performer.color ?? #fff';

  it('通过认证客户端调用新路由，读模型保留 wire 修订，求值不带工程写入元数据', async () => {
    const fake = createFakeFetch();
    const credentials = installFakeBackend(fake);
    const readPath = '/api/v1/project-sessions/s%2F1/performers';
    const evaluatePath = '/api/v1/style-expressions/evaluate';
    const table: PerformersReadModel = { revision: 4, performers: [{ id: 'p1', name: 'A', color }] };
    const input: StyleExpressionEvaluateRequest = { source, expectedResult: 'color', scenarios: [[], [color]] };
    const output: StyleExpressionEvaluateResponse = { valid: true, usesPerformer: true, diagnostics: [], results: [
      { valid: true, color: { red: 255, green: 255, blue: 255, alpha: 255 }, foldedToSolid: false, diagnostics: [] },
      { valid: true, color, foldedToSolid: false, diagnostics: [] },
    ] };
    fake.route('GET', readPath, () => json(200, table));
    fake.route('POST', evaluatePath, () => json(200, output));
    const client = await MakoClient.connect(
      staticBootstrapProvider({ baseUrl: 'http://127.0.0.1:4000', bootstrapToken: 'boot-token' }),
      { fetch: fake.fetch, identityStore: new MemoryIdentityStore(), environment: null },
    );
    try {
      expect(await client.projects.performers('s/1', revision('4'))).toEqual(table);
      expect(await client.styleExpressions.evaluate(input)).toEqual(output);
      const read = fake.calls.find(({ path }) => path === readPath)!;
      const evaluate = fake.calls.find(({ path }) => path === evaluatePath)!;
      expect([...read.url.searchParams]).toEqual([['expectedRevision', '4']]);
      expect(evaluate.body).toEqual(input);
      for (const request of [read, evaluate]) {
        expect(request.headers.get('Authorization')).toBe(`Bearer ${credentials.accessToken}`);
        expect(request.headers.get('X-Mako-Client-Id')).toBe(credentials.clientId);
      }
      expect(contract.validateResponse('GET', readPath, 200, table)?.issues).toEqual([]);
      expect(contract.validateResponse('POST', evaluatePath, 200, output)?.issues).toEqual([]);
      expect(contract.validateNamed('StyleExpressionEvaluateRequestDtoInput', input)).toEqual([]);
    } finally {
      client.dispose();
    }
  });

  it('工程样式使用 54 条 wire 路径，模板仍使用 49 个属性', () => {
    const paths = [...STYLE_PROPERTY_PATHS, ...STYLE_COLOR_EXPRESSION_PATHS];
    expect(paths).toHaveLength(54);
    expect(contract.schema('StyleWirePropertyPath').enum).toEqual(expect.arrayContaining(paths));
    expect(contract.schema('StyleWirePropertyPath').enum).toHaveLength(54);
    expect(contract.schema('StylePropertyPath').enum).toEqual([...TEMPLATE_PROPERTIES]);
    const fill: StyleMaterial = { kind: 'expression', expression: source };
    const gradient: StyleGradient = { kind: 'linear', angleDegrees: 0, centerX: 0.5, centerY: 0.5,
      radiusX: 0.5, radiusY: 0.5, coordinateSpace: 'line', colorSpace: 'linearRgb', huePath: 'shorter',
      stopsExpression: 'hardStops(performer.colors ?? [#fff])' };
    expect(contract.validateNamed('StyleMaterialDtoInput', fill)).toEqual([]);
    expect(contract.validateNamed('StyleGradientDtoInput', gradient)).toEqual([]);
  });

  it('歌词三态和两种工坊试样入口均有对应的类型和冻结示例', () => {
    expectTypeOf<LyricBranchSummary['performerIds']>().toEqualTypeOf<readonly string[] | undefined>();
    expectTypeOf<EditableLyricLine['performerIds']>().toEqualTypeOf<string[] | undefined>();
    expectTypeOf<EditableLyricToken['performerIds']>().toEqualTypeOf<string[] | undefined>();
    expectTypeOf<GpuPreviewTemplateSource['simulatedPerformers']>().toEqualTypeOf<TemplatePreviewInput['simulatedPerformers']>();
    const palette: WorkshopSimulatedPerformers = { mode: 'solo', colors: [color] };
    expect(contract.validateNamed('WorkshopSimulatedPerformersDtoInput', palette)).toEqual([]);
    const coverage = Object.fromEntries(examples.cases.filter(({ name }) => name.startsWith('performer-expression-'))
      .map(({ name, valid }) => [name.slice('performer-expression-'.length), valid]));
    expect(coverage).toMatchObject({
      'branch-inherit': true, 'line-clear': true, 'token-set': true, 'token-null-ids': false,
      'workshop-preview': true, 'workshop-gpu': true, 'default-preview-with-palette': false,
      'resolved': true, 'resolved-missing-performers': false, 'evaluate-diagnostic-response': true,
      'template-version-mismatch': true, 'capability-missing-evaluate': false,
    });
  });
});

describe('测试用 schema 校验器', () => {
  it.each(examples.cases.map((c) => [c.name, c] as const))('%s', (_name, example) => {
    const issues = contract.validateNamed(example.schema, example.value);
    if (example.valid) expect(issues).toEqual([]);
    else expect(issues.length).toBeGreaterThan(0);
  });

  it('按实际路径找到操作并校验错误响应', () => {
    const result = contract.validateResponse('GET', '/api/v1/project-sessions/abc', 404, {
      code: 'sessionNotFound',
      message: '工程会话不存在。',
      field: 'sessionId',
      protocolVersion: '1',
    });
    expect(result?.template).toBe('/api/v1/project-sessions/{id}');
    expect(result?.issues).toEqual([]);
  });
});

describe('内联前奏合同（1.63.0）', () => {
  it('读写样式的枚举与编辑器选项一致', () => {
    const enums = [
      ['LeadInStyleSpecDto', 'retention', LEAD_IN_RETENTION_OPTIONS],
      ['LeadInPlacementSpecDto', 'position', LEAD_IN_POSITION_OPTIONS],
      ['LeadInPlacementSpecDto', 'gapMode', LEAD_IN_SIZE_OPTIONS],
      ['LeadInShapeSpecDto', 'kind', LEAD_IN_SHAPE_OPTIONS],
      ['LeadInShapeSpecDto', 'sizeMode', LEAD_IN_SIZE_OPTIONS],
      ['LeadInShapeSpecDto', 'verticalAlign', LEAD_IN_VERTICAL_ALIGN_OPTIONS],
      ['LeadInShapeSpecDto', 'svgColorMode', LEAD_IN_SVG_COLOR_OPTIONS],
      ['LeadInAnimationSpecDto', 'mode', LEAD_IN_ANIMATION_OPTIONS],
      ['LeadInAnimationSpecDto', 'direction', LEAD_IN_DIRECTION_OPTIONS],
      ['LeadInAppearanceSpecDto', 'mode', LEAD_IN_APPEARANCE_OPTIONS],
    ] as const;
    for (const [name, property, options] of enums) {
      for (const suffix of ['', 'Input']) {
        const properties = contract.schema(name + suffix).properties as Record<string, { enum: string[] }>;
        expect(properties[property]?.enum).toEqual(options.map((option) => option.value));
      }
    }
    const elements = contract.schema('SceneMeasurementElementDto').properties as Record<string, { enum: string[] }>;
    expect(elements.kind?.enum).toEqual(['container', 'slot', 'line', 'ruby']);
  });

  it.each(LEAD_IN_STYLE_PRESETS)('$label 符合完整读写样式', ({ style }) => {
    expect(contract.validateNamed('LeadInStyleSpecDto', style)).toEqual([]);
    expect(contract.validateNamed('LeadInStyleSpecDtoInput', style)).toEqual([]);
  });

  it('写入使用显式 null 或完整静态样式，前奏命令能力与输入判别符一致', () => {
    const style = normalizeLeadInStylePatch(DEFAULT_LEAD_IN_STYLE, {
      shape: { kind: 'CustomSvg' }, appearance: { mode: 'Custom' }, animation: { timeOffsetUs: '-200000' },
    });
    const input = { targetLineId: 'line/1', durationUs: '4000000' };
    const create = createLeadInCommand('primary', 'lead-in/1', input);
    const update = updateLeadInCommand('primary', {
      id: create.leadInId, targetLineId: input.targetLineId, durationUs: input.durationUs,
      enabled: true, origin: 'Manual', styleOverride: null,
    }, { styleOverride: style });
    for (const [schema, command] of [
      ['SetProgramLeadInStyleCommandDtoInput', setProgramLeadInStyleCommand('primary', style)],
      ['CreateOrchestrationLeadInCommandDtoInput', create],
      ['UpdateOrchestrationLeadInCommandDtoInput', update],
    ] as const) {
      expect(contract.schema(schema)['x-capability']).toBe(`project-sessions.commands.${command.type}`);
      expect(contract.validateNamed(schema, command)).toEqual([]);
    }
    const { styleOverride: _override, ...omitted } = create;
    expect(contract.validateNamed('CreateOrchestrationLeadInCommandDtoInput', omitted).length).toBeGreaterThan(0);
    const packageFill = { kind: 'package', packageId: 'pkg', revision: '1', exportId: 'fill', parametersJson: '{}' };
    const custom = style.appearance.custom!;
    const packageStyle = { ...style, appearance: { ...style.appearance, custom: { ...custom, pending: { ...custom.pending, fill: packageFill } } } };
    expect(contract.validateNamed('LeadInStyleSpecDto', packageStyle)).toEqual([]);
    expect(contract.validateNamed('LeadInStyleSpecDtoInput', packageStyle).length).toBeGreaterThan(0);
  });
});
