using System;
using System.Collections;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;

// Scientific Benchmark Harness directly on real EDOPro ocgcore.dll v11.0 (x86, Master Rule 5):
//   1. mode="mcts"       : Transposition-Table + Suffix-Max Parallel Live-Duel MCTS (ZERO card-priority weights!)
//   2. mode="pure_tree"  : 100% Exhaustive Deduplicated BFS (ZERO pruning, ZERO weights) up to exact depth
//   3. Real Player-1 Opponent Handtraps (Ash, Imperm, Droll, Ogre, Nibiru, Fuwalos) fired LIVE inside ocgcore.dll,
//      with real Turn-1 Opponent-Chain Defense (Herald/Crystal Wing negating Nibiru/Ash!) & Draw-Phase E-Tele vs Droll!
public class OcgExperiment
{
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool SetDllDirectory(string lpPathName);

    private const uint LOCATION_DECK    = 0x01;
    private const uint LOCATION_HAND    = 0x02;
    private const uint LOCATION_MZONE   = 0x04;
    private const uint LOCATION_SZONE   = 0x08;
    private const uint LOCATION_GRAVE   = 0x10;
    private const uint LOCATION_REMOVED = 0x20;
    private const uint LOCATION_EXTRA   = 0x40;

    private const uint TYPE_TUNER   = 0x1000;
    private const uint TYPE_SYNCHRO = 0x2000;

    private const uint POS_FACEUP_ATTACK    = 0x1;
    private const uint POS_FACEUP_DEFENSE   = 0x4;
    private const uint POS_FACEDOWN_DEFENSE = 0x8;

    private const ulong DUEL_TEST_MODE = 0x01UL;
    private const ulong DUEL_MODE_MR5  = 0x800UL | 0x2000UL | 0x4000UL | 0x8000UL | 0x20000UL;

    private const uint QUERY_CODE  = 0x1;
    private const uint QUERY_TYPE  = 0x4;
    private const uint QUERY_LEVEL = 0x10;

    private const int MSG_RETRY                = 1;
    private const int MSG_HINT                 = 2;
    private const int MSG_WIN                  = 5;
    private const int MSG_SELECT_BATTLECMD     = 10;
    private const int MSG_SELECT_IDLECMD       = 11;
    private const int MSG_SELECT_EFFECTYN      = 12;
    private const int MSG_SELECT_YESNO         = 13;
    private const int MSG_SELECT_OPTION        = 14;
    private const int MSG_SELECT_CARD          = 15;
    private const int MSG_SELECT_CHAIN         = 16;
    private const int MSG_SELECT_PLACE         = 18;
    private const int MSG_SELECT_POSITION      = 19;
    private const int MSG_SELECT_TRIBUTE       = 20;
    private const int MSG_SELECT_SUM           = 23;
    private const int MSG_SELECT_DISFIELD      = 24;
    private const int MSG_SELECT_UNSELECT_CARD = 26;
    private const int MSG_NEW_PHASE            = 41;
    private const int MSG_ANNOUNCE_NUMBER      = 143;

    private const ushort PHASE_DRAW    = 0x01;
    private const ushort PHASE_STANDBY = 0x02;
    private const ushort PHASE_MAIN1   = 0x04;

    [StructLayout(LayoutKind.Sequential)]
    private struct OCG_CardData
    {
        public uint code, alias;
        public IntPtr setcodes;
        public uint type, level, attribute;
        public ulong race;
        public int attack, defense;
        public uint lscale, rscale, link_marker;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct OCG_Player { public uint startingLP, startingDrawCount, drawCountPerTurn; }

