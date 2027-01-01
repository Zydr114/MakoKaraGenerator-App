using System.Globalization;
using System.Net;
using System.Net.Sockets;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Backend.Hosting;
using Microsoft.AspNetCore.Connections;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.AspNetCore.Server.Kestrel.Core;
using Microsoft.Extensions.Options;
using ModelContextProtocol.AspNetCore;

namespace MakoKaraGenerator.Backend.Server;

/// <summary>A separate socket and route table, sharing the GUI host's request scopes and singletons.</summary>
internal sealed class McpListener(IServiceProvider services, ProjectSessionRegistry projects,
    IHttpContextFactory contexts, IHostApplicationLifetime lifetime) : IHttpApplication<HttpContext>, IAsyncDisposable
{
    private const int DefaultPort = 27643;
    private readonly Lazy<int> _preference = new(() => ReadPort(projects.McpCollaborationRoot));
    private volatile int _port;
    private volatile KestrelServer? _server;
    private RequestDelegate? _pipeline;
    public int Port => _port is > 0 and var active ? active : _preference.Value;
    public bool Listening => _server is not null;
    public bool Stopping => lifetime.ApplicationStopping.IsCancellationRequested;

    // McpGrants serializes starts and stops with publication of grants. Bind the requested port
    // directly, so a second instance cannot race a probe or force migration to a different port.
    public async Task<BackendErrorResponse?> OpenAsync(int port)
    {
        if (Stopping) return new(BackendErrorCode.SessionClosing, "服务正在关闭。");
        if (_server is not null)
            return port == Port ? null : new(BackendErrorCode.SessionConflict, "请先断开当前实例的全部授权再更改端口。", "port");
        _pipeline ??= new ApplicationBuilder(services)
            .Use(ServerEndpoints.ServeMcpAsync)
            .UseRouting()
            .UseEndpoints(endpoints => endpoints.MapMcp("/mcp"))
            .Build();
        var options = new KestrelServerOptions { ApplicationServices = services, AddServerHeader = false };
        options.Listen(IPAddress.Loopback, port, listen => listen.Protocols = HttpProtocols.Http1);
        options.Limits.MaxRequestBodySize = 1024 * 1024;
        options.Limits.MaxConcurrentConnections = 32;
        options.Limits.MaxRequestHeadersTotalSize = 16 * 1024;
        options.Limits.RequestHeadersTimeout = TimeSpan.FromSeconds(15);
        var server = new KestrelServer(Options.Create(options), services.GetRequiredService<IConnectionListenerFactory>(),
            services.GetRequiredService<ILoggerFactory>());
        try
        {
            await server.StartAsync(this, lifetime.ApplicationStopping).ConfigureAwait(false);
            try { SavePort(projects.McpCollaborationRoot, port); }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException)
            {
                return new(BackendErrorCode.ProjectLoadFailed, "无法保存 MCP 端口，请检查配置目录的写入权限。", "port");
            }
            _port = port;
            _server = server;
            return null;
        }
        catch (Exception error) when (error is IOException or SocketException)
        {
            return new(BackendErrorCode.SessionConflict, $"无法监听本机 MCP 端口 {port}，请检查端口是否被占用或改用其他端口。", "port");
        }
        catch (OperationCanceledException) when (Stopping)
        {
            return new(BackendErrorCode.SessionClosing, "服务正在关闭。");
        }
        finally
        {
            if (_server is null) server.Dispose();
        }
    }

    public ValueTask DisposeAsync() => CloseAsync();

    public async ValueTask CloseAsync()
    {
        if (_server is not { } server) return;
        _server = null;
        using (server)
        using (var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(3)))
            await server.StopAsync(timeout.Token).ConfigureAwait(false);
    }

    public HttpContext CreateContext(IFeatureCollection features) => contexts.Create(features);
    public Task ProcessRequestAsync(HttpContext context) => _pipeline!(context);
    public void DisposeContext(HttpContext context, Exception? exception) => contexts.Dispose(context);

    private static int ReadPort(string root)
    {
        try
        {
            var file = new FileInfo(Path.Combine(root, "mcp-port"));
            if (file.Exists && file.Length is >= 4 and <= 5 && file.LinkTarget is null
                && int.TryParse(File.ReadAllText(file.FullName), NumberStyles.None, CultureInfo.InvariantCulture, out int port)
                && port is >= 1024 and <= 65535) return port;
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException) { }
        return DefaultPort;
    }

    private static void SavePort(string root, int port)
    {
        Directory.CreateDirectory(root);
        string temporary = Path.Combine(root, $"mcp-port.{Guid.NewGuid():N}.pending");
        try
        {
            using (var stream = new FileStream(temporary, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            {
                stream.Write(System.Text.Encoding.ASCII.GetBytes(port.ToString(CultureInfo.InvariantCulture)));
                stream.Flush(true);
            }
            File.Move(temporary, Path.Combine(root, "mcp-port"), overwrite: true);
        }
        finally { File.Delete(temporary); }
    }
}
