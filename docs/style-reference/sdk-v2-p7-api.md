# SDK 2.8.0 新增 API · 投影、文字表面与残影

相对 2.7.0 的公开成员增量，按作者接口快照整理。省略编译器合成的记录比较与复制成员。参见[手测与示例](sdk-v2-p7-manual.md)。

#### GeometrySample

```text
  method ProjectedPoint25D Project(Point2 point)
  property bool IsClipped { get; }
  property bool IsFrontFacing { get; }
  property double Depth { get; }
```

#### Camera25D

```text
  method static Camera25D Orthographic()
  method static Camera25D Perspective(double fov, double near = 1, double far = 1000000)
```

#### CapabilityNames

```text
  field const string GeometryHistory = geometry.history
  field const string Transform25D = transform.25d
  field const string VisualsAfterimages = visuals.afterimages
  field const string VisualsTextSurface = visuals.textSurface
```

#### DeclareContext

```text
  method void DeclareCut(long timeUs)
  method void DeclareHistory(int count, long intervalUs)
```

#### GeometryHistory

```text
  method GeometrySample? At(long timeUs, TextTarget target)
  method ImmutableArray<GeometrySample> SampleHistory(TextTarget target, int count, long intervalUs)
```

#### ProjectedPoint25D

```text
  ctor (Point2 Position, double Depth, bool IsFrontFacing, bool IsClipped)
  property Point2 Position { get; init; }
  property bool IsClipped { get; init; }
  property bool IsFrontFacing { get; init; }
  property double Depth { get; init; }
```

#### TextOutput

```text
  method void AppendTransform3D(TextTarget target, Transform3D transform)
  method void SetCamera(GroupTarget group, Camera25D camera)
```

#### TextSurface

```text
  property Rect2 Bounds { get; }
  property TextSurfaceParts Parts { get; }
  property TextTarget Target { get; }
```

#### TextSurfaceParts

```text
  value All = 5
  value Fill = 0
  value FillAndStroke = 4
  value Glow = 3
  value Shadow = 2
  value Stroke = 1
```

#### TextSurfaces

```text
  method TextSurface Get(TextTarget target, TextSurfaceParts parts = 4)
```

#### TextWrite.Camera

```text
  property Camera25D Value { get; }
  property virtual System.Type EqualityContract { protected get; }
```

#### TextWrite.Transform3D

```text
  property Transform3D Value { get; }
  property virtual System.Type EqualityContract { protected get; }
```

#### Transform3D

```text
  method Transform3D Compose(Transform3D child)
  method static Transform3D Around(Point2 pivot, Transform3D transform)
  method static Transform3D RotateX(double angle)
  method static Transform3D RotateY(double angle)
  method static Transform3D RotateZ(double angle)
  method static Transform3D Scale(double x, double y, double z)
  method static Transform3D Translate(double x, double y, double z)
  property static Transform3D Identity { get; }
```

#### VisualFrame

```text
  property GeometryHistory Geometry { get; }
  property TextSurfaces TextSurfaces { get; }
```

#### VisualOutput

```text
  method void DrawAfterimages(OutputId id, TextSurface surface, int count = 6, long intervalUs = 24000, double decay = 0.75)
  method void DrawMesh2D(OutputId id, Mesh2D mesh, TextSurface surface)
  method void DrawTextInstances(OutputId id, TextSurface surface, ImmutableArray<Affine2> transforms)
  method void DrawTextSurface(OutputId id, TextSurface surface, Affine2 transform, double opacity = 1)
```

#### VisualPrimitiveKind

```text
  value TextSurface = 10
```
