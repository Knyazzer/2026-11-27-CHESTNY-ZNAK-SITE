using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Text;
using System.Threading;
using System.Threading.Tasks;

internal sealed class ServerProcess : IDisposable
{
    private const string RuntimePrefix = "WishTree-";
    private const string BundlePrefix = "Bundle/";
    private const string ReadyPrefix = "WISH_TREE_READY ";
    private const string ErrorPrefix = "WISH_TREE_ERROR ";
    private const int StartupTimeout = 15000;
    private static readonly HashSet<string> RootFiles = new HashSet<string>(StringComparer.Ordinal)
    {
        "server.js", "event-server.js", "package.json",
        "NODE-LICENSE.txt", "WEBVIEW2-LICENSE.txt", "WEBVIEW2-NOTICE.txt"
    };

    private sealed class Launch
    {
        public readonly TaskCompletionSource<Uri> Ready = new TaskCompletionSource<Uri>();
        public readonly TaskCompletionSource<bool> StreamsClosed = new TaskCompletionSource<bool>();
        public readonly Queue<string> Errors = new Queue<string>();
        public int StreamsOpen = 2;
        public Process Process;
        public bool Stopping;
        public bool Running;
    }

    private readonly object gate = new object();
    private readonly object stopGate = new object();
    private readonly string temporaryRoot = Path.GetFullPath(Path.GetTempPath())
        .TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
    private string runtimeDirectory;
    private Launch current;
    private bool disposed;

    public event Action Exited;

    public bool Running
    {
        get
        {
            lock (gate)
            {
                return current != null && current.Running && !current.Stopping && !current.Process.HasExited;
            }
        }
    }

    public Task<Uri> StartAsync(string dataDirectory, int port)
    {
        if (String.IsNullOrWhiteSpace(dataDirectory))
            throw new ArgumentException("Укажите папку данных приложения.", "dataDirectory");
        if (port < 0 || port > 65535)
            throw new ArgumentOutOfRangeException("port", "Порт должен быть от 0 до 65535.");
        string data = Path.GetFullPath(dataDirectory);
        var launch = new Launch();
        lock (gate)
        {
            if (disposed) throw new ObjectDisposedException("ServerProcess");
            if (current != null) throw new InvalidOperationException("Сервер уже запущен или запускается.");
            current = launch;
        }
        return Task.Run(() => StartLaunchAsync(launch, data, port));
    }

    private async Task<Uri> StartLaunchAsync(Launch launch, string data, int port)
    {
        try
        {
            lock (gate)
            {
                if (disposed || current != launch || launch.Stopping) throw new OperationCanceledException();
                EnsureRuntime();
                Directory.CreateDirectory(data);
                var start = new ProcessStartInfo(Path.Combine(runtimeDirectory, "node.exe"), "server.js")
                {
                    WorkingDirectory = runtimeDirectory,
                    UseShellExecute = false,
                    CreateNoWindow = true,
                    WindowStyle = ProcessWindowStyle.Hidden,
                    RedirectStandardInput = true,
                    RedirectStandardOutput = true,
                    RedirectStandardError = true,
                    StandardOutputEncoding = Encoding.UTF8,
                    StandardErrorEncoding = Encoding.UTF8
                };
                start.EnvironmentVariables.Remove("NODE_OPTIONS");
                start.EnvironmentVariables.Remove("NODE_PATH");
                start.EnvironmentVariables["PORT"] = port.ToString(CultureInfo.InvariantCulture);
                start.EnvironmentVariables["WISH_TREE_PORTABLE"] = "1";
                start.EnvironmentVariables["EVENT_DATA_FILE"] = Path.Combine(data, "wishes.json");

                var process = new Process { StartInfo = start };
                launch.Process = process;
                process.OutputDataReceived += (sender, args) => ReadOutput(launch, args.Data, port);
                process.ErrorDataReceived += (sender, args) => ReadError(launch, args.Data);
                process.Exited += (sender, args) => ThreadPool.QueueUserWorkItem(_ => OnChildExit(launch, process));
                if (!process.Start()) throw new InvalidOperationException("Не удалось запустить встроенный сервер.");
                process.BeginOutputReadLine();
                process.BeginErrorReadLine();
                process.EnableRaisingEvents = true;
            }

            using (var timer = new CancellationTokenSource())
            {
                Task timeout = Task.Delay(StartupTimeout, timer.Token);
                if (await Task.WhenAny(launch.Ready.Task, timeout).ConfigureAwait(false) == timeout)
                    throw new TimeoutException(WithErrors(launch, "Встроенный сервер не ответил на запуск."));
                timer.Cancel();
            }

            Uri address = await launch.Ready.Task.ConfigureAwait(false);
            lock (gate)
            {
                if (disposed || launch.Stopping) throw new OperationCanceledException();
                if (current != launch || launch.Process.HasExited)
                    throw new InvalidOperationException(WithErrors(launch, "Сервер завершился при запуске."));
                launch.Running = true;
            }
            return address;
        }
        catch
        {
            StopLaunch(launch);
            throw;
        }
    }

