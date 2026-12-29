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

// Going-Second Tactical & Board-Breaker MCTS Solver on real EDOPro ocgcore.dll v11.0 (x86, MR5).
// Features:
//   - Spawns Opponent's (Player 1) exact Meta Endboard (MZone + Xyz Overlay Materials + SZone + GY + Extra + Unknown Handtraps)
//   - Runs Adversarial Opponent Defender AI (fires real negates/pops/banishes targeting Player 0's key cards!)
//   - Full Turn-2 MP1 -> Battle Phase (exact LP / ATK OTK calculation!) -> MP2 Rebuild
//   - Reports: Technical OTK, Clear + MP2 Interruptions, Leave-1-Card Tradeoff, and Bait / Resolve-Swing Analysis per opener!
public class OcgGoingSecondSolver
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
    private const uint LOCATION_OVERLAY = 0x80;

    private const uint TYPE_MONSTER   = 0x1;
    private const uint TYPE_SPELL     = 0x2;
    private const uint TYPE_TRAP      = 0x4;
    private const uint TYPE_FUSION    = 0x40;
    private const uint TYPE_TUNER     = 0x1000;
    private const uint TYPE_SYNCHRO   = 0x2000;
    private const uint TYPE_QUICKPLAY = 0x10000;
    private const uint TYPE_XYZ       = 0x800000;
    private const uint TYPE_PENDULUM  = 0x1000000;
    private const uint TYPE_LINK      = 0x4000000;

    private const uint POS_FACEUP_ATTACK    = 0x1;
    private const uint POS_FACEUP_DEFENSE   = 0x4;
    private const uint POS_FACEDOWN_DEFENSE = 0x8;

    private const ulong DUEL_TEST_MODE = 0x01UL;
    private const ulong DUEL_MODE_MR5  = 0x800UL | 0x2000UL | 0x4000UL | 0x8000UL | 0x20000UL;

    private const uint QUERY_CODE         = 0x1;
    private const uint QUERY_POSITION     = 0x2;
    private const uint QUERY_TYPE         = 0x4;
    private const uint QUERY_LEVEL        = 0x10;
    private const uint QUERY_ATTACK       = 0x100;
    private const uint QUERY_DEFENSE      = 0x200;
    private const uint QUERY_OVERLAY_CARD = 0x10000;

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
    private const int MSG_SELECT_COUNTER       = 22;
    private const int MSG_SELECT_SUM           = 23;
    private const int MSG_SELECT_DISFIELD      = 24;
    private const int MSG_SORT_CARD            = 25;
    private const int MSG_SELECT_UNSELECT_CARD = 26;
    private const int MSG_NEW_TURN             = 40;
    private const int MSG_NEW_PHASE            = 41;
    private const int MSG_SUMMONING            = 60;
    private const int MSG_SPSUMMONING          = 62;
    private const int MSG_CHAIN_NEGATED        = 75;
    private const int MSG_CHAIN_DISABLED       = 76;
    private const int MSG_DAMAGE               = 91;
    private const int MSG_RECOVER              = 92;
    private const int MSG_LPUPDATE             = 94;
    private const int MSG_ANNOUNCE_RACE        = 140;
    private const int MSG_ANNOUNCE_ATTRIB      = 141;
    private const int MSG_ANNOUNCE_CARD        = 142;
    private const int MSG_ANNOUNCE_NUMBER      = 143;

    private const ushort PHASE_DRAW  = 0x01;
    private const ushort PHASE_MAIN1 = 0x04;
    private const ushort PHASE_BATTLE_START = 0x08;
    private const ushort PHASE_MAIN2 = 0x80;
    private const ushort PHASE_END   = 0x100;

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

    private class CardRef { public int Index; public byte Con; public uint Code, Loc, Seq, SumParam; public string Name; }

    private class Prompt
    {
        public int Type;
        public byte Player;
        public bool Forced, Cancelable, Finishable, CanBattle, CanMain2;
        public uint Min, Max, TargetSum;
        public ulong Hint;
        public uint SingleCode;
        public byte SingleLoc;
        public List<CardRef> Summons = new List<CardRef>();
        public List<CardRef> SpSummons = new List<CardRef>();
        public List<CardRef> SSets = new List<CardRef>();
        public List<CardRef> Activates = new List<CardRef>();
        public List<CardRef> Attacks = new List<CardRef>();
        public List<CardRef> Chains = new List<CardRef>();
        public List<CardRef> Cards = new List<CardRef>();
        public List<CardRef> Must = new List<CardRef>();
        public List<ulong> Options = new List<ulong>();
    }

    private class ZoneCard { public uint Code, Level, Type, Pos; public int Seq, Attack, Defense, OverlayCount; public string Name; }

    private class BoardState
    {
        public List<ZoneCard> Hand = new List<ZoneCard>();
        public List<ZoneCard> MZone = new List<ZoneCard>();
        public List<ZoneCard> SZone = new List<ZoneCard>();
        public List<ZoneCard> GY = new List<ZoneCard>();
        public List<ZoneCard> Extra = new List<ZoneCard>();
        public List<ZoneCard> OppMZone = new List<ZoneCard>();
        public List<ZoneCard> OppSZone = new List<ZoneCard>();
    }

    private class BossProfile
    {
        public int IntCount;
        public double Score;
        public bool ScaleByOverlay;
        public bool ScaleByAtk800;
        public string Zone;
    }

    private class OppMonsterSpec
    {
        public uint Code;
        public uint Pos = POS_FACEUP_ATTACK;
        public List<uint> Overlays = new List<uint>();
    }

    private class OppSpellSpec
    {
        public uint Code;
        public bool FaceDown = false;
    }

    private class DuelTracker
    {
        public int TurnNum = 0;
        public ushort CurrentPhase = PHASE_DRAW;
        public int P0LP = 8000;
        public int P1LP = 8000;
        public int WinPlayer = -1;
        public bool PassiveDefender = false;
        public int OppFiredCount = 0;
        public int OppNegates = 0;
        public List<string> OppFiredCards = new List<string>();
        public Dictionary<string, int> OppCardFires = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
        public int AttackCount = 0;
    }

    private class ActionStat { public int Visits; public double MaxReward; public double SumReward; }
    private class TtNode { public int TotalVisits; public Dictionary<string, ActionStat> Actions = new Dictionary<string, ActionStat>(); }
    private class DecisionRecord { public TtNode Node; public string ActionKey; public int StepIdx; }

    private class BranchResult
    {
        public string FirstActionKey;
        public string FirstLabel;
        public bool IsOtk;
        public bool BoardCleared;
        public int OppRemainingCards;
        public int OppLP;
        public int DamageDealt;
        public int Mp2Int;
        public double BestScore;
        public List<string> Steps = new List<string>();
        public List<string> BaitedOppCards = new List<string>();
        public string EndboardSummary = "(none)";
        public int Visits;
    }

    private static Dictionary<uint, CardEntry> _cards = new Dictionary<uint, CardEntry>();
    private static Dictionary<string, string> _scriptPaths = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
    private static ConcurrentDictionary<string, byte[]> _scriptCache = new ConcurrentDictionary<string, byte[]>(StringComparer.OrdinalIgnoreCase);
    private static JavaScriptSerializer _ser = new JavaScriptSerializer { MaxJsonLength = 80 * 1024 * 1024 };

    private static OCG_DataReader _cbCardReader;
    private static OCG_DataReaderDone _cbCardReaderDone;
    private static OCG_ScriptReader _cbScriptReader;
    private static OCG_LogHandler _cbLogHandler;

    private static uint[] _p0MainIds;
    private static uint[] _p0ExtraIds;
    private static uint[] _p0HandIds;

    private static List<OppMonsterSpec> _oppMonsters = new List<OppMonsterSpec>();
    private static List<OppSpellSpec> _oppSpells = new List<OppSpellSpec>();
    private static uint[] _oppGyIds = new uint[0];
    private static uint[] _oppExtraIds = new uint[0];
    private static uint[] _oppHandIds = new uint[0];

    private static Dictionary<string, BossProfile> _dynamicBosses = new Dictionary<string, BossProfile>(StringComparer.OrdinalIgnoreCase);
    private static Dictionary<string, BossProfile> _settableDisruptions = new Dictionary<string, BossProfile>(StringComparer.OrdinalIgnoreCase);
    private static Dictionary<string, BossProfile> _gyDisruptions = new Dictionary<string, BossProfile>(StringComparer.OrdinalIgnoreCase);
    private static HashSet<string> _nonComboHandtraps = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
    private static HashSet<string> _oppTurnOnlyActs = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

    private static ConcurrentDictionary<string, TtNode> _tt = new ConcurrentDictionary<string, TtNode>();
    private static readonly object _lock = new object();
    private static Dictionary<string, BranchResult> _bestByFirst = new Dictionary<string, BranchResult>();
    private static int _totalRollouts = 0;
    private static string _lastErr = "";

    private static string CardName(uint code) { CardEntry ce; return _cards.TryGetValue(code, out ce) && !string.IsNullOrEmpty(ce.Name) ? ce.Name : ("#" + code); }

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

    private static void LoadDatabase(string root, Dictionary<string, object> cfg)
    {
        var subset = cfg.ContainsKey("cardsSubset") ? cfg["cardsSubset"] as Dictionary<string, object> : null;
        var map = (subset != null && subset.Count > 0)
            ? subset
            : (_ser.Deserialize<Dictionary<string, object>>(File.ReadAllText(Path.Combine(root, "data", "ocg-cards.json")))["cards"] as Dictionary<string, object>);
        foreach (var kv in map)
        {
            uint id = uint.Parse(kv.Key);
            if (_cards.ContainsKey(id)) continue;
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
        var scriptsSub = cfg.ContainsKey("scriptsSubset") ? cfg["scriptsSubset"] as Dictionary<string, object> : null;
        if (scriptsSub != null && scriptsSub.Count > 0)
            foreach (var kv in scriptsSub) _scriptPaths[kv.Key.ToLowerInvariant()] = Convert.ToString(kv.Value);
        else
        {
            var rawScripts = _ser.Deserialize<Dictionary<string, object>>(File.ReadAllText(Path.Combine(root, "data", "ocg-scripts.json")));
            foreach (var kv in rawScripts) _scriptPaths[kv.Key.ToLowerInvariant()] = Convert.ToString(kv.Value);
        }
    }

    private static void LoadProfile(Dictionary<string, object> cfg)
    {
        _dynamicBosses.Clear(); _settableDisruptions.Clear(); _gyDisruptions.Clear();
        _nonComboHandtraps.Clear(); _oppTurnOnlyActs.Clear();
        // Default handtraps that don't activate proactively going 2nd (NOTE: Forbidden Droplet, Imperm, TTT, Lightning Storm, Evenly ARE ALLOWED going 2nd!)
        foreach (var s in new[] { "Ash Blossom & Joyous Spring", "Droll & Lock Bird", "Ghost Ogre & Snow Rabbit", "Ghost Belle & Haunted Mansion", "Maxx \"C\"", "Mulcharmy Fuwalos", "Mulcharmy Purulia", "Mulcharmy Meowls", "Nibiru, the Primal Being", "Effect Veiler" })
            _nonComboHandtraps.Add(s);

        if (!cfg.ContainsKey("deckProfile")) return;
        var prof = cfg["deckProfile"] as Dictionary<string, object>;
        if (prof == null) return;
        Func<Dictionary<string, object>, BossProfile> parseBp = (m) => new BossProfile
        {
            IntCount = m.ContainsKey("intCount") ? Convert.ToInt32(m["intCount"]) : 1,
            Score = m.ContainsKey("score") ? Convert.ToDouble(m["score"]) : 1.9,
            ScaleByOverlay = m.ContainsKey("scaleByOverlay") && Convert.ToBoolean(m["scaleByOverlay"]),
            ScaleByAtk800 = m.ContainsKey("scaleByAtk800") && Convert.ToBoolean(m["scaleByAtk800"]),
            Zone = m.ContainsKey("zone") ? Convert.ToString(m["zone"]) : "MZONE"
        };
        if (prof.ContainsKey("bossProfiles") && prof["bossProfiles"] is Dictionary<string, object>)
            foreach (var kv in (Dictionary<string, object>)prof["bossProfiles"])
                if (kv.Value is Dictionary<string, object>) _dynamicBosses[kv.Key] = parseBp((Dictionary<string, object>)kv.Value);
        if (prof.ContainsKey("settableDisruptions") && prof["settableDisruptions"] is Dictionary<string, object>)
            foreach (var kv in (Dictionary<string, object>)prof["settableDisruptions"])
                if (kv.Value is Dictionary<string, object>) _settableDisruptions[kv.Key] = parseBp((Dictionary<string, object>)kv.Value);
        if (prof.ContainsKey("gyDisruptions") && prof["gyDisruptions"] is Dictionary<string, object>)
            foreach (var kv in (Dictionary<string, object>)prof["gyDisruptions"])
                if (kv.Value is Dictionary<string, object>) _gyDisruptions[kv.Key] = parseBp((Dictionary<string, object>)kv.Value);
        if (prof.ContainsKey("oppTurnOnlyActs") && prof["oppTurnOnlyActs"] is ArrayList)
            foreach (object item in (ArrayList)prof["oppTurnOnlyActs"])
            {
                string nm = Convert.ToString(item);
                // Going second: DO allow Infinite Impermanence, Forbidden Droplet, Baronne pop, S:P banish, Detonator pop!
                if (nm == "Infinite Impermanence" || nm == "Forbidden Droplet" || nm == "Baronne de Fleur" || nm == "S:P Little Knight" || nm == "Ryzeal Detonator") continue;
                _oppTurnOnlyActs.Add(nm);
            }
    }

    private static List<ZoneCard> QueryZone(IntPtr duel, byte con, uint loc)
    {
        var list = new List<ZoneCard>();
        uint qFlags = loc == LOCATION_MZONE
            ? (QUERY_CODE | QUERY_POSITION | QUERY_TYPE | QUERY_LEVEL | QUERY_ATTACK | QUERY_DEFENSE | QUERY_OVERLAY_CARD)
            : (QUERY_CODE | QUERY_TYPE | QUERY_LEVEL);
        var qi = new OCG_QueryInfo { flags = qFlags, con = con, loc = loc, seq = 0, overlay_seq = 0 };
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
            uint code = 0, type = 0, level = 0, cpos = 0;
            int atk = 0, def = 0, ov = 0;
            while (pos + 2 <= buf.Length)
            {
                ushort fLen = BitConverter.ToUInt16(buf, pos);
                pos += 2;
                if (fLen == 0) break;
                if (pos + fLen > buf.Length) { pos = buf.Length; break; }
                uint flag = fLen >= 4 ? BitConverter.ToUInt32(buf, pos) : 0;
                if (flag == 0x80000000u) { pos += fLen; break; }
                if (flag == QUERY_CODE && fLen >= 8) code = BitConverter.ToUInt32(buf, pos + 4);
                else if (flag == QUERY_POSITION && fLen >= 8) cpos = BitConverter.ToUInt32(buf, pos + 4);
                else if (flag == QUERY_TYPE && fLen >= 8) type = BitConverter.ToUInt32(buf, pos + 4);
                else if (flag == QUERY_LEVEL && fLen >= 8) level = BitConverter.ToUInt32(buf, pos + 4);
                else if (flag == QUERY_ATTACK && fLen >= 8) atk = BitConverter.ToInt32(buf, pos + 4);
                else if (flag == QUERY_DEFENSE && fLen >= 8) def = BitConverter.ToInt32(buf, pos + 4);
                else if (flag == QUERY_OVERLAY_CARD && fLen >= 8) ov = (int)BitConverter.ToUInt32(buf, pos + 4);
                pos += fLen;
            }
            if (code != 0) list.Add(new ZoneCard { Code = code, Pos = cpos, Type = type, Level = level, Seq = seq, Attack = atk, Defense = def, OverlayCount = ov, Name = CardName(code) });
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
            Extra = QueryZone(duel, 0, LOCATION_EXTRA),
            OppMZone = QueryZone(duel, 1, LOCATION_MZONE),
            OppSZone = QueryZone(duel, 1, LOCATION_SZONE)
        };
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
            foreach (int seq in new[] { 1, 2, 0, 3, 4, 5, 6 })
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

    private static Prompt Advance(IntPtr duel, ref ulong lastHint, DuelTracker tr)
    {
        int guard = 0;
        while (guard++ < 350)
        {
            int status = OCG_DuelProcess(duel);
            uint len;
            IntPtr msgPtr = OCG_DuelGetMessage(duel, out len);
            Prompt prompt = null;
            bool responded = false;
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
                    try
                    {
                    using (var ms = new MemoryStream(buf, off, mEnd - off))
                    using (var br = new BinaryReader(ms))
                    {
                        if (mType == MSG_RETRY) prompt = new Prompt { Type = MSG_RETRY };
                        else if (mType == MSG_WIN)
                        {
                            byte wp = br.ReadByte();
                            tr.WinPlayer = wp;
                            prompt = new Prompt { Type = MSG_WIN };
                        }
                        else if (mType == MSG_NEW_TURN) tr.TurnNum++;
                        else if (mType == MSG_NEW_PHASE) tr.CurrentPhase = br.ReadUInt16();
                        else if (mType == MSG_DAMAGE)
                        {
                            byte p = br.ReadByte(); uint v = br.ReadUInt32();
                            if (p == 0) tr.P0LP = Math.Max(0, tr.P0LP - (int)v);
                            else tr.P1LP = Math.Max(0, tr.P1LP - (int)v);
                        }
                        else if (mType == MSG_RECOVER)
                        {
                            byte p = br.ReadByte(); uint v = br.ReadUInt32();
                            if (p == 0) tr.P0LP += (int)v; else tr.P1LP += (int)v;
                        }
                        else if (mType == MSG_LPUPDATE)
                        {
                            byte p = br.ReadByte(); uint v = br.ReadUInt32();
                            if (p == 0) tr.P0LP = (int)v; else tr.P1LP = (int)v;
                        }
                        else if (mType == MSG_CHAIN_NEGATED || mType == MSG_CHAIN_DISABLED) tr.OppNegates++;
                        else if (mType == MSG_HINT) { byte ht = br.ReadByte(); br.ReadByte(); ulong hd = br.ReadUInt64(); if (ht == 3) lastHint = hd; }
                        else if (mType == MSG_SELECT_PLACE || mType == MSG_SELECT_DISFIELD)
                        {
                            byte pid = br.ReadByte(), cnt = br.ReadByte(); uint fl = br.ReadUInt32();
                            byte[] r = PickPlace(pid, cnt, fl); OCG_DuelSetResponse(duel, r, (uint)r.Length); responded = true;
                        }
                        else if (mType == MSG_SELECT_POSITION)
                        {
                            br.ReadByte(); br.ReadUInt32(); byte posb = br.ReadByte();
                            int pick = (posb & POS_FACEUP_ATTACK) != 0 ? (int)POS_FACEUP_ATTACK :
                                       (posb & POS_FACEUP_DEFENSE) != 0 ? (int)POS_FACEUP_DEFENSE : (int)POS_FACEDOWN_DEFENSE;
                            OCG_DuelSetResponse(duel, Int32Bytes(pick), 4); responded = true;
                        }
                        else if (mType == MSG_SORT_CARD) { OCG_DuelSetResponse(duel, new byte[] { 0xff }, 1); responded = true; }
                        else if (mType == MSG_ANNOUNCE_RACE)
                        {
                            br.ReadByte(); byte cnt = br.ReadByte(); ulong avail = br.ReadUInt64();
                            ulong picked = 0; int n = 0;
                            for (int bit = 0; bit < 64 && n < cnt; bit++) if ((avail & (1UL << bit)) != 0) { picked |= (1UL << bit); n++; }
                            OCG_DuelSetResponse(duel, BitConverter.GetBytes(picked), 8); responded = true;
                        }
                        else if (mType == MSG_ANNOUNCE_ATTRIB)
                        {
                            br.ReadByte(); byte cnt = br.ReadByte(); uint avail = br.ReadUInt32();
                            uint picked = 0; int n = 0;
                            for (int bit = 0; bit < 32 && n < cnt; bit++) if ((avail & (1u << bit)) != 0) { picked |= (1u << bit); n++; }
                            OCG_DuelSetResponse(duel, BitConverter.GetBytes(picked), 4); responded = true;
                        }
                        else if (mType == MSG_ANNOUNCE_CARD)
                        {
                            uint pickCode = _p0MainIds.Length > 0 ? _p0MainIds[0] : 89631139u;
                            OCG_DuelSetResponse(duel, BitConverter.GetBytes(pickCode), 4); responded = true;
                        }
                        else if (mType == MSG_SELECT_COUNTER)
                        {
                            br.ReadByte(); br.ReadUInt16(); ushort cnt = br.ReadUInt16(); ushort cLen = br.ReadUInt16();
                            int remBytes = (int)(br.BaseStream.Length - br.BaseStream.Position);
                            int stride = cLen > 0 ? (remBytes / cLen) : 0;
                            var cCodes = new uint[cLen];
                            var cAvail = new ushort[cLen];
                            for (int ci = 0; ci < cLen; ci++)
                            {
                                long startPos = br.BaseStream.Position;
                                if (stride >= 4) cCodes[ci] = br.ReadUInt32();
                                if (stride >= 2)
                                {
                                    br.BaseStream.Position = startPos + stride - 2;
                                    cAvail[ci] = br.ReadUInt16();
                                }
                                else cAvail[ci] = cnt;
                            }
                            var takes = new ushort[cLen];
                            int rem = cnt;
                            var order = Enumerable.Range(0, cLen)
                                .OrderBy(i => cCodes[i] == 45819647u ? 0 : 1)
                                .ThenByDescending(i => cAvail[i])
                                .ToList();
                            foreach (int idx in order)
                            {
                                if (rem <= 0) break;
                                int tk = Math.Min(rem, (int)cAvail[idx]);
                                takes[idx] = (ushort)tk;
                                rem -= tk;
                            }
                            var r = new byte[Math.Max(2, cLen * 2)];
                            for (int ci = 0; ci < cLen; ci++)
                            {
                                byte[] b = BitConverter.GetBytes(takes[ci]);
                                r[ci * 2] = b[0]; r[ci * 2 + 1] = b[1];
                            }
                            OCG_DuelSetResponse(duel, r, (uint)r.Length); responded = true;
                        }
                        else if (mType == MSG_SELECT_BATTLECMD)
                        {
                            byte pid = br.ReadByte();
                            uint actCnt = br.ReadUInt32();
                            for (uint i = 0; i < actCnt; i++) { br.ReadUInt32(); br.ReadByte(); br.ReadByte(); br.ReadUInt32(); br.ReadUInt64(); br.ReadByte(); }
                            uint atkCnt = br.ReadUInt32();
                            var atks = new List<CardRef>((int)atkCnt);
                            for (uint i = 0; i < atkCnt; i++)
                            {
                                uint code = br.ReadUInt32(); byte con = br.ReadByte(), loc = br.ReadByte();
                                uint seq = br.ReadByte(); br.ReadByte();
                                atks.Add(new CardRef { Index = (int)i, Con = con, Code = code, Loc = loc, Seq = seq, Name = CardName(code) });
                            }
                            byte toM2 = br.ReadByte(); br.ReadByte();
                            if (pid == 1 || atks.Count == 0 || tr.AttackCount >= 12)
                            { OCG_DuelSetResponse(duel, Int32Bytes(toM2 != 0 ? 2 : 3), 4); responded = true; }
                            else
                                prompt = new Prompt { Type = MSG_SELECT_BATTLECMD, Player = pid, Attacks = atks, CanMain2 = toM2 != 0 };
                        }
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
                                    arr.Add(new CardRef { Index = (int)i, Con = con, Code = code, Loc = loc, Seq = seq, Name = CardName(code) });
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
                                acts.Add(new CardRef { Index = (int)i, Con = con, Code = code, Loc = loc, Seq = seq, Name = CardName(code) });
                            }
                            byte toBp = br.ReadByte(); br.ReadByte(); br.ReadByte();
                            if (pid == 1) { OCG_DuelSetResponse(duel, Int32Bytes(7), 4); responded = true; } // Player 1 immediately passes Turn 1 -> Turn 2!
                            else prompt = new Prompt { Type = MSG_SELECT_IDLECMD, Player = pid, Summons = sums, SpSummons = sps, SSets = ssets, Activates = acts, CanBattle = toBp != 0 };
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
                                ch.Add(new CardRef { Index = (int)i, Con = con, Code = code, Loc = loc, Seq = seq, Name = CardName(code) });
                            }
                            if (pid == 1)
                            {
                                // Adversarial Opponent Defender AI: during Turn 2, fire real board & handtrap interruptions!
                                int oppPick = -1;
                                if (!tr.PassiveDefender && tr.TurnNum >= 2 && cnt > 0)
                                {
                                    for (int i = 0; i < ch.Count; i++)
                                    {
                                        int cFires; tr.OppCardFires.TryGetValue(ch[i].Name, out cFires);
                                        if (cFires >= 3) continue;
                                        oppPick = i;
                                        tr.OppCardFires[ch[i].Name] = cFires + 1;
                                        tr.OppFiredCount++;
                                        tr.OppFiredCards.Add(ch[i].Name);
                                        break;
                                    }
                                }
                                OCG_DuelSetResponse(duel, Int32Bytes(oppPick >= 0 ? oppPick : (forced != 0 && cnt > 0 ? 0 : -1)), 4); responded = true;
                            }
                            else if (cnt == 0) { OCG_DuelSetResponse(duel, Int32Bytes(-1), 4); responded = true; }
                            else prompt = new Prompt { Type = MSG_SELECT_CHAIN, Player = pid, Forced = forced != 0, Chains = ch };
                        }
                        else if (mType == MSG_SELECT_EFFECTYN)
                        {
                            byte pid = br.ReadByte(); uint code = br.ReadUInt32();
                            br.ReadByte(); byte loc = br.ReadByte(); br.ReadUInt32(); br.ReadUInt32(); br.ReadUInt64();
                            if (pid == 1)
                            {
                                int yn = (!tr.PassiveDefender && tr.TurnNum >= 2) ? 1 : 0;
                                if (yn == 1) { tr.OppFiredCount++; tr.OppFiredCards.Add(CardName(code)); }
                                OCG_DuelSetResponse(duel, Int32Bytes(yn), 4); responded = true;
                            }
                            else prompt = new Prompt { Type = MSG_SELECT_EFFECTYN, Player = pid, SingleCode = code, SingleLoc = loc };
                        }
                        else if (mType == MSG_SELECT_YESNO)
                        {
                            byte pid = br.ReadByte(); br.ReadUInt64();
                            if (pid == 1) { OCG_DuelSetResponse(duel, Int32Bytes(1), 4); responded = true; }
                            else prompt = new Prompt { Type = MSG_SELECT_YESNO, Player = pid, Hint = lastHint };
                        }
                        else if (mType == MSG_SELECT_OPTION || mType == MSG_ANNOUNCE_NUMBER)
                        {
                            byte pid = br.ReadByte(); byte cnt = br.ReadByte();
                            var opts = new List<ulong>();
                            for (int i = 0; i < cnt; i++) opts.Add(br.ReadUInt64());
                            if (pid == 1) { OCG_DuelSetResponse(duel, Int32Bytes(0), 4); responded = true; }
                            else prompt = new Prompt { Type = mType, Player = pid, Options = opts, Hint = lastHint };
                        }
                        else if (mType == MSG_SELECT_CARD || mType == MSG_SELECT_TRIBUTE)
                        {
                            byte pid = br.ReadByte(), canc = br.ReadByte();
                            uint min = br.ReadUInt32(), max = br.ReadUInt32(), cnt = br.ReadUInt32();
                            var cs = new List<CardRef>((int)cnt);
                            for (uint i = 0; i < cnt; i++)
                            {
                                uint code = br.ReadUInt32(); byte con = br.ReadByte(); byte loc = br.ReadByte();
                                uint seq = br.ReadUInt32();
                                if (mType == MSG_SELECT_TRIBUTE) br.ReadByte(); else br.ReadUInt32();
                                cs.Add(new CardRef { Index = (int)i, Con = con, Code = code, Loc = loc, Seq = seq, Name = CardName(code) });
                            }
                            if (pid == 1)
                            {
                                // Defender AI ALWAYS targets Player 0's cards (Con == 0) when popping/banishing/negating!
                                var p0Targets = cs.Where(c => c.Con == 0).ToList();
                                var chosen = p0Targets.Count >= (int)min
                                    ? p0Targets.Take(Math.Max(1, (int)min)).Select(c => c.Index).ToList()
                                    : cs.OrderBy(c => c.Con == 0 ? 0 : 1).Take(Math.Max(1, (int)min)).Select(c => c.Index).ToList();
                                byte[] r = EncodeCardIndices(chosen);
                                OCG_DuelSetResponse(duel, r, (uint)r.Length); responded = true;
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
                                uint code = br.ReadUInt32(); byte con = br.ReadByte(); byte loc = br.ReadByte();
                                uint seq = br.ReadUInt32(); br.ReadUInt32();
                                sel.Add(new CardRef { Index = (int)i, Con = con, Code = code, Loc = loc, Seq = seq, Name = CardName(code) });
                            }
                            uint unselCnt = br.ReadUInt32();
                            for (uint i = 0; i < unselCnt; i++) { br.ReadUInt32(); br.ReadByte(); br.ReadByte(); br.ReadUInt32(); br.ReadUInt32(); }
                            if (pid == 1)
                            {
                                var p0c = sel.FirstOrDefault(c => c.Con == 0);
                                OCG_DuelSetResponse(duel, EncodeUnselect(p0c != null ? p0c.Index : (sel.Count > 0 ? sel[0].Index : 0), sel.Count == 0), sel.Count > 0 ? 8u : 4u); responded = true;
                            }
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
                    }
                    catch (EndOfStreamException) { _lastErr = "EOS on mType=" + mType + " len=" + (mEnd - off); }
                    off = mEnd;
                }
            }
            if (prompt != null) return prompt;
            if (status == 0) return new Prompt { Type = MSG_WIN };
            if (status == 1 && !responded) return new Prompt { Type = MSG_RETRY };
        }
        return new Prompt { Type = MSG_WIN };
    }

    private static IntPtr CreateGoingSecondDuel(bool passiveDefender, out DuelTracker tr, out Prompt curPrompt)
    {
        tr = new DuelTracker { PassiveDefender = passiveDefender };
        IntPtr duel;
        // Player 1 goes first (immediately passes Turn 1 -> Player 0 gets Turn 2 with Battle Phase enabled!)
        // Wait: in OCGCore, team 0 ALWAYS takes Turn 1! So to give Player 0 Turn 2 with Battle Phase,
        // we let Turn 1 pass immediately (0 actions on Turn 1, Turn 2 is Player 1 -> wait:
        // EVEN CLEANER: Put Player 0 on Turn 1? NO, Turn 1 has NO Battle Phase!
        // Put Player 0's deck on team 0, pass Turn 1 (0 draws), pass Turn 2 (Player 1), then Turn 3 is Player 0 WITH FULL BATTLE PHASE!)
        // Let's verify: Turn 1 (P0 passes) -> Turn 2 (P1 passes) -> Turn 3 (P0 plays Going Second with exact 6-card hand + full Battle Phase!)
        // In MR5, P0 skips Turn-1 draw and draws drawCountPerTurn cards on Turn 3 Draw Phase!
        // Put 5 cards in P0's Turn-1 hand (never triggers 6-card EP discard!) and put cards 5..N-1 on top of P0's Deck!
        uint t3DrawCount = (uint)Math.Max(1, _p0HandIds.Length - 5);
        var opts = new OCG_DuelOptions
        {
            seed0 = 0x123456789ABCDEF0UL, seed1 = 0x0FEDCBA987654321UL,
            seed2 = 0xA5A5A5A55A5A5A5AUL, seed3 = 0x13579BDF2468ACE0UL,
            flags = DUEL_MODE_MR5 | DUEL_TEST_MODE,
            team1 = new OCG_Player { startingLP = 8000, startingDrawCount = 0, drawCountPerTurn = t3DrawCount },
            team2 = new OCG_Player { startingLP = 8000, startingDrawCount = 0, drawCountPerTurn = 0 },
            cardReader = Marshal.GetFunctionPointerForDelegate(_cbCardReader),
            scriptReader = Marshal.GetFunctionPointerForDelegate(_cbScriptReader),
            logHandler = Marshal.GetFunctionPointerForDelegate(_cbLogHandler),
            cardReaderDone = Marshal.GetFunctionPointerForDelegate(_cbCardReaderDone),
            enableUnsafeLibraries = 0
        };
        OCG_CreateDuel(out duel, ref opts);
        OnReadScript(IntPtr.Zero, duel, "constant.lua");
        OnReadScript(IntPtr.Zero, duel, "utility.lua");

        // Player 0 (US - Going Second): 5 cards in starting hand + remaining hand cards placed at TOP of Deck (last seq) so Turn-3 Draw Phase draws them!
        var handRem = new List<uint>(_p0HandIds);
        uint dSeq = 0;
        foreach (uint cid in _p0MainIds)
        {
            int hi = handRem.IndexOf(cid);
            if (hi >= 0) { handRem.RemoveAt(hi); continue; }
            var nc = new OCG_NewCardInfo { team = 0, duelist = 0, code = cid, con = 0, loc = LOCATION_DECK, seq = dSeq++, pos = POS_FACEDOWN_DEFENSE };
            OCG_DuelNewCard(duel, ref nc);
        }
        int initHandLim = Math.Min(5, _p0HandIds.Length);
        for (int hi = initHandLim; hi < _p0HandIds.Length; hi++)
        {
            var topNc = new OCG_NewCardInfo { team = 0, duelist = 0, code = _p0HandIds[hi], con = 0, loc = LOCATION_DECK, seq = dSeq++, pos = POS_FACEDOWN_DEFENSE };
            OCG_DuelNewCard(duel, ref topNc);
        }
        uint hSeq = 0;
        for (int hi = 0; hi < initHandLim; hi++)
        {
            var nc = new OCG_NewCardInfo { team = 0, duelist = 0, code = _p0HandIds[hi], con = 0, loc = LOCATION_HAND, seq = hSeq++, pos = POS_FACEDOWN_DEFENSE };
            OCG_DuelNewCard(duel, ref nc);
        }
        uint eSeq = 0;
        foreach (uint cid in _p0ExtraIds)
        {
            var nc = new OCG_NewCardInfo { team = 0, duelist = 0, code = cid, con = 0, loc = LOCATION_EXTRA, seq = eSeq++, pos = POS_FACEDOWN_DEFENSE };
            OCG_DuelNewCard(duel, ref nc);
        }

        // Player 1 (Opponent Meta Endboard!)
        for (int i = 0; i < _oppMonsters.Count; i++)
        {
            var om = _oppMonsters[i];
            var nc = new OCG_NewCardInfo { team = 1, duelist = 0, code = om.Code, con = 1, loc = LOCATION_MZONE, seq = (uint)i, pos = om.Pos };
            OCG_DuelNewCard(duel, ref nc);
            // Attach real Xyz Overlay Materials directly onto Xyz monsters (e.g. Ryzeal Detonator 3 mat!)
            foreach (uint ovCode in om.Overlays)
            {
                var ov = new OCG_NewCardInfo { team = 1, duelist = 0, code = ovCode, con = 1, loc = LOCATION_MZONE | LOCATION_OVERLAY, seq = (uint)i, pos = POS_FACEUP_ATTACK };
                OCG_DuelNewCard(duel, ref ov);
            }
        }
        for (int i = 0; i < _oppSpells.Count; i++)
        {
            var os = _oppSpells[i];
            CardEntry ce;
            bool isField = _cards.TryGetValue(os.Code, out ce) && (ce.Type & 0x80000) != 0;
            uint sq = isField ? 5u : (uint)i;
            var nc = new OCG_NewCardInfo { team = 1, duelist = 0, code = os.Code, con = 1, loc = LOCATION_SZONE, seq = sq, pos = os.FaceDown ? POS_FACEDOWN_DEFENSE : POS_FACEUP_ATTACK };
            OCG_DuelNewCard(duel, ref nc);
        }
        for (int i = 0; i < _oppGyIds.Length; i++)
        {
            var nc = new OCG_NewCardInfo { team = 1, duelist = 0, code = _oppGyIds[i], con = 1, loc = LOCATION_GRAVE, seq = (uint)i, pos = POS_FACEUP_ATTACK };
            OCG_DuelNewCard(duel, ref nc);
        }
        for (int i = 0; i < _oppExtraIds.Length; i++)
        {
            var nc = new OCG_NewCardInfo { team = 1, duelist = 0, code = _oppExtraIds[i], con = 1, loc = LOCATION_EXTRA, seq = (uint)i, pos = POS_FACEDOWN_DEFENSE };
            OCG_DuelNewCard(duel, ref nc);
        }
        for (int i = 0; i < _oppHandIds.Length; i++)
        {
            var nc = new OCG_NewCardInfo { team = 1, duelist = 0, code = _oppHandIds[i], con = 1, loc = LOCATION_HAND, seq = (uint)i, pos = POS_FACEDOWN_DEFENSE };
            OCG_DuelNewCard(duel, ref nc);
        }
        for (uint i = 0; i < 30; i++)
        {
            var nc = new OCG_NewCardInfo { team = 1, duelist = 0, code = 89631139, con = 1, loc = LOCATION_DECK, seq = i, pos = POS_FACEDOWN_DEFENSE };
            OCG_DuelNewCard(duel, ref nc);
        }

        OCG_StartDuel(duel);
        ulong hint = 0;
        // Fast-forward Turn 1 (P0 passes) -> Turn 2 (P1 passes, also unlocks P1's Set Traps!) -> Turn 3 (P0 Main Phase 1 WITH Battle Phase enabled!)
        bool savedPassive = tr.PassiveDefender;
        tr.PassiveDefender = true;
        curPrompt = Advance(duel, ref hint, tr);
        int g = 0;
        while (tr.TurnNum < 3 && g++ < 40 && curPrompt.Type != MSG_WIN)
        {
            if (curPrompt.Type == MSG_SELECT_IDLECMD) OCG_DuelSetResponse(duel, Int32Bytes(7), 4);
            else if (curPrompt.Type == MSG_SELECT_CHAIN) OCG_DuelSetResponse(duel, Int32Bytes(-1), 4);
            else if (curPrompt.Type == MSG_SELECT_EFFECTYN || curPrompt.Type == MSG_SELECT_YESNO) OCG_DuelSetResponse(duel, Int32Bytes(0), 4);
            else break;
            curPrompt = Advance(duel, ref hint, tr);
        }
        // Skip any Turn-3 Draw/Standby chains to land cleanly in Turn-3 Main Phase 1
        int cg = 0;
        while (curPrompt.Type == MSG_SELECT_CHAIN && cg++ < 10)
        {
            OCG_DuelSetResponse(duel, Int32Bytes(-1), 4);
            curPrompt = Advance(duel, ref hint, tr);
        }
        tr.PassiveDefender = savedPassive;
        tr.OppFiredCount = 0;
        tr.OppFiredCards.Clear();
        tr.OppCardFires.Clear();
        tr.OppNegates = 0;
        return duel;
    }

    private static void EvaluateMp2Board(BoardState b, out int mp2Int, out double mp2Score, out string summary)
    {
        mp2Int = 0; mp2Score = 0.0;
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var names = new List<string>();
        foreach (var m in b.MZone)
        {
            BossProfile bp;
            if (_dynamicBosses.TryGetValue(m.Name, out bp) && bp.Zone == "MZONE" && seen.Add(m.Name))
            {
                int n = bp.ScaleByAtk800 ? Math.Max(1, Math.Min(4, m.Attack / 800)) :
                        bp.ScaleByOverlay ? Math.Max(0, Math.Min(3, m.OverlayCount)) : bp.IntCount;
                if (n > 0) { mp2Int += n; mp2Score += n * 2.0; names.Add(m.Name + (n > 1 ? (" (" + n + ")") : "")); }
            }
        }
        foreach (var s in b.SZone)
        {
            BossProfile sbp;
            if ((_settableDisruptions.TryGetValue(s.Name, out sbp) || (_dynamicBosses.TryGetValue(s.Name, out sbp) && sbp.Zone == "SZONE")) && seen.Add("SZ:" + s.Name))
            {
                mp2Int += sbp.IntCount; mp2Score += 1.5; names.Add(s.Name);
            }
        }
        foreach (var g in b.GY)
        {
            BossProfile gbp;
            if (_gyDisruptions.TryGetValue(g.Name, out gbp) && seen.Add("GY:" + g.Name))
            {
                mp2Int += gbp.IntCount; mp2Score += 1.5; names.Add(g.Name + " (GY)");
            }
        }
        summary = names.Count > 0 ? string.Join(" + ", names) : "(none)";
    }

    private static int PickTtChoice(string stateKey, List<string> keys, List<DecisionRecord> decisions, int stepIdx, Random rng, bool isRoot = false)
    {
        TtNode node = _tt.GetOrAdd(stateKey, _ => new TtNode());
        int bestIdx = 0;
        string chosenKey;
        lock (node)
        {
            int parentV = Math.Max(1, node.TotalVisits);
            double logN = Math.Log(parentV + 1.0);
            double bestVal = -1e9;
            int minV = isRoot ? 3 : 1;
            for (int i = 0; i < keys.Count; i++)
            {
                ActionStat st;
                node.Actions.TryGetValue(keys[i], out st);
                double val;
                if (st == null || st.Visits < minV)
                    val = 200.0 - (st == null ? 0 : st.Visits) * 10.0 + rng.NextDouble() * 2.0;
                else
                    val = (0.75 * st.MaxReward + 0.25 * (st.SumReward / st.Visits)) / 40.0 + (isRoot ? 1.5 : 1.1) * Math.Sqrt(logN / st.Visits) + rng.NextDouble() * 0.05;
                if (val > bestVal) { bestVal = val; bestIdx = i; }
            }
            chosenKey = keys[bestIdx];
            if (!node.Actions.ContainsKey(chosenKey)) node.Actions[chosenKey] = new ActionStat();
        }
        decisions.Add(new DecisionRecord { Node = node, ActionKey = chosenKey, StepIdx = stepIdx });
        return bestIdx;
    }

    private static double ScoreGoingSecondState(BoardState b, DuelTracker tr, int initOppCards, int stepCount, out bool isOtk, out bool cleared, out int mp2Int, out string endSum)
    {
        isOtk = (tr.WinPlayer == 0 || tr.P1LP <= 0);
        int oppRem = b.OppMZone.Count + b.OppSZone.Count;
        cleared = (oppRem == 0);
        double mp2Score;
        EvaluateMp2Board(b, out mp2Int, out mp2Score, out endSum);
        if (isOtk) return 100.0 - stepCount * 0.08;
        int dmg = Math.Max(0, 8000 - tr.P1LP);
        double clearFrac = initOppCards > 0 ? Math.Max(0.0, (initOppCards - oppRem) / (double)initOppCards) : 1.0;
        double baseScore = cleared ? (32.0 + mp2Int * 4.0 + dmg / 2000.0) : (clearFrac * 18.0 + mp2Int * 3.2 + dmg / 1500.0 + tr.OppFiredCount * 1.2);
        return baseScore - stepCount * 0.04;
    }

    private static void RunOneRollout(Random rng, bool passiveDefender, string forcedFirstKey)
    {
        DuelTracker tr;
        Prompt p;
        IntPtr duel = CreateGoingSecondDuel(passiveDefender, out tr, out p);
        try
        {
            ulong hint = 0;
            BoardState initB = GetBoard(duel);
            int initOppCards = initB.OppMZone.Count + initB.OppSZone.Count;

            var decisions = new List<DecisionRecord>();
            var steps = new List<string>();
            var visited = new HashSet<string>();
            string firstKey = null, firstLabel = null;
            bool enteredBattle = false;

            double bestScore = -1e9;
            bool bestOtk = false, bestCleared = false;
            int bestOppRem = initOppCards, bestOppLP = 8000, bestMp2Int = 0;
            string bestSum = "(none)";
            List<string> bestSteps = new List<string>();
            List<string> bestBaited = new List<string>();

            for (int step = 0; step < 26; step++)
            {
                if (p.Type == MSG_WIN || p.Type == MSG_RETRY || tr.P1LP <= 0 || tr.WinPlayer == 0) break;

                // Handle Battle Phase attacks cleanly!
                if (p.Type == MSG_SELECT_BATTLECMD)
                {
                    tr.AttackCount++;
                    BoardState bpB = GetBoard(duel);
                    // Pick highest-ATK available attacker
                    var bestAtk = p.Attacks.OrderByDescending(a =>
                    {
                        var zm = bpB.MZone.FirstOrDefault(m => m.Code == a.Code && m.Seq == (int)a.Seq);
                        return zm != null ? zm.Attack : 0;
                    }).First();
                    steps.Add("Attack with " + bestAtk.Name);
                    OCG_DuelSetResponse(duel, Int32Bytes((bestAtk.Index << 16) | 1), 4);
                    p = Advance(duel, ref hint, tr);
                    int bg = 0;
                    while (p.Type != MSG_SELECT_BATTLECMD && p.Type != MSG_SELECT_IDLECMD && p.Type != MSG_WIN && p.Type != MSG_RETRY && bg++ < 25)
                    {
                        if (p.Type == MSG_SELECT_CARD)
                        {
                            // Choose attack target: highest ATK/DEF opponent monster we can beat (or lowest ATK)
                            var oppT = p.Cards.FirstOrDefault(c => c.Con == 1);
                            int ti = oppT != null ? oppT.Index : 0;
                            byte[] r = EncodeCardIndices(new List<int> { ti });
                            OCG_DuelSetResponse(duel, r, (uint)r.Length); p = Advance(duel, ref hint, tr); continue;
                        }
                        if (p.Type == MSG_SELECT_CHAIN) { OCG_DuelSetResponse(duel, Int32Bytes(p.Forced ? 0 : -1), 4); p = Advance(duel, ref hint, tr); continue; }
                        if (p.Type == MSG_SELECT_EFFECTYN || p.Type == MSG_SELECT_YESNO) { OCG_DuelSetResponse(duel, Int32Bytes(1), 4); p = Advance(duel, ref hint, tr); continue; }
                        if (p.Type == MSG_SELECT_OPTION) { OCG_DuelSetResponse(duel, Int32Bytes(0), 4); p = Advance(duel, ref hint, tr); continue; }
                        break;
                    }
                    BoardState afterAtk = GetBoard(duel);
                    bool iOtk, iClr; int iMp2; string iSum;
                    double sc = ScoreGoingSecondState(afterAtk, tr, initOppCards, steps.Count, out iOtk, out iClr, out iMp2, out iSum);
                    if (sc > bestScore) { bestScore = sc; bestOtk = iOtk; bestCleared = iClr; bestOppRem = afterAtk.OppMZone.Count + afterAtk.OppSZone.Count; bestOppLP = tr.P1LP; bestMp2Int = iMp2; bestSum = iSum; bestSteps = new List<string>(steps); bestBaited = new List<string>(tr.OppFiredCards); }
                    if (iOtk) break;
                    continue;
                }

                if (p.Type != MSG_SELECT_IDLECMD) break;

                BoardState board = GetBoard(duel);
                bool curOtk, curClr; int curMp2; string curSum;
                double curSc = ScoreGoingSecondState(board, tr, initOppCards, steps.Count, out curOtk, out curClr, out curMp2, out curSum);
                if (steps.Count > 0 && curSc > bestScore)
                {
                    bestScore = curSc; bestOtk = curOtk; bestCleared = curClr; bestOppRem = board.OppMZone.Count + board.OppSZone.Count;
                    bestOppLP = tr.P1LP; bestMp2Int = curMp2; bestSum = curSum; bestSteps = new List<string>(steps); bestBaited = new List<string>(tr.OppFiredCards);
                }
                if (curOtk) break;

                string sig = tr.CurrentPhase + "|" + string.Join(",", board.MZone.Select(m => m.Code)) + "|" + string.Join(",", board.OppMZone.Select(m => m.Code)) + "|" + string.Join(",", board.Hand.Select(h => h.Code)) + "|" + tr.OppFiredCount;
                if (!visited.Add(sig)) break;

                var keys = new List<string>();
                var codes = new List<int>();
                var labels = new List<string>();
                var seen = new HashSet<string>();

                foreach (var sp in p.SpSummons)
                {
                    if (_nonComboHandtraps.Contains(sp.Name)) continue;
                    string k = "SP:" + sp.Name;
                    if (!seen.Add(k)) continue;
                    keys.Add(k); codes.Add((sp.Index << 16) | 1); labels.Add("Special Summon " + sp.Name);
                }
                foreach (var act in p.Activates)
                {
                    if (_nonComboHandtraps.Contains(act.Name) || _oppTurnOnlyActs.Contains(act.Name)) continue;
                    string k = "ACT:" + act.Name + "@" + act.Loc;
                    if (!seen.Add(k)) continue;
                    keys.Add(k); codes.Add((act.Index << 16) | 5); labels.Add("Activate " + act.Name);
                }
                foreach (var sm in p.Summons)
                {
                    if (_nonComboHandtraps.Contains(sm.Name) && board.MZone.Count == 0 && board.Extra.All(e => (e.Type & (TYPE_LINK | TYPE_SYNCHRO | TYPE_XYZ)) == 0)) continue;
                    string k = "NS:" + sm.Name;
                    if (!seen.Add(k)) continue;
                    keys.Add(k); codes.Add((sm.Index << 16) | 0); labels.Add("Normal Summon " + sm.Name);
                }
                if (tr.CurrentPhase == PHASE_MAIN2)
                {
                    foreach (var ss in p.SSets)
                    {
                        if (!_settableDisruptions.ContainsKey(ss.Name)) continue;
                        string k = "SET:" + ss.Name;
                        if (!seen.Add(k)) continue;
                        keys.Add(k); codes.Add((ss.Index << 16) | 4); labels.Add("Set " + ss.Name);
                    }
                }
                if (p.CanBattle && !enteredBattle && board.MZone.Any(m => (m.Pos & POS_FACEUP_ATTACK) != 0 && m.Attack > 0))
                {
                    keys.Add("ENTER_BP"); codes.Add(6); labels.Add("[Enter Battle Phase]");
                }
                if (keys.Count == 0) break;

                int pickA;
                if (step == 0 && !string.IsNullOrEmpty(forcedFirstKey))
                {
                    pickA = keys.IndexOf(forcedFirstKey);
                    if (pickA < 0) break;
                }
                else
                {
                    pickA = PickTtChoice(sig, keys, decisions, step, rng, step == 0);
                }
                if (step == 0) { firstKey = keys[pickA]; firstLabel = labels[pickA]; }
                if (codes[pickA] == 6) enteredBattle = true;
                steps.Add(labels[pickA]);

                OCG_DuelSetResponse(duel, Int32Bytes(codes[pickA]), 4);
                p = Advance(duel, ref hint, tr);

                int subG = 0;
                while (p.Type != MSG_SELECT_IDLECMD && p.Type != MSG_SELECT_BATTLECMD && p.Type != MSG_WIN && p.Type != MSG_RETRY && subG++ < 35)
                {
                    if (p.Type == MSG_SELECT_CHAIN)
                    {
                        int chPick = -1;
                        for (int i = 0; i < p.Chains.Count; i++)
                        {
                            var ch = p.Chains[i];
                            if (_nonComboHandtraps.Contains(ch.Name) || _oppTurnOnlyActs.Contains(ch.Name)) continue;
                            chPick = i; break;
                        }
                        OCG_DuelSetResponse(duel, Int32Bytes(chPick >= 0 ? chPick : (p.Forced ? 0 : -1)), 4);
                        p = Advance(duel, ref hint, tr); continue;
                    }
                    if (p.Type == MSG_SELECT_EFFECTYN)
                    {
                        string nm = CardName(p.SingleCode);
                        int yn = (_nonComboHandtraps.Contains(nm) || _oppTurnOnlyActs.Contains(nm)) ? 0 : 1;
                        OCG_DuelSetResponse(duel, Int32Bytes(yn), 4); p = Advance(duel, ref hint, tr); continue;
                    }
                    if (p.Type == MSG_SELECT_YESNO) { OCG_DuelSetResponse(duel, Int32Bytes(1), 4); p = Advance(duel, ref hint, tr); continue; }
                    if (p.Type == MSG_SELECT_OPTION || p.Type == MSG_ANNOUNCE_NUMBER)
                    {
                        int oi = p.Options.Count > 1 ? rng.Next(p.Options.Count) : 0;
                        OCG_DuelSetResponse(duel, Int32Bytes(oi), 4); p = Advance(duel, ref hint, tr); continue;
                    }
                    if (p.Type == MSG_SELECT_CARD || p.Type == MSG_SELECT_TRIBUTE)
                    {
                        if (p.Cards.Count == 0) break;
                        // Going second: ALWAYS target opponent's cards (Con == 1) for removals/negates!
                        var oppC = p.Cards.Where(c => c.Con == 1).ToList();
                        List<CardRef> chosen;
                        if (oppC.Count >= (int)p.Min)
                            chosen = oppC.OrderBy(_ => rng.Next()).Take(Math.Max(1, (int)p.Min)).ToList();
                        else
                        {
                            var dist = new List<CardRef>(); var sn = new HashSet<string>();
                            foreach (var c in p.Cards) if (sn.Add(c.Name + "@" + c.Loc)) dist.Add(c);
                            if (p.Min == 1 && p.Max == 1 && dist.Count > 1)
                            {
                                var ck = dist.Select(c => "C:" + c.Name).ToList();
                                int ci = PickTtChoice(sig + "|" + keys[pickA] + "|C" + subG, ck, decisions, step, rng);
                                chosen = new List<CardRef> { dist[ci] };
                            }
                            else if (keys[pickA].Contains("Forbidden Droplet") && p.Max > 1)
                            {
                                // Let Forbidden Droplet send up to OppMZone.Count cards (negating the entire opponent monster board unrespondably!)
                                int want = Math.Max((int)p.Min, Math.Min((int)p.Max, Math.Max(1, board.OppMZone.Count)));
                                chosen = p.Cards.OrderBy(c => _nonComboHandtraps.Contains(c.Name) ? 0 : 1).ThenBy(_ => rng.Next()).Take(Math.Min(want, p.Cards.Count)).ToList();
                            }
                            else chosen = p.Cards.OrderBy(c => _dynamicBosses.ContainsKey(c.Name) ? 1 : 0).ThenBy(_ => rng.Next()).Take(Math.Max(1, (int)p.Min)).ToList();
                        }
                        byte[] r = EncodeCardIndices(chosen.Select(c => c.Index).ToList());
                        OCG_DuelSetResponse(duel, r, (uint)r.Length); p = Advance(duel, ref hint, tr); continue;
                    }
                    if (p.Type == MSG_SELECT_UNSELECT_CARD)
                    {
                        if (p.Finishable || p.Cards.Count == 0) { byte[] rf = EncodeUnselect(0, true); OCG_DuelSetResponse(duel, rf, (uint)rf.Length); p = Advance(duel, ref hint, tr); continue; }
                        var oppC = p.Cards.FirstOrDefault(c => c.Con == 1);
                        int pi = oppC != null ? oppC.Index : p.Cards[rng.Next(p.Cards.Count)].Index;
                        byte[] r = EncodeUnselect(pi, false); OCG_DuelSetResponse(duel, r, (uint)r.Length); p = Advance(duel, ref hint, tr); continue;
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
                                chosen.Add(i);
                                if (v1 > 0) dfs(i + 1, chosen, accSum + v1);
                                chosen.RemoveAt(chosen.Count - 1);
                            }
                        };
                        dfs(0, new List<int>(), 0);
                        if (sol == null) break;
                        byte[] r = EncodeCardIndices(sol); OCG_DuelSetResponse(duel, r, (uint)r.Length); p = Advance(duel, ref hint, tr); continue;
                    }
                    break;
                }
            }

            // Final evaluation
            BoardState fb = GetBoard(duel);
            bool fOtk, fClr; int fMp2; string fSum;
            double fSc = ScoreGoingSecondState(fb, tr, initOppCards, steps.Count, out fOtk, out fClr, out fMp2, out fSum);
            if (steps.Count > 0 && fSc > bestScore)
            {
                bestScore = fSc; bestOtk = fOtk; bestCleared = fClr; bestOppRem = fb.OppMZone.Count + fb.OppSZone.Count;
                bestOppLP = tr.P1LP; bestMp2Int = fMp2; bestSum = fSum; bestSteps = new List<string>(steps); bestBaited = new List<string>(tr.OppFiredCards);
            }

            // Backprop
            foreach (var dec in decisions)
            {
                lock (dec.Node)
                {
                    dec.Node.TotalVisits++;
                    ActionStat st;
                    if (!dec.Node.Actions.TryGetValue(dec.ActionKey, out st)) { st = new ActionStat(); dec.Node.Actions[dec.ActionKey] = st; }
                    st.Visits++;
                    st.SumReward += bestScore;
                    if (bestScore > st.MaxReward) st.MaxReward = bestScore;
                }
            }

            Interlocked.Increment(ref _totalRollouts);
            if (!string.IsNullOrEmpty(firstKey))
            {
                lock (_lock)
                {
                    BranchResult br;
                    if (!_bestByFirst.TryGetValue(firstKey, out br))
                    {
                        br = new BranchResult { FirstActionKey = firstKey, FirstLabel = firstLabel, BestScore = -1e9 };
                        _bestByFirst[firstKey] = br;
                    }
                    br.Visits++;
                    if (bestScore > br.BestScore)
                    {
                        br.BestScore = bestScore; br.IsOtk = bestOtk; br.BoardCleared = bestCleared;
                        br.OppRemainingCards = bestOppRem; br.OppLP = bestOppLP; br.DamageDealt = Math.Max(0, 8000 - bestOppLP);
                        br.Mp2Int = bestMp2Int; br.EndboardSummary = bestSum; br.Steps = bestSteps; br.BaitedOppCards = bestBaited;
                    }
                }
            }
        }
        finally { OCG_DestroyDuel(duel); }
    }

    public static void Main(string[] args)
    {
        if (args.Length < 2) { Console.Error.WriteLine("Usage: ocg_going_second.exe <rootDir> <reqJsonPath>"); return; }
        string rootDir = args[0];
        string reqPath = args[1];
        SetDllDirectory(@"C:\ProjectIgnis");
        _cbCardReader = OnReadCard; _cbCardReaderDone = OnReadCardDone; _cbScriptReader = OnReadScript; _cbLogHandler = OnLog;

        var cfg = _ser.Deserialize<Dictionary<string, object>>(File.ReadAllText(reqPath));
        LoadDatabase(rootDir, cfg);
        LoadProfile(cfg);

        _p0MainIds  = ((ArrayList)cfg["mainDeck"]).Cast<object>().Select(x => Convert.ToUInt32(x)).ToArray();
        _p0ExtraIds = ((ArrayList)cfg["extraDeck"]).Cast<object>().Select(x => Convert.ToUInt32(x)).ToArray();
        _p0HandIds  = ((ArrayList)cfg["hand"]).Cast<object>().Select(x => Convert.ToUInt32(x)).ToArray();

        var oppBoard = cfg["oppBoard"] as Dictionary<string, object>;
        if (oppBoard != null)
        {
            if (oppBoard.ContainsKey("mzone") && oppBoard["mzone"] is ArrayList)
            {
                foreach (object o in (ArrayList)oppBoard["mzone"])
                {
                    var m = o as Dictionary<string, object>;
                    if (m == null) continue;
                    var spec = new OppMonsterSpec
                    {
                        Code = Convert.ToUInt32(m["code"]),
                        Pos = (m.ContainsKey("def") && Convert.ToBoolean(m["def"])) ? POS_FACEUP_DEFENSE : POS_FACEUP_ATTACK
                    };
                    if (m.ContainsKey("overlays") && m["overlays"] is ArrayList)
                        foreach (object ov in (ArrayList)m["overlays"]) spec.Overlays.Add(Convert.ToUInt32(ov));
                    _oppMonsters.Add(spec);
                }
            }
            if (oppBoard.ContainsKey("szone") && oppBoard["szone"] is ArrayList)
            {
                foreach (object o in (ArrayList)oppBoard["szone"])
                {
                    var s = o as Dictionary<string, object>;
                    if (s == null) continue;
                    _oppSpells.Add(new OppSpellSpec { Code = Convert.ToUInt32(s["code"]), FaceDown = s.ContainsKey("faceDown") && Convert.ToBoolean(s["faceDown"]) });
                }
            }
            if (oppBoard.ContainsKey("gy") && oppBoard["gy"] is ArrayList)
                _oppGyIds = ((ArrayList)oppBoard["gy"]).Cast<object>().Select(x => Convert.ToUInt32(x)).ToArray();
            if (oppBoard.ContainsKey("extra") && oppBoard["extra"] is ArrayList)
                _oppExtraIds = ((ArrayList)oppBoard["extra"]).Cast<object>().Select(x => Convert.ToUInt32(x)).ToArray();
            if (oppBoard.ContainsKey("hand") && oppBoard["hand"] is ArrayList)
                _oppHandIds = ((ArrayList)oppBoard["hand"]).Cast<object>().Select(x => Convert.ToUInt32(x)).ToArray();
        }

        int maxMs = cfg.ContainsKey("maxMs") ? Convert.ToInt32(cfg["maxMs"]) : 4000;
        int threads = cfg.ContainsKey("threads") ? Convert.ToInt32(cfg["threads"]) : Math.Min(8, Environment.ProcessorCount);
        bool passive = cfg.ContainsKey("passiveDefender") && Convert.ToBoolean(cfg["passiveDefender"]);

        var sw = Stopwatch.StartNew();
        var tasks = new Task[threads];
        for (int t = 0; t < threads; t++)
        {
            int seed = (int)(DateTime.UtcNow.Ticks & 0x7fffffff) + t * 7919;
            tasks[t] = Task.Run(() =>
            {
                var rng = new Random(seed);
                while (sw.ElapsedMilliseconds < maxMs)
                {
                    try { RunOneRollout(rng, passive, null); }
                    catch (Exception ex) { _lastErr = ex.GetType().Name + ": " + ex.Message + " @ " + ex.StackTrace; break; }
                }
            });
        }
        Task.WaitAll(tasks);

        var ranked = _bestByFirst.Values.OrderByDescending(b => b.BestScore).Take(6).ToList();
        var top = ranked.FirstOrDefault();
        string verdict = top == null ? "NO_PLAY" :
                         top.IsOtk ? "TECHNICAL_OTK" :
                         (top.BoardCleared && top.Mp2Int >= 1) ? "CLEAR_AND_REBUILD" :
                         (top.BoardCleared) ? "BOARD_CLEARED" :
                         (top.Mp2Int >= 2) ? "PARTIAL_CLEAR_REBUILD" : "BAIT_AND_PLAY";

        var outObj = new Dictionary<string, object>
        {
            { "verdict", verdict },
            { "elapsedMs", sw.ElapsedMilliseconds },
            { "rollouts", _totalRollouts },
            { "lastErr", _lastErr },
            { "best", top },
            { "openers", ranked }
        };
        Console.WriteLine(_ser.Serialize(outObj));
    }
}
