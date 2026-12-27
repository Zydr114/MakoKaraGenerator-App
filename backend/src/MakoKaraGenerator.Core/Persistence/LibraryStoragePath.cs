using MakoKaraGenerator.Core.Effects;

namespace MakoKaraGenerator.Core.Persistence;

/// <summary>库入口、不可变资源和协作锁共用的受管路径检查。</summary>
public static class LibraryStoragePath
{
    /// <summary>两种个人库都固定完整效果包，按宿主接受的 SDK 主次版本隔离，补丁升级复用。</summary>
    public static string ForCurrentSdk(string stateRoot)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(stateRoot);
        string sdk = Version.Parse(EffectPackageProfiles.V2.SdkVersion).ToString(2);
        return Path.Combine(stateRoot, "libraries", "sdk-" + sdk);
    }

    /// <summary>拒绝自身或任意父目录的链接，不通过别名进入另一个库。</summary>
    public static void RequireNoLinks(string path) => ContentAddressFileStore.EnsureNoLinks(path);
}
