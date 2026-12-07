using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net.Http;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace PenelopeControlPanel
{
    internal static class Program
    {
        [DllImport("user32.dll")]
        private static extern bool SetProcessDPIAware();

        [STAThread]
        private static int Main(string[] args)
        {
            if (args != null && args.Length >= 1 && string.Equals(args[0], "--self-test", StringComparison.OrdinalIgnoreCase))
            {
                string dir = (args.Length >= 2 && !string.IsNullOrWhiteSpace(args[1]))
                    ? args[1]
                    : Path.GetDirectoryName(Application.ExecutablePath);
                return ControlPanelForm.RunSelfTest(dir);
            }

            try
            {
                SetProcessDPIAware();
            }
            catch
            {
                // manifest handles dpi awareness on modern windows
            }
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new ControlPanelForm());
            return 0;
        }
    }

    internal sealed class ControlPanelForm : Form
    {
        private const string AppVersion = "v1.0.0-alpha.3";
        private const int PostgresReadyTimeoutSeconds = 90;

        // tideline palette colors
        private static readonly Color BgPage = Color.FromArgb(244, 246, 245);
        private static readonly Color BgCard = Color.White;
        private static readonly Color BgHeader = Color.FromArgb(22, 34, 34);
        private static readonly Color BgTerminal = Color.FromArgb(17, 22, 22);
        private static readonly Color BorderMist = Color.FromArgb(197, 207, 203);
        private static readonly Color TealPrimary = Color.FromArgb(50, 110, 110);
        private static readonly Color TealDark = Color.FromArgb(37, 86, 86);
        private static readonly Color AmberAccent = Color.FromArgb(206, 125, 54);
        private static readonly Color DangerRed = Color.FromArgb(175, 56, 56);
        private static readonly Color TextPrimary = Color.FromArgb(26, 36, 36);
        private static readonly Color TextMuted = Color.FromArgb(95, 110, 108);
        private static readonly Color LogTextDefault = Color.FromArgb(230, 236, 234);
        private static readonly Color LogTextInfo = Color.FromArgb(92, 196, 184);
        private static readonly Color LogTextWarn = Color.FromArgb(234, 165, 92);
        private static readonly Color LogTextError = Color.FromArgb(242, 118, 118);

        private static readonly Regex AnsiRegex = new Regex(@"\x1B\[[0-9;]*[A-Za-z]", RegexOptions.Compiled);

        private readonly bool _isReleaseBundle;
        private readonly string _appRoot;
        private readonly string _backendDir;
        private readonly string _frontendDir;
        private readonly string _releaseBinaryPath;
        private readonly string _releaseDistDir;
        private readonly HttpClient _http;
        private readonly float _dpiScale;

        private Process _backendProc;
        private Process _frontendProc;
        private Process _toolProc;
        private bool _pollInFlight;
        private bool _stackBusy;

        private Label _lblDbStatus;
        private Label _lblBackendStatus;
        private Label _lblFrontendStatus;
        private Label _lblActiveJob;

        private RadioButton _rbDevMode;
        private RadioButton _rbReleaseMode;
        private CheckBox _chkMigrate;
        private CheckBox _chkBootstrap;
        private CheckBox _chkSeedDemo;

        private Button _btnStartAll;
        private Button _btnStopAll;
        private Button _btnOpenApp;
        private Button _btnCancelJob;

        private TabControl _logTabs;
        private RichTextBox _logSystem;
        private RichTextBox _logBackend;
        private RichTextBox _logFrontend;
        private RichTextBox _logTools;

        private Timer _pollTimer;

        public ControlPanelForm()
        {
            ResolveAppLayout(out _isReleaseBundle, out _appRoot);
            _backendDir = Path.Combine(_appRoot, "backend");
            _frontendDir = Path.Combine(_appRoot, "frontend");
            _releaseBinaryPath = Path.Combine(_appRoot, "penelope-backend.exe");
            _releaseDistDir = Path.Combine(_appRoot, "dist");

            _http = new HttpClient();
            _http.Timeout = TimeSpan.FromMilliseconds(1500);

            using (Graphics g = CreateGraphics())
            {
                _dpiScale = g.DpiX / 96.0f;
                if (_dpiScale < 1.0f) _dpiScale = 1.0f;
            }

            InitializeLayout();
            Load += OnFormLoad;
            FormClosing += OnFormClosing;
        }

        private int S(int px)
        {
            return (int)Math.Round(px * _dpiScale);
        }

        // auto-detect whether we are inside a pre-built release archive or a source repository checkout
        private static void ResolveAppLayout(out bool isReleaseBundle, out string appRoot)
        {
            string exeDir = Path.GetDirectoryName(Application.ExecutablePath);
            if (string.IsNullOrEmpty(exeDir))
            {
                exeDir = Directory.GetCurrentDirectory();
            }
            ResolveAppLayoutForDir(exeDir, out isReleaseBundle, out appRoot);
        }

        internal static void ResolveAppLayoutForDir(string startDir, out bool isReleaseBundle, out string appRoot)
        {
            string exeDir = string.IsNullOrWhiteSpace(startDir) ? Directory.GetCurrentDirectory() : Path.GetFullPath(startDir);

            if (File.Exists(Path.Combine(exeDir, "penelope-backend.exe")) &&
                File.Exists(Path.Combine(exeDir, "dist", "index.html")))
            {
                isReleaseBundle = true;
                appRoot = exeDir;
                return;
            }

            if (IsSourceRepoDir(exeDir))
            {
                isReleaseBundle = false;
                appRoot = exeDir;
                return;
            }

            string nestedRepo = Path.Combine(exeDir, "[Penelope]");
            if (IsSourceRepoDir(nestedRepo))
            {
                isReleaseBundle = false;
                appRoot = nestedRepo;
                return;
            }

            DirectoryInfo parent = Directory.GetParent(exeDir);
            while (parent != null)
            {
                if (IsSourceRepoDir(parent.FullName))
                {
                    isReleaseBundle = false;
                    appRoot = parent.FullName;
                    return;
                }
                string parentNested = Path.Combine(parent.FullName, "[Penelope]");
                if (IsSourceRepoDir(parentNested))
                {
                    isReleaseBundle = false;
                    appRoot = parentNested;
                    return;
                }
                parent = parent.Parent;
            }

            isReleaseBundle = false;
            appRoot = exeDir;
        }

        private static bool IsSourceRepoDir(string dir)
        {
            return File.Exists(Path.Combine(dir, "backend", "Cargo.toml")) &&
                   File.Exists(Path.Combine(dir, "frontend", "package.json"));
        }

        private bool IsSingleServerMode()
        {
            return _isReleaseBundle || (_rbReleaseMode != null && _rbReleaseMode.Checked);
        }

        private void InitializeLayout()
        {
            AutoScaleMode = AutoScaleMode.None;
            Text = "Penelope Control Panel";
            Size = new Size(S(1280), S(820));
            MinimumSize = new Size(S(1040), S(680));
            StartPosition = FormStartPosition.CenterScreen;
            WindowState = FormWindowState.Maximized;
            BackColor = BgPage;
            ForeColor = TextPrimary;
            Font = new Font("Segoe UI", 9.5f, FontStyle.Regular);

            try
            {
                Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            }
            catch
            {
                // fallback to default form icon
            }

            // top header bar
            Panel header = new Panel();
            header.Dock = DockStyle.Top;
            header.Height = S(66);
            header.BackColor = BgHeader;
            header.Padding = new Padding(S(16), S(10), S(16), S(10));

            Label lblTitle = new Label();
            lblTitle.Text = "Penelope Control Panel";
            lblTitle.UseMnemonic = false;
            lblTitle.ForeColor = Color.White;
            lblTitle.Font = new Font("Segoe UI Semibold", 13.5f, FontStyle.Bold);
            lblTitle.AutoSize = true;
            lblTitle.Location = new Point(S(16), S(10));
            header.Controls.Add(lblTitle);

            Label lblSub = new Label();
            lblSub.Text = _isReleaseBundle
                ? AppVersion + "  |  Self-Hosted Release Control Panel"
                : AppVersion + "  |  Local Stack & Test Runner";
            lblSub.UseMnemonic = false;
            lblSub.ForeColor = BorderMist;
            lblSub.Font = new Font("Segoe UI", 8.5f, FontStyle.Regular);
            lblSub.AutoSize = true;
            lblSub.Location = new Point(S(18), S(38));
            header.Controls.Add(lblSub);

            FlowLayoutPanel statusFlow = new FlowLayoutPanel();
            statusFlow.Dock = DockStyle.Right;
            statusFlow.AutoSize = true;
            statusFlow.FlowDirection = FlowDirection.LeftToRight;
            statusFlow.WrapContents = false;
            statusFlow.Padding = new Padding(0, S(8), 0, 0);

            _lblDbStatus = CreateStatusPill("Postgres: checking...");
            _lblBackendStatus = CreateStatusPill(_isReleaseBundle ? "Penelope :8080: checking..." : "Backend :8080: checking...");
            _lblFrontendStatus = CreateStatusPill("Frontend: checking...");

            statusFlow.Controls.Add(_lblDbStatus);
            statusFlow.Controls.Add(_lblBackendStatus);
            if (!_isReleaseBundle)
            {
                statusFlow.Controls.Add(_lblFrontendStatus);
            }
            header.Controls.Add(statusFlow);

            // control deck bar
            Panel deck = new Panel();
            deck.Dock = DockStyle.Top;
            deck.Height = S(92);
            deck.BackColor = BgCard;
            deck.Padding = new Padding(S(14), S(8), S(14), S(8));
            deck.Paint += DrawBottomBorder;

            FlowLayoutPanel modeRow = new FlowLayoutPanel();
            modeRow.Dock = DockStyle.Top;
            modeRow.Height = S(32);
            modeRow.FlowDirection = FlowDirection.LeftToRight;
            modeRow.WrapContents = false;

            if (!_isReleaseBundle)
            {
                Label lblMode = new Label();
                lblMode.Text = "Mode:";
                lblMode.UseMnemonic = false;
                lblMode.Font = new Font("Segoe UI Semibold", 9f, FontStyle.Bold);
                lblMode.AutoSize = true;
                lblMode.Margin = new Padding(0, S(5), S(8), 0);
                modeRow.Controls.Add(lblMode);

                _rbDevMode = new RadioButton();
                _rbDevMode.Text = "Dev (Vite :5173 + Rust :8080)";
                _rbDevMode.UseMnemonic = false;
                _rbDevMode.AutoSize = true;
                _rbDevMode.Checked = true;
                _rbDevMode.Margin = new Padding(0, S(3), S(14), 0);
                _rbDevMode.CheckedChanged += delegate { UpdateOpenButtonLabel(); };
                modeRow.Controls.Add(_rbDevMode);

                _rbReleaseMode = new RadioButton();
                _rbReleaseMode.Text = "Release (Single-Server Rust :8080 + dist/)";
                _rbReleaseMode.UseMnemonic = false;
                _rbReleaseMode.AutoSize = true;
                _rbReleaseMode.Margin = new Padding(0, S(3), S(24), 0);
                _rbReleaseMode.CheckedChanged += delegate { UpdateOpenButtonLabel(); };
                modeRow.Controls.Add(_rbReleaseMode);
            }
            else
            {
                Label lblFlags = new Label();
                lblFlags.Text = "Startup options:";
                lblFlags.UseMnemonic = false;
                lblFlags.Font = new Font("Segoe UI Semibold", 9f, FontStyle.Bold);
                lblFlags.AutoSize = true;
                lblFlags.Margin = new Padding(0, S(5), S(12), 0);
                modeRow.Controls.Add(lblFlags);
            }

            _chkMigrate = new CheckBox();
            _chkMigrate.Text = "Auto-migrate DB";
            _chkMigrate.UseMnemonic = false;
            _chkMigrate.AutoSize = true;
            _chkMigrate.Checked = true;
            _chkMigrate.Margin = new Padding(0, S(3), S(12), 0);
            modeRow.Controls.Add(_chkMigrate);

            _chkBootstrap = new CheckBox();
            _chkBootstrap.Text = "Bootstrap admin";
            _chkBootstrap.UseMnemonic = false;
            _chkBootstrap.AutoSize = true;
            _chkBootstrap.Checked = true;
            _chkBootstrap.Margin = new Padding(0, S(3), S(12), 0);
            modeRow.Controls.Add(_chkBootstrap);

            _chkSeedDemo = new CheckBox();
            _chkSeedDemo.Text = "Seed demo warehouse";
            _chkSeedDemo.UseMnemonic = false;
            _chkSeedDemo.AutoSize = true;
            _chkSeedDemo.Checked = false;
            _chkSeedDemo.Margin = new Padding(0, S(3), 0, 0);
            modeRow.Controls.Add(_chkSeedDemo);

            FlowLayoutPanel actionRow = new FlowLayoutPanel();
            actionRow.Dock = DockStyle.Bottom;
            actionRow.Height = S(40);
            actionRow.FlowDirection = FlowDirection.LeftToRight;
            actionRow.WrapContents = false;

            _btnStartAll = CreateButton("Start All", TealPrimary, Color.White, 118, 32);
            _btnStartAll.Click += async delegate { await StartAllAsync(); };
            actionRow.Controls.Add(_btnStartAll);

            _btnStopAll = CreateButton(_isReleaseBundle ? "Stop Server" : "Stop Stack", DangerRed, Color.White, 112, 32);
            _btnStopAll.Click += delegate { StopAllManagedServices(); };
            actionRow.Controls.Add(_btnStopAll);

            _btnOpenApp = CreateButton(_isReleaseBundle ? "Open App (:8080)" : "Open App (:5173)", TealDark, Color.White, 152, 32);
            _btnOpenApp.Click += delegate { OpenAppInBrowser(); };
            actionRow.Controls.Add(_btnOpenApp);

            Button btnInitEnv = CreateButton("Init .env (Secrets)", AmberAccent, Color.White, 154, 32);
            btnInitEnv.Click += delegate { InitializeEnvFile(); };
            actionRow.Controls.Add(btnInitEnv);

            Button btnOpenEnv = CreateButton("Edit .env", BgPage, TextPrimary, 96, 32);
            btnOpenEnv.Click += delegate { OpenEnvFile(); };
            actionRow.Controls.Add(btnOpenEnv);

            Button btnRefresh = CreateButton("Refresh Status", BgPage, TextPrimary, 122, 32);
            btnRefresh.Click += async delegate { await PollStatusAsync(); };
            actionRow.Controls.Add(btnRefresh);

            _lblActiveJob = new Label();
            _lblActiveJob.Text = "Idle";
            _lblActiveJob.UseMnemonic = false;
            _lblActiveJob.ForeColor = TextMuted;
            _lblActiveJob.AutoSize = true;
            _lblActiveJob.Margin = new Padding(S(14), S(8), 0, 0);
            actionRow.Controls.Add(_lblActiveJob);

            deck.Controls.Add(modeRow);
            deck.Controls.Add(actionRow);

            // main body: fixed-width dpi-scaled sidebar + full-width live log console
            Panel mainBody = new Panel();
            mainBody.Dock = DockStyle.Fill;
            mainBody.BackColor = BgPage;

            Panel sidebarHost = new Panel();
            sidebarHost.Dock = DockStyle.Left;
            sidebarHost.Width = S(306);
            sidebarHost.BackColor = BgPage;
            sidebarHost.Padding = new Padding(S(8), S(8), S(2), S(8));
            sidebarHost.Paint += DrawRightBorder;

            FlowLayoutPanel sidebar = new FlowLayoutPanel();
            sidebar.Dock = DockStyle.Fill;
            sidebar.FlowDirection = FlowDirection.TopDown;
            sidebar.WrapContents = false;
            sidebar.AutoScroll = true;
            sidebar.Padding = new Padding(S(2), S(2), S(6), S(8));
            sidebar.BackColor = BgPage;

            sidebar.Controls.Add(BuildSectionCard("PostgreSQL 16 (Docker)", new Control[]
            {
                MakeSideButton("Start Postgres", TealPrimary, Color.White, async delegate { await StartPostgresAsync(); }),
                MakeSideButton("Stop Postgres", BgPage, TextPrimary, async delegate { await RunOneShotAsync("Stop Postgres", "docker", "compose stop", _appRoot, _logTools, false); }),
                MakeSideButton("Reset DB Volume (Wipe)", AmberAccent, Color.White, async delegate { await ResetDbVolumeAsync(); }),
                MakeSideButton("Launch Docker Desktop", BgPage, TextPrimary, delegate { LaunchDockerDesktop(); })
            }));

            if (_isReleaseBundle)
            {
                sidebar.Controls.Add(BuildSectionCard("Penelope Server (:8080)", new Control[]
                {
                    MakeSideButton("Start Penelope Server", TealPrimary, Color.White, async delegate { await StartBackendAsync(); }),
                    MakeSideButton("Stop Penelope Server", BgPage, TextPrimary, delegate { StopBackend(); })
                }));

                sidebar.Controls.Add(BuildSectionCard("Configuration", new Control[]
                {
                    MakeSideButton("Initialize .env (Auto-Secrets)", AmberAccent, Color.White, delegate { InitializeEnvFile(); }),
                    MakeSideButton("Rotate Encryption Key", BgPage, TextPrimary, delegate { RotateEncryptionKeyInteractive(); }),
                    MakeSideButton("Open .env in Notepad", BgPage, TextPrimary, delegate { OpenEnvFile(); }),
                    MakeSideButton("Open Install Folder", BgPage, TextPrimary, delegate { OpenAppFolder(); })
                }));
            }
            else
            {
                sidebar.Controls.Add(BuildSectionCard("Backend (Rust / Axum)", new Control[]
                {
                    MakeSideButton("Start Backend", TealPrimary, Color.White, async delegate { await StartBackendAsync(); }),
                    MakeSideButton("Stop Backend", BgPage, TextPrimary, delegate { StopBackend(); }),
                    MakeSideButton("Build Release (--locked)", BgPage, TextPrimary, async delegate { await RunToolJobAsync("Cargo Build Release", "cargo", "build --release --locked", _backendDir); })
                }));

                sidebar.Controls.Add(BuildSectionCard("Frontend (React + Vite)", new Control[]
                {
                    MakeSideButton("Start Vite Dev Server", TealPrimary, Color.White, delegate { StartFrontend(); }),
                    MakeSideButton("Stop Frontend", BgPage, TextPrimary, delegate { StopFrontend(); }),
                    MakeSideButton("Build Production Dist", BgPage, TextPrimary, async delegate { await RunToolJobAsync("Frontend Build", "npm.cmd", "run build", _frontendDir); })
                }));

                _btnCancelJob = MakeSideButton("Cancel Running Job", DangerRed, Color.White, delegate { CancelToolJob(); });
                _btnCancelJob.Enabled = false;

                List<Control> testButtons = new List<Control>();
                testButtons.Add(MakeSideButton("Run Full Suite (-Suite full)", TealPrimary, Color.White, async delegate { await RunTestSuiteAsync("Full Test Suite", "-Suite full"); }));
                testButtons.Add(MakeSideButton("Run Backend Suite", BgPage, TextPrimary, async delegate { await RunTestSuiteAsync("Backend Test Suite", "-Suite backend"); }));
                testButtons.Add(MakeSideButton("Run Frontend Suite", BgPage, TextPrimary, async delegate { await RunTestSuiteAsync("Frontend Test Suite", "-Suite frontend"); }));

                // add local extra verification buttons only when optional local scripts exist
                if (Directory.Exists(Path.Combine(_appRoot, "unit_test", ".private_tests")))
                {
                    testButtons.Add(MakeSideButton("Run Local Security Checks", TealDark, Color.White, async delegate { await RunTestSuiteAsync("Local Security Suite", "-Suite backend -Private"); }));
                }
                if (File.Exists(Path.Combine(_appRoot, "scripts", "check-oxfords.mjs")))
                {
                    testButtons.Add(MakeSideButton("Run UI Style Check (--strict)", BgPage, TextPrimary, async delegate { await RunToolJobAsync("UI Style Check", "node", "scripts/check-oxfords.mjs frontend/src frontend/index.html --strict", _appRoot); }));
                }

                testButtons.Add(MakeSideButton("Run npm audit", BgPage, TextPrimary, async delegate { await RunToolJobAsync("npm audit", "npm.cmd", "audit", _frontendDir); }));
                testButtons.Add(_btnCancelJob);
                testButtons.Add(MakeSideButton("Open Test Reports Folder", BgPage, TextPrimary, delegate { OpenReportsFolder(); }));

                sidebar.Controls.Add(BuildSectionCard("Tests & Quality Gates", testButtons.ToArray()));
            }

            sidebarHost.Controls.Add(sidebar);

            // right side: log tabs + toolbar
            Panel logContainer = new Panel();
            logContainer.Dock = DockStyle.Fill;
            logContainer.Padding = new Padding(S(10), S(8), S(10), S(8));
            logContainer.BackColor = BgPage;

            Panel logToolbar = new Panel();
            logToolbar.Dock = DockStyle.Bottom;
            logToolbar.Height = S(38);
            logToolbar.Padding = new Padding(0, S(6), 0, 0);

            Button btnClear = CreateButton("Clear Active Tab", BgCard, TextPrimary, 128, 30);
            btnClear.Dock = DockStyle.Right;
            btnClear.Click += delegate { ClearActiveLogTab(); };

            Button btnCopy = CreateButton("Copy Active Log", BgCard, TextPrimary, 128, 30);
            btnCopy.Dock = DockStyle.Right;
            btnCopy.Click += delegate { CopyActiveLogTab(); };

            Label lblRepo = new Label();
            lblRepo.Text = (_isReleaseBundle ? "Release dir: " : "Repo: ") + _appRoot;
            lblRepo.UseMnemonic = false;
            lblRepo.ForeColor = TextMuted;
            lblRepo.AutoSize = true;
            lblRepo.Location = new Point(S(2), S(10));

            logToolbar.Controls.Add(lblRepo);
            logToolbar.Controls.Add(btnCopy);
            logToolbar.Controls.Add(btnClear);

            _logTabs = new TabControl();
            _logTabs.Dock = DockStyle.Fill;

            _logSystem = CreateLogBox();
            _logBackend = CreateLogBox();
            _logFrontend = CreateLogBox();
            _logTools = CreateLogBox();

            _logTabs.TabPages.Add(CreateLogPage("System", _logSystem));
            _logTabs.TabPages.Add(CreateLogPage(_isReleaseBundle ? "Server" : "Backend", _logBackend));
            if (!_isReleaseBundle)
            {
                _logTabs.TabPages.Add(CreateLogPage("Frontend", _logFrontend));
            }
            _logTabs.TabPages.Add(CreateLogPage(_isReleaseBundle ? "Docker & Tools" : "Tests & Tools", _logTools));

            logContainer.Controls.Add(_logTabs);
            logContainer.Controls.Add(logToolbar);

            mainBody.Controls.Add(logContainer);
            mainBody.Controls.Add(sidebarHost);

            Controls.Add(mainBody);
            Controls.Add(deck);
            Controls.Add(header);

            _pollTimer = new Timer();
            _pollTimer.Interval = 3000;
            _pollTimer.Tick += async delegate { await PollStatusAsync(); };
        }

        private void DrawBottomBorder(object sender, PaintEventArgs e)
        {
            Control ctrl = sender as Control;
            if (ctrl == null) return;
            using (Pen p = new Pen(BorderMist, 1))
            {
                e.Graphics.DrawLine(p, 0, ctrl.Height - 1, ctrl.Width, ctrl.Height - 1);
            }
        }

        private void DrawRightBorder(object sender, PaintEventArgs e)
        {
            Control ctrl = sender as Control;
            if (ctrl == null) return;
            using (Pen p = new Pen(BorderMist, 1))
            {
                e.Graphics.DrawLine(p, ctrl.Width - 1, 0, ctrl.Width - 1, ctrl.Height);
            }
        }

        private Label CreateStatusPill(string text)
        {
            Label lbl = new Label();
            lbl.Text = text;
            lbl.UseMnemonic = false;
            lbl.AutoSize = true;
            lbl.ForeColor = Color.White;
            lbl.BackColor = Color.FromArgb(62, 76, 76);
            lbl.Font = new Font("Segoe UI Semibold", 8.5f, FontStyle.Bold);
            lbl.Padding = new Padding(S(10), S(5), S(10), S(5));
            lbl.Margin = new Padding(S(6), 0, 0, 0);
            return lbl;
        }

        private Button CreateButton(string text, Color bg, Color fg, int width, int height)
        {
            Button btn = new Button();
            btn.Text = text;
            btn.UseMnemonic = false;
            btn.BackColor = bg;
            btn.ForeColor = fg;
            btn.FlatStyle = FlatStyle.Flat;
            btn.FlatAppearance.BorderColor = BorderMist;
            btn.FlatAppearance.BorderSize = (bg == BgPage || bg == BgCard) ? 1 : 0;
            btn.Font = new Font("Segoe UI Semibold", 9f, FontStyle.Bold);
            btn.Size = new Size(S(width), S(height));
            btn.Margin = new Padding(0, 0, S(8), 0);
            btn.Cursor = Cursors.Hand;
            return btn;
        }

        private Button MakeSideButton(string text, Color bg, Color fg, EventHandler onClick)
        {
            Button btn = CreateButton(text, bg, fg, 242, 32);
            btn.Margin = new Padding(0, 0, 0, S(6));
            btn.TextAlign = ContentAlignment.MiddleLeft;
            btn.Padding = new Padding(S(8), 0, 0, 0);
            btn.Click += onClick;
            return btn;
        }

        private Panel BuildSectionCard(string title, Control[] buttons)
        {
            Panel card = new Panel();
            card.BackColor = BgCard;
            card.Width = S(264);
            card.Padding = new Padding(S(10), S(8), S(10), S(6));
            card.Margin = new Padding(0, 0, 0, S(10));
            card.BorderStyle = BorderStyle.FixedSingle;

            Label lbl = new Label();
            lbl.Text = title;
            lbl.UseMnemonic = false;
            lbl.ForeColor = TealDark;
            lbl.Font = new Font("Segoe UI Semibold", 9f, FontStyle.Bold);
            lbl.AutoSize = true;
            lbl.Location = new Point(S(10), S(8));
            card.Controls.Add(lbl);

            int y = S(34);
            foreach (Control c in buttons)
            {
                c.Location = new Point(S(10), y);
                card.Controls.Add(c);
                y += c.Height + S(6);
            }
            card.Height = y + S(6);
            return card;
        }

        private RichTextBox CreateLogBox()
        {
            RichTextBox box = new RichTextBox();
            box.Dock = DockStyle.Fill;
            box.ReadOnly = true;
            box.BorderStyle = BorderStyle.None;
            box.BackColor = BgTerminal;
            box.ForeColor = LogTextDefault;
            box.Font = new Font("Consolas", 9.5f, FontStyle.Regular);
            box.WordWrap = false;
            box.HideSelection = false;
            return box;
        }

        private TabPage CreateLogPage(string title, RichTextBox box)
        {
            TabPage page = new TabPage(title);
            page.BackColor = BgTerminal;
            page.Controls.Add(box);
            return page;
        }

        private async void OnFormLoad(object sender, EventArgs e)
        {
            AppendLog(_logSystem, "Penelope Control Panel " + AppVersion + " initialized.", LogTextInfo);
            AppendLog(_logSystem, "Layout: " + (_isReleaseBundle ? "Pre-Built Release Bundle" : "Source Repository") + " (" + _appRoot + ")", LogTextDefault);

            string envPath = Path.Combine(_appRoot, ".env");
            if (!File.Exists(envPath))
            {
                AppendLog(_logSystem, "WARN: .env not found. Click 'Init .env (Secrets)' to generate a ready-to-run configuration.", LogTextWarn);
            }
            else if (File.ReadAllText(envPath).Contains("CHANGE_ME_"))
            {
                AppendLog(_logSystem, "WARN: .env still contains CHANGE_ME_ placeholders. Click 'Init .env (Secrets)' to replace them.", LogTextWarn);
            }

            _pollTimer.Start();
            await PollStatusAsync();
        }

        private void OnFormClosing(object sender, FormClosingEventArgs e)
        {
            bool anyRunning = IsProcessAlive(_backendProc) || IsProcessAlive(_frontendProc) || IsProcessAlive(_toolProc);
            if (anyRunning)
            {
                DialogResult res = MessageBox.Show(
                    "Penelope server or a background job is still running.\n\nStop them and close Penelope Control Panel?\n(PostgreSQL Docker container will stay running.)",
                    "Confirm Exit",
                    MessageBoxButtons.YesNo,
                    MessageBoxIcon.Question);
                if (res != DialogResult.Yes)
                {
                    e.Cancel = true;
                    return;
                }
            }
            _pollTimer.Stop();
            KillProcessTree(_backendProc, "Backend");
            KillProcessTree(_frontendProc, "Frontend");
            KillProcessTree(_toolProc, "Tool Job");
            _http.Dispose();
        }

        private void UpdateOpenButtonLabel()
        {
            _btnOpenApp.Text = IsSingleServerMode() ? "Open App (:8080)" : "Open App (:5173)";
        }

        private static string RandomHex(int byteCount)
        {
            byte[] bytes = new byte[byteCount];
            using (RNGCryptoServiceProvider rng = new RNGCryptoServiceProvider())
            {
                rng.GetBytes(bytes);
            }
            StringBuilder sb = new StringBuilder(byteCount * 2);
            for (int i = 0; i < bytes.Length; i++)
            {
                sb.Append(bytes[i].ToString("x2"));
            }
            return sb.ToString();
        }

        internal static string CreateEnvBackup(string envPath)
        {
            string stamp = DateTime.Now.ToString("yyyyMMdd_HHmmss");
            string dir = Path.GetDirectoryName(envPath);
            string baseName = ".env.bak." + stamp;
            string backupPath = Path.Combine(dir, baseName);
            int seq = 1;
            while (File.Exists(backupPath))
            {
                backupPath = Path.Combine(dir, baseName + "_" + seq);
                seq++;
            }
            File.Copy(envPath, backupPath, false);
            return backupPath;
        }

        internal static bool InitEnvFileCore(
            string appRoot,
            bool isReleaseBundle,
            bool overwriteConfigured,
            out string adminPass,
            out string backupPath,
            out string errorMsg)
        {
            adminPass = null;
            backupPath = null;
            errorMsg = null;

            string samplePath = Path.Combine(appRoot, ".sample_env.env");
            string envPath = Path.Combine(appRoot, ".env");

            if (!File.Exists(samplePath))
            {
                errorMsg = "Could not find .sample_env.env in " + appRoot;
                return false;
            }

            string sourceContent;
            if (File.Exists(envPath))
            {
                string existing = File.ReadAllText(envPath, Encoding.UTF8);
                if (existing.Contains("CHANGE_ME_"))
                {
                    backupPath = CreateEnvBackup(envPath);
                    sourceContent = existing;
                }
                else if (overwriteConfigured)
                {
                    backupPath = CreateEnvBackup(envPath);
                    sourceContent = File.ReadAllText(samplePath, Encoding.UTF8);
                }
                else
                {
                    errorMsg = ".env is already configured.";
                    return false;
                }
            }
            else
            {
                sourceContent = File.ReadAllText(samplePath, Encoding.UTF8);
            }

            string pgBoot = RandomHex(16);
            string pgOwner = RandomHex(16);
            string pgApp = RandomHex(16);
            string sessionSecret = RandomHex(32);
            string encKey = RandomHex(32);
            string generatedAdminPass = "Pen-" + RandomHex(8);

            if (sourceContent.Contains("CHANGE_ME_MIN_12_CHAR_ADMIN_PASS"))
            {
                adminPass = generatedAdminPass;
            }

            string updated = sourceContent
                .Replace("CHANGE_ME_BOOTSTRAP_PASSWORD", pgBoot)
                .Replace("CHANGE_ME_OWNER_PASSWORD", pgOwner)
                .Replace("CHANGE_ME_APP_PASSWORD", pgApp)
                .Replace("CHANGE_ME_GENERATE_64_CHAR_SECRET_WITH_OPENSSL_RAND_HEX_32", sessionSecret)
                .Replace("CHANGE_ME_GENERATE_64_HEX_CHAR_KEY_WITH_OPENSSL_RAND_HEX_32", encKey)
                .Replace("CHANGE_ME_MIN_12_CHAR_ADMIN_PASS", generatedAdminPass);

            if (isReleaseBundle)
            {
                updated = updated
                    .Replace("# FRONTEND_DIST_DIR=./dist", "FRONTEND_DIST_DIR=./dist")
                    .Replace("RUN_MIGRATIONS_ON_STARTUP=false", "RUN_MIGRATIONS_ON_STARTUP=true")
                    .Replace("BOOTSTRAP_INITIAL_ADMIN=false", "BOOTSTRAP_INITIAL_ADMIN=true");
            }

            // write utf-8 without bom so dotenvy parses line 1 cleanly
            File.WriteAllText(envPath, updated, new UTF8Encoding(false));
            return true;
        }

        internal static bool RotateEncryptionKeyCore(
            string appRoot,
            out int newKeyId,
            out string backupPath,
            out string errorMsg)
        {
            newKeyId = 0;
            backupPath = null;
            errorMsg = null;

            string envPath = Path.Combine(appRoot, ".env");
            if (!File.Exists(envPath))
            {
                errorMsg = ".env does not exist yet. Run Init .env first.";
                return false;
            }

            string raw = File.ReadAllText(envPath, Encoding.UTF8);
            if (raw.Contains("CHANGE_ME_GENERATE_64_HEX_CHAR_KEY_WITH_OPENSSL_RAND_HEX_32"))
            {
                errorMsg = "PENELOPE_ENCRYPTION_KEYS still contains a placeholder. Run Init .env first.";
                return false;
            }

            string lineEnding = raw.Contains("\r\n") ? "\r\n" : "\n";
            string[] lines = raw.Replace("\r\n", "\n").Split('\n');
            int keysLineIdx = -1;
            int activeLineIdx = -1;
            string existingKeys = string.Empty;

            for (int i = 0; i < lines.Length; i++)
            {
                string trimmed = lines[i].Trim();
                if (trimmed.StartsWith("PENELOPE_ENCRYPTION_KEYS=", StringComparison.Ordinal))
                {
                    keysLineIdx = i;
                    existingKeys = trimmed.Substring("PENELOPE_ENCRYPTION_KEYS=".Length).Trim();
                }
                else if (trimmed.StartsWith("PENELOPE_ACTIVE_KEY_ID=", StringComparison.Ordinal))
                {
                    activeLineIdx = i;
                }
            }

            if (keysLineIdx < 0 || string.IsNullOrWhiteSpace(existingKeys))
            {
                errorMsg = "Could not find PENELOPE_ENCRYPTION_KEYS in .env.";
                return false;
            }

            int maxId = 0;
            string[] entries = existingKeys.Split(new char[] { ',' }, StringSplitOptions.RemoveEmptyEntries);
            for (int i = 0; i < entries.Length; i++)
            {
                string entry = entries[i].Trim();
                int colon = entry.IndexOf(':');
                if (colon <= 0)
                {
                    errorMsg = "Invalid PENELOPE_ENCRYPTION_KEYS entry: " + entry;
                    return false;
                }
                int id;
                if (!int.TryParse(entry.Substring(0, colon).Trim(), out id) || id <= 0)
                {
                    errorMsg = "Invalid encryption key id in .env: " + entry.Substring(0, colon);
                    return false;
                }
                if (id > maxId) maxId = id;
            }

            newKeyId = maxId + 1;
            string nextKey = RandomHex(32);

            backupPath = CreateEnvBackup(envPath);
            lines[keysLineIdx] = "PENELOPE_ENCRYPTION_KEYS=" + existingKeys + "," + newKeyId + ":" + nextKey;
            if (activeLineIdx >= 0)
            {
                lines[activeLineIdx] = "PENELOPE_ACTIVE_KEY_ID=" + newKeyId;
            }
            else
            {
                List<string> updatedList = new List<string>(lines);
                updatedList.Insert(keysLineIdx, "PENELOPE_ACTIVE_KEY_ID=" + newKeyId);
                lines = updatedList.ToArray();
            }

            File.WriteAllText(envPath, string.Join(lineEnding, lines), new UTF8Encoding(false));
            return true;
        }

        internal static int RunSelfTest(string targetDir)
        {
            StringBuilder log = new StringBuilder();
            string logPath = Path.Combine(string.IsNullOrWhiteSpace(targetDir) ? Directory.GetCurrentDirectory() : targetDir, "panel-selftest.log");
            try
            {
                bool isBundle;
                string root;
                ResolveAppLayoutForDir(targetDir, out isBundle, out root);
                log.AppendLine("layout=" + (isBundle ? "release_bundle" : "source_repo") + " root=" + root);

                string samplePath = Path.Combine(root, ".sample_env.env");
                if (!File.Exists(samplePath))
                {
                    log.AppendLine("FAIL: .sample_env.env missing at " + samplePath);
                    File.WriteAllText(logPath, log.ToString(), new UTF8Encoding(false));
                    return 1;
                }

                string tempWork = Path.Combine(Path.GetTempPath(), "penelope_panel_selftest_" + RandomHex(6));
                Directory.CreateDirectory(tempWork);
                try
                {
                    File.Copy(samplePath, Path.Combine(tempWork, ".sample_env.env"), true);
                    string adminPass;
                    string backupPath;
                    string err;
                    if (!InitEnvFileCore(tempWork, isBundle, false, out adminPass, out backupPath, out err))
                    {
                        log.AppendLine("FAIL: init env failed: " + err);
                        File.WriteAllText(logPath, log.ToString(), new UTF8Encoding(false));
                        return 1;
                    }

                    string envPath = Path.Combine(tempWork, ".env");
                    string envText = File.ReadAllText(envPath, Encoding.UTF8);
                    if (envText.Contains("CHANGE_ME_") || string.IsNullOrEmpty(adminPass))
                    {
                        log.AppendLine("FAIL: generated .env still has placeholders or missing admin pass");
                        File.WriteAllText(logPath, log.ToString(), new UTF8Encoding(false));
                        return 1;
                    }

                    // verify existing configured .env is not silently overwritten
                    string dummyPass;
                    string dummyBackup;
                    string refusedErr;
                    if (InitEnvFileCore(tempWork, isBundle, false, out dummyPass, out dummyBackup, out refusedErr))
                    {
                        log.AppendLine("FAIL: second init unexpectedly overwrote configured .env");
                        File.WriteAllText(logPath, log.ToString(), new UTF8Encoding(false));
                        return 1;
                    }

                    // record original db password and key 1 (normalize crlf for windows git checkouts)
                    string normEnv = envText.Replace("\r\n", "\n");
                    Match appPwMatch = Regex.Match(normEnv, @"^POSTGRES_APP_PASSWORD=(.+)$", RegexOptions.Multiline);
                    Match key1Match = Regex.Match(normEnv, @"^PENELOPE_ENCRYPTION_KEYS=(1:[0-9a-f]{64})$", RegexOptions.Multiline);
                    if (!appPwMatch.Success || !key1Match.Success)
                    {
                        log.AppendLine("FAIL: could not parse generated app password or key 1");
                        File.WriteAllText(logPath, log.ToString(), new UTF8Encoding(false));
                        return 1;
                    }
                    string origAppPw = appPwMatch.Groups[1].Value.Trim();
                    string origKey1 = key1Match.Groups[1].Value.Trim();
                    File.AppendAllText(envPath, Environment.NewLine + "CUSTOM_SENTINEL=keep_me" + Environment.NewLine, new UTF8Encoding(false));

                    int nextId;
                    string rotBackup;
                    string rotErr;
                    if (!RotateEncryptionKeyCore(tempWork, out nextId, out rotBackup, out rotErr))
                    {
                        log.AppendLine("FAIL: rotate key failed: " + rotErr);
                        File.WriteAllText(logPath, log.ToString(), new UTF8Encoding(false));
                        return 1;
                    }
                    if (nextId != 2 || string.IsNullOrEmpty(rotBackup) || !File.Exists(rotBackup))
                    {
                        log.AppendLine("FAIL: rotate key did not bump key id to 2 or write backup");
                        File.WriteAllText(logPath, log.ToString(), new UTF8Encoding(false));
                        return 1;
                    }

                    string normRotated = File.ReadAllText(envPath, Encoding.UTF8).Replace("\r\n", "\n");
                    if (!normRotated.Contains("PENELOPE_ACTIVE_KEY_ID=2") ||
                        !normRotated.Contains(origKey1 + ",2:") ||
                        !normRotated.Contains("POSTGRES_APP_PASSWORD=" + origAppPw) ||
                        !normRotated.Contains("CUSTOM_SENTINEL=keep_me"))
                    {
                        log.AppendLine("FAIL: rotate key did not preserve key 1, db password, or custom setting");
                        File.WriteAllText(logPath, log.ToString(), new UTF8Encoding(false));
                        return 1;
                    }
                    log.AppendLine("PASS: env init, overwrite protection, backup, and key rotation verified");

                    // verify RunSilentCommandAsync enforces timeout on a hung child process
                    Stopwatch sw = Stopwatch.StartNew();
                    CommandResult timeoutRes = RunSilentCommandAsync(
                        "ping.exe",
                        "-n 6 127.0.0.1",
                        tempWork,
                        600).GetAwaiter().GetResult();
                    sw.Stop();
                    if (timeoutRes.ExitCode == 0 || !string.Equals(timeoutRes.StdErr, "timeout", StringComparison.OrdinalIgnoreCase) || sw.ElapsedMilliseconds > 3500)
                    {
                        log.AppendLine("FAIL: process timeout check failed (exit=" + timeoutRes.ExitCode + ", err=" + timeoutRes.StdErr + ", ms=" + sw.ElapsedMilliseconds + ")");
                        File.WriteAllText(logPath, log.ToString(), new UTF8Encoding(false));
                        return 1;
                    }
                    log.AppendLine("PASS: process timeout enforced in " + sw.ElapsedMilliseconds + "ms");
                }
                finally
                {
                    try { Directory.Delete(tempWork, true); } catch { }
                }

                File.WriteAllText(logPath, log.ToString(), new UTF8Encoding(false));
                return 0;
            }
            catch (Exception ex)
            {
                try
                {
                    log.AppendLine("FAIL: unhandled exception: " + ex.ToString());
                    File.WriteAllText(logPath, log.ToString(), new UTF8Encoding(false));
                }
                catch { }
                return 1;
            }
        }

        private void RotateEncryptionKeyInteractive()
        {
            string envPath = Path.Combine(_appRoot, ".env");
            if (!File.Exists(envPath))
            {
                MessageBox.Show(".env does not exist yet. Click 'Init .env (Secrets)' first.", "Rotate Encryption Key", MessageBoxButtons.OK, MessageBoxIcon.Information);
                return;
            }

            DialogResult confirm = MessageBox.Show(
                "Add a new 256-bit AES-256-GCM encryption key and set it as PENELOPE_ACTIVE_KEY_ID?\n\n" +
                "All previous keys in PENELOPE_ENCRYPTION_KEYS will be preserved so existing encrypted notes remain readable. Database passwords will not be changed, and a timestamped backup of .env will be saved first.",
                "Rotate Encryption Key",
                MessageBoxButtons.YesNo,
                MessageBoxIcon.Question);
            if (confirm != DialogResult.Yes) return;

            int newKeyId;
            string backupPath;
            string err;
            if (!RotateEncryptionKeyCore(_appRoot, out newKeyId, out backupPath, out err))
            {
                AppendLog(_logSystem, "ERROR: " + err, LogTextError);
                MessageBox.Show(err, "Rotate Encryption Key", MessageBoxButtons.OK, MessageBoxIcon.Error);
                return;
            }

            AppendLog(_logSystem, "Rotated encryption key to key_id=" + newKeyId + " (backup saved to " + Path.GetFileName(backupPath) + ").", LogTextInfo);
            MessageBox.Show(
                "Added encryption key " + newKeyId + " and updated PENELOPE_ACTIVE_KEY_ID=" + newKeyId + ".\n\n" +
                "Previous keys were preserved and a backup was saved to:\n" + Path.GetFileName(backupPath) + "\n\n" +
                "Restart Penelope Server to activate the new key.",
                "Encryption Key Rotated",
                MessageBoxButtons.OK,
                MessageBoxIcon.Information);
        }

        private void InitializeEnvFile()
        {
            string samplePath = Path.Combine(_appRoot, ".sample_env.env");
            string envPath = Path.Combine(_appRoot, ".env");

            if (!File.Exists(samplePath))
            {
                AppendLog(_logSystem, "ERROR: .sample_env.env not found at " + samplePath, LogTextError);
                MessageBox.Show("Could not find .sample_env.env in " + _appRoot, "Init .env", MessageBoxButtons.OK, MessageBoxIcon.Error);
                return;
            }

            bool overwriteConfigured = false;
            if (File.Exists(envPath))
            {
                string existing = File.ReadAllText(envPath, Encoding.UTF8);
                if (existing.Contains("CHANGE_ME_"))
                {
                    DialogResult fillRes = MessageBox.Show(
                        ".env already exists and still has CHANGE_ME_ placeholders.\n\nBack up .env and replace only the remaining placeholders with newly generated cryptographic secrets?",
                        "Fill .env Placeholders",
                        MessageBoxButtons.YesNo,
                        MessageBoxIcon.Question);
                    if (fillRes != DialogResult.Yes) return;
                }
                else
                {
                    DialogResult choice = MessageBox.Show(
                        ".env is already configured.\n\n" +
                        "Regenerating all secrets on an existing installation can break database authentication (PostgreSQL roles are not updated automatically and require coordinated ALTER ROLE statements) and can permanently make existing encrypted product notes unreadable if previous PENELOPE_ENCRYPTION_KEYS are removed.\n\n" +
                        "Yes: Rotate the AES-256-GCM encryption key safely (keeps old keys and DB passwords, creates backup)\n" +
                        "No: Open .env in Notepad to inspect or edit manually\n" +
                        "Cancel: Close without changes",
                        "Existing .env Detected",
                        MessageBoxButtons.YesNoCancel,
                        MessageBoxIcon.Warning);

                    if (choice == DialogResult.Yes)
                    {
                        RotateEncryptionKeyInteractive();
                    }
                    else if (choice == DialogResult.No)
                    {
                        OpenEnvFile();
                    }
                    return;
                }
            }

            string adminPass;
            string backupPath;
            string err;
            if (!InitEnvFileCore(_appRoot, _isReleaseBundle, overwriteConfigured, out adminPass, out backupPath, out err))
            {
                AppendLog(_logSystem, "ERROR: " + err, LogTextError);
                MessageBox.Show(err, "Init .env", MessageBoxButtons.OK, MessageBoxIcon.Error);
                return;
            }

            if (!string.IsNullOrEmpty(backupPath))
            {
                AppendLog(_logSystem, "Backed up previous .env to " + Path.GetFileName(backupPath) + ".", LogTextInfo);
            }
            AppendLog(_logSystem, "Initialized .env with cryptographically random secrets.", LogTextInfo);

            string summary = "Saved configured .env with fresh 256-bit cryptographic secrets.\n\n";
            if (!string.IsNullOrEmpty(backupPath))
            {
                summary += "Previous .env backup: " + Path.GetFileName(backupPath) + "\n\n";
            }
            if (!string.IsNullOrEmpty(adminPass))
            {
                summary += "Initial Admin Login (saved in .env):\n  Email: admin@penelope.local\n  Password: " + adminPass + "\n\n";
            }
            summary += "Next step: click 'Start All' to launch PostgreSQL and Penelope.";
            MessageBox.Show(summary, "Penelope .env Ready", MessageBoxButtons.OK, MessageBoxIcon.Information);
        }

        private void AppendLog(RichTextBox box, string line, Color color)
        {
            if (IsDisposed || box == null || box.IsDisposed) return;
            if (InvokeRequired)
            {
                try
                {
                    BeginInvoke(new Action(delegate { AppendLog(box, line, color); }));
                }
                catch
                {
                    // form closing
                }
                return;
            }

            string clean = AnsiRegex.Replace(line ?? string.Empty, string.Empty);
            string stamp = DateTime.Now.ToString("HH:mm:ss");
            string formatted = string.Format("[{0}] {1}{2}", stamp, clean, Environment.NewLine);

            if (box.TextLength > 250000)
            {
                box.Select(0, 60000);
                box.SelectedText = string.Empty;
            }

            box.SelectionStart = box.TextLength;
            box.SelectionLength = 0;
            box.SelectionColor = color;
            box.AppendText(formatted);
            box.SelectionColor = LogTextDefault;
            box.ScrollToCaret();
        }

        private void ClearActiveLogTab()
        {
            RichTextBox box = GetActiveLogBox();
            if (box != null) box.Clear();
        }

        private void CopyActiveLogTab()
        {
            RichTextBox box = GetActiveLogBox();
            if (box != null && box.TextLength > 0)
            {
                Clipboard.SetText(box.Text);
                AppendLog(_logSystem, "Copied active log tab to clipboard.", LogTextInfo);
            }
        }

        private RichTextBox GetActiveLogBox()
        {
            if (_logTabs.SelectedTab == null || _logTabs.SelectedTab.Controls.Count == 0) return null;
            return _logTabs.SelectedTab.Controls[0] as RichTextBox;
        }

        private void SetStatusPill(Label pill, string text, Color bg)
        {
            if (IsDisposed || pill.IsDisposed) return;
            if (InvokeRequired)
            {
                BeginInvoke(new Action(delegate { SetStatusPill(pill, text, bg); }));
                return;
            }
            pill.Text = text;
            pill.BackColor = bg;
        }

        private void SetActiveJobText(string text)
        {
            if (IsDisposed || _lblActiveJob.IsDisposed) return;
            if (InvokeRequired)
            {
                BeginInvoke(new Action(delegate { SetActiveJobText(text); }));
                return;
            }
            _lblActiveJob.Text = text;
        }

        private async Task PollStatusAsync()
        {
            if (_pollInFlight) return;
            _pollInFlight = true;
            try
            {
                Task<string> dbTask = CheckPostgresHealthAsync();
                Task<string> beTask = CheckBackendHealthAsync();
                Task<bool> feTask = _isReleaseBundle ? Task.FromResult(false) : CheckFrontendHealthAsync();

                await Task.WhenAll(dbTask, beTask, feTask);

                string db = dbTask.Result;
                if (db == "healthy")
                {
                    SetStatusPill(_lblDbStatus, "Postgres: Healthy", TealPrimary);
                }
                else if (db == "starting")
                {
                    SetStatusPill(_lblDbStatus, "Postgres: Starting", AmberAccent);
                }
                else if (db == "offline")
                {
                    SetStatusPill(_lblDbStatus, "Docker: Offline", DangerRed);
                }
                else
                {
                    SetStatusPill(_lblDbStatus, "Postgres: Stopped", Color.FromArgb(88, 98, 98));
                }

                string be = beTask.Result;
                string bePrefix = _isReleaseBundle ? "Penelope :8080: " : "Backend :8080: ";
                if (be == "ready")
                {
                    SetStatusPill(_lblBackendStatus, bePrefix + "Ready", TealPrimary);
                }
                else if (be == "live")
                {
                    SetStatusPill(_lblBackendStatus, bePrefix + "Live (DB?)", AmberAccent);
                }
                else if (IsProcessAlive(_backendProc))
                {
                    SetStatusPill(_lblBackendStatus, bePrefix + (_isReleaseBundle ? "Starting..." : "Building..."), AmberAccent);
                }
                else
                {
                    SetStatusPill(_lblBackendStatus, bePrefix + "Stopped", Color.FromArgb(88, 98, 98));
                }

                if (!_isReleaseBundle)
                {
                    bool feUp = feTask.Result;
                    if (IsSingleServerMode())
                    {
                        if (be == "ready" || be == "live")
                        {
                            SetStatusPill(_lblFrontendStatus, "UI (:8080 SPA): Active", TealPrimary);
                        }
                        else
                        {
                            SetStatusPill(_lblFrontendStatus, "UI (:8080 SPA): Stopped", Color.FromArgb(88, 98, 98));
                        }
                    }
                    else if (feUp)
                    {
                        SetStatusPill(_lblFrontendStatus, "Frontend :5173: Running", TealPrimary);
                    }
                    else if (IsProcessAlive(_frontendProc))
                    {
                        SetStatusPill(_lblFrontendStatus, "Frontend :5173: Starting...", AmberAccent);
                    }
                    else
                    {
                        SetStatusPill(_lblFrontendStatus, "Frontend :5173: Stopped", Color.FromArgb(88, 98, 98));
                    }
                }
            }
            finally
            {
                _pollInFlight = false;
            }
        }

        private async Task<string> CheckPostgresHealthAsync()
        {
            CommandResult res = await RunSilentCommandAsync("docker", "inspect -f \"{{.State.Health.Status}}\" penelope_postgres", _appRoot, 2500);
            if (res.ExitCode == 0)
            {
                string status = res.StdOut.Trim().ToLowerInvariant();
                if (status == "healthy") return "healthy";
                if (status == "starting") return "starting";
                if (status == "unhealthy") return "unhealthy";
                return "stopped";
            }
            string err = (res.StdErr ?? string.Empty).ToLowerInvariant();
            if (err.Contains("cannot find the file") || err.Contains("error during connect") || err.Contains("is the docker daemon running"))
            {
                return "offline";
            }
            return "stopped";
        }

        private async Task<string> CheckBackendHealthAsync()
        {
            try
            {
                using (HttpResponseMessage resp = await _http.GetAsync("http://127.0.0.1:8080/api/v1/health/ready"))
                {
                    if (resp.IsSuccessStatusCode) return "ready";
                    return "live";
                }
            }
            catch
            {
                return "stopped";
            }
        }

        private async Task<bool> CheckFrontendHealthAsync()
        {
            try
            {
                using (HttpResponseMessage resp = await _http.GetAsync("http://localhost:5173/"))
                {
                    return resp.IsSuccessStatusCode;
                }
            }
            catch
            {
                return false;
            }
        }

        private async Task StartAllAsync()
        {
            if (_stackBusy)
            {
                AppendLog(_logSystem, "A stack startup sequence is already running.", LogTextWarn);
                return;
            }

            string envPath = Path.Combine(_appRoot, ".env");
            if (!File.Exists(envPath))
            {
                DialogResult initPrompt = MessageBox.Show(
                    ".env has not been created yet.\n\nGenerate .env with random cryptographic secrets now?",
                    "First-Run Setup",
                    MessageBoxButtons.YesNo,
                    MessageBoxIcon.Question);
                if (initPrompt == DialogResult.Yes)
                {
                    InitializeEnvFile();
                }
                if (!File.Exists(envPath)) return;
            }

            _stackBusy = true;
            _btnStartAll.Enabled = false;
            _logTabs.SelectedTab = _logTabs.TabPages[0];
            SetActiveJobText("Starting stack...");
            try
            {
                AppendLog(_logSystem, "Starting Penelope (" + (IsSingleServerMode() ? "Single-Server Release Mode" : "Dev Mode") + ")...", LogTextInfo);

                bool dbOk = await StartPostgresAsync();
                if (!dbOk)
                {
                    AppendLog(_logSystem, "Aborted Start All because PostgreSQL is not healthy.", LogTextError);
                    return;
                }

                if (!_isReleaseBundle && IsSingleServerMode())
                {
                    string distIndex = Path.Combine(_frontendDir, "dist", "index.html");
                    if (!File.Exists(distIndex))
                    {
                        AppendLog(_logSystem, "frontend/dist/index.html not found; building frontend bundle first...", LogTextInfo);
                        int buildExit = await RunOneShotAsync("Build Frontend Dist", "npm.cmd", "run build", _frontendDir, _logFrontend, false);
                        if (buildExit != 0)
                        {
                            AppendLog(_logSystem, "Frontend build failed; cannot start Release Mode.", LogTextError);
                            return;
                        }
                    }
                }

                await StartBackendAsync();

                if (!IsSingleServerMode())
                {
                    StartFrontend();
                }

                AppendLog(_logSystem, "Stack startup launched. Open " + (IsSingleServerMode() ? "http://127.0.0.1:8080" : "http://localhost:5173") + " once ready.", LogTextInfo);
            }
            finally
            {
                _stackBusy = false;
                _btnStartAll.Enabled = true;
                SetActiveJobText("Idle");
            }
            await PollStatusAsync();
        }

        private async Task<bool> StartPostgresAsync()
        {
            string state = await CheckPostgresHealthAsync();
            if (state == "healthy")
            {
                AppendLog(_logSystem, "PostgreSQL container is already healthy.", LogTextInfo);
                return true;
            }
            if (state == "offline")
            {
                AppendLog(_logSystem, "Docker daemon is not running. Start Docker Desktop first (button on left).", LogTextError);
                return false;
            }

            AppendLog(_logSystem, "Running docker compose up -d...", LogTextInfo);
            int exit = await RunOneShotAsync("Docker Compose Up", "docker", "compose up -d", _appRoot, _logTools, false);
            if (exit != 0)
            {
                AppendLog(_logSystem, "docker compose up -d failed (exit " + exit + "). Check Tools log.", LogTextError);
                return false;
            }

            AppendLog(_logSystem, "Waiting for penelope_postgres to become healthy (up to " + PostgresReadyTimeoutSeconds + "s)...", LogTextDefault);
            for (int i = 1; i <= PostgresReadyTimeoutSeconds; i++)
            {
                string health = await CheckPostgresHealthAsync();
                if (health == "healthy")
                {
                    AppendLog(_logSystem, "PostgreSQL 16 is healthy (" + i + "s).", LogTextInfo);
                    SetActiveJobText("PostgreSQL ready");
                    await PollStatusAsync();
                    return true;
                }
                if (health == "unhealthy")
                {
                    AppendLog(_logSystem, "PostgreSQL container reported unhealthy. Check Docker & Tools logs.", LogTextError);
                    return false;
                }
                SetActiveJobText("Waiting for PostgreSQL (" + i + "s/" + PostgresReadyTimeoutSeconds + "s)...");
                if (i % 10 == 0)
                {
                    AppendLog(_logSystem, "Still waiting for penelope_postgres (" + i + "s/" + PostgresReadyTimeoutSeconds + "s, state=" + health + ")...", LogTextDefault);
                }
                await Task.Delay(1000);
            }

            AppendLog(_logSystem, "Timed out after " + PostgresReadyTimeoutSeconds + "s waiting for PostgreSQL health check.", LogTextError);
            return false;
        }

        private async Task ResetDbVolumeAsync()
        {
            DialogResult confirm = MessageBox.Show(
                "This will run 'docker compose down -v' and DELETE ALL LOCAL DATABASE DATA (products, ledger, users, audit logs), then start a fresh Postgres container.\n\nContinue?",
                "Confirm Database Reset",
                MessageBoxButtons.YesNo,
                MessageBoxIcon.Warning);
            if (confirm != DialogResult.Yes) return;

            StopBackend();
            AppendLog(_logSystem, "Resetting PostgreSQL volume...", LogTextWarn);
            int downExit = await RunOneShotAsync("Docker Compose Down -v", "docker", "compose down -v", _appRoot, _logTools, false);
            if (downExit != 0)
            {
                AppendLog(_logSystem, "docker compose down -v failed.", LogTextError);
                return;
            }
            await StartPostgresAsync();
        }

        private void LaunchDockerDesktop()
        {
            string path = @"C:\Program Files\Docker\Docker\Docker Desktop.exe";
            if (!File.Exists(path))
            {
                AppendLog(_logSystem, "Docker Desktop executable not found at " + path, LogTextWarn);
                return;
            }
            try
            {
                Process.Start(path);
                AppendLog(_logSystem, "Launched Docker Desktop. Wait a few seconds for the daemon to come online.", LogTextInfo);
            }
            catch (Exception ex)
            {
                AppendLog(_logSystem, "Failed to launch Docker Desktop: " + ex.Message, LogTextError);
            }
        }

        private async Task StartBackendAsync()
        {
            if (IsProcessAlive(_backendProc))
            {
                AppendLog(_logSystem, "Server is already running (PID " + _backendProc.Id + ").", LogTextWarn);
                return;
            }
            if (!File.Exists(Path.Combine(_appRoot, ".env")))
            {
                AppendLog(_logSystem, "Cannot start server: .env does not exist. Click 'Init .env (Secrets)' first.", LogTextError);
                return;
            }

            Dictionary<string, string> env = new Dictionary<string, string>();
            env["RUN_MIGRATIONS_ON_STARTUP"] = _chkMigrate.Checked ? "true" : "false";
            env["BOOTSTRAP_INITIAL_ADMIN"] = _chkBootstrap.Checked ? "true" : "false";
            env["SEED_DEMO_DATA"] = _chkSeedDemo.Checked ? "true" : "false";

            if (_isReleaseBundle)
            {
                env["FRONTEND_DIST_DIR"] = _releaseDistDir;
                env["FRONTEND_ORIGIN"] = "http://127.0.0.1:8080,http://localhost:8080";
                AppendLog(_logSystem, "Starting penelope-backend.exe (serving dist/ on http://127.0.0.1:8080)...", LogTextInfo);

                _backendProc = StartStreamingProcess(_releaseBinaryPath, string.Empty, _appRoot, env, _logBackend, delegate(int code)
                {
                    AppendLog(_logSystem, "Penelope server exited with code " + code + ".", code == 0 ? LogTextInfo : LogTextWarn);
                    _backendProc = null;
                });
                return;
            }

            bool releaseMode = IsSingleServerMode();
            string distDir = Path.Combine(_frontendDir, "dist");
            if (releaseMode && !File.Exists(Path.Combine(distDir, "index.html")))
            {
                AppendLog(_logSystem, "Release Mode requires frontend/dist. Building dist now...", LogTextInfo);
                int buildExit = await RunOneShotAsync("Build Frontend Dist", "npm.cmd", "run build", _frontendDir, _logFrontend, false);
                if (buildExit != 0) return;
            }

            if (releaseMode)
            {
                env["FRONTEND_DIST_DIR"] = distDir;
                env["FRONTEND_ORIGIN"] = "http://localhost:5173,http://127.0.0.1:8080,http://localhost:8080";
            }

            string args = releaseMode ? "run --release" : "run";
            AppendLog(_logSystem, "Starting backend (cargo " + args + ")...", LogTextInfo);

            _backendProc = StartStreamingProcess("cargo", args, _backendDir, env, _logBackend, delegate(int code)
            {
                AppendLog(_logSystem, "Backend exited with code " + code + ".", code == 0 ? LogTextInfo : LogTextWarn);
                _backendProc = null;
            });
        }

        private void StopBackend()
        {
            if (!IsProcessAlive(_backendProc))
            {
                AppendLog(_logSystem, "Server is not running under this control panel.", LogTextDefault);
                return;
            }
            KillProcessTree(_backendProc, _isReleaseBundle ? "Penelope Server" : "Backend");
            _backendProc = null;
        }

        private void StartFrontend()
        {
            if (IsSingleServerMode())
            {
                AppendLog(_logSystem, "Release Mode serves the UI directly on http://127.0.0.1:8080 (Vite dev server not needed).", LogTextInfo);
                return;
            }
            if (IsProcessAlive(_frontendProc))
            {
                AppendLog(_logSystem, "Frontend is already running (PID " + _frontendProc.Id + ").", LogTextWarn);
                return;
            }

            AppendLog(_logSystem, "Starting Vite dev server (npm run dev)...", LogTextInfo);

            _frontendProc = StartStreamingProcess("npm.cmd", "run dev", _frontendDir, null, _logFrontend, delegate(int code)
            {
                AppendLog(_logSystem, "Frontend exited with code " + code + ".", code == 0 ? LogTextInfo : LogTextWarn);
                _frontendProc = null;
            });
        }

        private void StopFrontend()
        {
            if (!IsProcessAlive(_frontendProc))
            {
                AppendLog(_logSystem, "Frontend is not running under this control panel.", LogTextDefault);
                return;
            }
            KillProcessTree(_frontendProc, "Frontend");
            _frontendProc = null;
        }

        private void StopAllManagedServices()
        {
            StopBackend();
            if (!_isReleaseBundle)
            {
                StopFrontend();
            }
            AppendLog(_logSystem, "Stopped managed processes.", LogTextInfo);
        }

        private void OpenAppInBrowser()
        {
            string url = IsSingleServerMode() ? "http://127.0.0.1:8080" : "http://localhost:5173";
            try
            {
                Process.Start(new ProcessStartInfo(url) { UseShellExecute = true });
                AppendLog(_logSystem, "Opened " + url + " in browser.", LogTextInfo);
            }
            catch (Exception ex)
            {
                AppendLog(_logSystem, "Failed to open browser: " + ex.Message, LogTextError);
            }
        }

        private void OpenEnvFile()
        {
            string envPath = Path.Combine(_appRoot, ".env");
            if (!File.Exists(envPath))
            {
                DialogResult res = MessageBox.Show(
                    ".env does not exist yet. Generate it now with random cryptographic secrets?",
                    "Create .env",
                    MessageBoxButtons.YesNo,
                    MessageBoxIcon.Question);
                if (res == DialogResult.Yes)
                {
                    InitializeEnvFile();
                }
                else
                {
                    return;
                }
            }
            if (File.Exists(envPath))
            {
                Process.Start(new ProcessStartInfo("notepad.exe", "\"" + envPath + "\"") { UseShellExecute = true });
            }
        }

        private void OpenAppFolder()
        {
            Process.Start(new ProcessStartInfo("explorer.exe", "\"" + _appRoot + "\"") { UseShellExecute = true });
        }

        private void OpenReportsFolder()
        {
            string reportsDir = Path.Combine(_appRoot, "unit_test", "reports");
            if (!Directory.Exists(reportsDir))
            {
                Directory.CreateDirectory(reportsDir);
            }
            Process.Start(new ProcessStartInfo("explorer.exe", "\"" + reportsDir + "\"") { UseShellExecute = true });
        }

        private async Task RunTestSuiteAsync(string label, string suiteArgs)
        {
            string args = "-ExecutionPolicy Bypass -File .\\unit_test\\scripts\\run_tests.ps1 " + suiteArgs;
            await RunToolJobAsync(label, "powershell.exe", args, _appRoot);
        }

        private Task RunToolJobAsync(string label, string fileName, string arguments, string workDir)
        {
            if (IsProcessAlive(_toolProc))
            {
                AppendLog(_logSystem, "Another test or build job is already running. Cancel it first.", LogTextWarn);
                return Task.FromResult(0);
            }

            TaskCompletionSource<int> tcs = new TaskCompletionSource<int>();
            _logTabs.SelectedTab = _logTabs.TabPages[_logTabs.TabPages.Count - 1];
            AppendLog(_logTools, "--- " + label + " ---", LogTextInfo);
            AppendLog(_logSystem, "Started job: " + label, LogTextInfo);
            SetActiveJobText("Running: " + label);
            if (_btnCancelJob != null) _btnCancelJob.Enabled = true;

            _toolProc = StartStreamingProcess(fileName, arguments, workDir, null, _logTools, delegate(int code)
            {
                Color c = code == 0 ? LogTextInfo : LogTextError;
                string status = code == 0 ? "PASS" : "FAIL (exit " + code + ")";
                AppendLog(_logTools, "--- " + label + ": " + status + " ---", c);
                AppendLog(_logSystem, "Finished job: " + label + " -> " + status, c);
                _toolProc = null;
                BeginInvoke(new Action(delegate
                {
                    if (_btnCancelJob != null) _btnCancelJob.Enabled = false;
                    SetActiveJobText("Idle");
                }));
                tcs.TrySetResult(code);
            });

            if (_toolProc == null)
            {
                if (_btnCancelJob != null) _btnCancelJob.Enabled = false;
                SetActiveJobText("Idle");
                tcs.TrySetResult(-1);
            }

            return tcs.Task;
        }

        private void CancelToolJob()
        {
            if (!IsProcessAlive(_toolProc)) return;
            KillProcessTree(_toolProc, "Tool Job");
            _toolProc = null;
            if (_btnCancelJob != null) _btnCancelJob.Enabled = false;
            SetActiveJobText("Idle");
        }

        private Task<int> RunOneShotAsync(string label, string fileName, string arguments, string workDir, RichTextBox targetLog, bool selectTab)
        {
            TaskCompletionSource<int> tcs = new TaskCompletionSource<int>();
            if (selectTab)
            {
                if (targetLog == _logFrontend && _logTabs.TabPages.Count > 2) _logTabs.SelectedTab = _logTabs.TabPages[2];
                else if (targetLog == _logTools) _logTabs.SelectedTab = _logTabs.TabPages[_logTabs.TabPages.Count - 1];
            }
            AppendLog(targetLog, "Running " + label + "...", LogTextInfo);
            Process p = StartStreamingProcess(fileName, arguments, workDir, null, targetLog, delegate(int code)
            {
                tcs.TrySetResult(code);
            });
            if (p == null)
            {
                tcs.TrySetResult(-1);
            }
            return tcs.Task;
        }

        // bypass npm.cmd batch path quirks when UseShellExecute=false by running node.exe directly against npm-cli.js
        private static void ResolveNpmCommand(ref string fileName, ref string arguments)
        {
            if (!string.Equals(fileName, "npm.cmd", StringComparison.OrdinalIgnoreCase) &&
                !string.Equals(fileName, "npm", StringComparison.OrdinalIgnoreCase))
            {
                return;
            }

            List<string> dirs = new List<string>();
            string pathEnv = Environment.GetEnvironmentVariable("PATH") ?? string.Empty;
            foreach (string entry in pathEnv.Split(';'))
            {
                string trimmed = entry.Trim().Trim('"');
                if (!string.IsNullOrEmpty(trimmed))
                {
                    dirs.Add(trimmed);
                }
            }
            dirs.Add(@"C:\Program Files\nodejs");

            foreach (string dir in dirs)
            {
                try
                {
                    string nodeExe = Path.Combine(dir, "node.exe");
                    string npmCli = Path.Combine(dir, "node_modules", "npm", "bin", "npm-cli.js");
                    if (File.Exists(nodeExe) && File.Exists(npmCli))
                    {
                        fileName = nodeExe;
                        arguments = "\"" + npmCli + "\" " + arguments;
                        return;
                    }
                }
                catch
                {
                    // ignore malformed PATH entries
                }
            }

            foreach (string dir in dirs)
            {
                try
                {
                    string fullNpmCmd = Path.Combine(dir, "npm.cmd");
                    if (File.Exists(fullNpmCmd))
                    {
                        fileName = "cmd.exe";
                        arguments = "/c \"\"" + fullNpmCmd + "\" " + arguments + "\"";
                        return;
                    }
                }
                catch
                {
                    // ignore malformed PATH entries
                }
            }
        }

        private Process StartStreamingProcess(
            string fileName,
            string arguments,
            string workingDirectory,
            Dictionary<string, string> envOverrides,
            RichTextBox targetLog,
            Action<int> onExit)
        {
            try
            {
                ResolveNpmCommand(ref fileName, ref arguments);

                ProcessStartInfo psi = new ProcessStartInfo();
                psi.FileName = fileName;
                psi.Arguments = arguments;
                psi.WorkingDirectory = workingDirectory;
                psi.UseShellExecute = false;
                psi.CreateNoWindow = true;
                psi.RedirectStandardOutput = true;
                psi.RedirectStandardError = true;
                psi.StandardOutputEncoding = Encoding.UTF8;
                psi.StandardErrorEncoding = Encoding.UTF8;

                if (envOverrides != null)
                {
                    foreach (KeyValuePair<string, string> kv in envOverrides)
                    {
                        psi.EnvironmentVariables[kv.Key] = kv.Value;
                    }
                }

                Process proc = new Process();
                proc.StartInfo = psi;
                proc.EnableRaisingEvents = true;
                proc.OutputDataReceived += delegate(object s, DataReceivedEventArgs ev)
                {
                    if (ev.Data != null) AppendLog(targetLog, ev.Data, LogTextDefault);
                };
                proc.ErrorDataReceived += delegate(object s, DataReceivedEventArgs ev)
                {
                    if (ev.Data != null) AppendLog(targetLog, ev.Data, LogTextWarn);
                };
                proc.Exited += delegate
                {
                    int code = -1;
                    try { code = proc.ExitCode; } catch { }
                    if (onExit != null) onExit(code);
                };

                proc.Start();
                proc.BeginOutputReadLine();
                proc.BeginErrorReadLine();
                return proc;
            }
            catch (Exception ex)
            {
                AppendLog(_logSystem, "Failed to start '" + fileName + "': " + ex.Message, LogTextError);
                return null;
            }
        }

        private static bool IsProcessAlive(Process proc)
        {
            if (proc == null) return false;
            try
            {
                return !proc.HasExited;
            }
            catch
            {
                return false;
            }
        }

        private void KillProcessTree(Process proc, string name)
        {
            if (!IsProcessAlive(proc)) return;
            try
            {
                int pid = proc.Id;
                ProcessStartInfo psi = new ProcessStartInfo("taskkill", "/PID " + pid + " /T /F");
                psi.UseShellExecute = false;
                psi.CreateNoWindow = true;
                using (Process killer = Process.Start(psi))
                {
                    if (killer != null) killer.WaitForExit(3000);
                }
                AppendLog(_logSystem, "Stopped " + name + " (PID " + pid + ").", LogTextInfo);
            }
            catch (Exception ex)
            {
                AppendLog(_logSystem, "Failed to stop " + name + ": " + ex.Message, LogTextWarn);
            }
        }

        private sealed class CommandResult
        {
            public int ExitCode;
            public string StdOut;
            public string StdErr;
        }

        private static Task<CommandResult> RunSilentCommandAsync(string fileName, string arguments, string workDir, int timeoutMs)
        {
            return Task.Run(delegate
            {
                CommandResult res = new CommandResult { ExitCode = -1, StdOut = string.Empty, StdErr = string.Empty };
                try
                {
                    ProcessStartInfo psi = new ProcessStartInfo(fileName, arguments);
                    psi.WorkingDirectory = workDir;
                    psi.UseShellExecute = false;
                    psi.CreateNoWindow = true;
                    psi.RedirectStandardOutput = true;
                    psi.RedirectStandardError = true;
                    using (Process p = Process.Start(psi))
                    {
                        if (p == null) return res;
                        // read stdout/stderr asynchronously so WaitForExit enforces timeoutMs independently
                        Task<string> outTask = p.StandardOutput.ReadToEndAsync();
                        Task<string> errTask = p.StandardError.ReadToEndAsync();
                        if (!p.WaitForExit(timeoutMs))
                        {
                            try { p.Kill(); } catch { }
                            try { Task.WhenAll(outTask, errTask).Wait(500); } catch { }
                            res.StdErr = "timeout";
                            return res;
                        }
                        try { Task.WhenAll(outTask, errTask).Wait(1000); } catch { }
                        res.ExitCode = p.ExitCode;
                        res.StdOut = outTask.Status == TaskStatus.RanToCompletion ? outTask.Result : string.Empty;
                        res.StdErr = errTask.Status == TaskStatus.RanToCompletion ? errTask.Result : string.Empty;
                    }
                }
                catch (Exception ex)
                {
                    res.StdErr = ex.Message;
                }
                return res;
            });
        }
    }
}