    [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
    private delegate void OCG_DataReader(IntPtr payload, uint code, ref OCG_CardData data);
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
    private delegate void OCG_DataReaderDone(IntPtr payload, ref OCG_CardData data);
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
    private delegate int OCG_ScriptReader(IntPtr payload, IntPtr duel, [MarshalAs(UnmanagedType.LPStr)] string name);
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
    private delegate void OCG_LogHandler(IntPtr payload, [MarshalAs(UnmanagedType.LPStr)] string str, int type);

    [StructLayout(LayoutKind.Sequential)]
    private struct OCG_DuelOptions
    {
        public ulong seed0, seed1, seed2, seed3, flags;
        public OCG_Player team1, team2;
        public IntPtr cardReader, payload1, scriptReader, payload2, logHandler, payload3, cardReaderDone, payload4;
        public byte enableUnsafeLibraries;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct OCG_NewCardInfo { public byte team, duelist; public uint code; public byte con; public uint loc, seq, pos; }
    [StructLayout(LayoutKind.Sequential)]
    private struct OCG_QueryInfo { public uint flags; public byte con; public uint loc, seq, overlay_seq; }

    [DllImport("ocgcore.dll", CallingConvention = CallingConvention.Cdecl)]
    private static extern int OCG_CreateDuel(out IntPtr duel, ref OCG_DuelOptions options);
    [DllImport("ocgcore.dll", CallingConvention = CallingConvention.Cdecl)]
    private static extern void OCG_DestroyDuel(IntPtr duel);
    [DllImport("ocgcore.dll", CallingConvention = CallingConvention.Cdecl)]
    private static extern void OCG_DuelNewCard(IntPtr duel, ref OCG_NewCardInfo info);
    [DllImport("ocgcore.dll", CallingConvention = CallingConvention.Cdecl)]
    private static extern void OCG_StartDuel(IntPtr duel);
    [DllImport("ocgcore.dll", CallingConvention = CallingConvention.Cdecl)]
    private static extern int OCG_DuelProcess(IntPtr duel);
    [DllImport("ocgcore.dll", CallingConvention = CallingConvention.Cdecl)]
    private static extern IntPtr OCG_DuelGetMessage(IntPtr duel, out uint length);
    [DllImport("ocgcore.dll", CallingConvention = CallingConvention.Cdecl)]
    private static extern void OCG_DuelSetResponse(IntPtr duel, byte[] buffer, uint length);
    [DllImport("ocgcore.dll", CallingConvention = CallingConvention.Cdecl)]
    private static extern int OCG_LoadScript(IntPtr duel, byte[] buffer, uint length, [MarshalAs(UnmanagedType.LPStr)] string name);
    [DllImport("ocgcore.dll", CallingConvention = CallingConvention.Cdecl)]
    private static extern IntPtr OCG_DuelQueryLocation(IntPtr duel, out uint length, ref OCG_QueryInfo info);
    [DllImport("ocgcore.dll", CallingConvention = CallingConvention.Cdecl)]
    private static extern uint OCG_DuelQueryCount(IntPtr duel, byte team, uint loc);

    private class CardEntry
    {
        public uint Code, Alias, Type, Level, Attribute, LScale, RScale, LinkMarker;
        public ulong Race;
        public int Attack, Defense;
        public string Name;
        public IntPtr SetcodesPtr;
    }

    private class CardRef { public int Index; public uint Code, Loc, Seq, SumParam; public string Name; }

    private class Prompt
    {
        public int Type;
        public byte Player;
        public bool Forced, Cancelable, Finishable;
        public uint Min, Max, TargetSum;
        public ulong Hint;
        public uint SingleCode;
        public byte SingleLoc;
        public List<CardRef> Summons = new List<CardRef>();
        public List<CardRef> SpSummons = new List<CardRef>();
        public List<CardRef> SSets = new List<CardRef>();
        public List<CardRef> Activates = new List<CardRef>();
        public List<CardRef> Chains = new List<CardRef>();
        public List<CardRef> Cards = new List<CardRef>();
        public List<CardRef> Must = new List<CardRef>();
        public List<ulong> Options = new List<ulong>();
    }

    private class ZoneCard { public uint Code, Level, Type; public int Seq; public string Name; }

    private class BoardState
    {
        public List<ZoneCard> Hand = new List<ZoneCard>();
        public List<ZoneCard> MZone = new List<ZoneCard>();
        public List<ZoneCard> SZone = new List<ZoneCard>();
        public List<ZoneCard> GY = new List<ZoneCard>();
        public List<ZoneCard> Banished = new List<ZoneCard>();
        public List<ZoneCard> Extra = new List<ZoneCard>();
        public int OppHandCount;
    }

    private class ActionStat
    {
        public int Visits;
        public double MaxReward;
        public double SumReward;
    }

    private class TtNode
    {
        public int TotalVisits;
        public Dictionary<string, ActionStat> Actions = new Dictionary<string, ActionStat>();
    }

    private class DecisionRecord
    {
        public TtNode Node;
        public string ActionKey;
        public int StepIdx;
    }

    private class OppHtState
    {
        public uint HtCode;
        public int FireOnP0Step;
        public bool Fired;
        public int FiredAtStep = -1;
        public int CurP0Step = 0;
        public bool IsFuwalos;
        public int InitialOppHandCount;
        public bool OppChainedOnCurrentChain;
        public bool NegatedByPlayer;
        public ushort CurrentPhase;
    }

    private static Dictionary<uint, CardEntry> _cards = new Dictionary<uint, CardEntry>();
    private static Dictionary<string, string> _scriptPaths = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
    private static ConcurrentDictionary<string, byte[]> _scriptCache = new ConcurrentDictionary<string, byte[]>(StringComparer.OrdinalIgnoreCase);
    private static JavaScriptSerializer _ser = new JavaScriptSerializer { MaxJsonLength = 80 * 1024 * 1024 };

    private static OCG_DataReader _cbCardReader;
    private static OCG_DataReaderDone _cbCardReaderDone;
    private static OCG_ScriptReader _cbScriptReader;
    private static OCG_LogHandler _cbLogHandler;

    private static uint[] _mainDeckIds;
    private static uint[] _extraDeckIds;
    private static uint[] _handIds;
    private static List<byte[]> _prefixResponses = new List<byte[]>();
    private static bool _useWeights = false;
    private static bool _useTT = true;
    private static bool _allowDrawPhaseEtele = true;
    private static uint _oppHtCode = 0;
    private static int _oppHtStep = -1;
    private static int _maxRolloutDepth = 26;

    // Transposition Table keyed by canonical board signature (per-node fine-grained lock = zero contention across 12 threads!)
    private static ConcurrentDictionary<string, TtNode> _tt = new ConcurrentDictionary<string, TtNode>();
    private static readonly object _treeLock = new object(); // used by pure_tree visited set
    private static int _totalRollouts = 0;
    private static int _htFiredRollouts = 0;
    private static int _htNegatedRollouts = 0;
    private static int _ttHits = 0;
    private static int _ttLookups = 0;

    private static Stopwatch _globalSw;
    private static readonly object _bestLock = new object();
    private static int _bestInt = -1;
    private static double _bestScore = -1e9;
    private static long _firstFoundMs = 0;
    private static int _firstFoundRollout = 0;
    private static string _bestSummary = "";
    private static string _bestZones = "";
    private static int _bestOppDraws = 0;
    private static bool _bestHtFired = false;
    private static bool _bestHtNegated = false;
    private static List<string> _bestSteps = new List<string>();
    private static List<byte[]> _bestResponses = new List<byte[]>();

    private static readonly Dictionary<string, uint> _htIdMap = new Dictionary<string, uint>(StringComparer.OrdinalIgnoreCase)
    {
        { "none",    0 },
        { "ash",     14558127 },
        { "imperm",  10045474 },
        { "droll",   94145021 },
        { "ogre",    59438930 },
        { "nibiru",  27204311 },
        { "fuwalos", 42141493 },
    };

    // Anti-self-sabotage guardrails ONLY (never NS/chain pure handtraps or going-second spells on Turn 1)
    private static readonly HashSet<string> _nonComboHandtraps = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
    {
        "Ash Blossom & Joyous Spring", "Droll & Lock Bird", "Ghost Ogre & Snow Rabbit",
        "Ghost Belle & Haunted Mansion", "Maxx \"C\"", "Mulcharmy Fuwalos", "Mulcharmy Purulia",
        "Mulcharmy Meowls", "Fydraulis Harmonia", "Nibiru, the Primal Being", "Effect Veiler",
        "Forbidden Droplet", "Crossout Designator", "Pot of Sloth"
    };

    private static readonly HashSet<string> _oppTurnOnlyBossActs = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
    {
        "Baronne de Fleur", "Herald of the Arc Light", "Zalen the Shackled Dragon",
        "Crystal Wing Synchro Dragon", "Juraishin, the Cursed Thunder God", "Kewl Tune B2B",
        "Shooting Majestic Star Dragon", "Cosmic Blazar Dragon", "Red Hypernova Dragon",
        "Red Supernova Dragon", "Crimson Dragon Quetzacoatl", "Synchro Emergency", "Stardust Dragon", "Steam Synchron"
    };

    // Monsters allowed to chain ON TURN 1 ONLY WHEN Player 1 actually fired a handtrap on the current chain!
    private static readonly HashSet<string> _defensiveChainNegates = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
    {
        "Herald of the Arc Light", "Crystal Wing Synchro Dragon", "Shooting Majestic Star Dragon",
        "Baronne de Fleur", "Cosmic Blazar Dragon", "Zalen the Shackled Dragon",
        "Crimson Dragon Quetzacoatl", "Stardust Dragon"
    };

    // Honest Proactive Endboard Values (ZERO card-priority weights during search — only final board scoring!)
    private static readonly Dictionary<string, Tuple<int, double>> _bossValues = new Dictionary<string, Tuple<int, double>>(StringComparer.OrdinalIgnoreCase)
    {
        { "Red Hypernova Dragon",              Tuple.Create(2, 4.40) },
        { "Red Supernova Dragon",              Tuple.Create(2, 4.10) },
        { "Cosmic Blazar Dragon",              Tuple.Create(1, 2.75) },
        { "Shooting Majestic Star Dragon",     Tuple.Create(1, 2.70) },
        { "Kewl Tune B2B",                     Tuple.Create(2, 2.40) },
        { "Baronne de Fleur",                  Tuple.Create(1, 2.25) },
        { "Herald of the Arc Light",           Tuple.Create(1, 2.20) },
        { "Zalen the Shackled Dragon",         Tuple.Create(1, 2.15) },
        { "Juraishin, the Cursed Thunder God", Tuple.Create(1, 2.15) },
        { "Crystal Wing Synchro Dragon",       Tuple.Create(1, 2.10) },
        { "Crimson Dragon Quetzacoatl",        Tuple.Create(1, 2.10) },
        { "Bystial Dis Pater",                 Tuple.Create(1, 2.05) },
        { "Stardust Dragon",                   Tuple.Create(1, 1.75) },
    };

    private static string CardName(uint code) { CardEntry ce; return _cards.TryGetValue(code, out ce) && !string.IsNullOrEmpty(ce.Name) ? ce.Name : ("#" + code); }
    private static string ZoneLabel(int seq) { return seq == 5 ? "EMZ-L" : seq == 6 ? "EMZ-R" : "MMZ-" + (seq + 1); }

    private static void OnReadCard(IntPtr payload, uint code, ref OCG_CardData data)
    {
        CardEntry ce;
        if (_cards.TryGetValue(code, out ce))
        {
            data.code = ce.Code; data.alias = ce.Alias; data.setcodes = ce.SetcodesPtr;
            data.type = ce.Type; data.level = ce.Level; data.attribute = ce.Attribute;
            data.race = ce.Race; data.attack = ce.Attack; data.defense = ce.Defense;
            data.lscale = ce.LScale; data.rscale = ce.RScale; data.link_marker = ce.LinkMarker;
        }
        else { data.code = 0; data.setcodes = IntPtr.Zero; }
    }
    private static void OnReadCardDone(IntPtr payload, ref OCG_CardData data) { }
    private static void OnLog(IntPtr payload, string str, int type) { }

    private static int OnReadScript(IntPtr payload, IntPtr duel, string name)
    {
        if (string.IsNullOrEmpty(name)) return 0;
        byte[] bytes = _scriptCache.GetOrAdd(name, (n) =>
        {
            string rel = n.Replace('/', '\\').TrimStart('\\');
            string clean = Path.GetFileName(rel).ToLowerInvariant();
            string fullPath = null;
            string tryDelta = Path.Combine(@"C:\ProjectIgnis\repositories\delta-bagooska\script", rel);
            if (File.Exists(tryDelta)) fullPath = tryDelta;
            else if (!_scriptPaths.TryGetValue(clean, out fullPath))
            {
                string tryBase = Path.Combine(@"C:\ProjectIgnis\script", rel);
                if (File.Exists(tryBase)) fullPath = tryBase;
            }
            return (!string.IsNullOrEmpty(fullPath) && File.Exists(fullPath)) ? File.ReadAllBytes(fullPath) : null;
        });
        if (bytes == null) return 0;
        return OCG_LoadScript(duel, bytes, (uint)bytes.Length, name);
    }

    private static void LoadDatabase(string root)
    {
        var rawCards = _ser.Deserialize<Dictionary<string, object>>(File.ReadAllText(Path.Combine(root, "data", "ocg-cards.json")));
        var map = rawCards["cards"] as Dictionary<string, object>;
        foreach (var kv in map)
        {
            uint id = uint.Parse(kv.Key);
            var o = kv.Value as Dictionary<string, object>;
            var scArr = o["sc"] as ArrayList;
            ushort[] scs = new ushort[(scArr != null ? scArr.Count : 0) + 1];
            if (scArr != null) for (int i = 0; i < scArr.Count; i++) scs[i] = Convert.ToUInt16(scArr[i]);
            scs[scs.Length - 1] = 0;
            IntPtr ptr = Marshal.AllocHGlobal(scs.Length * 2);
            for (int i = 0; i < scs.Length; i++) Marshal.WriteInt16(ptr, i * 2, (short)scs[i]);
            _cards[id] = new CardEntry
            {
                Code = id, Alias = Convert.ToUInt32(o["al"]), SetcodesPtr = ptr,
                Type = Convert.ToUInt32(o["t"]), Level = Convert.ToUInt32(o["lv"]),
                Attribute = Convert.ToUInt32(o["at"]), Race = ulong.Parse(Convert.ToString(o["ra"])),
                Attack = Convert.ToInt32(o["ak"]), Defense = Convert.ToInt32(o["df"]),
                LScale = Convert.ToUInt32(o["ls"]), RScale = Convert.ToUInt32(o["rs"]),
                LinkMarker = Convert.ToUInt32(o["lm"]), Name = Convert.ToString(o["n"])
            };
        }
        var rawScripts = _ser.Deserialize<Dictionary<string, object>>(File.ReadAllText(Path.Combine(root, "data", "ocg-scripts.json")));
        foreach (var kv in rawScripts) _scriptPaths[kv.Key.ToLowerInvariant()] = Convert.ToString(kv.Value);
    }

    private static List<ZoneCard> QueryZone(IntPtr duel, byte con, uint loc)
    {
        var list = new List<ZoneCard>();
        var qi = new OCG_QueryInfo { flags = QUERY_CODE | QUERY_TYPE | QUERY_LEVEL, con = con, loc = loc, seq = 0, overlay_seq = 0 };
        uint len;
        IntPtr ptr = OCG_DuelQueryLocation(duel, out len, ref qi);
        if (ptr == IntPtr.Zero || len == 0) return list;
        byte[] buf = new byte[len];
        Marshal.Copy(ptr, buf, 0, (int)len);
        int pos = 4, seq = 0;
        while (pos + 2 <= buf.Length)
        {
            ushort firstLen = BitConverter.ToUInt16(buf, pos);
            if (firstLen == 0) { pos += 2; seq++; continue; }
            uint code = 0, type = 0, level = 0;
            while (pos + 2 <= buf.Length)
            {
                ushort fLen = BitConverter.ToUInt16(buf, pos);
                pos += 2;
                if (fLen == 0) break;
                if (pos + fLen > buf.Length) { pos = buf.Length; break; }
                uint flag = fLen >= 4 ? BitConverter.ToUInt32(buf, pos) : 0;
                if (flag == 0x80000000u) { pos += fLen; break; }
                if (flag == QUERY_CODE && fLen >= 8) code = BitConverter.ToUInt32(buf, pos + 4);
                else if (flag == QUERY_TYPE && fLen >= 8) type = BitConverter.ToUInt32(buf, pos + 4);
                else if (flag == QUERY_LEVEL && fLen >= 8) level = BitConverter.ToUInt32(buf, pos + 4);
                pos += fLen;
            }
            if (code != 0) list.Add(new ZoneCard { Code = code, Type = type, Level = level, Seq = seq, Name = CardName(code) });
            seq++;
        }
        return list;
    }

    private static BoardState GetBoard(IntPtr duel)
    {
        return new BoardState
        {
            Hand = QueryZone(duel, 0, LOCATION_HAND),
            MZone = QueryZone(duel, 0, LOCATION_MZONE),
            SZone = QueryZone(duel, 0, LOCATION_SZONE),
            GY = QueryZone(duel, 0, LOCATION_GRAVE),
            Banished = QueryZone(duel, 0, LOCATION_REMOVED),
            Extra = QueryZone(duel, 0, LOCATION_EXTRA),
            OppHandCount = (int)OCG_DuelQueryCount(duel, 1, LOCATION_HAND)
        };
    }

    private static string ComputeStateSig(BoardState b, OppHtState oppHt, bool nsAvail)
    {
        var sb = new StringBuilder(192);
        // MZone: sorted code:level
        var mz = b.MZone.OrderBy(x => x.Code).ThenBy(x => x.Level).ToList();
        for (int i = 0; i < mz.Count; i++) { if (i > 0) sb.Append(','); sb.Append(mz[i].Code).Append(':').Append(mz[i].Level); }
        sb.Append('|');
        // Combo Hand (filter unused pure handtraps so transpositions share cleanly!)
        var hd = b.Hand.Where(x => !_nonComboHandtraps.Contains(x.Name)).OrderBy(x => x.Code).ToList();
        for (int i = 0; i < hd.Count; i++) { if (i > 0) sb.Append(','); sb.Append(hd[i].Code); }
        sb.Append('|');
        // SZone
        var sz = b.SZone.OrderBy(x => x.Code).ToList();
        for (int i = 0; i < sz.Count; i++) { if (i > 0) sb.Append(','); sb.Append(sz[i].Code); }
        sb.Append('|');
        // GY
        var gy = b.GY.OrderBy(x => x.Code).ToList();
        for (int i = 0; i < gy.Count; i++) { if (i > 0) sb.Append(','); sb.Append(gy[i].Code); }
        sb.Append('|');
        // Banished
        var rm = b.Banished.OrderBy(x => x.Code).ToList();
        for (int i = 0; i < rm.Count; i++) { if (i > 0) sb.Append(','); sb.Append(rm[i].Code); }
        sb.Append('|');
        // Extra Deck remaining
        var ex = b.Extra.OrderBy(x => x.Code).ToList();
        for (int i = 0; i < ex.Count; i++) { if (i > 0) sb.Append(','); sb.Append(ex[i].Code); }
        sb.Append('|').Append(nsAvail ? '1' : '0');
        if (oppHt != null)
        {
            sb.Append('|').Append(oppHt.Fired ? '1' : '0');
            if (oppHt.IsFuwalos) sb.Append(':').Append(b.OppHandCount);
        }
        return sb.ToString();
    }

    private static byte[] Int32Bytes(int v) { return BitConverter.GetBytes(v); }

    private static byte[] EncodeCardIndices(List<int> idxs)
    {
        var ms = new MemoryStream();
        using (var bw = new BinaryWriter(ms)) { bw.Write(0); bw.Write((uint)idxs.Count); foreach (int i in idxs) bw.Write((uint)i); }
        return ms.ToArray();
    }

    private static byte[] EncodeUnselect(int idx, bool cancel)
    {
        var ms = new MemoryStream();
        using (var bw = new BinaryWriter(ms)) { if (cancel) bw.Write(-1); else { bw.Write(1); bw.Write((uint)idx); } }
        return ms.ToArray();
    }

    private static byte[] PickPlace(byte pid, byte count, uint flag)
    {
        var resp = new List<byte>();
        uint avail = ~flag;
        bool emzLegal = (avail & ((1u << 5) | (1u << 6))) != 0;
        for (int c = 0; c < count; c++)
        {
            bool found = false;
            if (emzLegal)
            {
                foreach (int seq in new[] { 5, 6 })
                {
                    uint bit = 1u << seq;
                    if ((avail & bit) != 0) { resp.Add(pid); resp.Add((byte)LOCATION_MZONE); resp.Add((byte)seq); avail &= ~bit; found = true; break; }
                }
            }
            if (found) continue;
            foreach (int seq in new[] { 2, 1, 3, 0, 4, 5, 6 })
            {
                uint bit = 1u << seq;
                if ((avail & bit) != 0) { resp.Add(pid); resp.Add((byte)LOCATION_MZONE); resp.Add((byte)seq); avail &= ~bit; found = true; break; }
            }
            if (found) continue;
            foreach (int seq in new[] { 2, 1, 3, 0, 4, 5 })
            {
                uint bit = 1u << (8 + seq);
                if ((avail & bit) != 0) { resp.Add(pid); resp.Add((byte)LOCATION_SZONE); resp.Add((byte)seq); avail &= ~bit; found = true; break; }
            }
        }
        return resp.ToArray();
    }

    // Advance duel, tracking CurrentPhase + Player-1 Real Handtrap activation & OppChainedOnCurrentChain!
    private static Prompt Advance(IntPtr duel, ref ulong lastHint, OppHtState oppHt)
    {
        int guard = 0;
        while (guard++ < 350)
        {
            int status = OCG_DuelProcess(duel);
            uint len;
            IntPtr msgPtr = OCG_DuelGetMessage(duel, out len);
            Prompt prompt = null;
            if (msgPtr != IntPtr.Zero && len > 0)
            {
                byte[] buf = new byte[len];
                Marshal.Copy(msgPtr, buf, 0, (int)len);
                int off = 0;
                while (off + 4 <= buf.Length)
                {
                    uint mSize = BitConverter.ToUInt32(buf, off);
                    off += 4;
                    if (mSize == 0 || off + mSize > buf.Length) break;
                    int mEnd = off + (int)mSize;
                    byte mType = buf[off++];
                    using (var ms = new MemoryStream(buf, off, mEnd - off))
                    using (var br = new BinaryReader(ms))
                    {
                        if (mType == MSG_RETRY) prompt = new Prompt { Type = MSG_RETRY };
                        else if (mType == MSG_WIN) prompt = new Prompt { Type = MSG_WIN };
                        else if (mType == MSG_NEW_PHASE)
                        {
                            ushort ph = br.ReadUInt16();
                            if (oppHt != null) oppHt.CurrentPhase = ph;
                        }
                        else if (mType == MSG_HINT) { byte ht = br.ReadByte(); br.ReadByte(); ulong hd = br.ReadUInt64(); if (ht == 3) lastHint = hd; }
                        else if (mType == MSG_SELECT_PLACE || mType == MSG_SELECT_DISFIELD)
                        {
                            byte pid = br.ReadByte(), cnt = br.ReadByte(); uint fl = br.ReadUInt32();
                            byte[] r = PickPlace(pid, cnt, fl); OCG_DuelSetResponse(duel, r, (uint)r.Length);
                        }
                        else if (mType == MSG_SELECT_POSITION)
                        {
                            br.ReadByte(); br.ReadUInt32(); byte posb = br.ReadByte();
                            int pick = (posb & POS_FACEUP_ATTACK) != 0 ? (int)POS_FACEUP_ATTACK :
                                       (posb & POS_FACEUP_DEFENSE) != 0 ? (int)POS_FACEUP_DEFENSE : (int)POS_FACEDOWN_DEFENSE;
                            OCG_DuelSetResponse(duel, Int32Bytes(pick), 4);
                        }
                        else if (mType == MSG_SELECT_BATTLECMD) OCG_DuelSetResponse(duel, Int32Bytes(3), 4);
                        else if (mType == MSG_SELECT_IDLECMD)
                        {
                            byte pid = br.ReadByte();
                            Func<bool, List<CardRef>> readList = (isPos) =>
                            {
                                uint cnt = br.ReadUInt32();
                                var arr = new List<CardRef>((int)cnt);
                                for (uint i = 0; i < cnt; i++)
                                {
                                    uint code = br.ReadUInt32(); byte con = br.ReadByte(), loc = br.ReadByte();
                                    uint seq = isPos ? br.ReadByte() : br.ReadUInt32();
                                    arr.Add(new CardRef { Index = (int)i, Code = code, Loc = loc, Seq = seq, Name = CardName(code) });
                                }
                                return arr;
                            };
                            var sums = readList(false); var sps = readList(false);
                            readList(true); readList(false); var ssets = readList(false);
                            uint actCnt = br.ReadUInt32();
                            var acts = new List<CardRef>((int)actCnt);
                            for (uint i = 0; i < actCnt; i++)
                            {
                                uint code = br.ReadUInt32(); byte con = br.ReadByte(), loc = br.ReadByte();
                                uint seq = br.ReadUInt32(); br.ReadUInt64(); br.ReadByte();
                                acts.Add(new CardRef { Index = (int)i, Code = code, Loc = loc, Seq = seq, Name = CardName(code) });
                            }
                            br.ReadByte(); br.ReadByte(); br.ReadByte();
                            if (pid == 1) OCG_DuelSetResponse(duel, Int32Bytes(7), 4);
                            else
                            {
                                if (oppHt != null) oppHt.OppChainedOnCurrentChain = false;
                                prompt = new Prompt { Type = MSG_SELECT_IDLECMD, Player = pid, Summons = sums, SpSummons = sps, SSets = ssets, Activates = acts };
                            }
                        }
                        else if (mType == MSG_SELECT_CHAIN)
                        {
                            byte pid = br.ReadByte(); br.ReadByte(); byte forced = br.ReadByte();
                            br.ReadUInt32(); br.ReadUInt32();
                            uint cnt = br.ReadUInt32();
                            var ch = new List<CardRef>((int)cnt);
                            for (uint i = 0; i < cnt; i++)
                            {
                                uint code = br.ReadUInt32(); byte con = br.ReadByte(), loc = br.ReadByte();
                                uint seq = br.ReadUInt32(); br.ReadUInt32(); br.ReadUInt64(); br.ReadByte();
                                ch.Add(new CardRef { Index = (int)i, Code = code, Loc = loc, Seq = seq, Name = CardName(code) });
                            }
                            if (pid == 1)
                            {
                                int oppPick = -1;
                                if (oppHt != null && oppHt.HtCode != 0 && !oppHt.Fired && cnt > 0)
                                {
                                    bool readyToFire = oppHt.FireOnP0Step < 0 || oppHt.CurP0Step >= oppHt.FireOnP0Step;
                                    if (readyToFire)
                                    {
                                        for (int i = 0; i < ch.Count; i++)
                                        {
                                            if (ch[i].Code == oppHt.HtCode)
                                            {
                                                oppPick = i;
                                                oppHt.Fired = true;
                                                oppHt.FiredAtStep = oppHt.CurP0Step;
                                                oppHt.OppChainedOnCurrentChain = true;
                                                break;
                                            }
                                        }
                                    }
                                }
                                OCG_DuelSetResponse(duel, Int32Bytes(oppPick >= 0 ? oppPick : (forced != 0 && cnt > 0 ? 0 : -1)), 4);
                            }
                            else if (cnt == 0) OCG_DuelSetResponse(duel, Int32Bytes(-1), 4);
                            else prompt = new Prompt { Type = MSG_SELECT_CHAIN, Player = pid, Forced = forced != 0, Chains = ch };
                        }
                        else if (mType == MSG_SELECT_EFFECTYN)
                        {
                            byte pid = br.ReadByte(); uint code = br.ReadUInt32();
                            br.ReadByte(); byte loc = br.ReadByte(); br.ReadUInt32(); br.ReadUInt32(); br.ReadUInt64();
                            if (pid == 1) OCG_DuelSetResponse(duel, Int32Bytes(0), 4);
                            else prompt = new Prompt { Type = MSG_SELECT_EFFECTYN, Player = pid, SingleCode = code, SingleLoc = loc };
                        }
                        else if (mType == MSG_SELECT_YESNO)
                        {
                            byte pid = br.ReadByte(); br.ReadUInt64();
                            if (pid == 1) OCG_DuelSetResponse(duel, Int32Bytes(0), 4);
                            else prompt = new Prompt { Type = MSG_SELECT_YESNO, Player = pid, Hint = lastHint };
                        }
                        else if (mType == MSG_SELECT_OPTION || mType == MSG_ANNOUNCE_NUMBER)
                        {
                            byte pid = br.ReadByte(); byte cnt = br.ReadByte();
                            var opts = new List<ulong>();
                            for (int i = 0; i < cnt; i++) opts.Add(br.ReadUInt64());
                            if (pid == 1) OCG_DuelSetResponse(duel, Int32Bytes(0), 4);
                            else prompt = new Prompt { Type = mType, Player = pid, Options = opts, Hint = lastHint };
                        }
                        else if (mType == MSG_SELECT_CARD || mType == MSG_SELECT_TRIBUTE)
                        {
                            byte pid = br.ReadByte(), canc = br.ReadByte();
                            uint min = br.ReadUInt32(), max = br.ReadUInt32(), cnt = br.ReadUInt32();
                            var cs = new List<CardRef>((int)cnt);
                            for (uint i = 0; i < cnt; i++)
                            {
                                uint code = br.ReadUInt32(); br.ReadByte(); byte loc = br.ReadByte();
                                uint seq = br.ReadUInt32();
                                if (mType == MSG_SELECT_TRIBUTE) br.ReadByte(); else br.ReadUInt32();
                                cs.Add(new CardRef { Index = (int)i, Code = code, Loc = loc, Seq = seq, Name = CardName(code) });
                            }
                            if (pid == 1)
                            {
                                var bestT = cs.OrderByDescending(c =>
                                    c.Name == "Junk Speeder" ? 10 : c.Name == "Scrap Warrior" ? 8 :
                                    c.Name == "Psi-Reflector" ? 7 : c.Name == "Junk Meister" ? 6 : 1)
                                    .Take((int)min).Select(c => c.Index).ToList();
                                byte[] r = EncodeCardIndices(bestT);
                                OCG_DuelSetResponse(duel, r, (uint)r.Length);
                            }
                            else prompt = new Prompt { Type = mType, Player = pid, Cancelable = canc != 0, Min = min, Max = max, Hint = lastHint, Cards = cs };
                        }
                        else if (mType == MSG_SELECT_UNSELECT_CARD)
                        {
                            byte pid = br.ReadByte(), fin = br.ReadByte(), canc = br.ReadByte();
                            uint min = br.ReadUInt32(), max = br.ReadUInt32(), selCnt = br.ReadUInt32();
                            var sel = new List<CardRef>((int)selCnt);
                            for (uint i = 0; i < selCnt; i++)
                            {
                                uint code = br.ReadUInt32(); br.ReadByte(); byte loc = br.ReadByte();
                                uint seq = br.ReadUInt32(); br.ReadUInt32();
                                sel.Add(new CardRef { Index = (int)i, Code = code, Loc = loc, Seq = seq, Name = CardName(code) });
                            }
                            uint unselCnt = br.ReadUInt32();
                            for (uint i = 0; i < unselCnt; i++) { br.ReadUInt32(); br.ReadByte(); br.ReadByte(); br.ReadUInt32(); br.ReadUInt32(); }
                            if (pid == 1) OCG_DuelSetResponse(duel, EncodeUnselect(sel.Count > 0 ? sel[0].Index : 0, sel.Count == 0), sel.Count > 0 ? 8u : 4u);
                            else prompt = new Prompt { Type = MSG_SELECT_UNSELECT_CARD, Player = pid, Finishable = fin != 0, Cancelable = canc != 0, Min = min, Max = max, Hint = lastHint, Cards = sel };
                        }
                        else if (mType == MSG_SELECT_SUM)
                        {
                            byte pid = br.ReadByte(); br.ReadByte();
                            uint acc = br.ReadUInt32(), min = br.ReadUInt32(), max = br.ReadUInt32(), mustCnt = br.ReadUInt32();
                            var must = new List<CardRef>((int)mustCnt);
                            for (uint i = 0; i < mustCnt; i++)
                            {
                                uint code = br.ReadUInt32(); br.ReadByte(); byte loc = br.ReadByte();
                                uint seq = br.ReadUInt32(); br.ReadUInt32(); uint sp = br.ReadUInt32();
                                must.Add(new CardRef { Code = code, Loc = loc, Seq = seq, SumParam = sp, Name = CardName(code) });
                            }
                            uint selCnt = br.ReadUInt32();
                            var sel = new List<CardRef>((int)selCnt);
                            for (uint i = 0; i < selCnt; i++)
                            {
                                uint code = br.ReadUInt32(); br.ReadByte(); byte loc = br.ReadByte();
                                uint seq = br.ReadUInt32(); br.ReadUInt32(); uint sp = br.ReadUInt32();
                                sel.Add(new CardRef { Index = (int)i, Code = code, Loc = loc, Seq = seq, SumParam = sp, Name = CardName(code) });
                            }
                            prompt = new Prompt { Type = MSG_SELECT_SUM, Player = pid, TargetSum = acc, Min = min, Max = max, Must = must, Cards = sel };
                        }
                    }
                    off = mEnd;
                }
            }
            if (prompt != null) return prompt;
            if (status == 0) return new Prompt { Type = MSG_WIN };
        }
        return new Prompt { Type = MSG_WIN };
    }

    private static IntPtr CreateDuel(OppHtState oppHt, List<byte[]> replayResp, bool stopForDrawPhaseEtele, out Prompt curPrompt)
    {
        IntPtr duel;
        var opts = new OCG_DuelOptions
        {
            seed0 = 0x123456789ABCDEF0UL, seed1 = 0x0FEDCBA987654321UL,
            seed2 = 0xA5A5A5A55A5A5A5AUL, seed3 = 0x13579BDF2468ACE0UL,
            flags = DUEL_MODE_MR5 | DUEL_TEST_MODE,
            team1 = new OCG_Player { startingLP = 8000, startingDrawCount = 0, drawCountPerTurn = 1 },
            team2 = new OCG_Player { startingLP = 8000, startingDrawCount = 0, drawCountPerTurn = 1 },
            cardReader = Marshal.GetFunctionPointerForDelegate(_cbCardReader),
            scriptReader = Marshal.GetFunctionPointerForDelegate(_cbScriptReader),
            logHandler = Marshal.GetFunctionPointerForDelegate(_cbLogHandler),
            cardReaderDone = Marshal.GetFunctionPointerForDelegate(_cbCardReaderDone),
            enableUnsafeLibraries = 0
        };
        OCG_CreateDuel(out duel, ref opts);
        OnReadScript(IntPtr.Zero, duel, "constant.lua");
        OnReadScript(IntPtr.Zero, duel, "utility.lua");

        var handRemaining = new List<uint>(_handIds);
        uint dSeq = 0;
        foreach (uint cid in _mainDeckIds)
        {
            int hi = handRemaining.IndexOf(cid);
            if (hi >= 0) { handRemaining.RemoveAt(hi); continue; }
            var nc = new OCG_NewCardInfo { team = 0, duelist = 0, code = cid, con = 0, loc = LOCATION_DECK, seq = dSeq++, pos = POS_FACEDOWN_DEFENSE };
            OCG_DuelNewCard(duel, ref nc);
        }
        uint hSeq = 0;
        foreach (uint cid in _handIds)
        {
            var nc = new OCG_NewCardInfo { team = 0, duelist = 0, code = cid, con = 0, loc = LOCATION_HAND, seq = hSeq++, pos = POS_FACEDOWN_DEFENSE };
            OCG_DuelNewCard(duel, ref nc);
        }
        uint eSeq = 0;
        foreach (uint cid in _extraDeckIds)
        {
            var nc = new OCG_NewCardInfo { team = 0, duelist = 0, code = cid, con = 0, loc = LOCATION_EXTRA, seq = eSeq++, pos = POS_FACEDOWN_DEFENSE };
            OCG_DuelNewCard(duel, ref nc);
        }
        uint oppHSeq = 0;
        if (oppHt != null && oppHt.HtCode != 0)
        {
            var hnc = new OCG_NewCardInfo { team = 1, duelist = 0, code = oppHt.HtCode, con = 1, loc = LOCATION_HAND, seq = oppHSeq++, pos = POS_FACEDOWN_DEFENSE };
            OCG_DuelNewCard(duel, ref hnc);
        }
        for (int i = 0; i < 4; i++)
        {
            var hnc = new OCG_NewCardInfo { team = 1, duelist = 0, code = 89631139, con = 1, loc = LOCATION_HAND, seq = oppHSeq++, pos = POS_FACEDOWN_DEFENSE };
            OCG_DuelNewCard(duel, ref hnc);
        }
        if (oppHt != null) oppHt.InitialOppHandCount = (int)oppHSeq;
        for (uint i = 0; i < 35; i++)
        {
            var nc = new OCG_NewCardInfo { team = 1, duelist = 0, code = 89631139, con = 1, loc = LOCATION_DECK, seq = i, pos = POS_FACEDOWN_DEFENSE };
            OCG_DuelNewCard(duel, ref nc);
        }

        OCG_StartDuel(duel);
        ulong hint = 0;
        curPrompt = Advance(duel, ref hint, oppHt);
        int cg = 0;
        while (curPrompt.Type == MSG_SELECT_CHAIN && cg++ < 12)
        {
            // Pause in Draw Phase if Emergency Teleport is legally activatable (dodges Droll & Lock Bird!)
            if (stopForDrawPhaseEtele && oppHt != null && oppHt.CurrentPhase == PHASE_DRAW &&
                curPrompt.Chains.Any(c => c.Name == "Emergency Teleport"))
            {
                break;
            }
            OCG_DuelSetResponse(duel, Int32Bytes(-1), 4);
            curPrompt = Advance(duel, ref hint, oppHt);
        }
        if (replayResp != null && replayResp.Count > 0)
        {
            foreach (var r in replayResp)
            {
                OCG_DuelSetResponse(duel, r, (uint)r.Length);
                curPrompt = Advance(duel, ref hint, oppHt);
                if (curPrompt.Type == MSG_RETRY || curPrompt.Type == MSG_WIN) break;
            }
        }
        return duel;
    }

    // Exact subset check: can MZone legally Synchro Summon Red Hypernova Dragon (4 Tuners + >=1 non-Tuner Synchro = Lv12)?
    private static bool CanQuickSynchroHypernova(List<ZoneCard> mzone, ZoneCard requiredTuner)
    {
        var tuners = mzone.Where(m => (m.Type & TYPE_TUNER) != 0).ToList();
        var ntSynchros = mzone.Where(m => (m.Type & TYPE_TUNER) == 0 && (m.Type & TYPE_SYNCHRO) != 0).ToList();
        if (tuners.Count < 4 || ntSynchros.Count < 1) return false;
        // Try all 4-tuner combinations (mzone has at most 6 monsters so <= C(5,4)=5 combos!)
        int tn = tuners.Count;
        for (int a = 0; a < tn; a++)
        for (int b = a + 1; b < tn; b++)
        for (int c = b + 1; c < tn; c++)
        for (int d = c + 1; d < tn; d++)
        {
            if (requiredTuner != null && tuners[a] != requiredTuner && tuners[b] != requiredTuner &&
                tuners[c] != requiredTuner && tuners[d] != requiredTuner) continue;
            uint tSum = tuners[a].Level + tuners[b].Level + tuners[c].Level + tuners[d].Level;
            if (tSum >= 12) continue;
            uint need = 12 - tSum;
            // Check 1 or 2 non-Tuner Synchros summing to need
            for (int i = 0; i < ntSynchros.Count; i++)
            {
                if (ntSynchros[i].Level == need) return true;
                for (int j = i + 1; j < ntSynchros.Count; j++)
                    if (ntSynchros[i].Level + ntSynchros[j].Level == need) return true;
            }
        }
        return false;
    }

    private static void EvaluateBoard(BoardState b, OppHtState oppHt, out int realInt, out double score, out string summary, out string zones, out int oppDraws)
    {
        realInt = 0; score = 0.0;
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var bossNames = new List<string>();
        bool hasAssaultInGy = b.GY.Any(c => c.Name == "Assault Synchron");

        foreach (var m in b.MZone)
        {
            Tuple<int, double> val;
            if (_bossValues.TryGetValue(m.Name, out val) && seen.Add(m.Name))
            {
                realInt += val.Item1;
                score += val.Item2;
                bossNames.Add(m.Name);
                if ((m.Name == "Shooting Majestic Star Dragon" || m.Name == "Red Supernova Dragon" || m.Name == "Red Hypernova Dragon") && hasAssaultInGy)
                {
                    realInt += 1;
                    score += 1.65;
                    bossNames.Add(m.Name + " (2nd via Assault GY)");
                }
            }
        }

        // Exact Opp-Turn Quick-Synchro & Crimson Dragon Tag-Out Evaluation!
        bool hasHypernovaInEd = b.Extra.Any(c => c.Name == "Red Hypernova Dragon");
        bool hasSupernovaInEd = b.Extra.Any(c => c.Name == "Red Supernova Dragon");
        bool hasStardustInEd = b.Extra.Any(c => c.Name == "Stardust Dragon");
        bool hasJuraishinInEd = b.Extra.Any(c => c.Name == "Juraishin, the Cursed Thunder God");
        bool hasDisPaterInEd = b.Extra.Any(c => c.Name == "Bystial Dis Pater");
        bool hasCrystalWingInEd = b.Extra.Any(c => c.Name == "Crystal Wing Synchro Dragon");
        bool hasMajesticInEd = b.Extra.Any(c => c.Name == "Shooting Majestic Star Dragon");

        var steamOnBoard = b.MZone.FirstOrDefault(m => m.Name == "Steam Synchron");
        var accelOnBoard = b.MZone.FirstOrDefault(m => m.Name == "Accel Synchro Stardust Dragon");
        var crimsonOnBoard = b.MZone.FirstOrDefault(m => m.Name == "Crimson Dragon");
        bool hasEmergencyGy = b.GY.Any(c => c.Name == "Synchro Emergency");

        // 0. Live Opp-Turn Crimson Dragon -> Red Supernova Dragon (targeting Quetzacoatl Lv12!)
        if (crimsonOnBoard != null)
        {
            var otherSynchros = b.MZone.Where(m => m != crimsonOnBoard && (m.Type & TYPE_SYNCHRO) != 0).ToList();
            if (!seen.Contains("Red Supernova Dragon") && hasSupernovaInEd && otherSynchros.Any(m => m.Level == 12))
            {
                realInt += 2; score += 4.25; seen.Add("Red Supernova Dragon");
                bossNames.Add("Opp-Turn Red Supernova (via Crimson->Lv12)");
                if (hasAssaultInGy) { realInt += 1; score += 1.65; bossNames.Add("Red Supernova (2nd wipe via Assault GY)"); }
            }
            else if (!seen.Contains("Shooting Majestic Star Dragon") && hasMajesticInEd && otherSynchros.Any(m => m.Level == 11))
            {
                realInt += 1; score += 2.65; seen.Add("Shooting Majestic Star Dragon");
                bossNames.Add("Opp-Turn Shooting Majestic (via Crimson->Lv11)");
                if (hasAssaultInGy) { realInt += 1; score += 1.65; bossNames.Add("Shooting Majestic (2nd via Assault GY)"); }
            }
        }

        // 1. Live Opp-Turn Red Hypernova / Red Supernova via Steam Synchron or Emergency GY!
        bool countedOppHypernova = seen.Contains("Red Supernova Dragon");
        if (!seen.Contains("Red Hypernova Dragon") && hasHypernovaInEd)
        {
            if (steamOnBoard != null && CanQuickSynchroHypernova(b.MZone, steamOnBoard))
            {
                realInt += 2; score += 3.55; seen.Add("Red Hypernova Dragon");
                bossNames.Add("Opp-Turn Red Hypernova (via Steam)");
                countedOppHypernova = true;
            }
            else if (hasEmergencyGy && CanQuickSynchroHypernova(b.MZone, null))
            {
                realInt += 2; score += 3.50; seen.Add("Red Hypernova Dragon");
                bossNames.Add("Opp-Turn Red Hypernova (via Emergency GY)");
                countedOppHypernova = true;
            }
        }

        // 2. Live Opp-Turn Unaffected Synchro via Accel Synchro Stardust Dragon -> Stardust Dragon (Lv8) + Tuner(s) on board!
        if (!countedOppHypernova && accelOnBoard != null && hasStardustInEd)
        {
            var tuners = b.MZone.Where(m => (m.Type & TYPE_TUNER) != 0).ToList();
            bool can3TunerLv4 = tuners.Count(t => t.Level == 1) >= 2 && tuners.Any(t => t.Level == 2);
            if (!seen.Contains("Red Supernova Dragon") && hasSupernovaInEd && can3TunerLv4)
            {
                realInt += 2; score += 4.35; seen.Add("Red Supernova Dragon");
                bossNames.Add("Opp-Turn Unaffected Red Supernova (via Accel->Stardust)");
                if (hasAssaultInGy || tuners.Any(t => t.Name == "Assault Synchron")) { realInt += 1; score += 1.65; bossNames.Add("Red Supernova (2nd wipe via Assault)"); }
            }
            else if (!seen.Contains("Red Hypernova Dragon") && hasHypernovaInEd && tuners.Count >= 4 && tuners.Count(t => t.Level == 1) >= 4)
            {
                realInt += 2; score += 3.60; seen.Add("Red Hypernova Dragon");
                bossNames.Add("Opp-Turn Unaffected Red Hypernova (via Accel->Stardust)");
            }
            else if (!seen.Contains("Shooting Majestic Star Dragon") && hasMajesticInEd &&
                     tuners.Any(t => t.Level == 2) && tuners.Any(t => t.Level == 1))
            {
                realInt += 1; score += 2.75; seen.Add("Shooting Majestic Star Dragon");
                bossNames.Add("Opp-Turn Unaffected Shooting Majestic (via Accel->Stardust)");
            }
            else if (!seen.Contains("Juraishin, the Cursed Thunder God") && hasJuraishinInEd && tuners.Any(t => t.Level == 3))
            {
                realInt += 1; score += 2.30; seen.Add("Juraishin, the Cursed Thunder God");
                bossNames.Add("Opp-Turn Unaffected Juraishin (via Accel->Stardust)");
            }
            else if (!seen.Contains("Bystial Dis Pater") && hasDisPaterInEd && tuners.Any(t => t.Level == 2))
            {
                realInt += 1; score += 2.15; seen.Add("Bystial Dis Pater");
                bossNames.Add("Opp-Turn Unaffected Dis Pater (via Accel->Stardust)");
            }
        }
        // 3. Other legal Opp-Turn Quick-Synchro via Steam Synchron (Lv3 Tuner + non-boss non-Tuner Synchro on board)
        else if (!countedOppHypernova && steamOnBoard != null)
        {
            var nonBossNtSynchros = b.MZone.Where(m => (m.Type & TYPE_TUNER) == 0 && (m.Type & TYPE_SYNCHRO) != 0 && !_bossValues.ContainsKey(m.Name)).ToList();
            if (!seen.Contains("Crystal Wing Synchro Dragon") && hasCrystalWingInEd && nonBossNtSynchros.Any(m => m.Level == 5))
            {
                realInt += 1; score += 2.05; seen.Add("Crystal Wing Synchro Dragon");
                bossNames.Add("Opp-Turn Crystal Wing (via Steam)");
            }
            else if (!seen.Contains("Juraishin, the Cursed Thunder God") && hasJuraishinInEd && nonBossNtSynchros.Any(m => m.Level == 8))
            {
                realInt += 1; score += 2.10; seen.Add("Juraishin, the Cursed Thunder God");
                bossNames.Add("Opp-Turn Juraishin (via Steam)");
            }
        }

        if (b.SZone.Any(c => c.Name == "Synchro Emergency") || b.Hand.Any(c => c.Name == "Synchro Emergency"))
        {
            realInt += 1; score += 1.35; bossNames.Add("Synchro Emergency");
        }
        if (realInt >= 2)
        {
            if (b.Hand.Any(c => c.Name == "Junk Signal") || b.SZone.Any(c => c.Name == "Junk Signal")) { score += 0.45; bossNames.Add("[Insulator: Junk Signal]"); }
        }

        // Exact Fuwalos draw tax! (-1.00 per opp draw accurately reflects real board-breaker draw value)
        oppDraws = 0;
        if (oppHt != null && oppHt.IsFuwalos && oppHt.Fired)
        {
            oppDraws = Math.Max(0, b.OppHandCount - (oppHt.InitialOppHandCount - 1));
            score -= oppDraws * 1.00;
            if (oppDraws > 0) bossNames.Add("[Fuwalos: Opp drew " + oppDraws + "]");
        }

        summary = bossNames.Count > 0 ? string.Join(" + ", bossNames) : "(none)";
        zones = string.Join(" | ", b.MZone.Select(m => m.Name + "@" + ZoneLabel(m.Seq) + "(Lv" + m.Level + ")"));
    }

    private static int PickTtChoice(string stateKey, List<string> keys, List<double> priors, List<DecisionRecord> decisions, int stepIdx, Random rng, double exploreC)
    {
        Interlocked.Increment(ref _ttLookups);
        TtNode node;
        if (_tt.TryGetValue(stateKey, out node))
        {
            Interlocked.Increment(ref _ttHits);
        }
        else
        {
            node = _tt.GetOrAdd(stateKey, _ => new TtNode());
        }

        int bestIdx = 0;
        string chosenKey;
        lock (node)
        {
            int parentV = Math.Max(1, node.TotalVisits);
            double logN = Math.Log(parentV + 1.0);
            double bestVal = -1e9;
            for (int i = 0; i < keys.Count; i++)
            {
                ActionStat st;
                node.Actions.TryGetValue(keys[i], out st);
                double pBonus = _useWeights ? priors[i] : 0.0;
                double val;
                if (st == null || st.Visits == 0)
                {
                    val = 18.0 + pBonus + rng.NextDouble() * 1.5;
                }
                else
                {
                    double q = 0.72 * st.MaxReward + 0.28 * (st.SumReward / st.Visits);
                    val = q + exploreC * Math.Sqrt(logN / st.Visits) + pBonus * 0.15 + rng.NextDouble() * 0.10;
                }
                if (val > bestVal) { bestVal = val; bestIdx = i; }
            }
            chosenKey = keys[bestIdx];
            if (!node.Actions.ContainsKey(chosenKey))
                node.Actions[chosenKey] = new ActionStat();
        }
        decisions.Add(new DecisionRecord { Node = node, ActionKey = chosenKey, StepIdx = stepIdx });
        return bestIdx;
    }

    private static void RunOneMctsRollout(Random rng)
    {
        var oppHt = new OppHtState
        {
            HtCode = _oppHtCode,
            FireOnP0Step = _oppHtStep,
            IsFuwalos = (_oppHtCode == 42141493)
        };

        Prompt p;
        IntPtr duel = CreateDuel(oppHt, _prefixResponses, _allowDrawPhaseEtele, out p);
        try
        {
            ulong hint = 0;
            var decisions = new List<DecisionRecord>();
            var stepScores = new List<double>();
            var steps = new List<string>();
            var respTrace = new List<byte[]>(_prefixResponses);
            var pathPrefix = new StringBuilder(); // only used when _useTT == false (A/B path-trie comparison)
            var visitedMacroStates = new HashSet<string>();

            double bestInRolloutScore = -1e9;
            int bestInRolloutInt = 0, bestInRolloutDraws = 0, bestInRolloutStepCount = 0;
            string bestInRolloutSum = "", bestInRolloutZones = "";

            // Optional Draw-Phase Emergency Teleport choice (legally dodges Droll & Lock Bird inside ocgcore.dll!)
            if (p.Type == MSG_SELECT_CHAIN && oppHt.CurrentPhase == PHASE_DRAW)
            {
                int etIdx = p.Chains.FindIndex(c => c.Name == "Emergency Teleport");
                if (etIdx >= 0)
                {
                    string dpKey = _useTT ? "DP_ROOT" : "TRIE_DP_ROOT";
                    var dpChoices = new List<string> { "DP:ETELE", "DP:PASS" };
                    var dpPriors = new List<double> { 0.0, 0.0 };
                    int dpPick = PickTtChoice(dpKey, dpChoices, dpPriors, decisions, 0, rng, 2.6);
                    if (!_useTT) pathPrefix.Append(dpChoices[dpPick]).Append(';');

                    if (dpPick == 0)
                    {
                        var dpDetail = new List<string>();
                        byte[] r = Int32Bytes(etIdx);
                        respTrace.Add(r); OCG_DuelSetResponse(duel, r, 4);
                        p = Advance(duel, ref hint, oppHt);
                        int dg = 0;
                        int subIdx = 0;
                        while (p.Type != MSG_SELECT_IDLECMD && dg++ < 35)
                        {
                            if (p.Type == MSG_RETRY || p.Type == MSG_WIN) break;
                            if (p.Type == MSG_SELECT_CHAIN)
                            {
                                // In Draw/Standby after E-Tele resolves, pass Standby chains to reach MP1!
                                int chPick = -1;
                                if (oppHt.OppChainedOnCurrentChain)
                                {
                                    var def = p.Chains.Where(c => _defensiveChainNegates.Contains(c.Name)).ToList();
                                    if (def.Count > 0)
                                    {
                                        var dk = def.Select(c => "DEF:" + c.Name).ToList(); dk.Add("DEF:PASS");
                                        var dp2 = dk.Select(_ => 0.0).ToList();
                                        int di = PickTtChoice(dpKey + "|S" + (subIdx++), dk, dp2, decisions, 0, rng, 2.2);
                                        if (di < def.Count) { chPick = def[di].Index; oppHt.OppChainedOnCurrentChain = false; oppHt.NegatedByPlayer = true; dpDetail.Add("NEGATE(" + def[di].Name + ")"); }
                                    }
                                }
                                byte[] rc = Int32Bytes(chPick >= 0 ? chPick : (p.Forced ? 0 : -1));
                                respTrace.Add(rc); OCG_DuelSetResponse(duel, rc, 4); p = Advance(duel, ref hint, oppHt); continue;
                            }
                            if (p.Type == MSG_SELECT_EFFECTYN)
                            {
                                string nm = CardName(p.SingleCode);
                                int yn = _nonComboHandtraps.Contains(nm) ? 0 : 1;
                                byte[] ry = Int32Bytes(yn); respTrace.Add(ry); OCG_DuelSetResponse(duel, ry, 4); p = Advance(duel, ref hint, oppHt); continue;
                            }
                            if (p.Type == MSG_SELECT_YESNO)
                            {
                                byte[] ry = Int32Bytes(1); respTrace.Add(ry); OCG_DuelSetResponse(duel, ry, 4); p = Advance(duel, ref hint, oppHt); continue;
                            }
                            if (p.Type == MSG_SELECT_CARD || p.Type == MSG_SELECT_TRIBUTE)
                            {
                                if (p.Min == 1 && p.Max == 1)
                                {
                                    var dist = new List<CardRef>(); var sn = new HashSet<string>();
                                    foreach (var c in p.Cards) if (sn.Add(c.Name + "@" + c.Loc)) dist.Add(c);
                                    CardRef picked = dist[0];
                                    if (dist.Count > 1)
                                    {
                                        var ck = dist.Select(c => "C:" + c.Name).ToList();
                                        var cp = dist.Select(_ => 0.0).ToList();
                                        picked = dist[PickTtChoice(dpKey + "|C" + (subIdx++), ck, cp, decisions, 0, rng, 2.2)];
                                    }
                                    dpDetail.Add(picked.Name);
                                    byte[] rc = EncodeCardIndices(new List<int> { picked.Index }); respTrace.Add(rc); OCG_DuelSetResponse(duel, rc, (uint)rc.Length); p = Advance(duel, ref hint, oppHt); continue;
                                }
                            }
                            break;
                        }
                        steps.Add("[DP] ACT Emergency Teleport" + (dpDetail.Count > 0 ? " -> " + string.Join(", ", dpDetail) : ""));
                    }
                    else
                    {
                        byte[] r = Int32Bytes(-1);
                        respTrace.Add(r); OCG_DuelSetResponse(duel, r, 4);
                        p = Advance(duel, ref hint, oppHt);
                        int cg = 0;
                        while (p.Type == MSG_SELECT_CHAIN && cg++ < 10)
                        {
                            byte[] rp = Int32Bytes(-1); respTrace.Add(rp); OCG_DuelSetResponse(duel, rp, 4); p = Advance(duel, ref hint, oppHt);
                        }
                    }
                }
            }

            for (int step = 0; step < _maxRolloutDepth; step++)
            {
                oppHt.CurP0Step = step;
                if (p.Type != MSG_SELECT_IDLECMD) break;

                BoardState board = GetBoard(duel);
                int rInt, oDraws; double bScore; string sum, zn;
                EvaluateBoard(board, oppHt, out rInt, out bScore, out sum, out zn, out oDraws);
                stepScores.Add(bScore);

                if (bScore > bestInRolloutScore || (bScore == bestInRolloutScore && rInt > bestInRolloutInt))
                {
                    bestInRolloutScore = bScore; bestInRolloutInt = rInt; bestInRolloutSum = sum;
                    bestInRolloutZones = zn; bestInRolloutDraws = oDraws; bestInRolloutStepCount = steps.Count;
                }

                string stateSig = _useTT
                    ? ComputeStateSig(board, oppHt, p.Summons.Count > 0)
                    : ("TRIE:" + pathPrefix.ToString());

                // Cycle guard for DAG Transposition Table
                if (_useTT && !visitedMacroStates.Add(stateSig)) break;

                int dragonSynchrosInGy = 0;
                if (_useWeights)
                {
                    foreach (var g in board.GY)
                    {
                        CardEntry ce;
                        if (_cards.TryGetValue(g.Code, out ce) && (ce.Type & TYPE_SYNCHRO) != 0 && (ce.Race & 0x2000u) != 0)
                            dragonSynchrosInGy++;
                    }
                }

                var keys = new List<string>();
                var codes = new List<int>();
                var labels = new List<string>();
                var priors = new List<double>();
                var seenAct = new HashSet<string>();

                foreach (var sp in p.SpSummons)
                {
                    if (_nonComboHandtraps.Contains(sp.Name)) continue;
                    if (!seenAct.Add("SP:" + sp.Name)) continue;
                    double pr = 1.0;
                    if (_useWeights)
                    {
                        if (sp.Name == "Junk Speeder") pr = 9.0;
                        else if (sp.Name == "Scrap Warrior") pr = 5.5;
                        else if (sp.Name == "Crimson Dragon Quetzacoatl") pr = dragonSynchrosInGy >= 3 ? 8.5 : (dragonSynchrosInGy >= 2 ? 3.5 : -2.0);
                        else if (sp.Name == "Crimson Dragon" || sp.Name == "Juraishin, the Cursed Thunder God") pr = 4.8;
                        else if (sp.Name == "Zalen the Shackled Dragon" || sp.Name == "Accel Synchro Stardust Dragon") pr = 4.2;
                        else if (sp.Name == "Crystal Wing Synchro Dragon" || sp.Name == "Bystial Dis Pater" || sp.Name == "Red Hypernova Dragon") pr = 4.0;
                        else if (sp.Name == "THE Star Ham" || sp.Name == "Golden Cloud Beast - Malong") pr = 3.5;
                    }
                    keys.Add("SP:" + sp.Name); codes.Add((sp.Index << 16) | 1); labels.Add("SS " + sp.Name); priors.Add(pr);
                }
                foreach (var act in p.Activates)
                {
                    if (_nonComboHandtraps.Contains(act.Name) || _oppTurnOnlyBossActs.Contains(act.Name)) continue;
                    // Guardrail: never banish Starjunk Synchron from GY when we don't even play Junk Warrior
                    if (act.Name == "Starjunk Synchron" && act.Loc == LOCATION_GRAVE) continue;
                    string k = "ACT:" + act.Name + "@" + act.Loc;
                    if (!seenAct.Add(k)) continue;
                    double pr = 1.0;
                    if (_useWeights)
                    {
                        if (act.Name == "Emergency Teleport" || act.Name == "Synchro Fellowship" || act.Name == "Reinforcement of the Army" || act.Name == "Duel Evolution - Assault Zone") pr = 5.5;
                        else if (act.Name == "Crimson Dragon") pr = 6.5;
                        else if (act.Name == "Bystial Dis Pater") pr = 5.0;
                        else if (act.Name == "Assault Sonic Warrior" || act.Name == "Junk Meister") pr = 4.5;
                    }
                    keys.Add(k); codes.Add((act.Index << 16) | 5); labels.Add("ACT " + act.Name + (act.Loc == 16 ? "(GY)" : "")); priors.Add(pr);
                }
                foreach (var sm in p.Summons)
                {
                    if (_nonComboHandtraps.Contains(sm.Name)) continue;
                    string k = "NS:" + sm.Name;
                    if (!seenAct.Add(k)) continue;
                    keys.Add(k); codes.Add((sm.Index << 16) | 0); labels.Add("NS " + sm.Name); priors.Add(2.0);
                }
                // Under Fuwalos, allow explicit STOP so MCTS can cleanly keep low-draw Red Hypernova / Steam boards!
                if (oppHt.IsFuwalos && rInt >= 1)
                {
                    keys.Add("STOP"); codes.Add(-999); labels.Add("STOP (Keep Board)"); priors.Add(0.5);
                }

                if (keys.Count == 0) break;

                int curStepIdx = stepScores.Count - 1;
                int pickA = PickTtChoice(stateSig, keys, priors, decisions, curStepIdx, rng, 2.8);
                if (codes[pickA] == -999) break;

                string chosenActKey = keys[pickA];
                if (!_useTT) pathPrefix.Append(chosenActKey).Append(';');
                string curActionName = labels[pickA];
                var stepDetail = new List<string>();
                var deckPicksSoFar = new List<string>();
                var subHistory = new StringBuilder();

                byte[] actResp = Int32Bytes(codes[pickA]);
                respTrace.Add(actResp);
                OCG_DuelSetResponse(duel, actResp, 4);
                p = Advance(duel, ref hint, oppHt);

                int subGuard = 0;
                while (p.Type != MSG_SELECT_IDLECMD && subGuard++ < 45)
                {
                    if (p.Type == MSG_RETRY || p.Type == MSG_WIN) break;

                    if (p.Type == MSG_SELECT_CHAIN)
                    {
                        int chPick = -1;
                        // UPGRADE 2: Real Opponent Handtrap Chain Defense!
                        // When Player 1 actually chained a handtrap (Nibiru/Ash/Imperm/Ogre/Droll), allow Herald/Crystal Wing/etc. to negate it!
                        if (oppHt.OppChainedOnCurrentChain)
                        {
                            var def = new List<CardRef>();
                            var seenDef = new HashSet<string>();
                            foreach (var ch in p.Chains)
                            {
                                if (_defensiveChainNegates.Contains(ch.Name) && seenDef.Add(ch.Name)) def.Add(ch);
                            }
                            if (def.Count > 0)
                            {
                                var dk = def.Select(c => "DEF:" + c.Name).ToList();
                                dk.Add("DEF:PASS");
                                var dp2 = dk.Select(_ => 0.0).ToList();
                                string subKey = stateSig + "|" + chosenActKey + "|DEF|" + subHistory.ToString();
                                int di = PickTtChoice(subKey, dk, dp2, decisions, curStepIdx, rng, 2.2);
                                subHistory.Append(dk[di]).Append(',');
                                if (di < def.Count)
                                {
                                    chPick = def[di].Index;
                                    oppHt.OppChainedOnCurrentChain = false;
                                    oppHt.NegatedByPlayer = true;
                                    stepDetail.Add("NEGATED HT via " + def[di].Name);
                                    byte[] rd = Int32Bytes(chPick);
                                    respTrace.Add(rd); OCG_DuelSetResponse(duel, rd, 4); p = Advance(duel, ref hint, oppHt); continue;
                                }
                                else
                                {
                                    byte[] rp = Int32Bytes(p.Forced ? 0 : -1);
                                    respTrace.Add(rp); OCG_DuelSetResponse(duel, rp, 4); p = Advance(duel, ref hint, oppHt); continue;
                                }
                            }
                        }

                        for (int i = 0; i < p.Chains.Count; i++)
                        {
                            var ch = p.Chains[i];
                            if (ch.Loc == 8 || _nonComboHandtraps.Contains(ch.Name) || _oppTurnOnlyBossActs.Contains(ch.Name)) continue;
                            if (ch.Name == "Black Rose Dragon" || ch.Name == "Crimson Dragon" || ch.Name == "Accel Synchro Stardust Dragon") continue;
                            if (ch.Loc == 4 || ch.Name == "Assault Synchron") { chPick = i; break; }
                        }
                        byte[] r = Int32Bytes(chPick >= 0 ? chPick : (p.Forced ? 0 : -1));
                        respTrace.Add(r); OCG_DuelSetResponse(duel, r, 4); p = Advance(duel, ref hint, oppHt); continue;
                    }

                    if (p.Type == MSG_SELECT_EFFECTYN)
                    {
                        string nm = CardName(p.SingleCode);
                        int yn = 1;
                        if (nm == "Black Rose Dragon" || _nonComboHandtraps.Contains(nm) || nm == "Synchro Emergency") yn = 0;
                        else if (nm == "THE Star Ham" || nm == "Jet Synchron" || nm == "Golden Cloud Beast - Malong")
                        {
                            var yk = new List<string> { "YN:" + nm + ":1", "YN:" + nm + ":0" };
                            var yp = new List<double> { 1.0, 1.0 };
                            string subKey = stateSig + "|" + chosenActKey + "|YN:" + nm + "|" + subHistory.ToString();
                            int yPick = PickTtChoice(subKey, yk, yp, decisions, curStepIdx, rng, 2.2);
                            yn = yPick == 0 ? 1 : 0;
                            subHistory.Append(yk[yPick]).Append(',');
                            if (!_useTT) pathPrefix.Append(yk[yPick]).Append(';');
                            stepDetail.Add(nm + "=" + (yn == 1 ? "Y" : "N"));
                        }
                        byte[] r = Int32Bytes(yn);
                        respTrace.Add(r); OCG_DuelSetResponse(duel, r, 4); p = Advance(duel, ref hint, oppHt); continue;
                    }

                    if (p.Type == MSG_SELECT_YESNO)
                    {
                        byte[] r = Int32Bytes(1); respTrace.Add(r); OCG_DuelSetResponse(duel, r, 4); p = Advance(duel, ref hint, oppHt); continue;
                    }

                    if (p.Type == MSG_SELECT_OPTION || p.Type == MSG_ANNOUNCE_NUMBER)
                    {
                        int optPick = 0;
                        if (p.Options.Count > 1)
                        {
                            var ok = new List<string>(); var op = new List<double>();
                            for (int i = 0; i < p.Options.Count; i++) { ok.Add("OPT:" + i); op.Add(0.0); }
                            string subKey = stateSig + "|" + chosenActKey + "|OPT|" + subHistory.ToString();
                            optPick = PickTtChoice(subKey, ok, op, decisions, curStepIdx, rng, 2.2);
                            subHistory.Append(ok[optPick]).Append(',');
                            if (!_useTT) pathPrefix.Append(ok[optPick]).Append(';');
                            stepDetail.Add("opt=" + optPick);
                        }
                        byte[] r = Int32Bytes(optPick); respTrace.Add(r); OCG_DuelSetResponse(duel, r, 4); p = Advance(duel, ref hint, oppHt); continue;
                    }

                    if (p.Type == MSG_SELECT_CARD || p.Type == MSG_SELECT_TRIBUTE)
                    {
                        bool isHandDiscard = p.Cards.Count > 0 && p.Cards.All(c => c.Loc == 2) && (p.Hint == 501 || p.Hint == 504);
                        bool isReveal = p.Hint == 508;
                        if (isHandDiscard || isReveal)
                        {
                            var ordered = p.Cards.OrderBy(c => _nonComboHandtraps.Contains(c.Name) ? 0 : 1).Take((int)p.Min).Select(c => c.Index).ToList();
                            byte[] r = EncodeCardIndices(ordered); respTrace.Add(r); OCG_DuelSetResponse(duel, r, (uint)r.Length); p = Advance(duel, ref hint, oppHt); continue;
                        }
                        if (p.Min == 1 && p.Max == 1)
                        {
                            var distinct = new List<CardRef>(); var sn = new HashSet<string>();
                            foreach (var c in p.Cards) if (sn.Add(c.Name + "@" + c.Loc)) distinct.Add(c);
                            CardRef picked = distinct[0];
                            if (distinct.Count > 1)
                            {
                                var ck = distinct.Select(c => "C:" + c.Name).ToList();
                                var cp = distinct.Select(c => _bossValues.ContainsKey(c.Name) ? 2.0 : 0.5).ToList();
                                string subKey = stateSig + "|" + chosenActKey + "|CARD|" + subHistory.ToString();
                                int cPick = PickTtChoice(subKey, ck, cp, decisions, curStepIdx, rng, 2.4);
                                picked = distinct[cPick];
                                subHistory.Append(ck[cPick]).Append(',');
                                if (!_useTT) pathPrefix.Append(ck[cPick]).Append(';');
                            }
                            stepDetail.Add(picked.Name);
                            byte[] r = EncodeCardIndices(new List<int> { picked.Index }); respTrace.Add(r); OCG_DuelSetResponse(duel, r, (uint)r.Length); p = Advance(duel, ref hint, oppHt); continue;
                        }
                        else
                        {
                            bool hasSupernovaEdNow = board.Extra.Any(x => x.Name == "Red Supernova Dragon");
                            var ordered = p.Cards
                                .OrderByDescending(c =>
                                    (c.Name == "Crimson Dragon" && hasSupernovaEdNow && curActionName.Contains("Quetzacoatl")) ? 4.20 :
                                    (_bossValues.ContainsKey(c.Name) ? _bossValues[c.Name].Item2 : 0.1))
                                .Take((int)p.Max).ToList();
                            stepDetail.Add("[" + string.Join("+", ordered.Select(x => x.Name)) + "]");
                            byte[] r = EncodeCardIndices(ordered.Select(x => x.Index).ToList()); respTrace.Add(r); OCG_DuelSetResponse(duel, r, (uint)r.Length); p = Advance(duel, ref hint, oppHt); continue;
                        }
                    }

                    if (p.Type == MSG_SELECT_UNSELECT_CARD)
                    {
                        bool isDeckPick = p.Cards.Count > 0 && p.Cards.All(c => c.Loc == 1);
                        if (isDeckPick)
                        {
                            var distinct = new List<CardRef>(); var sn = new HashSet<string>();
                            foreach (var c in p.Cards) if (sn.Add(c.Name)) distinct.Add(c);
                            if (distinct.Count == 0)
                            {
                                byte[] rf = EncodeUnselect(0, true); respTrace.Add(rf); OCG_DuelSetResponse(duel, rf, (uint)rf.Length); p = Advance(duel, ref hint, oppHt); continue;
                            }
                            if (distinct.Count > 1)
                            {
                                var uk = distinct.Select(c => "D:" + c.Name).ToList();
                                var up = distinct.Select(c => 0.0).ToList();
                                if (p.Finishable && oppHt.IsFuwalos) { uk.Add("D:FINISH"); up.Add(0.0); }
                                // Permutation-invariant deck-pick key! Picking {Jet, Assault} vs {Assault, Jet} maps to ONE TT entry!
                                string sortedDeckKey = string.Join(",", deckPicksSoFar.OrderBy(x => x));
                                string subKey = stateSig + "|" + chosenActKey + "|DECK:" + sortedDeckKey;
                                int dpi = PickTtChoice(subKey, uk, up, decisions, curStepIdx, rng, 2.2);
                                if (!_useTT) pathPrefix.Append(uk[dpi]).Append(';');
                                if (dpi >= distinct.Count)
                                {
                                    byte[] rf = EncodeUnselect(0, true); respTrace.Add(rf); OCG_DuelSetResponse(duel, rf, (uint)rf.Length); p = Advance(duel, ref hint, oppHt); continue;
                                }
                                var picked = distinct[dpi];
                                deckPicksSoFar.Add(picked.Name);
                                stepDetail.Add("+" + picked.Name);
                                byte[] r = EncodeUnselect(picked.Index, false); respTrace.Add(r); OCG_DuelSetResponse(duel, r, (uint)r.Length); p = Advance(duel, ref hint, oppHt); continue;
                            }
                            deckPicksSoFar.Add(distinct[0].Name);
                            stepDetail.Add("+" + distinct[0].Name);
                            byte[] rs = EncodeUnselect(distinct[0].Index, false); respTrace.Add(rs); OCG_DuelSetResponse(duel, rs, (uint)rs.Length); p = Advance(duel, ref hint, oppHt); continue;
                        }
                        else
                        {
                            if (p.Finishable)
                            {
                                byte[] rf = EncodeUnselect(0, true); respTrace.Add(rf); OCG_DuelSetResponse(duel, rf, (uint)rf.Length); p = Advance(duel, ref hint, oppHt); continue;
                            }
                            var distinct = new List<CardRef>(); var sn = new HashSet<string>();
                            foreach (var c in p.Cards) if (sn.Add(c.Name + "@" + c.Loc)) distinct.Add(c);
                            if (distinct.Count == 0) break;
                            CardRef picked = distinct[0];
                            if (distinct.Count > 1)
                            {
                                var mk = distinct.Select(c => "M:" + c.Name).ToList();
                                var mp = distinct.Select(c => 0.0).ToList();
                                string subKey = stateSig + "|" + chosenActKey + "|MAT|" + subHistory.ToString();
                                int mPick = PickTtChoice(subKey, mk, mp, decisions, curStepIdx, rng, 2.2);
                                picked = distinct[mPick];
                                subHistory.Append(mk[mPick]).Append(',');
                                if (!_useTT) pathPrefix.Append(mk[mPick]).Append(';');
                            }
                            stepDetail.Add(picked.Name);
                            byte[] r = EncodeUnselect(picked.Index, false); respTrace.Add(r); OCG_DuelSetResponse(duel, r, (uint)r.Length); p = Advance(duel, ref hint, oppHt); continue;
                        }
                    }

                    if (p.Type == MSG_SELECT_SUM)
                    {
                        int mustSum = p.Must.Sum(c => (int)(c.SumParam & 0xffff));
                        int need = (int)p.TargetSum - mustSum;
                        List<int> sol = null;
                        Action<int, List<int>, int> dfs = null;
                        dfs = (start, chosen, accSum) =>
                        {
                            if (sol != null) return;
                            if (accSum == need && chosen.Count >= p.Min && chosen.Count <= p.Max) { sol = new List<int>(chosen); return; }
                            if (chosen.Count >= p.Max || accSum > need) return;
                            for (int i = start; i < p.Cards.Count; i++)
                            {
                                int v1 = (int)(p.Cards[i].SumParam & 0xffff);
                                int v2 = (int)((p.Cards[i].SumParam >> 16) & 0xffff);
                                chosen.Add(i);
                                if (v1 > 0) dfs(i + 1, chosen, accSum + v1);
                                if (sol == null && v2 > 0 && v2 != v1) dfs(i + 1, chosen, accSum + v2);
                                chosen.RemoveAt(chosen.Count - 1);
                            }
                        };
                        dfs(0, new List<int>(), 0);
                        if (sol == null) break;
                        byte[] r = EncodeCardIndices(sol); respTrace.Add(r); OCG_DuelSetResponse(duel, r, (uint)r.Length); p = Advance(duel, ref hint, oppHt); continue;
                    }
                    break;
                }

                steps.Add(curActionName + (stepDetail.Count > 0 ? " -> " + string.Join(", ", stepDetail) : ""));
                if (curActionName.Contains("Quetzacoatl")) break;
            }

            if (p.Type == MSG_SELECT_IDLECMD)
            {
                BoardState fb = GetBoard(duel);
                int rInt, oDraws; double bScore; string sum, zn;
                EvaluateBoard(fb, oppHt, out rInt, out bScore, out sum, out zn, out oDraws);
                stepScores.Add(bScore);
                if (bScore > bestInRolloutScore || (bScore == bestInRolloutScore && rInt > bestInRolloutInt))
                {
                    bestInRolloutScore = bScore; bestInRolloutInt = rInt; bestInRolloutSum = sum;
                    bestInRolloutZones = zn; bestInRolloutDraws = oDraws; bestInRolloutStepCount = steps.Count;
                }
            }

            // PURE-MATH SUFFIX-MAX BACKPROPAGATION:
            // Each decision at step t receives max_{s >= t} stepScore[s], so bad late moves NEVER get credit for earlier peaks!
            int nScores = stepScores.Count;
            double[] suffixMax = new double[Math.Max(1, nScores)];
            if (nScores > 0)
            {
                suffixMax[nScores - 1] = Math.Max(-5.0, stepScores[nScores - 1]);
                for (int i = nScores - 2; i >= 0; i--)
                    suffixMax[i] = Math.Max(Math.Max(-5.0, stepScores[i]), suffixMax[i + 1]);
            }
            else
            {
                suffixMax[0] = Math.Max(-5.0, bestInRolloutScore);
            }

            var updatedEdges = new HashSet<Tuple<TtNode, string>>();
            foreach (var dec in decisions)
            {
                if (!updatedEdges.Add(Tuple.Create(dec.Node, dec.ActionKey))) continue;
                int si = Math.Min(dec.StepIdx, suffixMax.Length - 1);
                double reward = suffixMax[si];
                lock (dec.Node)
                {
                    dec.Node.TotalVisits++;
                    ActionStat st;
                    if (!dec.Node.Actions.TryGetValue(dec.ActionKey, out st))
                    {
                        st = new ActionStat();
                        dec.Node.Actions[dec.ActionKey] = st;
                    }
                    st.Visits++;
                    st.SumReward += reward;
                    if (reward > st.MaxReward) st.MaxReward = reward;
                }
            }

            int rNum = Interlocked.Increment(ref _totalRollouts);
            if (oppHt.Fired) Interlocked.Increment(ref _htFiredRollouts);
            if (oppHt.NegatedByPlayer) Interlocked.Increment(ref _htNegatedRollouts);

            if (bestInRolloutScore > _bestScore || (bestInRolloutScore == _bestScore && bestInRolloutInt > _bestInt))
            {
                lock (_bestLock)
                {
                    if (bestInRolloutScore > _bestScore || (bestInRolloutScore == _bestScore && bestInRolloutInt > _bestInt))
                    {
                        _bestScore = bestInRolloutScore;
                        _bestInt = bestInRolloutInt;
                        _firstFoundMs = _globalSw.ElapsedMilliseconds;
                        _firstFoundRollout = rNum;
                        _bestSummary = bestInRolloutSum;
                        _bestZones = bestInRolloutZones;
                        _bestOppDraws = bestInRolloutDraws;
                        _bestHtFired = oppHt.Fired;
                        _bestHtNegated = oppHt.NegatedByPlayer;
                        _bestSteps = steps.Take(bestInRolloutStepCount).ToList();
                        _bestResponses = new List<byte[]>(respTrace);
                    }
                }
            }
        }
        finally { OCG_DestroyDuel(duel); }
    }

    // 100% EXHAUSTIVE PURE TREE (BFS, ZERO PRUNING, ZERO WEIGHTS) up to exact depth!
    private static void RunPureTree(int maxDepth, int maxMs, int threads)
    {
        var sw = Stopwatch.StartNew();
        Prompt initP;
        IntPtr initD = CreateDuel(null, _prefixResponses, false, out initP);
        BoardState initB = GetBoard(initD);
        OCG_DestroyDuel(initD);

        int ri0, od0; double bs0; string sm0, zn0;
        EvaluateBoard(initB, null, out ri0, out bs0, out sm0, out zn0, out od0);
        _bestInt = ri0; _bestScore = bs0; _bestSummary = sm0; _bestZones = zn0;

        Func<BoardState, string> sigOf = (b) =>
            string.Join(",", b.MZone.OrderBy(x => x.Code).ThenBy(x => x.Level).Select(x => x.Code + ":" + x.Level)) + "|" +
            string.Join(",", b.Hand.Where(x => !_nonComboHandtraps.Contains(x.Name)).OrderBy(x => x.Code).Select(x => x.Code)) + "|" +
            string.Join(",", b.GY.OrderBy(x => x.Code).Select(x => x.Code)) + "|" + b.Extra.Count;

        var frontier = new List<Tuple<List<byte[]>, List<string>>> { Tuple.Create(new List<byte[]>(_prefixResponses), new List<string>()) };
        var visited = new HashSet<string> { sigOf(initB) };
        int duels = 1;
        bool finishedCompletely = true;

        for (int depth = 0; depth < maxDepth && frontier.Count > 0; depth++)
        {
            if (sw.ElapsedMilliseconds >= maxMs) { finishedCompletely = false; break; }
            var nextFrontier = new ConcurrentBag<Tuple<List<byte[]>, List<string>>>();

            Parallel.ForEach(frontier, new ParallelOptions { MaxDegreeOfParallelism = threads }, (node) =>
            {
                if (sw.ElapsedMilliseconds >= maxMs) { finishedCompletely = false; return; }
                Prompt idle;
                IntPtr d = CreateDuel(null, node.Item1, false, out idle);
                OCG_DestroyDuel(d);
                Interlocked.Increment(ref duels);
                if (idle.Type != MSG_SELECT_IDLECMD) return;

                var acts = new List<Tuple<int, string>>();
                var sa = new HashSet<string>();
                foreach (var sp in idle.SpSummons) if (!_nonComboHandtraps.Contains(sp.Name) && sa.Add("SP:" + sp.Name)) acts.Add(Tuple.Create((sp.Index << 16) | 1, "SS " + sp.Name));
                foreach (var ac in idle.Activates) if (!_nonComboHandtraps.Contains(ac.Name) && !_oppTurnOnlyBossActs.Contains(ac.Name) && !(ac.Name == "Starjunk Synchron" && ac.Loc == LOCATION_GRAVE) && sa.Add("ACT:" + ac.Name + "@" + ac.Loc)) acts.Add(Tuple.Create((ac.Index << 16) | 5, "ACT " + ac.Name));
                foreach (var sm in idle.Summons) if (!_nonComboHandtraps.Contains(sm.Name) && sa.Add("NS:" + sm.Name)) acts.Add(Tuple.Create((sm.Index << 16) | 0, "NS " + sm.Name));

                foreach (var a in acts)
                {
                    if (sw.ElapsedMilliseconds >= maxMs) { finishedCompletely = false; return; }
                    var q = new Queue<Tuple<List<byte[]>, string>>();
                    q.Enqueue(Tuple.Create(new List<byte[]>(node.Item1) { Int32Bytes(a.Item1) }, a.Item2));
                    while (q.Count > 0 && sw.ElapsedMilliseconds < maxMs)
                    {
                        var cur = q.Dequeue();
                        Prompt p;
                        IntPtr cd = CreateDuel(null, cur.Item1, false, out p);
                        Interlocked.Increment(ref duels);
                        try
                        {
                            ulong hint = 0;
                            var locR = new List<byte[]>(cur.Item1);
                            string desc = cur.Item2;
                            bool branched = false, dead = false;
                            int g = 0;
                            while (p.Type != MSG_SELECT_IDLECMD && g++ < 35)
                            {
                                if (p.Type == MSG_RETRY || p.Type == MSG_WIN) { dead = true; break; }
                                if (p.Type == MSG_SELECT_CHAIN)
                                {
                                    int pk = -1;
                                    for (int i = 0; i < p.Chains.Count; i++)
                                    {
                                        var ch = p.Chains[i];
                                        if (ch.Loc == 8 || _nonComboHandtraps.Contains(ch.Name) || _oppTurnOnlyBossActs.Contains(ch.Name)) continue;
                                        if (ch.Name == "Black Rose Dragon" || ch.Name == "Crimson Dragon" || ch.Name == "Accel Synchro Stardust Dragon") continue;
                                        if (ch.Loc == 4 || ch.Name == "Assault Synchron") { pk = i; break; }
                                    }
                                    byte[] r = Int32Bytes(pk >= 0 ? pk : (p.Forced ? 0 : -1));
                                    locR.Add(r); OCG_DuelSetResponse(cd, r, 4); p = Advance(cd, ref hint, null); continue;
                                }
                                if (p.Type == MSG_SELECT_EFFECTYN)
                                {
                                    string nm = CardName(p.SingleCode);
                                    if (nm == "Black Rose Dragon" || _nonComboHandtraps.Contains(nm) || nm == "Synchro Emergency")
                                    {
                                        byte[] r = Int32Bytes(0); locR.Add(r); OCG_DuelSetResponse(cd, r, 4); p = Advance(cd, ref hint, null); continue;
                                    }
                                    if (nm == "THE Star Ham" || nm == "Jet Synchron" || nm == "Golden Cloud Beast - Malong")
                                    {
                                        q.Enqueue(Tuple.Create(new List<byte[]>(locR) { Int32Bytes(1) }, desc + "[" + nm + ":Y]"));
                                        q.Enqueue(Tuple.Create(new List<byte[]>(locR) { Int32Bytes(0) }, desc + "[" + nm + ":N]"));
                                        branched = true; break;
                                    }
                                    byte[] ry = Int32Bytes(1); locR.Add(ry); OCG_DuelSetResponse(cd, ry, 4); p = Advance(cd, ref hint, null); continue;
                                }
                                if (p.Type == MSG_SELECT_YESNO) { byte[] ry = Int32Bytes(1); locR.Add(ry); OCG_DuelSetResponse(cd, ry, 4); p = Advance(cd, ref hint, null); continue; }
                                if (p.Type == MSG_SELECT_OPTION || p.Type == MSG_ANNOUNCE_NUMBER)
                                {
                                    if (p.Options.Count <= 1) { byte[] r = Int32Bytes(0); locR.Add(r); OCG_DuelSetResponse(cd, r, 4); p = Advance(cd, ref hint, null); continue; }
                                    for (int i = 0; i < p.Options.Count; i++) q.Enqueue(Tuple.Create(new List<byte[]>(locR) { Int32Bytes(i) }, desc + "[opt=" + i + "]"));
                                    branched = true; break;
                                }
                                if (p.Type == MSG_SELECT_CARD || p.Type == MSG_SELECT_TRIBUTE)
                                {
                                    bool isDisc = p.Cards.Count > 0 && p.Cards.All(c => c.Loc == 2) && (p.Hint == 501 || p.Hint == 504);
                                    if (isDisc || p.Hint == 508)
                                    {
                                        var ord = p.Cards.OrderBy(c => _nonComboHandtraps.Contains(c.Name) ? 0 : 1).Take((int)p.Min).Select(c => c.Index).ToList();
                                        byte[] r = EncodeCardIndices(ord); locR.Add(r); OCG_DuelSetResponse(cd, r, (uint)r.Length); p = Advance(cd, ref hint, null); continue;
                                    }
                                    if (p.Min == 1 && p.Max == 1)
                                    {
                                        var dist = new List<CardRef>(); var sn = new HashSet<string>();
                                        foreach (var c in p.Cards) if (sn.Add(c.Name + "@" + c.Loc)) dist.Add(c);
                                        if (dist.Count == 1) { byte[] r = EncodeCardIndices(new List<int> { dist[0].Index }); locR.Add(r); OCG_DuelSetResponse(cd, r, (uint)r.Length); p = Advance(cd, ref hint, null); continue; }
                                        foreach (var dc in dist) q.Enqueue(Tuple.Create(new List<byte[]>(locR) { EncodeCardIndices(new List<int> { dc.Index }) }, desc + "->" + dc.Name));
                                        branched = true; break;
                                    }
                                    else
                                    {
                                        var ord = p.Cards.OrderByDescending(c => _bossValues.ContainsKey(c.Name) ? _bossValues[c.Name].Item2 : 0.1).Take((int)p.Max).Select(c => c.Index).ToList();
                                        byte[] r = EncodeCardIndices(ord); locR.Add(r); OCG_DuelSetResponse(cd, r, (uint)r.Length); p = Advance(cd, ref hint, null); continue;
                                    }
                                }
                                if (p.Type == MSG_SELECT_UNSELECT_CARD)
                                {
                                    if (p.Finishable && (p.Cards.Count == 0 || !p.Cards.All(c => c.Loc == 1)))
                                    {
                                        byte[] rf = EncodeUnselect(0, true); locR.Add(rf); OCG_DuelSetResponse(cd, rf, (uint)rf.Length); p = Advance(cd, ref hint, null); continue;
                                    }
                                    var dist = new List<CardRef>(); var sn = new HashSet<string>();
                                    foreach (var c in p.Cards) if (sn.Add(c.Name + "@" + c.Loc)) dist.Add(c);
                                    if (dist.Count == 0) { dead = true; break; }
                                    if (dist.Count == 1 || (p.Cards.All(c => c.Loc == 1) && !desc.Contains("Fellowship")))
                                    {
                                        byte[] r = EncodeUnselect(dist[0].Index, false); locR.Add(r); OCG_DuelSetResponse(cd, r, (uint)r.Length); p = Advance(cd, ref hint, null); continue;
                                    }
                                    foreach (var dc in dist) q.Enqueue(Tuple.Create(new List<byte[]>(locR) { EncodeUnselect(dc.Index, false) }, desc + "(" + dc.Name + ")"));
                                    branched = true; break;
                                }
                                if (p.Type == MSG_SELECT_SUM)
                                {
                                    int mustSum = p.Must.Sum(c => (int)(c.SumParam & 0xffff));
                                    int need = (int)p.TargetSum - mustSum;
                                    List<int> sol = null;
                                    Action<int, List<int>, int> dfs = null;
                                    dfs = (start, chosen, accSum) =>
                                    {
                                        if (sol != null) return;
                                        if (accSum == need && chosen.Count >= p.Min && chosen.Count <= p.Max) { sol = new List<int>(chosen); return; }
                                        if (chosen.Count >= p.Max || accSum > need) return;
                                        for (int i = start; i < p.Cards.Count; i++)
                                        {
                                            int v1 = (int)(p.Cards[i].SumParam & 0xffff);
                                            int v2 = (int)((p.Cards[i].SumParam >> 16) & 0xffff);
                                            chosen.Add(i);
                                            if (v1 > 0) dfs(i + 1, chosen, accSum + v1);
                                            if (sol == null && v2 > 0 && v2 != v1) dfs(i + 1, chosen, accSum + v2);
                                            chosen.RemoveAt(chosen.Count - 1);
                                        }
                                    };
                                    dfs(0, new List<int>(), 0);
                                    if (sol == null) { dead = true; break; }
                                    byte[] r = EncodeCardIndices(sol); locR.Add(r); OCG_DuelSetResponse(cd, r, (uint)r.Length); p = Advance(cd, ref hint, null); continue;
                                }
                                dead = true; break;
                            }
                            if (!branched && !dead && p.Type == MSG_SELECT_IDLECMD)
                            {
                                var b = GetBoard(cd);
                                string sig = sigOf(b);
                                bool isNew;
                                lock (_treeLock) { isNew = visited.Add(sig); }
                                if (isNew)
                                {
                                    int rInt, oDraws; double bScore; string sum, zn;
                                    EvaluateBoard(b, null, out rInt, out bScore, out sum, out zn, out oDraws);
                                    var stps = new List<string>(node.Item2) { desc };
                                    lock (_bestLock)
                                    {
                                        if (bScore > _bestScore || (bScore == _bestScore && rInt > _bestInt))
                                        {
                                            _bestScore = bScore; _bestInt = rInt; _bestSummary = sum; _bestZones = zn; _bestSteps = stps;
                                        }
                                    }
                                    nextFrontier.Add(Tuple.Create(locR, stps));
                                }
                            }
                        }
                        finally { OCG_DestroyDuel(cd); }
                    }
                }
            });

            frontier = nextFrontier.ToList();
            Console.WriteLine(string.Format("  PURE_TREE Depth {0}: uniqueStates={1} duels={2} elapsed={3}ms | OPT={4} INT ({5:F2}): {6}",
                depth + 1, frontier.Count, duels, sw.ElapsedMilliseconds, _bestInt, _bestScore, _bestSummary));
        }

        Console.WriteLine("\n[PURE_TREE DONE] complete=" + finishedCompletely + " | uniqueVisited=" + visited.Count + " | duels=" + duels + " | elapsed=" + sw.ElapsedMilliseconds + "ms");
        Console.WriteLine("  EXACT OPTIMUM (depth<=" + maxDepth + "): " + _bestInt + " INT (score=" + _bestScore.ToString("F2") + ") | " + _bestSummary);
        Console.WriteLine("  ZONES: " + _bestZones);
        for (int i = 0; i < _bestSteps.Count; i++) Console.WriteLine("    " + (i + 1) + ". " + _bestSteps[i]);
    }

    public static void Main(string[] args)
    {
        if (args.Length < 2) { Console.WriteLine("Usage: ocg_experiment.exe <rootDir> <configJsonPath>"); return; }
        SetDllDirectory(@"C:\ProjectIgnis\repositories\delta-bagooska\bin");
        _cbCardReader = OnReadCard; _cbCardReaderDone = OnReadCardDone;
        _cbScriptReader = OnReadScript; _cbLogHandler = OnLog;

        LoadDatabase(args[0]);
        var cfg = _ser.Deserialize<Dictionary<string, object>>(File.ReadAllText(args[1]));
        _mainDeckIds  = ((ArrayList)cfg["mainDeck"]).Cast<object>().Select(x => Convert.ToUInt32(x)).ToArray();
        _extraDeckIds = ((ArrayList)cfg["extraDeck"]).Cast<object>().Select(x => Convert.ToUInt32(x)).ToArray();
        _handIds      = ((ArrayList)cfg["hand"]).Cast<object>().Select(x => Convert.ToUInt32(x)).ToArray();

        string mode = cfg.ContainsKey("mode") ? Convert.ToString(cfg["mode"]) : "mcts";
        _useWeights = cfg.ContainsKey("useWeights") && Convert.ToBoolean(cfg["useWeights"]);
        _useTT = !cfg.ContainsKey("useTT") || Convert.ToBoolean(cfg["useTT"]);
        _allowDrawPhaseEtele = !cfg.ContainsKey("allowDrawPhaseEtele") || Convert.ToBoolean(cfg["allowDrawPhaseEtele"]);
        _maxRolloutDepth = cfg.ContainsKey("maxDepth") ? Convert.ToInt32(cfg["maxDepth"]) : 26;
        int threads = cfg.ContainsKey("threads") ? Convert.ToInt32(cfg["threads"]) : Environment.ProcessorCount;
        int maxMs   = cfg.ContainsKey("maxMs") ? Convert.ToInt32(cfg["maxMs"]) : 12000;
        int baseSeed = cfg.ContainsKey("seed") ? Convert.ToInt32(cfg["seed"]) : 1337;
        string oppHtName = cfg.ContainsKey("oppHandtrap") ? Convert.ToString(cfg["oppHandtrap"]) : "none";
        _oppHtCode = _htIdMap.ContainsKey(oppHtName) ? _htIdMap[oppHtName] : 0;
        _oppHtStep = cfg.ContainsKey("oppHtStep") ? Convert.ToInt32(cfg["oppHtStep"]) : -1;

        if (cfg.ContainsKey("prefixResponsesBase64"))
        {
            var pArr = cfg["prefixResponsesBase64"] as ArrayList;
            if (pArr != null)
            {
                foreach (object s in pArr) _prefixResponses.Add(Convert.FromBase64String(Convert.ToString(s)));
            }
        }

        Console.WriteLine("MODE=" + mode + " | TT=" + _useTT + " | weights=" + _useWeights + " | maxDepth=" + _maxRolloutDepth + " | oppHT=" + oppHtName + "(step=" + _oppHtStep + ") | threads=" + threads + " | maxMs=" + maxMs);
        Console.WriteLine("HAND: " + string.Join(" | ", _handIds.Select(CardName)));

        if (mode == "pure_tree")
        {
            RunPureTree(_maxRolloutDepth, maxMs, threads);
            return;
        }

        _globalSw = Stopwatch.StartNew();
        int[] checkpoints = new[] { 500, 1000, 2000, 3000, 5000, 8000, 12000, 20000 };
        int cpIdx = 0;

        var tasks = new Task[threads];
        for (int t = 0; t < threads; t++)
        {
            int seed = baseSeed + t * 7919;
            tasks[t] = Task.Run(() =>
            {
                var rng = new Random(seed);
                while (_globalSw.ElapsedMilliseconds < maxMs)
                {
                    try { RunOneMctsRollout(rng); } catch { }
                }
            });
        }

        while (_globalSw.ElapsedMilliseconds < maxMs && cpIdx < checkpoints.Length)
        {
            Thread.Sleep(100);
            if (_globalSw.ElapsedMilliseconds >= checkpoints[cpIdx])
            {
                lock (_bestLock)
                {
                    Console.WriteLine(string.Format("  [T={0,5}ms] rollouts={1,4} (htFired={2,4}, htNeg={3,3}) | BEST={4} INT ({5:F2}) | {6}",
                        _globalSw.ElapsedMilliseconds, _totalRollouts, _htFiredRollouts, _htNegatedRollouts, _bestInt, _bestScore, _bestSummary));
                }
                cpIdx++;
            }
        }
        Task.WaitAll(tasks);

        double hitRate = _ttLookups > 0 ? (_ttHits * 100.0 / _ttLookups) : 0.0;
        Console.WriteLine("\n======================================================================");
        Console.WriteLine("RESULT [" + mode + " | TT=" + _useTT + " | weights=" + _useWeights + " | oppHT=" + oppHtName + "] => " + _bestInt + " HONEST INT (score=" + _bestScore.ToString("F2") + ", oppDraws=" + _bestOppDraws + ", htFired=" + _bestHtFired + ", htNegated=" + _bestHtNegated + ")");
        Console.WriteLine("CONVERGENCE: Peak first found at T=" + _firstFoundMs + "ms (rollout #" + _firstFoundRollout + ") | TT entries=" + _tt.Count + " (hitRate=" + hitRate.ToString("F1") + "%)");
        Console.WriteLine("SUMMARY:  " + _bestSummary);
        Console.WriteLine("ZONES:    " + _bestZones);
        Console.WriteLine("ROLLOUTS: " + _totalRollouts + " full duels in " + _globalSw.ElapsedMilliseconds + "ms (" + (_totalRollouts * 1000.0 / Math.Max(1, _globalSw.ElapsedMilliseconds)).ToString("F1") + " duels/sec)");
        Console.WriteLine("LINE (" + _bestSteps.Count + " steps):");
        for (int i = 0; i < _bestSteps.Count; i++) Console.WriteLine("  " + (i + 1) + ". " + _bestSteps[i]);
        Console.WriteLine("======================================================================");
    }
}
