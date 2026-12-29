using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Media.Effects;
using System.Windows.Media.Imaging;
using System.Windows.Shapes;
using System.Windows.Threading;

public class OverlayApp : Window
{
    [DllImport("user32.dll")]
    private static extern bool RegisterHotKey(IntPtr hWnd, int id, uint fsModifiers, uint vk);

    [DllImport("user32.dll")]
    private static extern bool UnregisterHotKey(IntPtr hWnd, int id);

    [DllImport("user32.dll")]
    private static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);

    [DllImport("user32.dll")]
    private static extern int GetWindowLong(IntPtr hwnd, int index);

    [DllImport("user32.dll")]
    private static extern int SetWindowLong(IntPtr hwnd, int index, int newStyle);

    private const int WM_HOTKEY = 0x0312;
    [DllImport("user32.dll")]
    private static extern bool SetProcessDPIAware();

    [DllImport("user32.dll")]
    private static extern int GetSystemMetrics(int nIndex);

    private const int GWL_EXSTYLE = -20;
    private const int WS_EX_TRANSPARENT = 0x00000020;
    private const uint MOD_NONE = 0x0000;
    private const uint MOD_NOREPEAT = 0x4000;

    private const int HK_TOGGLE_KEYS = 4; // F7
    private const int HK_SCAN = 1;        // F8
    private const int HK_TOGGLE = 2;      // F9
    private const int HK_PASS = 3;        // F10

    private const int SK_SPACE = 200;
    private const int SK_J = 201;
    private const int SK_U = 202;
    private const int SK_Q = 203;
    private const int SK_A = 204; // Ash
    private const int SK_I = 205; // Imperm / Veiler / Mourner
    private const int SK_D = 206; // Droll
    private const int SK_M = 207; // Maxx C
    private const int SK_N = 208; // Nibiru
    private const int SK_B = 209; // Bystial / Belle
    private const int SK_R = 210; // Reset
    private const int SK_SLASH = 211;
    private const int SK_C = 212;
    private const int SK_F = 213; // Fuwalos
    private const int SK_P = 214; // Purulia
    private const int SK_H = 215; // Fydraulis Harmonia
    private const int SK_O = 216; // Ghost Ogre
    private const int SK_L = 217; // Dominus Impulse
    private const int SK_G = 218; // Dominus Purge
    private const int SK_S = 219; // Dominus Spark
    private const int SK_W = 220; // Mulcharmy Meowls
    private const int SK_E = 240; // Griffoh -> Mind Shuffle -> BLS Banish
    private const int SK_Z = 241; // K9-17 Izuna + Lupis
    private const int SK_X = 242; // K9-17 Ripper (Negate Hand/GY)
    private const int SK_K = 243; // N.As.H. Knight (Attach Monster)
    private const int SK_1 = 221;
    private const int SK_2 = 222;
    private const int SK_3 = 223;
    private const int SK_4 = 224;
    private const int SK_NP1 = 231;
    private const int SK_NP2 = 232;
    private const int SK_NP3 = 233;
    private const int SK_NP4 = 234;

    private static readonly Tuple<int, uint>[] DirectKeySpecs = new[]
    {
        Tuple.Create(SK_SPACE, (uint)0x20),
        Tuple.Create(SK_J,     (uint)0x4A),
        Tuple.Create(SK_U,     (uint)0x55),
        Tuple.Create(SK_Q,     (uint)0x51),
        Tuple.Create(SK_A,     (uint)0x41),
        Tuple.Create(SK_I,     (uint)0x49),
        Tuple.Create(SK_D,     (uint)0x44),
        Tuple.Create(SK_M,     (uint)0x4D),
        Tuple.Create(SK_N,     (uint)0x4E),
        Tuple.Create(SK_B,     (uint)0x42),
        Tuple.Create(SK_F,     (uint)0x46),
        Tuple.Create(SK_P,     (uint)0x50),
        Tuple.Create(SK_H,     (uint)0x48),
        Tuple.Create(SK_O,     (uint)0x4F),
        Tuple.Create(SK_L,     (uint)0x4C),
        Tuple.Create(SK_G,     (uint)0x47),
        Tuple.Create(SK_S,     (uint)0x53),
        Tuple.Create(SK_W,     (uint)0x57),
        Tuple.Create(SK_E,     (uint)0x45),
        Tuple.Create(SK_Z,     (uint)0x5A),
        Tuple.Create(SK_X,     (uint)0x58),
        Tuple.Create(SK_K,     (uint)0x4B),
        Tuple.Create(SK_R,     (uint)0x52),
        Tuple.Create(SK_SLASH, (uint)0xBF),
        Tuple.Create(SK_C,     (uint)0x43),
        Tuple.Create(SK_1,     (uint)0x31),
        Tuple.Create(SK_2,     (uint)0x32),
        Tuple.Create(SK_3,     (uint)0x33),
        Tuple.Create(SK_4,     (uint)0x34),
        Tuple.Create(SK_NP1,   (uint)0x61),
        Tuple.Create(SK_NP2,   (uint)0x62),
        Tuple.Create(SK_NP3,   (uint)0x63),
        Tuple.Create(SK_NP4,   (uint)0x64),
    };

    private readonly string _apiBase;
    private readonly string _artDir;
    private readonly JavaScriptSerializer _ser = new JavaScriptSerializer { MaxJsonLength = 50 * 1024 * 1024 };
    private readonly Dictionary<string, BitmapImage> _imgCache = new Dictionary<string, BitmapImage>(StringComparer.OrdinalIgnoreCase);

    private IntPtr _hwnd;
    private DispatcherTimer _focusTimer;
    private bool _directKeysUserEnabled = true;
    private bool _directKeysCurrentlyBound = false;
    private bool _collapsed = false;
    private bool _clickThrough = false;
    private bool _optOpen = false;
    private bool _cmdOpen = false;
    private int _dockMode = 0; // 0 = Top-Right Zero-Overlap Safe Rail (Default!), 1 = Left Rail, 2 = Top-Center

    private List<string> _mainDeckNames = new List<string>();
    private Dictionary<string, object> _session = null;
    private HashSet<string> _currentLegalHtIds = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

    // Millennium-Astral Duel Disk Controls
    private StackPanel _bodyPanel;
    private TextBlock _deckBadgeTxt;
    private Border _lastStepBar;
    private StackPanel _lastStepHost;
    private Border _toastBox;
    private TextBlock _toastBanner;
    private Button _keysBtn;
    private Button _dockBtn;
    private Button _scanBtn;
    private Button _nsBtn;
    private TextBlock _ssPill;
    private TextBlock _atlasPill;
    private Border _lockBadge;
    private Button _optBtn;
    private Button _undoBtn;
    private Button _collapseBtn;
    private WrapPanel _handWrap;
    private Border _optDrawer;
    private WrapPanel _optWrap;
    private Border _cmdBar;
    private TextBox _cmdInput;
    private StackPanel _stepHost;
    private Border _pickerBar;
    private Border _deckDrawer;
    private WrapPanel _deckListWrap;
    private bool _deckDrawerOpen;
    private Border _g2Drawer;
    private TextBlock _g2StatusTxt;
    private TextBlock _g2ResultTxt;
    private bool _g2DrawerOpen;
    private string _g2SelectedBoard = "ryzeal";
    private int _g2Unknowns = 0;
    private Dictionary<string, object> _g2ScannedBoard = null;
    private TextBlock _pickerHeader;
    private TextBox _pickerSearch;
    private WrapPanel _pickerWrap;
    private Button _pickerRemoveBtn;
    private bool _pickerOpen;
    private string _pickerMode = "add";
    private int _pickerSwapIdx = -1;
    private string _loadedDeckId = "";
    private readonly List<Tuple<string, string>> _mainDeckCards = new List<Tuple<string, string>>();
    private DispatcherTimer _deepTimer;
    private int _deepPollTicks;
    private int _lastStreamVersion = -1;

    private static SolidColorBrush BrushHex(string hex)
    {
        return (SolidColorBrush)(new BrushConverter().ConvertFrom(hex));
    }

    private static LinearGradientBrush Grad(string hex1, string hex2, double angle = 90)
    {
        var c1 = (Color)ColorConverter.ConvertFromString(hex1);
        var c2 = (Color)ColorConverter.ConvertFromString(hex2);
        return new LinearGradientBrush(c1, c2, angle);
    }

    private static LinearGradientBrush Grad3(string h1, string h2, string h3, double angle = 0)
    {
        var g = new LinearGradientBrush { StartPoint = new Point(0, 0), EndPoint = angle == 0 ? new Point(1, 0) : new Point(1, 1) };
        g.GradientStops.Add(new GradientStop((Color)ColorConverter.ConvertFromString(h1), 0.0));
        g.GradientStops.Add(new GradientStop((Color)ColorConverter.ConvertFromString(h2), 0.5));
        g.GradientStops.Add(new GradientStop((Color)ColorConverter.ConvertFromString(h3), 1.0));
        return g;
    }

    private static DropShadowEffect Shadow()
    {
        return new DropShadowEffect { Color = Colors.Black, BlurRadius = 6, ShadowDepth = 1.2, Opacity = 0.92 };
    }

    private static DropShadowEffect Glow(Color col, double blur = 11)
    {
        return new DropShadowEffect { Color = col, BlurRadius = blur, ShadowDepth = 0, Opacity = 0.65 };
    }

    private BitmapImage GetImg(string artFile)
    {
        if (string.IsNullOrEmpty(artFile)) return null;
        BitmapImage cached;
        if (_imgCache.TryGetValue(artFile, out cached)) return cached;
        try
        {
            string full = !string.IsNullOrEmpty(_artDir) ? System.IO.Path.Combine(_artDir, artFile) : null;
            if (!string.IsNullOrEmpty(full) && File.Exists(full))
            {
                var bi = new BitmapImage();
                bi.BeginInit();
                bi.UriSource = new Uri(full);
                bi.DecodePixelWidth = 128;
                bi.CacheOption = BitmapCacheOption.OnLoad;
                bi.EndInit();
                bi.Freeze();
                _imgCache[artFile] = bi;
                return bi;
            }
            // Portable fallback: fetch card art directly from local facilitator server (/art/<artFile>)
            // so overlay_app.exe works identically even when copied to Downloads or Desktop!
            using (var wc = new WebClient())
            {
                byte[] data = wc.DownloadData(_apiBase + "/art/" + Uri.EscapeDataString(artFile));
                if (data != null && data.Length > 0)
                {
                    var bi = new BitmapImage();
                    bi.BeginInit();
                    bi.StreamSource = new MemoryStream(data);
                    bi.DecodePixelWidth = 128;
                    bi.CacheOption = BitmapCacheOption.OnLoad;
                    bi.EndInit();
                    bi.Freeze();
                    _imgCache[artFile] = bi;
                    return bi;
                }
            }
        }
        catch { }
        return null;
    }

    public OverlayApp(string apiBase, string artDir)
    {
        _apiBase = apiBase.TrimEnd('/');
        _artDir = artDir;

        Title = "MD Tactical HUD";
        WindowStyle = WindowStyle.None;
        AllowsTransparency = true;
        Background = Brushes.Transparent;
        Topmost = true;
        ShowInTaskbar = true;
        Width = 396; // Compact right-rail width — zero overlap with Master Duel field, hand, Phase wheel, or left Card Inspector!
        MaxHeight = 580;
        SizeToContent = SizeToContent.Height;

        SnapToDock(0);
        BuildUi();
        SourceInitialized += OnSourceInitialized;
        Closing += OnWindowClosing;
        Loaded += async (s, e) => await InitAsync();
    }

    private void SnapToDock(int mode)
    {
        _dockMode = mode % 3;
        var wa = SystemParameters.WorkArea;
        if (_dockMode == 0)
        {
            // TOP-RIGHT ZERO-OVERLAP SAFE RAIL (Above Phase Wheel & Deck, Right of Field, Away from Left Card Inspector!)
            Left = Math.Max(16, wa.Right - Width - 14);
            Top = wa.Top + 76;
        }
        else if (_dockMode == 1)
        {
            // LEFT SAFE RAIL (Below Settings Gear, Above Avatar/LP)
            Left = wa.Left + 14;
            Top = wa.Top + 106;
        }
        else
        {
            // TOP-CENTER FLOATING CREST
            Left = wa.Left + (wa.Width - Width) / 2.0;
            Top = wa.Top + 14;
        }
        if (_dockBtn != null)
        {
            _dockBtn.Content = _dockMode == 0 ? "◨ R" : (_dockMode == 1 ? "◧ L" : "⬒ T");
        }
    }

    private UIElement MakeArcaneDivider()
    {
        return new Rectangle
        {
            Height = 1,
            Margin = new Thickness(4, 3, 4, 4),
            Fill = Grad3("#00FDE047", "#9938BDF8", "#00FDE047", 0)
        };
    }

    private UIElement MakeMillenniumCrest()
    {
        // Glowing Millennium Gold + Astral Cyan Diamond Emblem
        var grid = new Grid { Width = 18, Height = 18, Margin = new Thickness(0, 0, 6, 0), VerticalAlignment = VerticalAlignment.Center };
        var outer = new Polygon
        {
            Points = new PointCollection { new Point(9, 0.5), new Point(17.5, 9), new Point(9, 17.5), new Point(0.5, 9) },
            Fill = Grad("#FDE047", "#B45309", 135),
            Stroke = BrushHex("#FEF08A"),
            StrokeThickness = 0.9,
            Effect = Glow(Color.FromRgb(250, 204, 21), 8)
        };
        var inner = new Polygon
        {
            Points = new PointCollection { new Point(9, 4.2), new Point(13.8, 9), new Point(9, 13.8), new Point(4.2, 9) },
            Fill = Grad("#38BDF8", "#1D4ED8", 135)
        };
        grid.Children.Add(outer);
        grid.Children.Add(inner);
        return grid;
    }

    private void BuildUi()
    {
        // Outer Chamfered Millennium-Astral Duel Disk Shell!
        var outerShell = new Border
        {
            CornerRadius = new CornerRadius(14, 4, 14, 4),
            Background = Grad3("#D4050914", "#C80A1224", "#D4070B18", 45),
            BorderBrush = Grad3("#CCFACC15", "#AA38BDF8", "#99818CF8", 45),
            BorderThickness = new Thickness(1.35),
            Padding = new Thickness(8, 7, 8, 7),
            Margin = new Thickness(5),
            Effect = new DropShadowEffect { Color = Colors.Black, BlurRadius = 18, ShadowDepth = 3, Opacity = 0.85 }
        };

        var root = new StackPanel { Background = Brushes.Transparent };

        // ── 1. Ornamental Millennium Header Bar (Draggable) ──
        var headerBar = new DockPanel { Cursor = Cursors.SizeAll, Margin = new Thickness(0, 0, 0, 2) };
        headerBar.MouseLeftButtonDown += (s, e) => { if (e.ButtonState == MouseButtonState.Pressed) DragMove(); };

        var rightBtns = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
        DockPanel.SetDock(rightBtns, Dock.Right);

        _dockBtn = MakeBtn("◨ R", "#551E293B", "#FDE047", "Snap HUD: Top-Right Safe Rail (Zero Overlap) / Left / Top");
        _dockBtn.Click += (s, e) => SnapToDock(_dockMode + 1);

        _keysBtn = MakeBtn("KEYS", "#66064E3B", "#6EE7B7", "Direct single-key hotkeys (auto-active in Master Duel; F7 pauses)");
        _keysBtn.Click += (s, e) => ToggleDirectKeysEnabled();

        _scanBtn = MakeBtn("F8", "#DD0284C7", "#FFFFFF", "Scan Master Duel Hand (F8)");
        _scanBtn.Click += async (s, e) => await ScanLiveAsync();

        _undoBtn = MakeBtn("↺", "#551E293B", "#CBD5E1", "Undo (U / Q)");
        _undoBtn.Click += async (s, e) => await CallAndRenderAsync("POST", "/api/session/undo", new Dictionary<string, object>());

        var webBtn = MakeBtn("◈", "#551E293B", "#38BDF8", "Open Full Web Dashboard & Atlas Lab");
        webBtn.Click += (s, e) => Process.Start(new ProcessStartInfo(_apiBase) { UseShellExecute = true });

        _collapseBtn = MakeBtn("—", "#551E293B", "#94A3B8", "Collapse / Expand");
        _collapseBtn.Click += (s, e) => ToggleCollapse();

        var closeBtn = MakeBtn("×", "#66450A0A", "#FCA5A5", "Close HUD");
        closeBtn.Click += (s, e) => Close();

        rightBtns.Children.Add(_dockBtn);
        rightBtns.Children.Add(_keysBtn);
        rightBtns.Children.Add(_scanBtn);
        rightBtns.Children.Add(_undoBtn);
        rightBtns.Children.Add(webBtn);
        rightBtns.Children.Add(_collapseBtn);
        rightBtns.Children.Add(closeBtn);
        headerBar.Children.Add(rightBtns);

        var titleLeft = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
        titleLeft.Children.Add(MakeMillenniumCrest());
        _deckBadgeTxt = new TextBlock
        {
            Text = "DUEL ATLAS",
            Foreground = Grad("#FEF08A", "#7DD3FC", 0),
            FontSize = 11,
            FontWeight = FontWeights.ExtraBold,
            VerticalAlignment = VerticalAlignment.Center,
            Effect = Shadow()
        };
        titleLeft.Children.Add(_deckBadgeTxt);
        var ydkBtn = MakeBtn("▾ YDK", "#551E3A5F", "#7DD3FC", "Switch Deck or Import any .ydk file");
        ydkBtn.FontSize = 8.5;
        ydkBtn.Padding = new Thickness(5, 1, 5, 1);
        ydkBtn.Margin = new Thickness(6, 0, 0, 0);
        ydkBtn.Click += async (s, e) => await ToggleDeckDrawerAsync();
        titleLeft.Children.Add(ydkBtn);

        var g2Btn = MakeBtn("G2", "#66581C87", "#E9D5FF", "Going-Second Board-Breaker & Opp Field Scanner");
        g2Btn.FontSize = 8.5;
        g2Btn.Padding = new Thickness(5, 1, 5, 1);
        g2Btn.Margin = new Thickness(4, 0, 0, 0);
        g2Btn.Click += (s, e) => { _g2DrawerOpen = !_g2DrawerOpen; _g2Drawer.Visibility = _g2DrawerOpen ? Visibility.Visible : Visibility.Collapsed; };
        titleLeft.Children.Add(g2Btn);
        headerBar.Children.Add(titleLeft);
        root.Children.Add(headerBar);

        // Inline Going-Second Tactical & Opp Field Scanner Drawer
        _g2Drawer = new Border
        {
            CornerRadius = new CornerRadius(8),
            Background = BrushHex("#EE0B091D"),
            BorderBrush = Grad("#CCC084FC", "#CC38BDF8", 0),
            BorderThickness = new Thickness(1.2),
            Padding = new Thickness(7, 5, 7, 6),
            Margin = new Thickness(0, 3, 0, 4),
            Visibility = Visibility.Collapsed
        };
        var g2Sp = new StackPanel();
        var g2Top = new DockPanel { Margin = new Thickness(0, 0, 0, 4) };
        var g2Close = MakeBtn("✕", "#66450A0A", "#FCA5A5", "Close Going-Second Panel");
        g2Close.Click += (s, e) => { _g2DrawerOpen = false; _g2Drawer.Visibility = Visibility.Collapsed; };
        DockPanel.SetDock(g2Close, Dock.Right);
        g2Top.Children.Add(g2Close);
        var g2ScanBtn = MakeBtn("📷 Scan Opp Field", "#881E3A8A", "#BFDBFE", "Scan opponent's monsters, set backrow & unknown hand count");
        g2ScanBtn.Margin = new Thickness(0, 0, 4, 0);
        g2ScanBtn.Click += async (s, e) => await ScanOppFieldAsync();
        DockPanel.SetDock(g2ScanBtn, Dock.Right);
        g2Top.Children.Add(g2ScanBtn);
        g2Top.Children.Add(new TextBlock { Text = "GOING 2ND TACTICAL", Foreground = BrushHex("#E9D5FF"), FontSize = 9, FontWeight = FontWeights.ExtraBold, VerticalAlignment = VerticalAlignment.Center });
        g2Sp.Children.Add(g2Top);

        var g2PresetRow = new WrapPanel { Margin = new Thickness(0, 0, 0, 4) };
        foreach (var pr in new[] { "ryzeal", "dracotail", "blue-eyes", "maliss", "fiendsmith", "branded" })
        {
            string pid = pr;
            var pb = MakeBtn(pr.ToUpperInvariant(), "#551E293B", "#CBD5E1", "Test vs " + pr + " MDM board");
            pb.FontSize = 7.8; pb.Padding = new Thickness(4, 1, 4, 1); pb.Margin = new Thickness(0, 0, 3, 2);
            pb.Click += (s, e) => { _g2SelectedBoard = pid; _g2ScannedBoard = null; _g2StatusTxt.Text = "Target: " + pid.ToUpperInvariant() + " MDM board | Unknowns: " + _g2Unknowns; };
            g2PresetRow.Children.Add(pb);
        }
        foreach (int uk in new[] { 0, 1, 2 })
        {
            int uVal = uk;
            var ub = MakeBtn(uk + " HT?", "#553B0A18", "#FECACA", "Simulate " + uk + " unknown handtrap(s) in opp hand");
            ub.FontSize = 7.8; ub.Padding = new Thickness(4, 1, 4, 1); ub.Margin = new Thickness(0, 0, 3, 2);
            ub.Click += (s, e) => { _g2Unknowns = uVal; _g2StatusTxt.Text = "Target: " + (_g2ScannedBoard != null ? "SCANNED FIELD" : _g2SelectedBoard.ToUpperInvariant()) + " | Unknowns: " + _g2Unknowns; };
            g2PresetRow.Children.Add(ub);
        }
        var g2SolveBtn = MakeBtn("⚡ SOLVE G2", "#99065F46", "#6EE7B7", "Solve your current hand going 2nd against the selected/scanned board");
        g2SolveBtn.FontSize = 8.2; g2SolveBtn.Padding = new Thickness(6, 1.5, 6, 1.5); g2SolveBtn.Margin = new Thickness(2, 0, 0, 2);
        g2SolveBtn.Click += async (s, e) => await SolveGoingSecondAsync();
        g2PresetRow.Children.Add(g2SolveBtn);
        g2Sp.Children.Add(g2PresetRow);

        _g2StatusTxt = new TextBlock { Text = "Target: RYZEAL MDM board | Unknowns: 0", Foreground = BrushHex("#94A3B8"), FontSize = 8.5, Margin = new Thickness(0, 0, 0, 3) };
        g2Sp.Children.Add(_g2StatusTxt);
        _g2ResultTxt = new TextBlock { Text = "Press F8 to scan your 6-card hand, then Scan Opp Field or pick a board and click SOLVE G2.", Foreground = BrushHex("#E2E8F0"), FontSize = 8.8, TextWrapping = TextWrapping.Wrap };
        g2Sp.Children.Add(_g2ResultTxt);
        _g2Drawer.Child = g2Sp;
        root.Children.Add(_g2Drawer);

        // Inline Deck Switcher + Universal .ydk File Importer Drawer
        _deckDrawer = new Border
        {
            CornerRadius = new CornerRadius(8),
            Background = BrushHex("#EE070E1D"),
            BorderBrush = Grad("#CC38BDF8", "#CCFDE047", 0),
            BorderThickness = new Thickness(1.2),
            Padding = new Thickness(7, 5, 7, 6),
            Margin = new Thickness(0, 3, 0, 4),
            Visibility = Visibility.Collapsed
        };
        var ddSp = new StackPanel();
        var ddTop = new DockPanel { Margin = new Thickness(0, 0, 0, 4) };
        var ddClose = MakeBtn("✕", "#66450A0A", "#FCA5A5", "Close Deck Switcher");
        ddClose.Click += (s, e) => { _deckDrawerOpen = false; _deckDrawer.Visibility = Visibility.Collapsed; };
        DockPanel.SetDock(ddClose, Dock.Right);
        ddTop.Children.Add(ddClose);

        var ddImport = MakeBtn("+ Import .ydk", "#99065F46", "#6EE7B7", "Import any EDOPro / Master Duel .ydk file");
        ddImport.Margin = new Thickness(0, 0, 4, 0);
        ddImport.Click += async (s, e) => await ImportYdkFileAsync();
        DockPanel.SetDock(ddImport, Dock.Right);
        ddTop.Children.Add(ddImport);

        ddTop.Children.Add(new TextBlock { Text = "UNIVERSAL DECKS (.YDK)", Foreground = BrushHex("#7DD3FC"), FontSize = 9, FontWeight = FontWeights.ExtraBold, VerticalAlignment = VerticalAlignment.Center });
        ddSp.Children.Add(ddTop);
        _deckListWrap = new WrapPanel();
        ddSp.Children.Add(_deckListWrap);
        _deckDrawer.Child = ddSp;
        root.Children.Add(_deckDrawer);

        // ── 2. Slim Duel Resource Gauge Strip (NS • SS • F-Lock • OPT • ⚡ms) ──
        var gaugeRow = new WrapPanel { Margin = new Thickness(0, 2, 0, 2), VerticalAlignment = VerticalAlignment.Center };
        _nsBtn = MakeBtn("NS ●", "#55064E3B", "#6EE7B7", "Normal Summon status (click to toggle)");
        _nsBtn.Margin = new Thickness(0, 0, 4, 0);
        _nsBtn.Click += async (s, e) => await CallAndRenderAsync("POST", "/api/session/hand-edit", new Dictionary<string, object> { { "action", "toggle_ns" } });
        gaugeRow.Children.Add(_nsBtn);

        gaugeRow.Children.Add(new Border
        {
            Background = BrushHex("#551E293B"),
            BorderBrush = BrushHex("#4438BDF8"),
            BorderThickness = new Thickness(0.8),
            CornerRadius = new CornerRadius(5),
            Padding = new Thickness(5, 1.5, 5, 1.5),
            Margin = new Thickness(0, 0, 4, 0),
            ToolTip = "Summons this turn (5+ = Nibiru live)",
            Child = (_ssPill = new TextBlock { Text = "SS 0", Foreground = BrushHex("#E2E8F0"), FontSize = 9.5, FontWeight = FontWeights.ExtraBold })
        });

        _lockBadge = new Border
        {
            Background = BrushHex("#88581C87"),
            BorderBrush = BrushHex("#AA9333EA"),
            BorderThickness = new Thickness(0.8),
            CornerRadius = new CornerRadius(5),
            Padding = new Thickness(5, 1.5, 5, 1.5),
            Margin = new Thickness(0, 0, 4, 0),
            Visibility = Visibility.Collapsed,
            Child = new TextBlock { Text = "LOCK", Foreground = BrushHex("#F3E8FF"), FontSize = 9, FontWeight = FontWeights.ExtraBold }
        };
        gaugeRow.Children.Add(_lockBadge);

        _optBtn = MakeBtn("OPT 0", "#551E293B", "#FDE047", "Toggle Once-Per-Turn Tracker");
        _optBtn.Margin = new Thickness(0, 0, 4, 0);
        _optBtn.Click += (s, e) =>
        {
            _optOpen = !_optOpen;
            _optDrawer.Visibility = _optOpen ? Visibility.Visible : Visibility.Collapsed;
        };
        gaugeRow.Children.Add(_optBtn);

        gaugeRow.Children.Add(new Border
        {
            Background = BrushHex("#44064E3B"),
            BorderBrush = BrushHex("#5534D399"),
            BorderThickness = new Thickness(0.8),
            CornerRadius = new CornerRadius(5),
            Padding = new Thickness(5, 1.5, 5, 1.5),
            Margin = new Thickness(0, 0, 4, 0),
            Child = (_atlasPill = new TextBlock { Text = "⚡", Foreground = BrushHex("#34D399"), FontSize = 9, FontWeight = FontWeights.Bold })
        });

        var cmdBtn = MakeBtn("/", "#441E293B", "#7DD3FC", "Vim Command Bar (C or /)");
        cmdBtn.Margin = new Thickness(0);
        cmdBtn.Click += (s, e) => ToggleCmdBar();
        gaugeRow.Children.Add(cmdBtn);

        root.Children.Add(gaugeRow);
        root.Children.Add(MakeArcaneDivider());

        // ── Collapsible Body ──
        _bodyPanel = new StackPanel { Background = Brushes.Transparent };

        // 3. Jewel-Framed Hand Portrait Ribbon
        _handWrap = new WrapPanel { Margin = new Thickness(0, 0, 0, 4), VerticalAlignment = VerticalAlignment.Center };
        _bodyPanel.Children.Add(_handWrap);

        // 3a. Permanent Draw/Standby Phase Opponent Floodgate Bar (ALWAYS clickable & hotkey-active: M/F/P/D!)
        var dpHtStrip = new WrapPanel { Margin = new Thickness(0, 0, 0, 5), VerticalAlignment = VerticalAlignment.Center };
        dpHtStrip.Children.Add(new TextBlock
        {
            Text = "OPP DP/SP:",
            Foreground = BrushHex("#FDA4AF"),
            FontSize = 8.2,
            FontWeight = FontWeights.ExtraBold,
            VerticalAlignment = VerticalAlignment.Center,
            Margin = new Thickness(0, 0, 4, 0)
        });
        var globalHts = new[]
        {
            Tuple.Create("maxx_c",  "M", "Maxx C"),
            Tuple.Create("fuwalos", "F", "Fuwalos"),
            Tuple.Create("purulia", "P", "Purulia"),
            Tuple.Create("droll",   "D", "Droll")
        };
        foreach (var gh in globalHts)
        {
            string gId = gh.Item1, gKey = gh.Item2, gName = gh.Item3;
            var gBtn = MakeBtn("[" + gKey + "] " + gName, "#663B0A18", "#FECACA", "Opponent dropped " + gName + " in Draw/Standby Phase (Press " + gKey + ")");
            gBtn.FontSize = 8.0;
            gBtn.Padding = new Thickness(4.5, 1.5, 4.5, 1.5);
            gBtn.Margin = new Thickness(0, 0, 3, 1);
            gBtn.Click += async (s, e) => await TriggerHandtrapAsync(gId, null, false);
            dpHtStrip.Children.Add(gBtn);
        }
        _bodyPanel.Children.Add(dpHtStrip);

        // 3b. Inline Manual Card Picker Drawer (replaces WPF ContextMenu so it works 100% over Master Duel!)
        _pickerBar = new Border
        {
            CornerRadius = new CornerRadius(8),
            Background = BrushHex("#EE070E1D"),
            BorderBrush = Grad("#CCFDE047", "#CC38BDF8", 0),
            BorderThickness = new Thickness(1.2),
            Padding = new Thickness(7, 5, 7, 6),
            Margin = new Thickness(0, 0, 0, 6),
            Visibility = Visibility.Collapsed
        };
        var pSp = new StackPanel();
        var pTop = new DockPanel { Margin = new Thickness(0, 0, 0, 4) };
        var pClose = MakeBtn("✕", "#66450A0A", "#FCA5A5", "Close Picker (Esc)");
        pClose.Click += (s, e) => CloseCardPicker();
        DockPanel.SetDock(pClose, Dock.Right);
        pTop.Children.Add(pClose);

        _pickerRemoveBtn = MakeBtn("🗑 Remove", "#887F1D1D", "#FECACA", "Remove this card from hand");
        _pickerRemoveBtn.Margin = new Thickness(0, 0, 4, 0);
        _pickerRemoveBtn.Visibility = Visibility.Collapsed;
        _pickerRemoveBtn.Click += async (s, e) =>
        {
            int idxToRm = _pickerSwapIdx;
            CloseCardPicker();
            if (idxToRm >= 0) await CallAndRenderAsync("POST", "/api/session/hand-edit", new Dictionary<string, object> { { "action", "remove" }, { "index", idxToRm } });
        };
        DockPanel.SetDock(_pickerRemoveBtn, Dock.Right);
        pTop.Children.Add(_pickerRemoveBtn);

        _pickerHeader = new TextBlock { Text = "+ ADD CARD TO HAND", Foreground = BrushHex("#FEF08A"), FontSize = 9.5, FontWeight = FontWeights.ExtraBold, VerticalAlignment = VerticalAlignment.Center };
        pTop.Children.Add(_pickerHeader);
        pSp.Children.Add(pTop);

        _pickerSearch = new TextBox
        {
            Background = BrushHex("#FF0B1426"),
            Foreground = BrushHex("#F8FAFC"),
            CaretBrush = BrushHex("#FDE047"),
            BorderBrush = BrushHex("#7738BDF8"),
            BorderThickness = new Thickness(1),
            FontSize = 10.5,
            Padding = new Thickness(5, 2.5, 5, 2.5),
            Margin = new Thickness(0, 0, 0, 5)
        };
        _pickerSearch.TextChanged += (s, e) => RefreshCardPickerList();
        _pickerSearch.KeyDown += async (s, e) =>
        {
            if (e.Key == Key.Escape) { e.Handled = true; CloseCardPicker(); }
            else if (e.Key == Key.Enter)
            {
                e.Handled = true;
                string q = (_pickerSearch.Text ?? "").Trim().ToLowerInvariant();
                string hitName = null;
                foreach (var c in _mainDeckCards)
                {
                    if (string.IsNullOrEmpty(q) || c.Item1.ToLowerInvariant().Contains(q)) { hitName = c.Item1; break; }
                }
                if (hitName != null) await PickCardAsync(hitName);
            }
        };
        pSp.Children.Add(_pickerSearch);

        _pickerWrap = new WrapPanel();
        var pScroll = new ScrollViewer
        {
            MaxHeight = 148,
            VerticalScrollBarVisibility = ScrollBarVisibility.Auto,
            HorizontalScrollBarVisibility = ScrollBarVisibility.Disabled,
            Content = _pickerWrap
        };
        pSp.Children.Add(pScroll);
        _pickerBar.Child = pSp;
        _bodyPanel.Children.Add(_pickerBar);

        // 4. Optional OPT Drawer
        _optDrawer = new Border
        {
            CornerRadius = new CornerRadius(8),
            Background = BrushHex("#CC070D1A"),
            BorderBrush = BrushHex("#66FACC15"),
            BorderThickness = new Thickness(1),
            Padding = new Thickness(6, 4, 6, 4),
            Margin = new Thickness(0, 0, 0, 5),
            Visibility = Visibility.Collapsed
        };
        _optWrap = new WrapPanel();
        _optDrawer.Child = _optWrap;
        _bodyPanel.Children.Add(_optDrawer);

        // 5. Optional Command Bar
        _cmdBar = new Border
        {
            CornerRadius = new CornerRadius(8),
            Background = BrushHex("#DD070D1A"),
            BorderBrush = BrushHex("#AA38BDF8"),
            BorderThickness = new Thickness(1),
            Padding = new Thickness(7, 4, 7, 4),
            Margin = new Thickness(0, 0, 0, 5),
            Visibility = Visibility.Collapsed
        };
        var cmdDock = new DockPanel();
        cmdDock.Children.Add(new TextBlock { Text = "❯ ", Foreground = BrushHex("#FDE047"), FontWeight = FontWeights.ExtraBold, FontSize = 11.5, VerticalAlignment = VerticalAlignment.Center });
        _cmdInput = new TextBox
        {
            Background = Brushes.Transparent,
            Foreground = BrushHex("#F8FAFC"),
            CaretBrush = BrushHex("#FDE047"),
            BorderThickness = new Thickness(0),
            FontSize = 11,
            VerticalAlignment = VerticalAlignment.Center
        };
        _cmdInput.KeyDown += async (s, e) =>
        {
            if (e.Key == Key.Enter)
            {
                string txt = _cmdInput.Text.Trim();
                _cmdInput.Text = "";
                ToggleCmdBar(false);
                if (!string.IsNullOrEmpty(txt))
                    await CallAndRenderAsync("POST", "/api/session/command", new Dictionary<string, object> { { "command", txt } });
                e.Handled = true;
            }
            else if (e.Key == Key.Escape)
            {
                ToggleCmdBar(false);
                e.Handled = true;
            }
        };
        cmdDock.Children.Add(_cmdInput);
        _cmdBar.Child = cmdDock;
        _bodyPanel.Children.Add(_cmdBar);

        // 6. Retroactive "Just Played — HIT?" Strip
        _lastStepBar = new Border
        {
            CornerRadius = new CornerRadius(8),
            Background = Grad("#66280814", "#55140814", 0),
            BorderBrush = BrushHex("#66F43F5E"),
            BorderThickness = new Thickness(1),
            Padding = new Thickness(6, 3.5, 6, 3.5),
            Margin = new Thickness(0, 0, 0, 5),
            Visibility = Visibility.Collapsed
        };
        _lastStepHost = new StackPanel();
        _lastStepBar.Child = _lastStepHost;
        _bodyPanel.Children.Add(_lastStepBar);

        // 7. Floodgate Alert Pill (hidden unless active!)
        _toastBox = new Border
        {
            CornerRadius = new CornerRadius(7),
            Background = BrushHex("#77451A03"),
            BorderBrush = BrushHex("#AAFB923C"),
            BorderThickness = new Thickness(1),
            Padding = new Thickness(6, 2.5, 6, 2.5),
            Margin = new Thickness(0, 0, 0, 5),
            Visibility = Visibility.Collapsed
        };
        _toastBanner = new TextBlock
        {
            Text = "",
            Foreground = BrushHex("#FEF08A"),
            FontSize = 9.5,
            FontWeight = FontWeights.ExtraBold,
            TextTrimming = TextTrimming.CharacterEllipsis
        };
        _toastBox.Child = _toastBanner;
        _bodyPanel.Children.Add(_toastBox);

        // 8. HERO DUEL DISK STEP ALTAR + COMPACT ALT BRANCHES
        _stepHost = new StackPanel { Background = Brushes.Transparent };
        _bodyPanel.Children.Add(_stepHost);

        root.Children.Add(_bodyPanel);
        outerShell.Child = root;
        Content = outerShell;
    }

    private Button MakeBtn(string text, string bgHex, string fgHex, string tip)
    {
        return new Button
        {
            Content = text,
            Background = BrushHex(bgHex),
            Foreground = BrushHex(fgHex),
            BorderThickness = new Thickness(0),
            Padding = new Thickness(5.5, 2, 5.5, 2),
            Margin = new Thickness(2.5, 0, 0, 0),
            FontSize = 9,
            FontWeight = FontWeights.ExtraBold,
            Cursor = Cursors.Hand,
            ToolTip = tip
        };
    }

    private void OnSourceInitialized(object sender, EventArgs e)
    {
        _hwnd = new WindowInteropHelper(this).Handle;
        HwndSource.FromHwnd(_hwnd).AddHook(WndProc);

        RegisterHotKey(_hwnd, HK_TOGGLE_KEYS, MOD_NONE | MOD_NOREPEAT, 0x76); // F7
        RegisterHotKey(_hwnd, HK_SCAN,        MOD_NONE | MOD_NOREPEAT, 0x77); // F8
        RegisterHotKey(_hwnd, HK_TOGGLE,      MOD_NONE | MOD_NOREPEAT, 0x78); // F9
        RegisterHotKey(_hwnd, HK_PASS,        MOD_NONE | MOD_NOREPEAT, 0x79); // F10

        _focusTimer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(160) };
        _focusTimer.Tick += (s, ev) => SyncContextHotkeys();
        _focusTimer.Start();
        SyncContextHotkeys();
    }

    private string GetForegroundTitle()
    {
        IntPtr fg = GetForegroundWindow();
        if (fg == IntPtr.Zero) return "";
        if (fg == _hwnd) return "MD Tactical HUD";
        var sb = new StringBuilder(256);
        GetWindowText(fg, sb, 256);
        return sb.ToString();
    }

    private bool ShouldBindDirectKeys()
    {
        if (!_directKeysUserEnabled || _cmdOpen || _pickerOpen || Visibility != Visibility.Visible) return false;
        string t = GetForegroundTitle().ToLowerInvariant();
        return t.Contains("masterduel") || t.Contains("master duel") || t.Contains("md tactical hud");
    }

    private void SyncContextHotkeys()
    {
        if (_hwnd == IntPtr.Zero) return;
        bool want = ShouldBindDirectKeys();
        if (want == _directKeysCurrentlyBound) return;

        if (want)
        {
            foreach (var sp in DirectKeySpecs) RegisterHotKey(_hwnd, sp.Item1, MOD_NONE | MOD_NOREPEAT, sp.Item2);
            _directKeysCurrentlyBound = true;
        }
        else
        {
            foreach (var sp in DirectKeySpecs) UnregisterHotKey(_hwnd, sp.Item1);
            _directKeysCurrentlyBound = false;
        }
        UpdateKeysButtonVisual();
    }

    private void ToggleDirectKeysEnabled()
    {
        _directKeysUserEnabled = !_directKeysUserEnabled;
        SyncContextHotkeys();
        UpdateKeysButtonVisual();
    }

    private void UpdateKeysButtonVisual()
    {
        if (_keysBtn == null) return;
        if (!_directKeysUserEnabled)
        {
            _keysBtn.Content = "KEYS ✕";
            _keysBtn.Background = BrushHex("#77450A0A");
            _keysBtn.Foreground = BrushHex("#FCA5A5");
        }
        else if (_directKeysCurrentlyBound)
        {
            _keysBtn.Content = "KEYS ●";
            _keysBtn.Background = BrushHex("#77064E3B");
            _keysBtn.Foreground = BrushHex("#6EE7B7");
        }
        else
        {
            _keysBtn.Content = "KEYS ○";
            _keysBtn.Background = BrushHex("#551E293B");
            _keysBtn.Foreground = BrushHex("#94A3B8");
        }
    }

    private void OnWindowClosing(object sender, System.ComponentModel.CancelEventArgs e)
    {
        if (_focusTimer != null) _focusTimer.Stop();
        if (_hwnd != IntPtr.Zero)
        {
            UnregisterHotKey(_hwnd, HK_TOGGLE_KEYS);
            UnregisterHotKey(_hwnd, HK_SCAN);
            UnregisterHotKey(_hwnd, HK_TOGGLE);
            UnregisterHotKey(_hwnd, HK_PASS);
            foreach (var sp in DirectKeySpecs) UnregisterHotKey(_hwnd, sp.Item1);
        }
    }

    private IntPtr WndProc(IntPtr hwnd, int msg, IntPtr wParam, IntPtr lParam, ref bool handled)
    {
        if (msg == WM_HOTKEY)
        {
            int id = wParam.ToInt32();
            handled = true;
            if (id == HK_TOGGLE_KEYS) ToggleDirectKeysEnabled();
            else if (id == HK_SCAN) { var _ = ScanLiveAsync(); }
            else if (id == HK_TOGGLE) Visibility = Visibility == Visibility.Visible ? Visibility.Hidden : Visibility.Visible;
            else if (id == HK_PASS) ToggleClickThrough();
            else if (id == SK_SPACE || id == SK_J || id == SK_1 || id == SK_NP1) { var _ = ChooseOptionAsync(1); }
            else if (id == SK_2 || id == SK_NP2) { var _ = ChooseOptionAsync(2); }
            else if (id == SK_3 || id == SK_NP3) { var _ = ChooseOptionAsync(3); }
            else if (id == SK_4 || id == SK_NP4) { var _ = ChooseOptionAsync(4); }
            else if (id == SK_U || id == SK_Q) { var _ = CallAndRenderAsync("POST", "/api/session/undo", new Dictionary<string, object>()); }
            else if (id == SK_R) { var _ = CallAndRenderAsync("POST", "/api/session/command", new Dictionary<string, object> { { "command", "reset" } }); }
            else if (id == SK_SLASH || id == SK_C) ToggleCmdBar(true);
            else
            {
                string ht = MapHotkeyToHt(id);
                if (!string.IsNullOrEmpty(ht)) { var _ = TriggerHandtrapKeyAsync(ht); }
            }
        }
        return IntPtr.Zero;
    }

    private string MapHotkeyToHt(int id)
    {
        switch (id)
        {
            case SK_A: return "ash";
            case SK_I: return "imperm";
            case SK_F: return "fuwalos";
            case SK_P: return "purulia";
            case SK_H: return "harmonia";
            case SK_O: return "ogre";
            case SK_D: return "droll";
            case SK_M: return "maxx_c";
            case SK_L: return "impulse";
            case SK_G: return "purge";
            case SK_S: return "spark";
            case SK_W: return "meowls";
            case SK_E: return "griffoh";
            case SK_Z: return "izuna";
            case SK_X: return "izuna_ripper";
            case SK_K: return "izuna_nash";
            case SK_N: return "nibiru";
            case SK_B: return "bystial";
            default: return null;
        }
    }

    private void ToggleCollapse()
    {
        _collapsed = !_collapsed;
        _bodyPanel.Visibility = _collapsed ? Visibility.Collapsed : Visibility.Visible;
        _collapseBtn.Content = _collapsed ? "+" : "—";
    }

    private void ToggleClickThrough()
    {
        _clickThrough = !_clickThrough;
        int ex = GetWindowLong(_hwnd, GWL_EXSTYLE);
        SetWindowLong(_hwnd, GWL_EXSTYLE, _clickThrough ? (ex | WS_EX_TRANSPARENT) : (ex & ~WS_EX_TRANSPARENT));
        Opacity = _clickThrough ? 0.68 : 1.0;
    }

    private void ToggleCmdBar(bool? forceOpen = null)
    {
        _cmdOpen = forceOpen.HasValue ? forceOpen.Value : !_cmdOpen;
        _cmdBar.Visibility = _cmdOpen ? Visibility.Visible : Visibility.Collapsed;
        SyncContextHotkeys();
        if (_cmdOpen) { Activate(); _cmdInput.Focus(); }
    }

    private async Task<Dictionary<string, object>> ApiAsync(string method, string path, object bodyObj)
    {
        return await Task.Run(() =>
        {
            var req = (HttpWebRequest)WebRequest.Create(_apiBase + path);
            req.Method = method;
            req.Timeout = 15000;
            if (bodyObj != null && method != "GET")
            {
                req.ContentType = "application/json";
                byte[] bytes = Encoding.UTF8.GetBytes(_ser.Serialize(bodyObj));
                req.ContentLength = bytes.Length;
                using (var rs = req.GetRequestStream()) rs.Write(bytes, 0, bytes.Length);
            }
            using (var resp = (HttpWebResponse)req.GetResponse())
            using (var sr = new StreamReader(resp.GetResponseStream(), Encoding.UTF8))
            {
                return _ser.Deserialize<Dictionary<string, object>>(sr.ReadToEnd());
            }
        });
    }

    private async Task RefreshDeckCardsAsync()
    {
        try
        {
            var st = await ApiAsync("GET", "/api/state", null);
            var activeDeck = st["activeDeck"] as Dictionary<string, object>;
            if (activeDeck != null && activeDeck.ContainsKey("mainDeck"))
            {
                _loadedDeckId = activeDeck.ContainsKey("id") ? Convert.ToString(activeDeck["id"]) : "";
                _mainDeckNames.Clear();
                _mainDeckCards.Clear();
                var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                foreach (object o in (ArrayList)activeDeck["mainDeck"])
                {
                    var c = o as Dictionary<string, object>;
                    if (c == null || !c.ContainsKey("name")) continue;
                    string nm = Convert.ToString(c["name"]);
                    if (seen.Contains(nm)) continue;
                    seen.Add(nm);
                    string af = c.ContainsKey("artFile") && c["artFile"] != null ? Convert.ToString(c["artFile"]) : null;
                    _mainDeckNames.Add(nm);
                    _mainDeckCards.Add(Tuple.Create(nm, af));
                }
                _mainDeckCards.Sort((a, b) => string.Compare(a.Item1, b.Item1, StringComparison.OrdinalIgnoreCase));
            }
        }
        catch { }
    }

    private async Task ToggleDeckDrawerAsync()
    {
        _deckDrawerOpen = !_deckDrawerOpen;
        _deckDrawer.Visibility = _deckDrawerOpen ? Visibility.Visible : Visibility.Collapsed;
        if (!_deckDrawerOpen) return;
        try
        {
            var st = await ApiAsync("GET", "/api/state", null);
            _deckListWrap.Children.Clear();
            string curId = st.ContainsKey("activeDeckId") ? Convert.ToString(st["activeDeckId"]) : _loadedDeckId;
            var decks = st.ContainsKey("decks") ? st["decks"] as ArrayList : null;
            if (decks != null)
            {
                foreach (object item in decks)
                {
                    var dm = item as Dictionary<string, object>;
                    if (dm == null) continue;
                    string did = dm.ContainsKey("id") ? Convert.ToString(dm["id"]) : "";
                    string dname = dm.ContainsKey("name") ? Convert.ToString(dm["name"]) : did;
                    bool isCur = string.Equals(did, curId, StringComparison.OrdinalIgnoreCase);
                    var b = MakeBtn((isCur ? "● " : "") + dname, isCur ? "#88065F46" : "#661E293B", isCur ? "#6EE7B7" : "#E2E8F0", "Switch to " + dname);
                    b.FontSize = 8.8;
                    b.Margin = new Thickness(0, 0, 4, 4);
                    string targetId = did;
                    b.Click += async (s, e) =>
                    {
                        _deckDrawerOpen = false;
                        _deckDrawer.Visibility = Visibility.Collapsed;
                        ShowToast("Switching to " + dname + "...");
                        await ApiAsync("POST", "/api/active", new Dictionary<string, object> { { "activeDeckId", targetId } });
                        await RefreshDeckCardsAsync();
                        var sess = await ApiAsync("GET", "/api/session", null);
                        RenderSession(sess);
                        ShowToast("Active deck: " + dname + " — press F8 or + to solve!");
                    };
                    _deckListWrap.Children.Add(b);
                }
            }
        }
        catch (Exception ex) { ShowToast("Deck list error: " + ex.Message); }
    }

    private async Task ImportYdkFileAsync()
    {
        try
        {
            var dlg = new Microsoft.Win32.OpenFileDialog
            {
                Title = "Import Yu-Gi-Oh! .ydk Deck",
                Filter = "YDK Deck Files (*.ydk)|*.ydk|All Files (*.*)|*.*"
            };
            if (dlg.ShowDialog() != true) return;
            string filePath = dlg.FileName;
            string deckName = System.IO.Path.GetFileNameWithoutExtension(filePath);
            _deckDrawerOpen = false;
            _deckDrawer.Visibility = Visibility.Collapsed;
            ShowToast("Importing " + deckName + ".ydk (analyzing Lua + syncing art)...");
            var res = await ApiAsync("POST", "/api/import-ydk", new Dictionary<string, object>
            {
                { "ydkPath", filePath },
                { "deckName", deckName },
                { "syncArt", true },
                { "activate", true }
            });
            await RefreshDeckCardsAsync();
            var sess = await ApiAsync("GET", "/api/session", null);
            RenderSession(sess);
            int bosses = 0;
            var deckObj = res.ContainsKey("deck") ? res["deck"] as Dictionary<string, object> : null;
            var sumObj = deckObj != null && deckObj.ContainsKey("ocgSummary") ? deckObj["ocgSummary"] as Dictionary<string, object> : null;
            if (sumObj != null && sumObj.ContainsKey("bossCount")) bosses = Convert.ToInt32(sumObj["bossCount"]);
            ShowToast("Imported " + deckName + " (" + bosses + " auto-bosses) — press F8 or +!");
        }
        catch (Exception ex) { ShowToast("YDK import error: " + ex.Message); }
    }

    private async Task ScanOppFieldAsync()
    {
        try
        {
            _g2StatusTxt.Text = "Scanning opponent board...";
            var res = await ApiAsync("POST", "/api/scan-opp-field", new Dictionary<string, object>());
            var mz = res.ContainsKey("mzone") ? res["mzone"] as ArrayList : null;
            var sz = res.ContainsKey("szone") ? res["szone"] as ArrayList : null;
            int uk = res.ContainsKey("unknownHandCount") ? Convert.ToInt32(res["unknownHandCount"]) : 0;
            _g2Unknowns = Math.Min(2, uk);
            _g2ScannedBoard = new Dictionary<string, object>
            {
                { "id", "scanned" },
                { "name", "Scanned Opp Board" },
                { "mzone", mz ?? new ArrayList() },
                { "szone", sz ?? new ArrayList() },
                { "gy", new ArrayList() },
                { "extra", new ArrayList() }
            };
            int mCnt = mz != null ? mz.Count : 0;
            int sCnt = sz != null ? sz.Count : 0;
            _g2StatusTxt.Text = "Scanned: " + mCnt + " Mon, " + sCnt + " S/T | Est Unknowns: " + uk + " (using " + _g2Unknowns + ")";
        }
        catch (Exception ex) { _g2StatusTxt.Text = "Scan error: " + ex.Message; }
    }

    private async Task SolveGoingSecondAsync()
    {
        try
        {
            var sess = await ApiAsync("GET", "/api/session", null);
            var curHand = new ArrayList();
            if (sess != null && sess.ContainsKey("state"))
            {
                var stObj = sess["state"] as Dictionary<string, object>;
                if (stObj != null && stObj.ContainsKey("hand") && stObj["hand"] is ArrayList)
                    curHand = (ArrayList)stObj["hand"];
            }
            if (curHand.Count == 0) { _g2ResultTxt.Text = "Scan or add your hand first (F8 or +)!"; return; }
            _g2ResultTxt.Text = "Solving Going 2nd in ocgcore.dll (MP1 -> Battle -> MP2)...";
            var payload = new Dictionary<string, object>
            {
                { "deckId", _loadedDeckId },
                { "hand", curHand },
                { "oppBoardId", _g2SelectedBoard },
                { "unknownCount", _g2Unknowns },
                { "maxMs", 3500 }
            };
            if (_g2ScannedBoard != null) payload["oppBoard"] = _g2ScannedBoard;
            var res = await ApiAsync("POST", "/api/going-second/solve", payload);
            string verdict = res.ContainsKey("verdict") ? Convert.ToString(res["verdict"]) : "DONE";
            var best = res.ContainsKey("best") ? res["best"] as Dictionary<string, object> : null;
            if (best == null) { _g2ResultTxt.Text = verdict + " — no legal break line found."; return; }
            string lead = best.ContainsKey("FirstLabel") ? Convert.ToString(best["FirstLabel"]) : "";
            int dmg = best.ContainsKey("DamageDealt") ? Convert.ToInt32(best["DamageDealt"]) : 0;
            int mp2 = best.ContainsKey("Mp2Int") ? Convert.ToInt32(best["Mp2Int"]) : 0;
            int rem = best.ContainsKey("OppRemainingCards") ? Convert.ToInt32(best["OppRemainingCards"]) : 0;
            var baitedList = new List<string>();
            var baitedArr = best.ContainsKey("BaitedOppCards") ? best["BaitedOppCards"] as ArrayList : null;
            if (baitedArr != null) foreach (object x in baitedArr) baitedList.Add(Convert.ToString(x));
            string baited = baitedList.Count > 0 ? string.Join(", ", baitedList.ToArray()) : "none";
            var stepList = new List<string>();
            var stepsArr = best.ContainsKey("Steps") ? best["Steps"] as ArrayList : null;
            if (stepsArr != null) { int k = 0; foreach (object x in stepsArr) { if (k++ >= 7) break; stepList.Add(Convert.ToString(x)); } }
            string stepLine = string.Join(" -> ", stepList.ToArray());
            _g2ResultTxt.Text = verdict + " | Lead: " + lead + "\nDmg: " + dmg + " | Opp Left: " + rem + " | MP2 INT: " + mp2 + "\nBaited: " + baited + "\nLine: " + stepLine;
        }
        catch (Exception ex) { _g2ResultTxt.Text = "Solve error: " + ex.Message; }
    }

    private async Task InitAsync()
    {
        try
        {
            await RefreshDeckCardsAsync();
            var sess = await ApiAsync("GET", "/api/session", null);
            RenderSession(sess);
        }
        catch (Exception ex) { ShowToast("Connecting: " + ex.Message); }
    }

    private void OpenCardPicker(string mode, int swapIdx, string currentName)
    {
        _pickerMode = mode;
        _pickerSwapIdx = swapIdx;
        _pickerOpen = true;
        _pickerHeader.Text = mode == "swap" ? ("SWAP: " + currentName) : "+ ADD CARD TO HAND";
        _pickerRemoveBtn.Visibility = mode == "swap" ? Visibility.Visible : Visibility.Collapsed;
        _pickerSearch.Text = "";
        _pickerBar.Visibility = Visibility.Visible;
        RefreshCardPickerList();
        SyncContextHotkeys();
        Activate();
        _pickerSearch.Focus();
    }

    private void CloseCardPicker()
    {
        _pickerOpen = false;
        _pickerBar.Visibility = Visibility.Collapsed;
        SyncContextHotkeys();
    }

    private async Task PickCardAsync(string cardName)
    {
        string mode = _pickerMode;
        int idx = _pickerSwapIdx;
        CloseCardPicker();
        if (mode == "swap" && idx >= 0)
            await CallAndRenderAsync("POST", "/api/session/hand-edit", new Dictionary<string, object> { { "action", "swap" }, { "index", idx }, { "card", cardName } });
        else
            await CallAndRenderAsync("POST", "/api/session/hand-edit", new Dictionary<string, object> { { "action", "add" }, { "card", cardName } });
    }

    private void RefreshCardPickerList()
    {
        _pickerWrap.Children.Clear();
        string q = (_pickerSearch.Text ?? "").Trim().ToLowerInvariant();
        foreach (var item in _mainDeckCards)
        {
            string nm = item.Item1;
            if (!string.IsNullOrEmpty(q) && !nm.ToLowerInvariant().Contains(q)) continue;
            string af = item.Item2;
            var bi = GetImg(af);

            var sp = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
            if (bi != null)
            {
                sp.Children.Add(new Border
                {
                    Width = 18, Height = 18, CornerRadius = new CornerRadius(3), ClipToBounds = true,
                    Margin = new Thickness(0, 0, 4, 0),
                    Child = new Image { Source = bi, Stretch = Stretch.UniformToFill }
                });
            }
            sp.Children.Add(new TextBlock
            {
                Text = nm,
                Foreground = BrushHex("#E2E8F0"),
                FontSize = 9,
                FontWeight = FontWeights.SemiBold,
                VerticalAlignment = VerticalAlignment.Center
            });

            var chip = new Border
            {
                Background = BrushHex("#77111C33"),
                BorderBrush = BrushHex("#5538BDF8"),
                BorderThickness = new Thickness(0.8),
                CornerRadius = new CornerRadius(5),
                Padding = new Thickness(4, 2, 6, 2),
                Margin = new Thickness(0, 1.5, 3.5, 1.5),
                Cursor = Cursors.Hand,
                Child = sp
            };
            string picked = nm;
            chip.MouseEnter += (s, e) => chip.BorderBrush = BrushHex("#FFFDE047");
            chip.MouseLeave += (s, e) => chip.BorderBrush = BrushHex("#5538BDF8");
            chip.MouseLeftButtonUp += async (s, e) => { e.Handled = true; await PickCardAsync(picked); };
            _pickerWrap.Children.Add(chip);
        }
    }

    private void EnsureDeepPoll(string deepStatus)
    {
        if (deepStatus == "refining")
        {
            if (_deepTimer == null)
            {
                _deepTimer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(450) };
                _deepTimer.Tick += async (s, e) =>
                {
                    _deepPollTicks++;
                    if (_deepPollTicks > 120) { _deepTimer.Stop(); return; }
                    try
                    {
                        var fresh = await ApiAsync("GET", "/api/session", null);
                        if (fresh == null) return;
                        string ds = fresh.ContainsKey("deepStatus") ? Convert.ToString(fresh["deepStatus"]) : "verified";
                        int sv = fresh.ContainsKey("streamVersion") && fresh["streamVersion"] != null ? Convert.ToInt32(fresh["streamVersion"]) : -1;
                        if (ds != "refining")
                        {
                            _deepTimer.Stop();
                            RenderSession(fresh);
                        }
                        else if (sv >= 0 && sv != _lastStreamVersion)
                        {
                            RenderSession(fresh);
                        }
                    }
                    catch { _deepTimer.Stop(); }
                };
            }
            _deepPollTicks = 0;
            if (!_deepTimer.IsEnabled) _deepTimer.Start();
        }
        else if (_deepTimer != null && _deepTimer.IsEnabled)
        {
            _deepTimer.Stop();
        }
    }

    private void ShowToast(string msg)
    {
        if (string.IsNullOrEmpty(msg)) { _toastBox.Visibility = Visibility.Collapsed; return; }
        _toastBanner.Text = msg;
        _toastBox.Visibility = Visibility.Visible;
    }

    private string CaptureDesktopToFile()
    {
        try { SetProcessDPIAware(); } catch { }
        int w = GetSystemMetrics(0);
        int h = GetSystemMetrics(1);
        if (w <= 0 || h <= 0)
        {
            w = (int)SystemParameters.PrimaryScreenWidth;
            h = (int)SystemParameters.PrimaryScreenHeight;
        }
        string outPath = System.IO.Path.Combine(System.IO.Path.GetTempPath(), "md_combo_live_scan.jpg");
        using (var bmp = new System.Drawing.Bitmap(w, h, System.Drawing.Imaging.PixelFormat.Format24bppRgb))
        {
            using (var g = System.Drawing.Graphics.FromImage(bmp))
            {
                g.CopyFromScreen(0, 0, 0, 0, new System.Drawing.Size(w, h));
            }
            bmp.Save(outPath, System.Drawing.Imaging.ImageFormat.Jpeg);
        }
        return outPath;
    }

    private async Task ScanLiveAsync()
    {
        ShowToast("Scanning Master Duel hand...");
        try
        {
            string snapPath = await Task.Run(() => CaptureDesktopToFile());
            await CallAndRenderAsync("POST", "/api/session/start", new Dictionary<string, object> { { "scanLive", true }, { "imagePath", snapPath } });
        }
        catch (Exception ex)
        {
            ShowToast("Scan capture error: " + ex.Message);
        }
    }

    private async Task ChooseOptionAsync(int index)
    {
        await CallAndRenderAsync("POST", "/api/session/choose", new Dictionary<string, object> { { "index", index } });
    }

    private async Task TriggerHandtrapKeyAsync(string htId)
    {
        bool isGlobalFloodgate = htId == "maxx_c" || htId == "fuwalos" || htId == "purulia" || htId == "droll";
        if (!isGlobalFloodgate && _currentLegalHtIds.Count > 0 && !_currentLegalHtIds.Contains(htId))
        {
            ShowToast("✕ " + htId.ToUpper() + " cannot legally activate on this play");
            return;
        }
        await TriggerHandtrapAsync(htId, null, false);
    }

    private async Task TriggerHandtrapAsync(string htId, string unitId, bool targetLastStep)
    {
        var body = new Dictionary<string, object> { { "handtrap", htId } };
        if (!string.IsNullOrEmpty(unitId)) body["unitId"] = unitId;
        if (targetLastStep) body["targetLastStep"] = true;
        await CallAndRenderAsync("POST", "/api/session/handtrap", body);
    }

    private async Task CallAndRenderAsync(string method, string path, object bodyObj)
    {
        try
        {
            var sess = await ApiAsync(method, path, bodyObj);
            RenderSession(sess);
        }
        catch (Exception ex) { ShowToast("Error: " + ex.Message); }
    }

    private void RenderSession(Dictionary<string, object> sess)
    {
        _session = sess;
        if (sess.ContainsKey("streamVersion") && sess["streamVersion"] != null)
            _lastStreamVersion = Convert.ToInt32(sess["streamVersion"]);
        var st = sess["state"] as Dictionary<string, object>;
        var plan = sess["plan"] as Dictionary<string, object>;
        if (st == null || plan == null) return;

        string deckId = sess.ContainsKey("deckId") ? Convert.ToString(sess["deckId"]) : "DUEL ATLAS";
        _deckBadgeTxt.Text = deckId.Replace("-", " ").ToUpperInvariant();
        if (!string.IsNullOrEmpty(deckId) && deckId != _loadedDeckId) { var _ = RefreshDeckCardsAsync(); }

        bool nsUsed = Convert.ToBoolean(st["normalSummonUsed"]);
        _nsBtn.Content = nsUsed ? "NS ✕" : "NS ●";
        _nsBtn.Background = BrushHex(nsUsed ? "#66450A0A" : "#55064E3B");
        _nsBtn.Foreground = BrushHex(nsUsed ? "#FCA5A5" : "#6EE7B7");

        int ss = Convert.ToInt32(st["summonCount"]);
        _ssPill.Text = ss >= 5 ? ("SS " + ss + " ⚠") : ("SS " + ss);
        _ssPill.Foreground = BrushHex(ss >= 5 ? "#FCA5A5" : (ss == 4 ? "#FDE047" : "#E2E8F0"));

        bool fLock = Convert.ToBoolean(st["fusionLocked"]);
        bool sLock = st.ContainsKey("synchroLocked") && Convert.ToBoolean(st["synchroLocked"]);
        _lockBadge.Visibility = (fLock || sLock) ? Visibility.Visible : Visibility.Collapsed;
        ((TextBlock)_lockBadge.Child).Text = sLock ? "SYN-LOCK" : "FUS-LOCK";

        var usedHopt = st["usedHopt"] as ArrayList;
        _optBtn.Content = "OPT " + (usedHopt != null ? usedHopt.Count : 0);

        string src = plan.ContainsKey("source") ? Convert.ToString(plan["source"]) : "";
        string ms = plan.ContainsKey("lookupMs") ? Convert.ToString(plan["lookupMs"]) : "";
        int rollouts = plan.ContainsKey("rollouts") && plan["rollouts"] != null ? Convert.ToInt32(plan["rollouts"]) : 0;
        string deepStatus = sess.ContainsKey("deepStatus") && sess["deepStatus"] != null ? Convert.ToString(sess["deepStatus"]) : "verified";
        var deepDelta = sess.ContainsKey("deepDelta") ? sess["deepDelta"] as Dictionary<string, object> : null;
        if (src == "ocg-mcts")
        {
            if (deepStatus == "refining")
            {
                _atlasPill.Text = rollouts > 0 ? ("OCG " + rollouts + "r • ◌") : "◌ OCG MCTS";
                _atlasPill.Foreground = BrushHex("#7DD3FC");
            }
            else
            {
                _atlasPill.Text = "✓ OCG " + rollouts + "r (" + ms + "ms)";
                _atlasPill.Foreground = BrushHex("#34D399");
            }
        }
        else if (deepStatus == "refining")
        {
            _atlasPill.Text = (src == "atlas" ? "⚡ " : "BEAM ") + ms + "ms • ◌ DEEP";
            _atlasPill.Foreground = BrushHex("#7DD3FC");
        }
        else if (deepStatus == "improved" && deepDelta != null)
        {
            int dI = Convert.ToInt32(deepDelta["deltaInt"]);
            double dE = Convert.ToDouble(deepDelta["deltaEv"]);
            _atlasPill.Text = "✦ DEEP " + (dI > 0 ? ("+" + dI + " INT") : ("+" + dE.ToString("0.0") + " EV"));
            _atlasPill.Foreground = BrushHex("#FDE047");
        }
        else
        {
            _atlasPill.Text = (src == "atlas" ? "⚡ " : "DEEP ") + ms + "ms ✓";
            _atlasPill.Foreground = BrushHex("#34D399");
        }
        EnsureDeepPoll(deepStatus);

        _currentLegalHtIds.Clear();
        var activePhaseObj = sess.ContainsKey("activePhase") ? sess["activePhase"] as Dictionary<string, object> : null;
        var phaseObj = activePhaseObj != null && activePhaseObj.ContainsKey("phase") ? activePhaseObj["phase"] as Dictionary<string, object> : null;
        var phaseHts = phaseObj != null && phaseObj.ContainsKey("legalHandtraps") ? phaseObj["legalHandtraps"] as ArrayList : null;
        var htSource = phaseObj != null ? phaseHts : (plan.ContainsKey("handtrapButtons") ? plan["handtrapButtons"] as ArrayList : null);
        if (htSource != null)
        {
            foreach (object o in htSource)
            {
                var hb = o as Dictionary<string, object>;
                if (hb == null) continue;
                var hts = hb.ContainsKey("hts") ? hb["hts"] as ArrayList : null;
                if (hts != null) foreach (object h in hts) _currentLegalHtIds.Add(Convert.ToString(h));
                else if (hb.ContainsKey("id")) _currentLegalHtIds.Add(Convert.ToString(hb["id"]));
            }
        }

        var fg = st["floodgates"] as ArrayList;
        if (fg != null && fg.Count > 0)
        {
            var fl = new List<string>();
            foreach (object f in fg) fl.Add(Convert.ToString(f).Replace("_", " ").ToUpper());
            ShowToast("⚡ ACTIVE: " + string.Join(" • ", fl));
        }
        else ShowToast("");

        RenderHandRibbon();
        RenderOptDrawer();
        RenderLastStepTarget(sess.ContainsKey("lastStepTarget") ? sess["lastStepTarget"] as Dictionary<string, object> : null);
        RenderStepArea(plan);
    }

    private void RenderHandRibbon()
    {
        _handWrap.Children.Clear();
        var cards = _session["handWithArt"] as ArrayList;
        if (cards != null)
        {
            for (int i = 0; i < cards.Count; i++)
            {
                int idx = i;
                var c = cards[i] as Dictionary<string, object>;
                if (c == null) continue;
                string name = Convert.ToString(c["name"]);
                string art = c.ContainsKey("artFile") && c["artFile"] != null ? Convert.ToString(c["artFile"]) : null;
                var bi = GetImg(art);

                var tile = new Border
                {
                    Width = 34, Height = 34,
                    CornerRadius = new CornerRadius(6, 2, 6, 2),
                    Background = BrushHex("#990C1428"),
                    BorderBrush = Grad("#88FDE047", "#6638BDF8", 135),
                    BorderThickness = new Thickness(1),
                    Margin = new Thickness(0, 0, 4, 2),
                    ClipToBounds = true,
                    Cursor = Cursors.Hand,
                    ToolTip = name + " (click to swap/remove)",
                    Effect = Shadow()
                };

                if (bi != null) tile.Child = new Image { Source = bi, Stretch = Stretch.UniformToFill };
                else tile.Child = new TextBlock { Text = name.Length > 5 ? name.Substring(0, 5) : name, Foreground = BrushHex("#E2E8F0"), FontSize = 8, FontWeight = FontWeights.Bold, HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center };

                tile.MouseEnter += (s, e) => tile.BorderBrush = BrushHex("#FFFDE047");
                tile.MouseLeave += (s, e) => tile.BorderBrush = Grad("#88FDE047", "#6638BDF8", 135);
                string cardNameCopy = name;
                tile.MouseLeftButtonUp += (s, e) =>
                {
                    e.Handled = true;
                    OpenCardPicker("swap", idx, cardNameCopy);
                };
                _handWrap.Children.Add(tile);
            }
        }

        var addBtn = new Border
        {
            Width = 26, Height = 34,
            CornerRadius = new CornerRadius(5),
            Background = BrushHex("#551E293B"),
            BorderBrush = BrushHex("#8838BDF8"),
            BorderThickness = new Thickness(1),
            Cursor = Cursors.Hand,
            ToolTip = "Manually add card to hand",
            Child = new TextBlock { Text = "+", Foreground = BrushHex("#7DD3FC"), FontSize = 14, FontWeight = FontWeights.Bold, HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center }
        };
        addBtn.MouseEnter += (s, e) => addBtn.BorderBrush = BrushHex("#FFFDE047");
        addBtn.MouseLeave += (s, e) => addBtn.BorderBrush = BrushHex("#8838BDF8");
        addBtn.MouseLeftButtonUp += (s, e) =>
        {
            e.Handled = true;
            if (_pickerOpen && _pickerMode == "add") CloseCardPicker();
            else OpenCardPicker("add", -1, "");
        };
        _handWrap.Children.Add(addBtn);
    }

    private void RenderOptDrawer()
    {
        _optWrap.Children.Clear();
        var spent = _session.ContainsKey("spentHopt") ? _session["spentHopt"] as ArrayList : null;
        if (spent == null || spent.Count == 0)
        {
            _optWrap.Children.Add(new TextBlock
            {
                Text = "No once-per-turn effects spent yet.",
                Foreground = BrushHex("#64748B"),
                FontSize = 8.8,
                FontStyle = FontStyles.Italic,
                Margin = new Thickness(2, 1, 2, 1)
            });
            return;
        }
        foreach (object o in spent)
        {
            var item = o as Dictionary<string, object>;
            if (item == null) continue;
            string label = Convert.ToString(item["label"]);
            var chip = new Border
            {
                Background = BrushHex("#88450A0A"),
                BorderBrush = BrushHex("#AAF87171"),
                BorderThickness = new Thickness(0.9),
                CornerRadius = new CornerRadius(6),
                Padding = new Thickness(5.5, 1.5, 5.5, 1.5),
                Margin = new Thickness(0, 1.5, 3.5, 1.5),
                ToolTip = "Spent this turn: " + label,
                Child = new TextBlock
                {
                    Text = "● " + label,
                    Foreground = BrushHex("#FECACA"),
                    FontSize = 8.6,
                    FontWeight = FontWeights.SemiBold
                }
            };
            _optWrap.Children.Add(chip);
        }
    }

    private void RenderLastStepTarget(Dictionary<string, object> lastTarget)
    {
        _lastStepHost.Children.Clear();
        if (lastTarget == null) { _lastStepBar.Visibility = Visibility.Collapsed; return; }
        var legal = lastTarget["legalHandtraps"] as ArrayList;
        if (legal == null || legal.Count == 0) { _lastStepBar.Visibility = Visibility.Collapsed; return; }
        _lastStepBar.Visibility = Visibility.Visible;

        var row = new WrapPanel { VerticalAlignment = VerticalAlignment.Center };
        var bi = GetImg(lastTarget.ContainsKey("artFile") && lastTarget["artFile"] != null ? Convert.ToString(lastTarget["artFile"]) : null);
        if (bi != null)
        {
            row.Children.Add(new Border
            {
                Width = 19, Height = 19, CornerRadius = new CornerRadius(4), ClipToBounds = true,
                BorderBrush = BrushHex("#AAF43F5E"), BorderThickness = new Thickness(1), Margin = new Thickness(0, 0, 4, 0),
                ToolTip = "Just played: " + Convert.ToString(lastTarget["label"]),
                Child = new Image { Source = bi, Stretch = Stretch.UniformToFill }
            });
        }
        row.Children.Add(new TextBlock { Text = "HIT?", Foreground = BrushHex("#FDA4AF"), FontSize = 8.5, FontWeight = FontWeights.ExtraBold, VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(0, 0, 4, 0) });

        foreach (object o in legal)
        {
            var ht = o as Dictionary<string, object>;
            if (ht != null) row.Children.Add(BuildLegalHtButton(ht, Convert.ToString(lastTarget["unitId"]), true, true));
        }
        _lastStepHost.Children.Add(row);
    }

    private UIElement BuildVisualEquation(Dictionary<string, object> vf, bool compact)
    {
        if (vf == null) return new StackPanel();
        double sz = compact ? 24 : 36;
        var root = new StackPanel();

        var inputs = vf.ContainsKey("inputs") ? vf["inputs"] as ArrayList : null;
        var outputs = vf.ContainsKey("outputs") ? vf["outputs"] as ArrayList : null;
        var followUps = vf.ContainsKey("followUps") ? vf["followUps"] as ArrayList : null;
        string followUpLabel = vf.ContainsKey("followUpLabel") && vf["followUpLabel"] != null ? Convert.ToString(vf["followUpLabel"]) : "";
        string badge = vf.ContainsKey("badge") ? Convert.ToString(vf["badge"]) : "ACT";
        string extraTag = vf.ContainsKey("extraTag") ? Convert.ToString(vf["extraTag"]) : "";

        Func<Dictionary<string, object>, bool, double, UIElement> makeTile = (item, isOut, tileSz) =>
        {
            string shortName = Convert.ToString(item["short"]);
            string fullName = Convert.ToString(item["name"]);
            string zone = item.ContainsKey("zone") ? Convert.ToString(item["zone"]) : "";
            string art = item.ContainsKey("artFile") && item["artFile"] != null ? Convert.ToString(item["artFile"]) : null;
            var bi = GetImg(art);

            var grid = new Grid { Width = tileSz, Height = tileSz, Margin = new Thickness(0, 0, 2.5, 1.5), ToolTip = fullName + (string.IsNullOrEmpty(zone) ? "" : " (" + zone + ")") };
            var frame = new Border
            {
                Width = tileSz, Height = tileSz, CornerRadius = new CornerRadius(compact ? 4 : 6, compact ? 2 : 3, compact ? 4 : 6, compact ? 2 : 3),
                Background = BrushHex(isOut ? "#AA0C2438" : "#AA121B2E"),
                BorderBrush = isOut ? (Brush)Grad("#FFFDE047", "#FF38BDF8", 135) : BrushHex("#7794A3B8"),
                BorderThickness = new Thickness(isOut ? 1.4 : 1),
                ClipToBounds = true,
                Effect = isOut ? Glow(Color.FromRgb(56, 189, 248), 7) : Shadow()
            };
            if (bi != null) frame.Child = new Image { Source = bi, Stretch = Stretch.UniformToFill };
            else frame.Child = new TextBlock { Text = shortName, Foreground = BrushHex("#E2E8F0"), FontSize = compact ? 6.5 : 7.5, FontWeight = FontWeights.ExtraBold, TextWrapping = TextWrapping.Wrap, TextAlignment = TextAlignment.Center, HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center };
            grid.Children.Add(frame);

            if (!string.IsNullOrEmpty(zone) && !compact)
            {
                grid.Children.Add(new Border
                {
                    Background = BrushHex("#E6050914"),
                    CornerRadius = new CornerRadius(2.5),
                    Padding = new Thickness(2, 0, 2, 0),
                    HorizontalAlignment = HorizontalAlignment.Right,
                    VerticalAlignment = VerticalAlignment.Bottom,
                    Child = new TextBlock { Text = zone, Foreground = BrushHex("#FEF08A"), FontSize = 6.5, FontWeight = FontWeights.ExtraBold }
                });
            }
            return grid;
        };

        // Strict 3-column Grid: [Inputs] | [Exact Action Pill] | [Outputs] — outputs can NEVER wrap underneath inputs!
        var eqGrid = new Grid { VerticalAlignment = VerticalAlignment.Center };
        eqGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        eqGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        eqGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });

        var inPanel = new WrapPanel { VerticalAlignment = VerticalAlignment.Center, MaxWidth = compact ? 86 : 118 };
        if (inputs != null)
        {
            int maxIn = compact ? 2 : 3;
            for (int i = 0; i < Math.Min(inputs.Count, maxIn); i++)
            {
                if (i > 0) inPanel.Children.Add(new TextBlock { Text = "+", Foreground = BrushHex("#FDE047"), FontSize = compact ? 8.5 : 10, FontWeight = FontWeights.ExtraBold, VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(0, 0, 2.5, 0) });
                inPanel.Children.Add(makeTile(inputs[i] as Dictionary<string, object>, false, sz));
            }
        }
        Grid.SetColumn(inPanel, 0);
        eqGrid.Children.Add(inPanel);

        // Mechanic-coded Action Pill (SYNCHRO = white/cyan, FUSE = purple, XYZ = dark/gold, LINK = blue, NS = emerald, TRIBUTE = amber, REVIVE = teal)
        string b1 = "#AA0369A1", b2 = "#AA0F172A", fgHex = "#FFFFFF", bdHex = "#88FEF08A";
        if (badge == "SYNCHRO")      { b1 = "#F2F8FAFC"; b2 = "#E6BAE6FD"; fgHex = "#0F172A"; bdHex = "#EEFFFFFF"; }
        else if (badge == "FUSE")    { b1 = "#CC7E22CE"; b2 = "#CC4C1D95"; fgHex = "#FFFFFF"; bdHex = "#AAEA80FC"; }
        else if (badge == "XYZ")     { b1 = "#EE1E293B"; b2 = "#EE020617"; fgHex = "#FDE047"; bdHex = "#CCFACC15"; }
        else if (badge == "LINK")    { b1 = "#CC1D4ED8"; b2 = "#CC1E3A8A"; fgHex = "#FFFFFF"; bdHex = "#AA93C5FD"; }
        else if (badge == "NS")      { b1 = "#CC047857"; b2 = "#CC064E3B"; fgHex = "#FFFFFF"; bdHex = "#AA6EE7B7"; }
        else if (badge == "TRIBUTE") { b1 = "#CCB45309"; b2 = "#CC78350F"; fgHex = "#FEF3C7"; bdHex = "#CCFDE047"; }
        else if (badge == "REVIVE")  { b1 = "#CC0F766E"; b2 = "#CC115E59"; fgHex = "#CCFBF1"; bdHex = "#AA5EEAD4"; }

        var verbPill = new Border
        {
            Background = Grad(b1, b2, 90),
            BorderBrush = BrushHex(bdHex),
            BorderThickness = new Thickness(0.9),
            CornerRadius = new CornerRadius(5),
            Padding = new Thickness(compact ? 3.5 : 5, 1.5, compact ? 3.5 : 5, 1.5),
            Margin = new Thickness(2, 0, 4, 0),
            VerticalAlignment = VerticalAlignment.Center,
            Child = new TextBlock { Text = badge + " ▶", Foreground = BrushHex(fgHex), FontSize = compact ? 7.3 : 8.5, FontWeight = FontWeights.ExtraBold }
        };
        Grid.SetColumn(verbPill, 1);
        eqGrid.Children.Add(verbPill);

        var outPanel = new WrapPanel { VerticalAlignment = VerticalAlignment.Center };
        if (outputs != null)
        {
            int maxOut = compact ? 2 : 4;
            for (int i = 0; i < Math.Min(outputs.Count, maxOut); i++)
            {
                outPanel.Children.Add(makeTile(outputs[i] as Dictionary<string, object>, true, sz));
            }
        }
        if (!string.IsNullOrEmpty(extraTag))
        {
            outPanel.Children.Add(new Border
            {
                Background = BrushHex("#88065F46"),
                BorderBrush = BrushHex("#AA34D399"),
                BorderThickness = new Thickness(0.8),
                CornerRadius = new CornerRadius(5),
                Padding = new Thickness(4, 1, 4, 1),
                Margin = new Thickness(1, 0, 0, 0),
                VerticalAlignment = VerticalAlignment.Center,
                Child = new TextBlock { Text = extraTag, Foreground = BrushHex("#A7F3D0"), FontSize = compact ? 7.3 : 8.2, FontWeight = FontWeights.ExtraBold }
            });
        }
        Grid.SetColumn(outPanel, 2);
        eqGrid.Children.Add(outPanel);
        root.Children.Add(eqGrid);

        // Dedicated Deck Multi-Summon Strip (e.g. Junk Speeder -> exact Tuners currently in Deck!)
        if (!compact && followUps != null && followUps.Count > 0)
        {
            var fuWrap = new WrapPanel { Margin = new Thickness(0, 3.5, 0, 0), VerticalAlignment = VerticalAlignment.Center };
            fuWrap.Children.Add(new Border
            {
                Background = BrushHex("#660C4A6E"),
                BorderBrush = BrushHex("#8838BDF8"),
                BorderThickness = new Thickness(0.8),
                CornerRadius = new CornerRadius(4),
                Padding = new Thickness(4, 1, 4, 1),
                Margin = new Thickness(0, 0, 4, 1.5),
                VerticalAlignment = VerticalAlignment.Center,
                Child = new TextBlock { Text = (string.IsNullOrEmpty(followUpLabel) ? "DECK SS" : followUpLabel) + ":", Foreground = BrushHex("#7DD3FC"), FontSize = 7.8, FontWeight = FontWeights.ExtraBold }
            });
            for (int i = 0; i < followUps.Count; i++)
            {
                fuWrap.Children.Add(makeTile(followUps[i] as Dictionary<string, object>, true, 24));
            }
            root.Children.Add(fuWrap);
        }

        return root;
    }

    private Border BuildLegalHtButton(Dictionary<string, object> ht, string unitId, bool targetLastStep, bool mini)
    {
        string htId = Convert.ToString(ht["id"]);
        string key = ht.ContainsKey("key") ? Convert.ToString(ht["key"]) : "";
        string sh = Convert.ToString(ht["short"]);
        string full = ht.ContainsKey("label") ? Convert.ToString(ht["label"]) : sh;
        var bi1 = GetImg(ht.ContainsKey("artFile") && ht["artFile"] != null ? Convert.ToString(ht["artFile"]) : null);
        var bi2 = GetImg(ht.ContainsKey("secondaryArtFile") && ht["secondaryArtFile"] != null ? Convert.ToString(ht["secondaryArtFile"]) : null);
        string surv = (ht.ContainsKey("survivingInt") && ht["survivingInt"] != null) ? (" → " + ht["survivingInt"] + " INT") : "";

        double imgSz = mini ? 17 : 21;
        var sp = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };

        if (bi1 != null)
        {
            var artGrid = new Grid { Width = bi2 != null ? (imgSz + 9) : imgSz, Height = imgSz, Margin = new Thickness(0, 0, 3.5, 0) };
            artGrid.Children.Add(new Border
            {
                Width = imgSz, Height = imgSz, CornerRadius = new CornerRadius(3.5), ClipToBounds = true,
                BorderBrush = BrushHex("#CCF87171"), BorderThickness = new Thickness(1), HorizontalAlignment = HorizontalAlignment.Left,
                Child = new Image { Source = bi1, Stretch = Stretch.UniformToFill }
            });
            if (bi2 != null)
            {
                artGrid.Children.Add(new Border
                {
                    Width = imgSz - 2, Height = imgSz - 2, CornerRadius = new CornerRadius(3), ClipToBounds = true,
                    BorderBrush = BrushHex("#CCFDE047"), BorderThickness = new Thickness(1), HorizontalAlignment = HorizontalAlignment.Right, VerticalAlignment = VerticalAlignment.Bottom,
                    Child = new Image { Source = bi2, Stretch = Stretch.UniformToFill }
                });
            }
            sp.Children.Add(artGrid);
        }

        if (!string.IsNullOrEmpty(key) && !targetLastStep)
            sp.Children.Add(new TextBlock { Text = "[" + key + "] ", Foreground = BrushHex("#FDE047"), FontSize = mini ? 8 : 9, FontWeight = FontWeights.ExtraBold });
        sp.Children.Add(new TextBlock { Text = sh, Foreground = BrushHex("#FEE2E2"), FontSize = mini ? 8 : 9, FontWeight = FontWeights.Bold });

        var pill = new Border
        {
            Background = Grad("#803B0A18", "#70240712", 90),
            BorderBrush = BrushHex("#77FB7185"),
            BorderThickness = new Thickness(0.9),
            CornerRadius = new CornerRadius(6),
            Padding = new Thickness(mini ? 3 : 4, 2, mini ? 4.5 : 5.5, 2),
            Margin = new Thickness(0, 1.5, 3.5, 1.5),
            Cursor = Cursors.Hand,
            ToolTip = full + surv + (string.IsNullOrEmpty(key) || targetLastStep ? "" : " (Press " + key + ")"),
            Child = sp
        };
        pill.MouseEnter += (s, e) => pill.BorderBrush = BrushHex("#FFFDE047");
        pill.MouseLeave += (s, e) => pill.BorderBrush = BrushHex("#77FB7185");
        pill.MouseLeftButtonUp += async (s, e) => { e.Handled = true; await TriggerHandtrapAsync(htId, unitId, targetLastStep); };
        return pill;
    }

    private Grid BuildFannedCards(ArrayList top3, int intCount, string summary, bool compact)
    {
        double w = compact ? 74 : 96;
        double h = compact ? 42 : 56;
        double cw = compact ? 28 : 37;
        double ch = compact ? 37 : 48;

        var host = new Grid { Width = w, Height = h, VerticalAlignment = VerticalAlignment.Center, ToolTip = intCount + " INT: " + summary };
        var cv = new Canvas { Width = w, Height = h };
        double[] angles = new[] { -13.0, 0.0, 13.0 };
        double[] lefts = compact ? new[] { 1.0, 19.0, 37.0 } : new[] { 2.0, 26.0, 50.0 };
        double[] tops = new[] { 5.0, 0.0, 5.0 };
        double[] ops = new[] { 0.68, 1.0, 0.74 };
        int[] zs = new[] { 1, 3, 2 };

        int cnt = top3 != null ? Math.Min(3, top3.Count) : 0;
        for (int i = 0; i < cnt; i++)
        {
            var c = top3[i] as Dictionary<string, object>;
            if (c == null) continue;
            var bi = GetImg(c.ContainsKey("artFile") && c["artFile"] != null ? Convert.ToString(c["artFile"]) : null);
            var fr = new Border
            {
                Width = cw, Height = ch, CornerRadius = new CornerRadius(4.5),
                Background = BrushHex("#DD0B1324"),
                BorderBrush = i == 1 ? (Brush)Grad("#FFFDE047", "#FF38BDF8", 135) : BrushHex("#8894A3B8"),
                BorderThickness = new Thickness(i == 1 ? 1.5 : 0.9),
                Opacity = ops[i], ClipToBounds = true,
                RenderTransformOrigin = new Point(0.5, 0.5),
                RenderTransform = new RotateTransform(angles[i]),
                Effect = Shadow()
            };
            if (bi != null) fr.Child = new Image { Source = bi, Stretch = Stretch.UniformToFill };
            Canvas.SetLeft(fr, lefts[i]);
            Canvas.SetTop(fr, tops[i]);
            Panel.SetZIndex(fr, zs[i]);
            cv.Children.Add(fr);
        }
        host.Children.Add(cv);

        host.Children.Add(new Border
        {
            Background = Grad("#EE10B981", "#EE047857", 90),
            BorderBrush = BrushHex("#CCFDE047"),
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(9),
            Padding = new Thickness(5.5, 1, 5.5, 1),
            HorizontalAlignment = HorizontalAlignment.Right,
            VerticalAlignment = VerticalAlignment.Bottom,
            Child = new TextBlock { Text = intCount + " INT", Foreground = Brushes.White, FontWeight = FontWeights.ExtraBold, FontSize = compact ? 8.5 : 10 }
        });
        return host;
    }

    private void RenderStepArea(Dictionary<string, object> plan)
    {
        _stepHost.Children.Clear();
        var options = plan["options"] as ArrayList;
        var curBoard = plan["currentBoard"] as Dictionary<string, object>;
        int curInt = curBoard != null ? Convert.ToInt32(curBoard["intCount"]) : 0;
        var htsInHand = plan["handtrapsInHand"] as ArrayList;
        int htCnt = htsInHand != null ? htsInHand.Count : 0;

        if (options == null || options.Count == 0)
        {
            string dsNow = _session != null && _session.ContainsKey("deepStatus") ? Convert.ToString(_session["deepStatus"]) : "verified";
            if (dsNow == "refining")
            {
                var spinPanel = new StackPanel { VerticalAlignment = VerticalAlignment.Center };
                spinPanel.Children.Add(new TextBlock
                {
                    Text = "◌ SOLVING LIVE IN REAL OCGCORE.DLL...",
                    Foreground = BrushHex("#7DD3FC"), FontWeight = FontWeights.ExtraBold, FontSize = 11, Effect = Shadow()
                });
                spinPanel.Children.Add(new TextBlock
                {
                    Text = "12-thread Transposition-Table MCTS (0 weights) • first line streams in ~1.2s",
                    Foreground = BrushHex("#CBD5E1"), FontSize = 9, TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0, 3, 0, 0)
                });
                _stepHost.Children.Add(new Border
                {
                    CornerRadius = new CornerRadius(10, 3, 10, 3),
                    Background = Grad("#900C1E38", "#80071226", 135),
                    BorderBrush = Grad("#CC38BDF8", "#CCFDE047", 0),
                    BorderThickness = new Thickness(1.2),
                    Padding = new Thickness(9, 8, 9, 8),
                    Child = spinPanel
                });
                return;
            }
            var endDock = new DockPanel();
            var fan = BuildFannedCards(curBoard != null ? curBoard["top3Cards"] as ArrayList : null, curInt, curBoard != null ? Convert.ToString(curBoard["summary"]) : "", false);
            DockPanel.SetDock(fan, Dock.Right);
            endDock.Children.Add(fan);

            var left = new StackPanel { Margin = new Thickness(0, 0, 8, 0), VerticalAlignment = VerticalAlignment.Center };
            left.Children.Add(new TextBlock
            {
                Text = string.Format("✦ ENDBOARD • {0} INT{1}", curInt, htCnt > 0 ? " + " + htCnt + " HT" : ""),
                Foreground = BrushHex("#6EE7B7"), FontWeight = FontWeights.ExtraBold, FontSize = 12.5, Effect = Shadow()
            });
            left.Children.Add(new TextBlock
            {
                Text = curBoard != null ? Convert.ToString(curBoard["summary"]) : "",
                Foreground = BrushHex("#E2E8F0"), FontSize = 10, TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0, 3, 0, 0)
            });
            endDock.Children.Add(left);

            _stepHost.Children.Add(new Border
            {
                CornerRadius = new CornerRadius(10, 3, 10, 3),
                Background = Grad("#90063B2C", "#8005221B", 135),
                BorderBrush = Grad("#CCFDE047", "#CC34D399", 0),
                BorderThickness = new Thickness(1.3),
                Padding = new Thickness(9, 8, 9, 8),
                Child = endDock
            });
            return;
        }

        var activePhase = _session != null && _session.ContainsKey("activePhase") ? _session["activePhase"] as Dictionary<string, object> : null;
        string activeUnitId = activePhase != null && activePhase.ContainsKey("unitId") ? Convert.ToString(activePhase["unitId"]) : null;
        Dictionary<string, object> primaryOpt = options[0] as Dictionary<string, object>;
        if (!string.IsNullOrEmpty(activeUnitId))
        {
            foreach (object o in options)
            {
                var cand = o as Dictionary<string, object>;
                if (cand != null && Convert.ToString(cand["unitId"]) == activeUnitId) { primaryOpt = cand; break; }
            }
        }

        _stepHost.Children.Add(BuildPrimaryStepCard(primaryOpt, activePhase));

        // Show up to 3 slim alternative branches (so sticky PREV #1 is ALWAYS visible & clickable!)
        int shown = 0;
        for (int i = 0; i < options.Count && shown < 3; i++)
        {
            var alt = options[i] as Dictionary<string, object>;
            if (alt == null || alt == primaryOpt) continue;
            _stepHost.Children.Add(BuildCompactBranchRow(alt));
            shown++;
        }
    }

    private Border BuildPrimaryStepCard(Dictionary<string, object> opt, Dictionary<string, object> activePhase)
    {
        string unitId = Convert.ToString(opt["unitId"]);
        int optNum = opt.ContainsKey("index") ? Convert.ToInt32(opt["index"]) : 1;
        int projInt = Convert.ToInt32(opt["projectedInterruptions"]);
        int certInt = opt.ContainsKey("certainInt") && opt["certainInt"] != null ? Convert.ToInt32(opt["certainInt"]) : projInt;
        int medInt = opt.ContainsKey("medianInt") && opt["medianInt"] != null ? Convert.ToInt32(opt["medianInt"]) : certInt;
        int ceilInt = opt.ContainsKey("ceilingInt") && opt["ceilingInt"] != null ? Convert.ToInt32(opt["ceilingInt"]) : certInt;
        int effDraws = opt.ContainsKey("effectiveDraws") && opt["effectiveDraws"] != null ? Convert.ToInt32(opt["effectiveDraws"]) : 0;
        double unbProb = opt.ContainsKey("unbrickProb") && opt["unbrickProb"] != null ? Convert.ToDouble(opt["unbrickProb"]) : 0.0;
        var scaryHts = opt.ContainsKey("scaryHandtraps") ? opt["scaryHandtraps"] as ArrayList : null;
        int stepsLeft = Convert.ToInt32(opt["stepsRemaining"]);
        bool nibWarn = Convert.ToBoolean(opt["nibiruWarning"]);
        string metaEv = opt.ContainsKey("metaEV") ? Convert.ToString(opt["metaEV"]) : "?";
        string oneHt = opt.ContainsKey("oneHtAvgInt") ? Convert.ToString(opt["oneHtAvgInt"]) : "?";
        string twoHt = opt.ContainsKey("twoHtAvgInt") ? Convert.ToString(opt["twoHtAvgInt"]) : "?";
        string edDraws = opt.ContainsKey("fuwalosEdDraws") && opt["fuwalosEdDraws"] != null ? Convert.ToString(opt["fuwalosEdDraws"]) : null;
        var vf = opt.ContainsKey("visualFlow") ? opt["visualFlow"] as Dictionary<string, object> : null;
        var legalHts = opt.ContainsKey("legalHandtraps") ? opt["legalHandtraps"] as ArrayList : null;

        var phaseDict = activePhase != null && activePhase.ContainsKey("phase") ? activePhase["phase"] as Dictionary<string, object> : null;
        int phaseIdx = activePhase != null && activePhase.ContainsKey("phaseIndex") ? Convert.ToInt32(activePhase["phaseIndex"]) : 0;
        int totalPhases = activePhase != null && activePhase.ContainsKey("totalPhases") ? Convert.ToInt32(activePhase["totalPhases"]) : 1;
        var allPhases = activePhase != null && activePhase.ContainsKey("allPhases") ? activePhase["allPhases"] as ArrayList : null;
        var phaseLegalHts = phaseDict != null && phaseDict.ContainsKey("legalHandtraps") ? phaseDict["legalHandtraps"] as ArrayList : legalHts;
        bool phaseCheckHt = phaseDict != null && phaseDict.ContainsKey("checkHt") ? Convert.ToBoolean(phaseDict["checkHt"]) : (legalHts != null && legalHts.Count > 0);
        string confirmTxt = phaseDict != null && phaseDict.ContainsKey("confirmLabel") ? Convert.ToString(phaseDict["confirmLabel"]) : "✓ DONE [SPACE]";

        var mainSp = new StackPanel();
        var topDock = new DockPanel();

        var fan = BuildFannedCards(opt["top3Cards"] as ArrayList, projInt, Convert.ToString(opt["projectedSummary"]), false);
        DockPanel.SetDock(fan, Dock.Right);
        topDock.Children.Add(fan);

        var left = new StackPanel { Margin = new Thickness(0, 0, 6, 0) };

        // Row 1: Golden-Cyan Diamond Crest [1] + VISUAL CARD-ART EQUATION
        var eqRow = new DockPanel();
        var numBadge = new Border
        {
            Width = 22, Height = 22, CornerRadius = new CornerRadius(6, 2, 6, 2),
            Background = Grad("#FACC15", "#0284C7", 135),
            BorderBrush = BrushHex("#CCFEF08A"), BorderThickness = new Thickness(1),
            Margin = new Thickness(0, 0, 6, 0), VerticalAlignment = VerticalAlignment.Center,
            Child = new TextBlock { Text = optNum.ToString(), Foreground = BrushHex("#040914"), FontWeight = FontWeights.Black, FontSize = 11.5, HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center }
        };
        DockPanel.SetDock(numBadge, Dock.Left);
        eqRow.Children.Add(numBadge);
        eqRow.Children.Add(BuildVisualEquation(vf, false));
        left.Children.Add(eqRow);

        // Row 2: Compact Jewel Metrics Strip (Certain / Median / Ceiling + Unbrick + EV/1HT/2HT)
        var statRow = new WrapPanel { Margin = new Thickness(0, 6, 0, 0) };
        if (effDraws > 0)
        {
            statRow.Children.Add(MakeStatChip("CERT " + certInt, "#66065F46", "#6EE7B7"));
            statRow.Children.Add(MakeStatChip("MED " + medInt, "#660369A1", "#7DD3FC"));
            statRow.Children.Add(MakeStatChip("CEIL " + ceilInt, "#7792400E", "#FDE047"));
            if (certInt <= 1 && unbProb >= 0.12)
                statRow.Children.Add(MakeStatChip("🎲 " + Math.Round(unbProb * 100) + "% UNBRICK", "#88065F46", "#A7F3D0"));
        }
        statRow.Children.Add(MakeStatChip("EV " + metaEv, "#660C4A6E", "#7DD3FC"));
        statRow.Children.Add(MakeStatChip("1HT " + oneHt, "#6678350F", "#FDE047"));
        statRow.Children.Add(MakeStatChip("2HT " + twoHt, "#664C1D95", "#E9D5FF"));
        if (!string.IsNullOrEmpty(edDraws)) statRow.Children.Add(MakeStatChip("ED " + edDraws, "#551E293B", "#CBD5E1"));
        if (opt.ContainsKey("ocgVerified") && opt["ocgVerified"] != null)
        {
            bool ocgOk = Convert.ToBoolean(opt["ocgVerified"]);
            var ocgChip = MakeStatChip(ocgOk ? "✓ OCG" : "⚠ OCG", ocgOk ? "#AA065F46" : "#AA92400E", ocgOk ? "#6EE7B7" : "#FDE047");
            var zArr = opt.ContainsKey("ocgZoneLayout") ? opt["ocgZoneLayout"] as ArrayList : null;
            if (ocgOk && zArr != null && zArr.Count > 0)
            {
                var zStrs = new List<string>();
                foreach (object z in zArr) zStrs.Add(Convert.ToString(z));
                ocgChip.ToolTip = "Verified live inside real EDOPro ocgcore.dll! Final zones: " + string.Join(" | ", zStrs);
            }
            else if (!ocgOk && opt.ContainsKey("ocgFailReason") && opt["ocgFailReason"] != null)
            {
                ocgChip.ToolTip = "OCGCore warning: " + Convert.ToString(opt["ocgFailReason"]);
            }
            statRow.Children.Add(ocgChip);
        }
        if (nibWarn) statRow.Children.Add(MakeStatChip("⚠ NIB", "#AA7F1D1D", "#FCA5A5"));
        left.Children.Add(statRow);

        // Row 2b: Scary Handtrap Warnings specific to THIS line
        if (scaryHts != null && scaryHts.Count > 0)
        {
            var warnRow = new WrapPanel { Margin = new Thickness(0, 4, 0, 0) };
            foreach (object o in scaryHts)
            {
                var sh = o as Dictionary<string, object>;
                if (sh == null) continue;
                string sLbl = Convert.ToString(sh["label"]);
                int sDrop = Convert.ToInt32(sh["dropInt"]);
                int sPct = Convert.ToInt32(sh["usagePct"]);
                string sChoke = sh.ContainsKey("chokepoint") && sh["chokepoint"] != null ? Convert.ToString(sh["chokepoint"]) : "";
                var chip = MakeStatChip("⚠ " + sLbl + " -" + sDrop + " (" + sPct + "%)", "#887F1D1D", "#FDA4AF");
                if (!string.IsNullOrEmpty(sChoke)) chip.ToolTip = "Scary chokepoint: " + sLbl + " on " + sChoke + " (-" + sDrop + " INT)";
                warnRow.Children.Add(chip);
            }
            left.Children.Add(warnRow);
        }

        topDock.Children.Add(left);
        mainSp.Children.Add(topDock);

        // Row 3: Granular Chain-Link Phase Stepper (Activate -> Check HT -> Summon -> Trigger -> Check HT -> Add!)
        var phaseSp = new StackPanel();
        if (totalPhases > 1 && allPhases != null)
        {
            var stepStrip = new WrapPanel { Margin = new Thickness(0, 0, 0, 4) };
            for (int pi = 0; pi < allPhases.Count; pi++)
            {
                var pMeta = allPhases[pi] as Dictionary<string, object>;
                string pBadge = pMeta != null ? Convert.ToString(pMeta["badge"]) : ("STEP " + (pi + 1));
                bool isCur = (pi == phaseIdx);
                bool isDone = (pi < phaseIdx);
                if (pi > 0) stepStrip.Children.Add(new TextBlock { Text = "›", Foreground = BrushHex("#475569"), FontSize = 9, FontWeight = FontWeights.Bold, Margin = new Thickness(1, 0, 3, 0), VerticalAlignment = VerticalAlignment.Center });
                stepStrip.Children.Add(new Border
                {
                    Background = BrushHex(isCur ? "#CC0284C7" : (isDone ? "#66065F46" : "#441E293B")),
                    BorderBrush = BrushHex(isCur ? "#FFFDE047" : (isDone ? "#AA34D399" : "#33475569")),
                    BorderThickness = new Thickness(isCur ? 1.1 : 0.7),
                    CornerRadius = new CornerRadius(4),
                    Padding = new Thickness(4.5, 1, 4.5, 1),
                    Margin = new Thickness(0, 0, 2, 1),
                    Child = new TextBlock
                    {
                        Text = (isDone ? "✓ " : ((pi + 1) + ". ")) + pBadge,
                        Foreground = BrushHex(isCur ? "#FFFFFF" : (isDone ? "#6EE7B7" : "#64748B")),
                        FontSize = 7.8,
                        FontWeight = isCur ? FontWeights.ExtraBold : FontWeights.SemiBold
                    }
                });
            }
            phaseSp.Children.Add(stepStrip);
        }

        string curTitle = phaseDict != null && phaseDict.ContainsKey("title")
            ? Convert.ToString(phaseDict["title"])
            : ((vf != null && vf.ContainsKey("resolvedText") && vf["resolvedText"] != null) ? Convert.ToString(vf["resolvedText"]) : Convert.ToString(opt["label"]));
        string curBadge = phaseDict != null && phaseDict.ContainsKey("badge") ? Convert.ToString(phaseDict["badge"]) : "DO";

        var titleDock = new DockPanel();
        var curPill = new Border
        {
            Background = BrushHex(phaseCheckHt ? "#BB9A3412" : "#BB065F46"),
            BorderBrush = BrushHex(phaseCheckHt ? "#FFFDE047" : "#AA34D399"),
            BorderThickness = new Thickness(0.8),
            CornerRadius = new CornerRadius(4),
            Padding = new Thickness(4.5, 1, 4.5, 1),
            Margin = new Thickness(0, 0, 5, 0),
            VerticalAlignment = VerticalAlignment.Top,
            Child = new TextBlock { Text = (totalPhases > 1 ? ("NOW " + (phaseIdx + 1) + "/" + totalPhases + " • ") : "") + curBadge, Foreground = Brushes.White, FontSize = 7.8, FontWeight = FontWeights.ExtraBold }
        };
        DockPanel.SetDock(curPill, Dock.Left);
        titleDock.Children.Add(curPill);
        titleDock.Children.Add(new TextBlock
        {
            Text = curTitle,
            Foreground = BrushHex("#F8FAFC"),
            FontSize = 9.8,
            FontWeight = FontWeights.Bold,
            TextWrapping = TextWrapping.Wrap,
            LineHeight = 13.5,
            MaxHeight = 82,
            TextTrimming = TextTrimming.WordEllipsis
        });
        phaseSp.Children.Add(titleDock);

        // Show exact card art strip for THIS granular phase when resolving a summon/search/revive!
        var pCards = phaseDict != null && phaseDict.ContainsKey("cards") ? phaseDict["cards"] as ArrayList : null;
        if (totalPhases > 1 && pCards != null && pCards.Count > 0 && !phaseCheckHt)
        {
            var cWrap = new WrapPanel { Margin = new Thickness(0, 4, 0, 0) };
            foreach (object co in pCards)
            {
                var ci = co as Dictionary<string, object>;
                if (ci == null) continue;
                string cn = Convert.ToString(ci["name"]);
                var bi = GetImg(ci.ContainsKey("artFile") && ci["artFile"] != null ? Convert.ToString(ci["artFile"]) : null);
                var spC = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
                if (bi != null)
                {
                    spC.Children.Add(new Border
                    {
                        Width = 20, Height = 20, CornerRadius = new CornerRadius(3.5), ClipToBounds = true,
                        BorderBrush = BrushHex("#CCFDE047"), BorderThickness = new Thickness(0.9), Margin = new Thickness(0, 0, 4, 0),
                        Child = new Image { Source = bi, Stretch = Stretch.UniformToFill }
                    });
                }
                spC.Children.Add(new TextBlock { Text = cn, Foreground = BrushHex("#FEF08A"), FontSize = 8.6, FontWeight = FontWeights.Bold, VerticalAlignment = VerticalAlignment.Center });
                cWrap.Children.Add(new Border
                {
                    Background = BrushHex("#770C2438"),
                    BorderBrush = BrushHex("#6638BDF8"),
                    BorderThickness = new Thickness(0.8),
                    CornerRadius = new CornerRadius(5),
                    Padding = new Thickness(4, 2, 6, 2),
                    Margin = new Thickness(0, 1, 4, 1),
                    Child = spC
                });
            }
            phaseSp.Children.Add(cWrap);
        }

        mainSp.Children.Add(new Border
        {
            Background = BrushHex("#77071327"),
            BorderBrush = BrushHex(phaseCheckHt ? "#88F59E0B" : "#8834D399"),
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(6),
            Padding = new Thickness(6.5, 5, 6.5, 5),
            Margin = new Thickness(0, 6, 0, 0),
            Child = phaseSp
        });

        // Row 4: ONLY the Handtraps legal on THIS EXACT PHASE (hidden during pure resolution steps!)
        if (phaseCheckHt && phaseLegalHts != null && phaseLegalHts.Count > 0)
        {
            var htRow = new WrapPanel { Margin = new Thickness(0, 5, 0, 0), VerticalAlignment = VerticalAlignment.Center };
            htRow.Children.Add(new TextBlock { Text = "⚡ HT?", Foreground = BrushHex("#FB7185"), FontSize = 8.8, FontWeight = FontWeights.ExtraBold, VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(0, 0, 4, 0) });
            foreach (object o in phaseLegalHts)
            {
                var h = o as Dictionary<string, object>;
                if (h != null) htRow.Children.Add(BuildLegalHtButton(h, unitId, false, false));
            }
            mainSp.Children.Add(htRow);
        }

        // Row 5: Clean Footer with Prominent Backtrack [U] + Step Counter + Confirm Phase [SPACE] + Optional Skip-All
        var actRow = new DockPanel { Margin = new Thickness(0, 6, 0, 0) };
        var btnBar = new StackPanel { Orientation = Orientation.Horizontal };
        bool canUndoNow = _session != null && _session.ContainsKey("canUndo") && Convert.ToBoolean(_session["canUndo"]);
        if (canUndoNow)
        {
            var backBtn = MakeBtn("↺ BACK [U]", "#77334155", "#E2E8F0", "Backtrack 1 phase or undo last play [U]");
            backBtn.Padding = new Thickness(7, 3.5, 7, 3.5);
            backBtn.FontSize = 8.6;
            backBtn.Margin = new Thickness(0, 0, 4, 0);
            backBtn.Click += async (s, e) => await CallAndRenderAsync("POST", "/api/session/undo", new Dictionary<string, object>());
            btnBar.Children.Add(backBtn);
        }
        if (totalPhases > 1)
        {
            var skipBtn = MakeBtn("⟫ ALL", "#661E293B", "#94A3B8", "Commit entire play at once without sub-steps");
            skipBtn.Padding = new Thickness(6, 3.5, 6, 3.5);
            skipBtn.FontSize = 8.5;
            skipBtn.Margin = new Thickness(0, 0, 4, 0);
            skipBtn.Click += async (s, e) => await CallAndRenderAsync("POST", "/api/session/choose", new Dictionary<string, object> { { "unitId", unitId }, { "commitAll", true } });
            btnBar.Children.Add(skipBtn);
        }
        var doneBtn = MakeBtn(confirmTxt, "#DD059669", "#FFFFFF", Convert.ToString(opt["instruction"]));
        doneBtn.Padding = new Thickness(10, 3.5, 10, 3.5);
        doneBtn.FontSize = 9.5;
        doneBtn.Click += async (s, e) => await ChooseOptionAsync(optNum);
        btnBar.Children.Add(doneBtn);
        DockPanel.SetDock(btnBar, Dock.Right);
        actRow.Children.Add(btnBar);

        bool isCont = opt.ContainsKey("isContinuation") && opt["isContinuation"] != null && Convert.ToBoolean(opt["isContinuation"]);
        actRow.Children.Add(new TextBlock
        {
            Text = (isCont ? "★ LINE • " : "") + (stepsLeft > 1 ? string.Format("{0} plays left", stepsLeft - 1) : "Final play"),
            Foreground = BrushHex(isCont ? "#6EE7B7" : "#94A3B8"), FontSize = 8.5, FontWeight = FontWeights.SemiBold, VerticalAlignment = VerticalAlignment.Center
        });
        mainSp.Children.Add(actRow);

        return new Border
        {
            CornerRadius = new CornerRadius(10, 3, 10, 3),
            Background = Grad("#920C182E", "#8607101F", 135),
            BorderBrush = Grad("#BBFDE047", "#BB38BDF8", 0),
            BorderThickness = new Thickness(1.2),
            Padding = new Thickness(9, 7, 9, 7),
            Margin = new Thickness(0, 0, 0, 5),
            ToolTip = Convert.ToString(opt["instruction"]),
            Child = mainSp
        };
    }

    private Border MakeStatChip(string text, string bgHex, string fgHex)
    {
        return new Border
        {
            Background = BrushHex(bgHex),
            CornerRadius = new CornerRadius(4.5),
            Padding = new Thickness(4.5, 1, 4.5, 1),
            Margin = new Thickness(0, 0, 3.5, 0),
            Child = new TextBlock { Text = text, Foreground = BrushHex(fgHex), FontSize = 8.5, FontWeight = FontWeights.ExtraBold }
        };
    }

    private Border BuildCompactBranchRow(Dictionary<string, object> opt)
    {
        int idx = Convert.ToInt32(opt["index"]);
        int projInt = Convert.ToInt32(opt["projectedInterruptions"]);
        string metaEv = opt.ContainsKey("metaEV") ? Convert.ToString(opt["metaEV"]) : "?";
        string oneHt = opt.ContainsKey("oneHtAvgInt") ? Convert.ToString(opt["oneHtAvgInt"]) : "?";
        var vf = opt.ContainsKey("visualFlow") ? opt["visualFlow"] as Dictionary<string, object> : null;

        var dock = new DockPanel();
        var fan = BuildFannedCards(opt["top3Cards"] as ArrayList, projInt, Convert.ToString(opt["projectedSummary"]), true);
        DockPanel.SetDock(fan, Dock.Right);
        dock.Children.Add(fan);

        var left = new StackPanel { Margin = new Thickness(0, 0, 5, 0), VerticalAlignment = VerticalAlignment.Center };
        var row = new DockPanel();
        var numBadge = new Border
        {
            Width = 18, Height = 18, CornerRadius = new CornerRadius(4.5),
            Background = BrushHex("#881E293B"), BorderBrush = BrushHex("#88818CF8"), BorderThickness = new Thickness(1),
            Margin = new Thickness(0, 0, 5, 0), VerticalAlignment = VerticalAlignment.Center,
            Child = new TextBlock { Text = idx.ToString(), Foreground = BrushHex("#E0E7FF"), FontWeight = FontWeights.ExtraBold, FontSize = 9.5, HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center }
        };
        DockPanel.SetDock(numBadge, Dock.Left);
        row.Children.Add(numBadge);
        row.Children.Add(BuildVisualEquation(vf, true));
        left.Children.Add(row);

        string altTxt = (vf != null && vf.ContainsKey("resolvedText") && vf["resolvedText"] != null) ? Convert.ToString(vf["resolvedText"]) : Convert.ToString(opt["label"]);
        left.Children.Add(new TextBlock
        {
            Text = altTxt,
            Foreground = BrushHex("#CBD5E1"),
            FontSize = 8.2,
            TextWrapping = TextWrapping.Wrap,
            MaxHeight = 26,
            TextTrimming = TextTrimming.WordEllipsis,
            Margin = new Thickness(23, 2, 0, 0)
        });

        var stats = new WrapPanel { Margin = new Thickness(23, 2.5, 0, 0) };
        bool wasPrevTop = opt.ContainsKey("wasPrevTop") && opt["wasPrevTop"] != null && Convert.ToBoolean(opt["wasPrevTop"]);
        if (wasPrevTop) stats.Children.Add(MakeStatChip("★ PREV #1", "#99854D0E", "#FEF08A"));
        if (opt.ContainsKey("ocgVerified") && opt["ocgVerified"] != null)
        {
            bool ocgOk = Convert.ToBoolean(opt["ocgVerified"]);
            stats.Children.Add(MakeStatChip(ocgOk ? "✓ OCG" : "⚠ OCG", ocgOk ? "#88065F46" : "#8892400E", ocgOk ? "#6EE7B7" : "#FDE047"));
        }
        stats.Children.Add(MakeStatChip("EV " + metaEv, "#551E293B", "#A5B4FC"));
        stats.Children.Add(MakeStatChip("1HT " + oneHt, "#551E293B", "#FDE047"));
        left.Children.Add(stats);
        dock.Children.Add(left);

        var card = new Border
        {
            CornerRadius = new CornerRadius(8, 2, 8, 2),
            Background = BrushHex("#680A1222"),
            BorderBrush = BrushHex("#44818CF8"),
            BorderThickness = new Thickness(0.9),
            Padding = new Thickness(7, 4.5, 7, 4.5),
            Margin = new Thickness(0, 0, 0, 3.5),
            Cursor = Cursors.Hand,
            ToolTip = Convert.ToString(opt["label"]) + " — " + Convert.ToString(opt["instruction"]),
            Child = dock
        };
        card.MouseEnter += (s, e) => card.BorderBrush = BrushHex("#EEFDE047");
        card.MouseLeave += (s, e) => card.BorderBrush = BrushHex("#44818CF8");
        card.MouseLeftButtonUp += async (s, e) => await ChooseOptionAsync(idx);
        return card;
    }

    [STAThread]
    public static void Main(string[] args)
    {
        string apiBase = args.Length > 0 ? args[0] : "http://127.0.0.1:3847";
        string artDir = "";
        var candidates = new List<string>();
        if (args.Length > 1) candidates.Add(args[1]);
        candidates.Add(System.IO.Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "..", "data", "art-cache"));
        candidates.Add(System.IO.Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "data", "art-cache"));
        candidates.Add(System.IO.Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".gemini", "antigravity", "scratch", "md-combo-facilitator", "data", "art-cache"));
        foreach (string c in candidates)
        {
            try
            {
                string full = System.IO.Path.GetFullPath(c);
                if (Directory.Exists(full)) { artDir = full; break; }
            }
            catch { }
        }
        var app = new Application();
        app.Run(new OverlayApp(apiBase, artDir));
    }
}