    private static void ReadOutput(Launch launch, string line, int requestedPort)
    {
        if (line == null)
        {
            StreamClosed(launch);
            return;
        }
        if (!line.StartsWith(ReadyPrefix, StringComparison.Ordinal)) return;
        int port;
        if (!Int32.TryParse(line.Substring(ReadyPrefix.Length), NumberStyles.None, CultureInfo.InvariantCulture, out port)
            || port < 1 || port > 65535 || (requestedPort != 0 && port != requestedPort))
        {
            launch.Ready.TrySetException(new InvalidOperationException("Сервер сообщил неверный порт."));
            return;
        }
        launch.Ready.TrySetResult(new UriBuilder("http", "127.0.0.1", port).Uri);
    }

    private void ReadError(Launch launch, string line)
    {
        if (line == null)
        {
            StreamClosed(launch);
            return;
        }
        if (String.IsNullOrWhiteSpace(line)) return;
        lock (gate)
        {
            if (launch.Errors.Count == 8) launch.Errors.Dequeue();
            launch.Errors.Enqueue(line.Length > 420 ? line.Substring(0, 420) : line);
        }
        if (line.StartsWith(ErrorPrefix, StringComparison.Ordinal))
        {
            string message = line.Substring(ErrorPrefix.Length).Trim();
            if (message.Length > 0) launch.Ready.TrySetException(new InvalidOperationException(message));
        }
    }

    private static void StreamClosed(Launch launch)
    {
        if (Interlocked.Decrement(ref launch.StreamsOpen) == 0) launch.StreamsClosed.TrySetResult(true);
    }

    private string WithErrors(Launch launch, string message)
    {
        lock (gate)
        {
            return launch.Errors.Count == 0 ? message : message + Environment.NewLine
                + String.Join(Environment.NewLine, launch.Errors);
        }
    }

    private void OnChildExit(Launch launch, Process process)
    {
        // A final stderr line can arrive just after the process is signalled.
        lock (gate) if (current != launch || launch.Stopping) return;
        launch.StreamsClosed.Task.Wait(1200);
        Action notify = null;
        lock (stopGate)
        {
            lock (gate)
            {
                if (current != launch || launch.Stopping) return;
                current = null;
                if (!disposed && launch.Running) notify = Exited;
            }
            process.Dispose();
        }
        launch.Ready.TrySetException(new InvalidOperationException(WithErrors(launch, "Сервер завершился при запуске.")));
        if (notify != null) notify();
    }

    public void Stop()
    {
        Launch launch;
        lock (gate) launch = current;
        if (launch != null) StopLaunch(launch);
    }

    private void StopLaunch(Launch launch)
    {
        lock (stopGate)
        {
            lock (gate)
            {
                if (current != launch) return;
                launch.Stopping = true;
            }
            Process process = launch.Process;
            try
            {
                if (process != null && !process.HasExited)
                {
                    try { process.StandardInput.Close(); }
                    catch (IOException) { }
                    if (!process.WaitForExit(3000))
                    {
                        try { process.Kill(); }
                        catch (Win32Exception) { if (!process.HasExited) throw; }
                        if (!process.WaitForExit(1500))
                            throw new TimeoutException("Не удалось завершить процесс встроенного сервера.");
                    }
                }
            }
            catch (InvalidOperationException)
            {
                // A failed Process.Start does not associate an operating-system process.
            }
            if (process != null) process.Dispose();
            lock (gate) current = null;
        }
        launch.Ready.TrySetCanceled();
    }

