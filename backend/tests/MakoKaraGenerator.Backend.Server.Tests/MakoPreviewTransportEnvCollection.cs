namespace MakoKaraGenerator.Backend.Server.Tests;

/// <summary>
/// Isolates tests that mutate process-wide MAKO_PREVIEW_TRANSPORT so they do not race with other classes.
/// </summary>
[CollectionDefinition("Env-MAKO_PREVIEW_TRANSPORT", DisableParallelization = true)]
public sealed class MakoPreviewTransportEnvSerialTests;
