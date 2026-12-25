using MakoKaraGenerator.Backend.Hosting;

namespace MakoKaraGenerator.Backend.Hosting.Tests;

public sealed class GpuWorkerPoolDeploymentDirtyFlagTests
{
    [Fact]
    public async Task ConfigurationIdentity_restores_dirty_flag_when_recomputation_fails()
    {
        string tempRoot = Path.Combine(Path.GetTempPath(), $"mako-deploy-dirty-{Guid.NewGuid():N}");
        string workerDir = Path.Combine(tempRoot, "worker");
        Directory.CreateDirectory(workerDir);
        string workerDll = Path.Combine(workerDir, "worker.dll");
        File.WriteAllText(workerDll, "v1");

        try
        {
            await using var pool = new GpuWorkerPool(new WorkerProcessOptions(
                "dotnet",
                [workerDll],
                TimeSpan.FromSeconds(5)));

            string initialIdentity = pool.ConfigurationIdentity();
            Assert.False(string.IsNullOrWhiteSpace(initialIdentity));

            // 制造部署校验失败（符号链接会被 GpuDeploymentIdentity 显式拒绝）。
            string symlinkPath = Path.Combine(workerDir, "tampered.link");
            File.CreateSymbolicLink(symlinkPath, workerDll);
            pool.MarkDeploymentDirtyForTesting();

            Assert.Throws<IOException>(() => pool.ConfigurationIdentity());

            // 若失败未恢复脏标志，此处会错误命中缓存返回旧的 initialIdentity。
            Assert.Throws<IOException>(() => pool.ConfigurationIdentity());

            // 清理非法符号链接并更新文件后，应重新计算并得到新身份。
            File.Delete(symlinkPath);
            File.WriteAllText(workerDll, "v2");
            pool.MarkDeploymentDirtyForTesting();

            string updatedIdentity = pool.ConfigurationIdentity();
            Assert.NotEqual(initialIdentity, updatedIdentity);
        }
        finally
        {
            try { Directory.Delete(tempRoot, recursive: true); } catch { }
        }
    }
}
