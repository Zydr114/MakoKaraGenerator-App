# SDK 2.9.0 新增 API · 本体替换、碎散与快门

相对 2.8.0 的公开成员增量，按作者接口快照整理。省略编译器合成的记录比较与复制成员。参见[手测与示例](sdk-v2-p8-manual.md)。

#### CapabilityNames

```text
  field const string VisualsReplacement = visuals.replacement
```

#### Mesh

```text
  method static Mesh2D Fragments(Rect2 bounds, int columns, int rows, ImmutableArray<Affine2> transforms, ImmutableArray<double> opacities = default)
```

#### Replacements

```text
  method bool IsGranted(TextTarget target)
  property ImmutableArray<TextTarget> GrantedTargets { get; }
```

#### TextOutput

```text
  method void RequestReplacement(TextTarget target)
```

#### TextWrite.Replacement

`RequestReplacement` 产生的写入记录，沿用 `TextWrite.Target`。构造由宿主控制。

#### VisualFrame

```text
  property Replacements Replacements { get; }
```

#### VisualOutput

```text
  method void ReplaceWithMesh(TextTarget target, Mesh2D mesh, TextSurface surface)
```

## 工程和协议

- 工程 Schema 39 的 `composition.motionBlur` 包含 `enabled`、`shutterAngle`、`sampleCount`、`samplePattern`。快门对所有包统一生效。
- HTTP 1.77.0 提供 `composition.setMotionBlur`、`settings.motionBlur`、单次导出的 `motionBlur` 覆盖，以及 `exportInput.motionBlur` 回显。参考[手测命令](sdk-v2-p8-manual.md)。
- DevKit 的 verify.json 可配置 `canvas.motionBlur`。省略时使用工程默认值。
