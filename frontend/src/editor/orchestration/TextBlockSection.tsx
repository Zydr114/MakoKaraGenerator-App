import type { OrchestrationNode, SceneTextBlock, TextBlockTimeMode } from '../../protocol';
import type { OrchestrationModel } from '../model/orchestration';
import { formatTime } from '../model/time';
import { Button } from '../ui/Button';
import { Switch } from '../ui/choices';
import { Group, Note } from '../workspace/panel';
import type { PropertyActions } from './PropertySections';
import { StackFields } from './StackSection';
import { textBlockBand } from './clip-bands';

const MODES: Record<TextBlockTimeMode, string> = {
  BeforeFirstVisible: '首句出现前', BeforeFirstSung: '首句起唱前', FullDuration: '全片',
  AfterLastSung: '末句唱完后', Custom: '自定义区间',
};

/** 画布快速调整与完整编辑器提交同一份静态文本数据，保留所有行与字段的局部覆写。 */
export function TextBlockSection({ model, node, actions, onEdit, onOpenAppearance }: {
  model: OrchestrationModel;
  node: OrchestrationNode;
  actions: PropertyActions;
  onEdit: ((id: string) => void) | undefined;
  onOpenAppearance: (id: string) => void;
}) {
  const block = node.textBlock!;
  const disabled = !!actions.block || actions.busy || !onEdit;
  const patch = (changes: Partial<SceneTextBlock>, notice: string) => {
    const { id, name, parentId, placement, referenceRect } = node;
    void actions.run({
      type: 'orchestration.setTextBlocks',
      songFields: model.songFields,
      blocks: [{ id, name: name ?? '文本块', parentId: parentId ?? null, placement, referenceRect, textBlock: { ...block, ...changes } }],
    }, notice);
  };
  const span = textBlockBand(node);
  return <Group title="文本块" extra={
    <Switch label="显示文本块" hideLabel checked={block.enabled} disabled={disabled}
      onChange={enabled => patch({ enabled }, enabled ? '已显示文本块' : '已隐藏文本块')} />
  }>
    <Button icon="text_fields" size="sm" variant="tonal" isDisabled={disabled} onPress={() => onEdit?.(node.id)}>
      编辑内容、时间与外观…
    </Button>
    <Button icon="style" size="sm" variant="outlined" isDisabled={actions.busy} onPress={() => onOpenAppearance(node.id)}>
      模板与效果…
    </Button>
    <Note>{MODES[block.timing.mode]}{span && ` · ${formatTime(span.startUs)} – ${formatTime(span.endUs)}`}</Note>
    {node.textBlockRange?.warning && <Note error>{node.textBlockRange.warning}</Note>}
    <StackFields rows layout={block.layout} disabled={disabled} onChange={layout => patch({ layout }, '已调整文字排版')} />
  </Group>;
}