    private void EnsureRuntime()
    {
        if (runtimeDirectory != null) return;
        string path = Path.Combine(temporaryRoot + Path.DirectorySeparatorChar, RuntimePrefix + Guid.NewGuid().ToString("N"));
        if (!IsRuntimePath(path) || Directory.Exists(path))
            throw new IOException("Не удалось выделить временную папку приложения.");
        Directory.CreateDirectory(path);
        try
        {
            RejectReparsePoint(path);
            Assembly assembly = typeof(ServerProcess).Assembly;
            using (Stream runtime = Resource(assembly, "NodeRuntime"))
            using (var node = new GZipStream(runtime, CompressionMode.Decompress))
            using (var output = new FileStream(Path.Combine(path, "node.exe"), FileMode.CreateNew))
                node.CopyTo(output);

            foreach (string resource in assembly.GetManifestResourceNames())
            {
                if (!resource.StartsWith(BundlePrefix, StringComparison.Ordinal)) continue;
                string relative = resource.Substring(BundlePrefix.Length);
                if (!IsBundleFile(relative))
                    throw new InvalidDataException("Недопустимый путь встроенного файла: " + relative);

                string target = Path.GetFullPath(Path.Combine(path, relative.Replace('/', Path.DirectorySeparatorChar)));
                if (!target.StartsWith(path + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase))
                    throw new InvalidDataException("Встроенный файл находится вне временной папки.");

                string parent = Path.GetDirectoryName(target);
                Directory.CreateDirectory(parent);
                RejectReparsePoint(parent);
                using (Stream contents = Resource(assembly, resource))
                using (var output = new FileStream(target, FileMode.CreateNew))
                    contents.CopyTo(output);
            }
            foreach (string required in new[] { "server.js", "event-server.js", "package.json", "public/moderator.html", "public/display.html" })
            {
                if (!File.Exists(Path.Combine(path, required)))
                    throw new InvalidDataException("В комплекте приложения отсутствует " + required);
            }
            runtimeDirectory = path;
        }
        catch
        {
            DeleteRuntime(path);
            throw;
        }
    }

    private static Stream Resource(Assembly assembly, string name)
    {
        Stream contents = assembly.GetManifestResourceStream(name);
        if (contents == null) throw new InvalidDataException("В комплекте приложения отсутствует " + name);
        return contents;
    }

    private static bool IsBundleFile(string relative)
    {
        if (RootFiles.Contains(relative)) return true;
        if (!relative.StartsWith("public/", StringComparison.Ordinal)) return false;
        string name = relative.Substring("public/".Length);
        if (name.Length == 0 || name[0] == '.' || name.EndsWith(".", StringComparison.Ordinal)) return false;
        foreach (char character in name)
        {
            if ((character >= 'a' && character <= 'z') || (character >= 'A' && character <= 'Z')
                || (character >= '0' && character <= '9') || character == '_' || character == '-' || character == '.')
                continue;
            return false;
        }
        string stem = name.Split('.')[0].ToUpperInvariant();
        if (stem == "CON" || stem == "PRN" || stem == "AUX" || stem == "NUL") return false;
        return stem.Length != 4 || !(stem.StartsWith("COM", StringComparison.Ordinal)
            || stem.StartsWith("LPT", StringComparison.Ordinal)) || stem[3] < '0' || stem[3] > '9';
    }

    private bool IsRuntimePath(string path)
    {
        string full = Path.GetFullPath(path);
        string name = Path.GetFileName(full);
        if (!String.Equals(full, path, StringComparison.OrdinalIgnoreCase) || !name.StartsWith(RuntimePrefix, StringComparison.Ordinal))
            return false;
        Guid identifier;
        string parent = Path.GetDirectoryName(full).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
        return String.Equals(parent, temporaryRoot, StringComparison.OrdinalIgnoreCase)
            && Guid.TryParseExact(name.Substring(RuntimePrefix.Length), "N", out identifier);
    }

    private static void RejectReparsePoint(string path)
    {
        if ((File.GetAttributes(path) & FileAttributes.ReparsePoint) != 0)
            throw new IOException("Временная папка приложения не может быть ссылкой.");
    }

    private void DeleteRuntime(string path)
    {
        if (path == null || !IsRuntimePath(path) || !Directory.Exists(path)) return;
        try
        {
            RejectReparsePoint(path);
            string assets = Path.Combine(path, "public");
            if (Directory.Exists(assets))
            {
                RejectReparsePoint(assets);
                foreach (string file in Directory.EnumerateFiles(assets))
                {
                    if (IsBundleFile("public/" + Path.GetFileName(file))) File.Delete(file);
                }
                Directory.Delete(assets);
            }
            foreach (string file in Directory.EnumerateFiles(path))
            {
                string name = Path.GetFileName(file);
                if (name == "node.exe" || RootFiles.Contains(name)) File.Delete(file);
            }
            Directory.Delete(path);
        }
        catch (IOException) { }
        catch (UnauthorizedAccessException) { }
    }

    public void Dispose()
    {
        lock (gate)
        {
            if (disposed) return;
            disposed = true;
        }
        Stop();
        lock (gate)
        {
            DeleteRuntime(runtimeDirectory);
            runtimeDirectory = null;
        }
    }
}
