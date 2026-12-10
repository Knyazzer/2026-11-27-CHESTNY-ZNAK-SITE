using System;
using System.IO;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Windows.Forms;

[assembly: AssemblyTitle("Ёлка желаний")]
[assembly: AssemblyProduct("Ёлка желаний")]
[assembly: AssemblyDescription("Портативный пульт и дисплей Ёлки желаний")]

internal static class Program
{
    [STAThread]
    private static void Main()
    {
        string directory = AppDomain.CurrentDomain.BaseDirectory;
        string instance;
        using (var hash = SHA256.Create())
        {
            byte[] fingerprint = hash.ComputeHash(Encoding.UTF8.GetBytes(directory.ToUpperInvariant()));
            instance = Convert.ToBase64String(fingerprint).Replace('/', '_');
        }

        string signalName = @"Local\WishTree-Reveal-" + instance;
        using (var mutex = new Mutex(false, @"Local\WishTree-" + instance))
        using (var signal = new EventWaitHandle(false, EventResetMode.AutoReset, signalName))
        {
            bool acquired;
            try { acquired = mutex.WaitOne(0); }
            catch (AbandonedMutexException) { acquired = true; }
            if (!acquired)
            {
                signal.Set();
                return;
            }

            AppDomain.CurrentDomain.AssemblyResolve += ResolveWebViewAssembly;
            try
            {
                Run(Path.Combine(directory, "Wish-Tree-data"), signal);
            }
            catch (Exception error)
            {
                MessageBox.Show(error.Message, "Ёлка желаний", MessageBoxButtons.OK, MessageBoxIcon.Error);
            }
            finally
            {
                AppDomain.CurrentDomain.AssemblyResolve -= ResolveWebViewAssembly;
                mutex.ReleaseMutex();
            }
        }
    }

    private static Assembly ResolveWebViewAssembly(object sender, ResolveEventArgs args)
    {
        string name = new AssemblyName(args.Name).Name;
        if (name != "Microsoft.Web.WebView2.Core" && name != "Microsoft.Web.WebView2.WinForms") return null;
        using (var resource = Assembly.GetExecutingAssembly().GetManifestResourceStream(name + ".dll"))
        using (var contents = new MemoryStream())
        {
            if (resource == null) return null;
            resource.CopyTo(contents);
            return Assembly.Load(contents.ToArray());
        }
    }

    [MethodImpl(MethodImplOptions.NoInlining)]
    private static void Run(string dataDirectory, EventWaitHandle signal)
    {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        using (var launcher = new Launcher(dataDirectory))
        {
            var wait = ThreadPool.RegisterWaitForSingleObject(
                signal, delegate { launcher.RevealFromOtherInstance(); }, null, Timeout.Infinite, false);
            try { Application.Run(launcher); }
            finally { wait.Unregister(null); }
        }
    }
}
