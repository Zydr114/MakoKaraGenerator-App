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

    [Fact]
    public async Task ConfigurationIdentity_never_returns_stale_cached_identity_during_concurrent_recomputation()
    {
        string tempRoot = Path.Combine(Path.GetTempPath(), $"mako-deploy-race-{Guid.NewGuid():N}");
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

            string v1Identity = pool.ConfigurationIdentity();

            // 模拟部署更新为 v2，并在线程 A 正在重新计算期间并发触发线程 B 读取 ConfigurationIdentity。
            File.WriteAllText(workerDll, "v2-updated");
            pool.MarkDeploymentDirtyForTesting();

            using var enteredCompute = new ManualResetEventSlim(false);
            using var allowFinish = new ManualResetEventSlim(false);
            int hookHits = 0;
            pool.BeforeDeploymentReadForTests = () =>
            {
                if (Interlocked.Increment(ref hookHits) == 1)
                {
                    enteredCompute.Set();
                    Assert.True(allowFinish.Wait(TimeSpan.FromSeconds(5)));
                }
            };

            Task<string> threadA = Task.Run(() => pool.ConfigurationIdentity());
            Assert.True(enteredCompute.Wait(TimeSpan.FromSeconds(5)));

            // 线程 A 仍在重算中：线程 B 不得通过无锁快路径读到旧的 v1Identity，必须阻塞直到新身份发布。
            Task<string> threadB = Task.Run(() => pool.ConfigurationIdentity());
            await Task.Delay(50);
            Assert.False(threadB.IsCompleted, "重新计算未完成前，并发读取不应直接返回旧缓存身份。");

            allowFinish.Set();
            string identityA = await threadA.WaitAsync(TimeSpan.FromSeconds(5));
            string identityB = await threadB.WaitAsync(TimeSpan.FromSeconds(5));
            Assert.NotEqual(v1Identity, identityA);
            Assert.Equal(identityA, identityB);

            // 若在计算期间又发生新的变更（v3），本次结果不应覆盖缓存，下一次读取必须看到 v3。
            pool.BeforeDeploymentReadForTests = null;
            File.WriteAllText(workerDll, "v3-during-compute");
            pool.MarkDeploymentDirtyForTesting();
            bool mutatedMidCompute = false;
            pool.BeforeDeploymentReadForTests = () =>
            {
                if (!mutatedMidCompute)
                {
                    mutatedMidCompute = true;
                    File.WriteAllText(workerDll, "v4-after-start");
                    pool.MarkDeploymentDirtyForTesting();
                }
            };
            _ = pool.ConfigurationIdentity();
            pool.BeforeDeploymentReadForTests = null;
            string finalIdentity = pool.ConfigurationIdentity();
            Assert.NotEqual(identityA, finalIdentity);
            Assert.Equal(finalIdentity, pool.ConfigurationIdentity());
        }
        finally
        {
            try { Directory.Delete(tempRoot, recursive: true); } catch { }
        }
    }
}
