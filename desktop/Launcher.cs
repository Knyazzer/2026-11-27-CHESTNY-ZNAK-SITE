using System;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

internal sealed class Launcher : Form
{
    private const string AppTitle = "Ёлка желаний";
    private const string ModeratorPath = "/moderator";
    private const string DisplayPath = "/display";
    private static readonly Color Page = Color.FromArgb(8, 15, 24);
    private static readonly Color Panel = Color.FromArgb(17, 27, 38);
    private static readonly Color Field = Color.FromArgb(23, 36, 51);
    private static readonly Color Ink = Color.FromArgb(242, 245, 248);
    private static readonly Color Muted = Color.FromArgb(164, 179, 193);
    private static readonly Color Gold = Color.FromArgb(240, 199, 126);
    private static readonly Color ErrorInk = Color.FromArgb(255, 171, 160);
    private static readonly Color ReadyInk = Color.FromArgb(135, 224, 203);

    private readonly string dataDirectory;
    private readonly ServerProcess server = new ServerProcess();
    private readonly ContextMenuStrip trayMenu = new ContextMenuStrip();
    private readonly ToolStripMenuItem trayDisplay = new ToolStripMenuItem("Открыть LED-экран");
    private readonly ToolStripMenuItem trayBrowser = new ToolStripMenuItem("Пульт в браузере");
    private readonly NumericUpDown port = new NumericUpDown {
        AccessibleName = "Порт сервера. Ноль — автоматически", Minimum = 0, Maximum = 65535,
        Dock = DockStyle.Fill, BackColor = Field, ForeColor = Ink, TextAlign = HorizontalAlignment.Center,
    };
    private readonly Button start = ActionButton("Запустить", true);
    private readonly Button copy = ActionButton("Копировать", false);
    private readonly Button open = ActionButton("Открыть экран", false);
    private readonly Button browser = ActionButton("Открыть пульт в браузере", true);
    private readonly TextBox moderatorUrl = LinkField("Локальный адрес пульта");
    private readonly TextBox displayUrl = LinkField("Ссылка на LED-экран");
    private readonly Label status = new Label {
        ForeColor = Muted, Dock = DockStyle.Fill, AutoEllipsis = true, Margin = new Padding(3, 5, 3, 0),
    };
    private readonly Label panelMessage = new Label { ForeColor = Muted, AutoSize = true, MaximumSize = new Size(480, 0) };
    private readonly Panel content = new Panel { Dock = DockStyle.Fill, Margin = Padding.Empty, BackColor = Page };
    private readonly Panel fallback = new Panel { Dock = DockStyle.Fill, BackColor = Page };
    private readonly ToolTip statusTip = new ToolTip();
    private readonly NotifyIcon tray;
    private readonly Icon appIcon;
    private readonly Stream iconStream;
    private WebView2 web;
    private Uri origin;
    private Task restart;
    private bool loaderConfigured;
    private bool busy;
    private bool exiting;
    private bool cleaned;
    private bool resourcesDisposed;

    public Launcher(string dataDirectory)
    {
        this.dataDirectory = dataDirectory;
        Text = AppTitle;
        AutoScaleDimensions = new SizeF(96, 96);
        AutoScaleMode = AutoScaleMode.Dpi;
        Font = new Font("Segoe UI", 10f);
        ForeColor = Ink;
        BackColor = Page;
        ClientSize = new Size(1070, 800);
        MinimumSize = new Size(690, 565);
        StartPosition = FormStartPosition.CenterScreen;

        iconStream = Assembly.GetExecutingAssembly().GetManifestResourceStream("WishTree.Icon");
        appIcon = iconStream == null ? new Icon(SystemIcons.Application, SystemInformation.IconSize) : new Icon(iconStream);
        Icon = appIcon;
        Controls.Add(BuildWindow());

        start.Click += async delegate { await StartServer(); };
        copy.Click += delegate { CopyDisplay(); };
        open.Click += delegate { OpenPage(DisplayPath); };
        browser.Click += delegate { OpenPage(ModeratorPath); };
        trayDisplay.Click += delegate { OpenPage(DisplayPath); };
        trayBrowser.Click += delegate { OpenPage(ModeratorPath); };
        trayMenu.Items.Add("Открыть «Ёлку желаний»", null, delegate { Reveal(); });
        trayMenu.Items.Add(trayDisplay);
        trayMenu.Items.Add(trayBrowser);
        trayMenu.Items.Add(new ToolStripSeparator());
        trayMenu.Items.Add("Выйти", null, async delegate { await Quit(); });
        tray = new NotifyIcon { Text = AppTitle, Icon = appIcon, ContextMenuStrip = trayMenu, Visible = true };
        tray.DoubleClick += delegate { Reveal(); };
        server.Exited += ServerExited;
        ShowFallback("Запускаем локальный сервер…");
        RefreshControls();
        Shown += async delegate { await StartServer(); };
    }

