using MakoKaraGenerator.Core.Persistence;

namespace MakoKaraGenerator.Backend.Server;

internal sealed record ServerStorage(string StateRoot, string ResourceRoot)
{
    // The desktop and web launchers provide both paths. Running Server directly
    // must not reintroduce a machine-wide profile or depend on the working directory.
    internal static ServerStorage Resolve(string hostInstanceId, string? stateRoot, string? resourceRoot)
    {
        string profile = Path.Combine(AppContext.BaseDirectory, "MakoKaraGenerator.Data", "profile");
        return new(stateRoot ?? PortablePath(Path.Combine(profile, "state")),
            resourceRoot ?? PortablePath(Path.Combine(profile, "runs", hostInstanceId, "resources")));
    }

    private static string PortablePath(string path)
    {
        LibraryStoragePath.RequireNoLinks(path);
        return path;
    }
}
