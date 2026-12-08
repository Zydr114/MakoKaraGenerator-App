namespace MakoKaraGenerator.Backend.Server.Tests;

/// <summary>
/// Serializes tests that mutate process-wide environment variables
/// (<c>MAKO_PREVIEW_TRANSPORT</c>, <c>PATH</c>, <c>MAKO_BACKEND_FFMPEG_PATH</c>)
/// so they cannot race other classes. Assembly-level parallelism stays enabled.
/// </summary>
[CollectionDefinition("ProcessEnvironment", DisableParallelization = true)]
public sealed class ProcessEnvironmentSerialTests;