    private Control BuildWindow()
    {
        var layout = new TableLayoutPanel { ColumnCount = 1, RowCount = 2, Dock = DockStyle.Fill, Margin = Padding.Empty };
        layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        layout.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
        layout.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));

        var bar = new TableLayoutPanel {
            ColumnCount = 3, RowCount = 5, Dock = DockStyle.Fill, AutoSize = true,
            Padding = new Padding(12, 8, 12, 6), Margin = Padding.Empty, BackColor = Panel,
        };
        bar.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        bar.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 115));
        bar.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 146));
        bar.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        bar.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        bar.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        bar.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        bar.RowStyles.Add(new RowStyle(SizeType.Absolute, 26));
        bar.Controls.Add(Caption("Адрес пульта"), 0, 0);
        bar.Controls.Add(Caption("Порт · 0 авто"), 1, 0);
        bar.Controls.Add(moderatorUrl, 0, 1);
        bar.Controls.Add(port, 1, 1);
        bar.Controls.Add(start, 2, 1);
        bar.Controls.Add(Caption("Ссылка на LED-экран"), 0, 2);
        bar.Controls.Add(displayUrl, 0, 3);
        bar.Controls.Add(copy, 1, 3);
        bar.Controls.Add(open, 2, 3);
        bar.Controls.Add(status, 0, 4);
        bar.SetColumnSpan(status, 3);

        var message = new FlowLayoutPanel {
            Dock = DockStyle.Top, AutoSize = true, FlowDirection = FlowDirection.TopDown, WrapContents = false,
            Padding = new Padding(22, 22, 22, 12),
        };
        panelMessage.Margin = new Padding(3, 0, 3, 12);
        browser.AutoSize = true;
        browser.Dock = DockStyle.None;
        message.Controls.Add(panelMessage);
        message.Controls.Add(browser);
        fallback.Controls.Add(message);
        content.Controls.Add(fallback);

        layout.Controls.Add(bar, 0, 0);
        layout.Controls.Add(content, 0, 1);
        return layout;
    }

    private static Label Caption(string text)
    {
        return new Label { Text = text, AutoSize = true, ForeColor = Muted, Margin = new Padding(3, 5, 3, 0) };
    }

    private static TextBox LinkField(string name)
    {
        return new TextBox {
            Dock = DockStyle.Fill, ReadOnly = true, AutoSize = false, Height = 31, Margin = new Padding(3, 5, 3, 3),
            BackColor = Field, ForeColor = Ink, AccessibleName = name,
        };
    }

    private static Button ActionButton(string text, bool primary)
    {
        var button = new Button {
            Text = text, Dock = DockStyle.Fill, MinimumSize = new Size(0, 34), FlatStyle = FlatStyle.Flat,
            UseVisualStyleBackColor = false, BackColor = primary ? Gold : Field,
            ForeColor = primary ? Color.FromArgb(39, 27, 13) : Ink,
        };
        button.FlatAppearance.BorderColor = primary ? Color.FromArgb(178, 137, 74) : Color.FromArgb(58, 77, 95);
        return button;
    }

    private void SetStatus(string text, Color color)
    {
        status.Text = text;
        status.AccessibleName = text;
        status.ForeColor = color;
        statusTip.SetToolTip(status, text);
    }

    private void RefreshControls()
    {
        bool running = origin != null && server.Running;
        moderatorUrl.Text = running ? PageUri(ModeratorPath).AbsoluteUri : "";
        displayUrl.Text = running ? PageUri(DisplayPath).AbsoluteUri : "";
        port.Enabled = start.Enabled = !busy && !exiting;
        copy.Enabled = open.Enabled = trayDisplay.Enabled = running && !exiting;
        browser.Enabled = trayBrowser.Enabled = running && !exiting;
        start.Text = running ? "Перезапустить" : "Запустить";
        browser.Visible = running;
    }

    private void ShowFallback(string text)
    {
        if (web != null) web.Visible = false;
        panelMessage.Text = text;
        fallback.Visible = true;
        fallback.BringToFront();
        browser.Visible = origin != null && server.Running;
    }

    private Task StartServer()
    {
        if (exiting || busy) return Task.FromResult(0);
        restart = RestartServer();
        return restart;
    }

    private async Task RestartServer()
    {
        int selectedPort = (int)port.Value;
        busy = true;
        origin = null;
        RefreshControls();
        SetStatus("Запускаем локальный сервер…", Muted);
        ShowFallback("Запускаем локальный сервер…");
        try {
            await Task.Run((Action)server.Stop);
            if (exiting) return;
            var ready = await server.StartAsync(dataDirectory, selectedPort);
            if (exiting) return;
            if (ready == null || !ready.IsAbsoluteUri || ready.Scheme != Uri.UriSchemeHttp ||
                !ready.IsLoopback || ready.UserInfo.Length != 0 || !server.Running) {
                throw new InvalidOperationException("Сервер не подтвердил локальный адрес.");
            }
            origin = new Uri(ready.GetLeftPart(UriPartial.Authority));
            RefreshControls();
            SetStatus("Сервер работает · " + origin.Authority, ReadyInk);
            try {
                await InitializePanel();
                if (!exiting && server.Running) web.CoreWebView2.Navigate(PageUri(ModeratorPath).AbsoluteUri);
            } catch (WebView2RuntimeNotFoundException) {
                ShowFallback("Microsoft Edge WebView2 Runtime не установлен. Пульт доступен в браузере.");
            } catch (Exception error) {
                ShowFallback("Не удалось открыть встроенный пульт. Его можно открыть в браузере. " + error.Message);
            }
        } catch (Exception error) {
            origin = null;
            ShowFallback("Сервер не запустился. " + error.Message);
            SetStatus("Ошибка запуска · " + error.Message, ErrorInk);
        } finally {
            busy = false;
            if (!exiting) {
                if (origin != null && !server.Running) ShowServerStopped();
                else RefreshControls();
            }
        }
    }

    private async Task InitializePanel()
    {
        if (web != null && web.CoreWebView2 != null) return;
        var webDirectory = Path.Combine(dataDirectory, "webview2");
        if (!loaderConfigured) {
            string version = typeof(CoreWebView2Environment).Assembly.GetName().Version.ToString();
            var loaderDirectory = Path.Combine(webDirectory, version);
            Directory.CreateDirectory(loaderDirectory);
            using (var source = Assembly.GetExecutingAssembly().GetManifestResourceStream("WebView2Loader.dll")) {
                if (source == null) throw new FileNotFoundException("В сборке отсутствует WebView2Loader.dll.");
                using (var target = File.Create(Path.Combine(loaderDirectory, "WebView2Loader.dll"))) source.CopyTo(target);
            }
            CoreWebView2Environment.SetLoaderDllFolderPath(loaderDirectory);
            loaderConfigured = true;
        }
        var environment = await CoreWebView2Environment.CreateAsync(null, Path.Combine(webDirectory, "profile"));
        if (exiting) return;
        var candidate = new WebView2 { Dock = DockStyle.Fill, DefaultBackgroundColor = Page };
        content.Controls.Add(candidate);
        fallback.BringToFront();
        try {
            await candidate.EnsureCoreWebView2Async(environment);
            var view = candidate.CoreWebView2;
            view.Settings.AreDevToolsEnabled = false;
            view.Settings.AreBrowserAcceleratorKeysEnabled = false;
            view.NavigationStarting += delegate(object sender, CoreWebView2NavigationStartingEventArgs args) {
                if (args.Uri == "about:blank") return;
                Uri url;
                if (TryAppPage(args.Uri, out url) && IsModerator(url)) return;
                args.Cancel = true;
                OpenDisplayLink(args.Uri);
            };
            view.FrameNavigationStarting += delegate(object sender, CoreWebView2NavigationStartingEventArgs args) {
                Uri url;
                if (args.Uri != "about:blank" && !TryAppPage(args.Uri, out url)) args.Cancel = true;
            };
            view.NewWindowRequested += delegate(object sender, CoreWebView2NewWindowRequestedEventArgs args) {
                args.Handled = true;
                OpenDisplayLink(args.Uri);
            };
            view.NavigationCompleted += delegate(object sender, CoreWebView2NavigationCompletedEventArgs args) {
                Uri url;
                if (exiting || web != candidate || !TryAppPage(view.Source, out url) || !IsModerator(url)) return;
                if (args.IsSuccess) {
                    fallback.Hide();
                    candidate.Visible = true;
                    candidate.BringToFront();
                } else {
                    ShowFallback("Встроенный пульт не загрузился. Повторите запуск или откройте пульт в браузере.");
                }
            };
            view.ProcessFailed += delegate(object sender, CoreWebView2ProcessFailedEventArgs args) {
                if (web == candidate && args.ProcessFailedKind == CoreWebView2ProcessFailedKind.BrowserProcessExited) {
                    ShowFallback("Встроенный пульт остановился. Откройте пульт в браузере или перезапустите сервер.");
                    web = null;
                    OnUi(candidate.Dispose);
                }
            };
            web = candidate;
        } catch {
            candidate.Dispose();
            throw;
        }
    }

    private Uri PageUri(string path) { return new Uri(origin, path); }

    private static bool IsModerator(Uri url)
    {
        return url.AbsolutePath == "/" || url.AbsolutePath == ModeratorPath || url.AbsolutePath == "/moderator.html";
    }

    private static bool IsDisplay(Uri url)
    {
        return url.AbsolutePath == DisplayPath || url.AbsolutePath == "/display.html";
    }

    private bool TryAppPage(string address, out Uri url)
    {
        return Uri.TryCreate(address, UriKind.Absolute, out url) && origin != null &&
            url.Scheme == Uri.UriSchemeHttp && url.IsLoopback && url.UserInfo.Length == 0 &&
            url.Authority == origin.Authority && (IsModerator(url) || IsDisplay(url));
    }

    private void OpenDisplayLink(string address)
    {
        Uri url;
        if (TryAppPage(address, out url) && IsDisplay(url)) OpenPage(DisplayPath);
    }

    private void OpenPage(string path)
    {
        if (exiting || origin == null || !server.Running || (path != ModeratorPath && path != DisplayPath)) return;
        try { Process.Start(new ProcessStartInfo(PageUri(path).AbsoluteUri) { UseShellExecute = true }); }
        catch (Win32Exception error) { SetStatus("Не удалось открыть браузер. " + error.Message, ErrorInk); }
    }

    private void CopyDisplay()
    {
        if (displayUrl.Text.Length == 0) return;
        try {
            Clipboard.SetText(displayUrl.Text);
            SetStatus("Ссылка на LED-экран скопирована.", ReadyInk);
        } catch (ExternalException) {
            SetStatus("Буфер обмена занят. Повторите копирование.", ErrorInk);
        }
    }

    private void ServerExited()
    {
        OnUi(delegate {
            if (!exiting && !busy && !server.Running) ShowServerStopped();
        });
    }

    private void ShowServerStopped()
    {
        origin = null;
        RefreshControls();
        SetStatus("Сервер остановился. Нажмите «Запустить».", ErrorInk);
        ShowFallback("Связь с локальным сервером потеряна.");
    }

    public void RevealFromOtherInstance() { OnUi(Reveal); }

    private void Reveal()
    {
        if (exiting) return;
        Show();
        if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
        Activate();
    }

    private void OnUi(Action action)
    {
        if (IsDisposed || !IsHandleCreated) return;
        try { BeginInvoke(action); } catch (InvalidOperationException) { }
    }

    private async Task Quit()
    {
        if (exiting) return;
        exiting = true;
        tray.Visible = false;
        Enabled = false;
        if (restart != null) await restart;
        if (web != null) web.Dispose();
        server.Exited -= ServerExited;
        try { await Task.Run((Action)server.Dispose); }
        finally {
            cleaned = true;
            Close();
        }
    }

    protected override void OnFormClosing(FormClosingEventArgs e)
    {
        if (!exiting && e.CloseReason == CloseReason.UserClosing) {
            e.Cancel = true;
            Hide();
            return;
        }
        base.OnFormClosing(e);
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing && !resourcesDisposed) {
            resourcesDisposed = true;
            if (!cleaned) {
                server.Exited -= ServerExited;
                server.Dispose();
                cleaned = true;
            }
            if (tray != null) {
                tray.Visible = false;
                tray.Dispose();
            }
            trayMenu.Dispose();
            statusTip.Dispose();
            if (appIcon != null) appIcon.Dispose();
            if (iconStream != null) iconStream.Dispose();
        }
        base.Dispose(disposing);
    }
}
