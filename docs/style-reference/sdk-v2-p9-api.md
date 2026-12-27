# SDK 2.10.0 新增 API · 留边切片

本次新增一个公开方法。它复用现有的网格预算和文字表面权限。参见[手测与示例](sdk-v2-p9-manual.md)。

#### Mesh

```text
  method static Mesh2D FragmentsPadded(Rect2 inkBounds, Rect2 sampleBounds, int columns, int rows, ImmutableArray<Affine2> transforms, ImmutableArray<double> opacities = default)
```
