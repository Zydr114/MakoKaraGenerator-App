# SDK 2.7.0 新增 API · 音画联动与粒子

相对 2.6.0 的公开成员增量，按作者接口快照整理。省略编译器合成的记录比较与复制成员。参见[手测与示例](sdk-v2-p6-manual.md)。

#### AudioFeatures

```text
  property AudioMix Mix { get; }
  property AudioRhythm Rhythm { get; }
```

#### ParticleSource.Canvas

```text
  property Point2 Origin { get; }
  property EmitterSourceKind Kind { get; }
  property virtual BindingId BindingId { get; }
  property virtual System.Type EqualityContract { protected get; }
```

#### ParticleSource.Shape

```text
  property EmitterSourceKind Kind { get; }
  property TextClusterTarget Target { get; }
  property virtual BindingId BindingId { get; }
  property virtual System.Type EqualityContract { protected get; }
```

#### Trail

```text
  method static ColorRgba Fade(ColorRgba color, double progress)
  method static Point2 Sample(ImmutableArray<ParticleTrailSample> samples, long timeUs)
  method static double Taper(double width, double progress)
```

#### Attachment

```text
  value DetachAtBirth = 0
  value FollowPath = 2
  value FollowTarget = 1
```

#### AudioMix

```text
  method AudioAvailability AvailabilityAt(long timeUs)
  method AudioSpectrumSample Spectrum(long timeUs, FrequencyScale scale = 0, int binCount = 1025)
  method Signal<ColorRgba> Color(Signal<float> red, Signal<float> green, Signal<float> blue, Signal<float>? alpha = null)
  method Signal<Vector2> Vector(Signal<float> x, Signal<float> y)
  method Signal<float> Band(double lowHz, double highHz)
  method Signal<float> Peak()
  method Signal<float> Rms()
  method Signal<float> SpectralCentroid()
  method Signal<float> SpectralFlux()
  method Signal<float> Waveform()
  method float? Peak(long timeUs)
  method float? Rms(long timeUs)
  method float? SpectralCentroid(long timeUs)
  method float? SpectralFlux(long timeUs)
  method float? Waveform(long timeUs)
  property AudioAvailability Availability { get; }
  property long? DurationUs { get; }
```

#### AudioRhythm

```text
  method AudioAvailability AvailabilityAt(long timeUs)
  method ImmutableArray<AudioRhythmEvent> Beats()
  method ImmutableArray<AudioRhythmEvent> Beats(long startUs, long endUs)
  method ImmutableArray<AudioRhythmEvent> Onsets()
  method ImmutableArray<AudioRhythmEvent> Onsets(long startUs, long endUs)
  method double? Phase(long timeUs)
  method float Confidence(long timeUs)
  method float? Bpm(long timeUs)
  property AudioAvailability Availability { get; }
```

#### AudioRhythmEvent

```text
  ctor (EventId EventId, long TimeUs, float Strength, float Confidence)
  property EventId EventId { get; init; }
  property long TimeUs { get; init; }
  property float Confidence { get; init; }
  property float Strength { get; init; }
```

#### AudioSpectrumSample

```text
  ctor (long TimeUs, AudioAvailability Availability, FrequencyScale Scale, ImmutableArray<float> Bins)
  method double FrequencyHz(int bin)
  property AudioAvailability Availability { get; init; }
  property FrequencyScale Scale { get; init; }
  property ImmutableArray<float> Bins { get; init; }
  property long TimeUs { get; init; }
```

#### CapabilityNames

```text
  field const string AudioGpuTexture = audio.gpuTexture
  field const string AudioRhythm = audio.rhythm
  field const string AudioSpectrum = audio.spectrum
  field const string ParticlesAttachment = particles.attachment
  field const string ParticlesSourcesV2 = particles.sources.v2
```

#### CursorEmissionPlan

```text
  property Attachment Attachment { get; init; }
  property EmitterSource? Source { get; init; }
  property ParticleSpace Space { get; init; }
  property bool HoldLastAnchor { get; init; }
```

#### EmitterSource

```text
  method static EmitterSource AudioBeat(Point2 origin, int count = 1)
  method static EmitterSource AudioOnset(Point2 origin, int count = 1)
  method static EmitterSource GlyphInterior(TextClusterTarget? target = null)
  method static EmitterSource GlyphOutline(TextClusterTarget? target = null)
  method static EmitterSource Mesh(Mesh2D mesh, TextClusterTarget? target = null)
  method static EmitterSource Path(Path2 path, TextClusterTarget? target = null)
  method static EmitterSource SweepInk(TextClusterTarget? target = null)
  property EmitterSourceKind Kind { get; }
```

#### EmitterSourceKind

```text
  value AudioBeat = 0
  value AudioOnset = 1
  value GlyphInterior = 3
  value GlyphOutline = 2
  value Mesh = 6
  value Path = 5
  value SweepInk = 4
```

#### FrequencyScale

```text
  value Linear = 0
  value Logarithmic = 1
  value Mel = 2
```

#### Motion

```text
  method static Point2 CurlNoise(Point2 origin, double amplitude, double frequency, long ageUs, uint seed = 0)
  method static Point2 Drag(Point2 origin, Vector2 velocity, double dragPerSecond, long ageUs)
  method static Point2 FollowPath(Path2 path, double startDistance, double speed, long ageUs)
  method static Point2 Gravity(Point2 origin, Vector2 velocity, Vector2 acceleration, long ageUs)
  method static Point2 Linear(Point2 origin, Vector2 velocity, long ageUs)
  method static Point2 Orbit(Point2 center, double radius, double angle, double angularSpeed, long ageUs)
  method static Point2 Radial(Point2 center, double angle, double speed, long ageUs)
  method static Point2 Spiral(Point2 center, double radius, double angle, double angularSpeed, double radialSpeed, long ageUs)
  method static Point2 Spring(Point2 origin, Point2 target, double frequencyHz, double decayPerSecond, long ageUs)
```

#### ParticleHead.Fixed

```text
  ctor (ParticleSource Source)
  property ParticleSource Source { get; init; }
  property virtual System.Type EqualityContract { protected get; }
```

#### ParticleSchedule

```text
  property ImmutableArray<RhythmEmissionPlan> Rhythm { get; init; }
```

#### ParticleSpace

```text
  value Canvas = 0
  value Local = 1
  value Plane25D = 2
```

#### RhythmEmissionPlan

```text
  ctor (EmitterId Id, EmitterSource Source, ParticleSpec Particle)
  property EmitterId Id { get; init; }
  property EmitterSource Source { get; init; }
  property ParticleSpec Particle { get; init; }
```

#### Signal<T>

```text
  method AudioAvailability AvailabilityAt(long timeUs)
  method Signal<T> AttackRelease(double attackMs, double releaseMs)
  method Signal<T> Clamp(double min = 0, double max = 1)
  method Signal<T> Delay(double delayMs)
  method Signal<T> Integral()
  method Signal<T> Mix(Signal<T> other, double amount)
  method Signal<T> Remap(double inMin, double inMax, double outMin, double outMax)
  method Signal<T> Smooth(double windowMs)
  method T? Sample(long timeUs)
  property AudioAvailability Availability { get; }
```

#### SpriteSheet

```text
  method static int FrameAtAge(long ageUs, long frameDurationUs, int frameCount, bool loop = True)
  method static int FrameBySeed(uint seed, int frameCount)
```
