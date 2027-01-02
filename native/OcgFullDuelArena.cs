using System;
using System.Collections;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading;
using System.Web.Script.Serialization;

// Step 5B: Real 2-Player Multi-Turn EDOPro ocgcore.dll v11.0 Full-Duel Reactive Arena (x86, MR5, C# 5.0).
// 100% Zero-Hardcoding & Zero-Peeking:
//   - Plays real Turn 1 -> Turn N full duels between ANY two Yu-Gi-Oh! decks.
//   - Active turns piloted by Universal AlphaZero v3 G1 (Turn 1) / G2 (Turn 2+) models + Lua bridge/boss priors.
//   - Reactive chain/handtrap/interruption points piloted by universal-az-react (288-dim state, 32-dim action)
//     OR baseline policies ("greedy" | "chokepoint") OR "counterfactual" (replays prefix, forks ACT vs PASS,
//     and emits exact counterfactual Q-value training targets for native/az_trainer.exe!).
//
// Usage:
//   ocg_full_duel_arena_v1.exe <rootDir> --daemon
//   ocg_full_duel_arena_v1.exe <rootDir> <reqJsonPath>
public class OcgFullDuelArena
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

    private const uint TYPE_MONSTER   = 0x1;
    private const uint TYPE_SPELL     = 0x2;
    private const uint TYPE_TRAP      = 0x4;
    private const uint TYPE_FUSION    = 0x40;
    private const uint TYPE_RITUAL    = 0x80;
    private const uint TYPE_TUNER     = 0x1000;
    private const uint TYPE_SYNCHRO   = 0x2000;
    private const uint TYPE_QUICKPLAY = 0x10000;
    private const uint TYPE_XYZ       = 0x800000;
    private const uint TYPE_PENDULUM  = 0x1000000;
    private const uint TYPE_LINK      = 0x4000000;

    private const uint POS_FACEUP_ATTACK    = 0x1;
    private const uint POS_FACEUP_DEFENSE   = 0x4;
    private const uint POS_FACEDOWN_DEFENSE = 0x8;
    private const uint POS_FACEUP           = POS_FACEUP_ATTACK | POS_FACEUP_DEFENSE;

    private const ulong DUEL_TEST_MODE = 0x01UL;
    private const ulong DUEL_MODE_MR5  = 0x800UL | 0x2000UL | 0x4000UL | 0x8000UL | 0x20000UL;

    private const uint QUERY_CODE         = 0x1;
    private const uint QUERY_POSITION     = 0x2;
    private const uint QUERY_TYPE         = 0x8;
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
    private const int MSG_CHAINING             = 70;
    private const int MSG_CHAIN_END            = 74;
    private const int MSG_DAMAGE               = 91;
    private const int MSG_RECOVER              = 92;
    private const int MSG_LPUPDATE             = 94;
    private const int MSG_ANNOUNCE_RACE        = 140;
    private const int MSG_ANNOUNCE_ATTRIB      = 141;
    private const int MSG_ANNOUNCE_CARD        = 142;
    private const int MSG_ANNOUNCE_NUMBER      = 143;

    private const ushort PHASE_DRAW         = 0x01;
    private const ushort PHASE_STANDBY      = 0x02;
    private const ushort PHASE_MAIN1        = 0x04;
    private const ushort PHASE_BATTLE_START = 0x08;
    private const ushort PHASE_BATTLE_STEP  = 0x10;
    private const ushort PHASE_DAMAGE       = 0x20;
    private const ushort PHASE_BATTLE       = 0x80;
    private const ushort PHASE_MAIN2        = 0x100;
    private const ushort PHASE_END          = 0x200;

    private const int UNIV_OWN_DIM   = 224;
    private const int OPP_FEAT_DIM   = 40;
    private const int REACT_CTX_DIM  = 24;
    private const int REACT_STATE_DIM = UNIV_OWN_DIM + OPP_FEAT_DIM + REACT_CTX_DIM; // 288
    private const int UNIV_ACT_DIM   = 32;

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
        public ushort[] Setcodes;
    }

    private class ZoneCard
    {
        public uint Code, Type, Level, Pos;
        public int Seq, Attack, Defense, OverlayCount;
        public string Name;
    }

    private class BoardState
    {
        public List<ZoneCard> Hand = new List<ZoneCard>();
        public List<ZoneCard> MZone = new List<ZoneCard>();
        public List<ZoneCard> SZone = new List<ZoneCard>();
        public List<ZoneCard> GY = new List<ZoneCard>();
        public List<ZoneCard> Banished = new List<ZoneCard>();
        public List<ZoneCard> Extra = new List<ZoneCard>();
        public List<ZoneCard> OppMZone = new List<ZoneCard>();
        public List<ZoneCard> OppSZone = new List<ZoneCard>();
        public List<ZoneCard> OppGY = new List<ZoneCard>();
        public int OppHandCount;
        public int OppExtraCount;
    }

    private class CardRef
    {
        public int Index;
        public byte Con;
        public uint Code, Loc, Seq, SumParam;
        public ulong Desc;
        public string Name;
    }

    private class Prompt
    {
        public int Type;
        public byte Player;
        public bool Forced, Cancelable, Finishable, CanBattle, CanMain2;
        public uint Min, Max, TargetSum;
        public ulong Hint;
        public uint SingleCode, SingleLoc;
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

    private class BossInfo
    {
        public int IntCount = 1;
        public double Score = 1.85;
        public bool ScaleByOverlay;
        public bool ScaleByAtk800;
        public bool ScaleByCoLink;
        public string Zone = "MZONE";
    }

    private class OppProfile
    {
        public bool OmniNegate, MonsterNegate, SpellTrapNegate, TargetedRemoval, NonTargetedRemoval;
        public bool GyDisruption, QuickTagOut, FloatingTrigger;
        public bool GyLock, SsLock, SpellLock, MonsterEffLock, SearchLock;
        public bool TargetImmune, DestroyImmune, Unaffected;
        public bool NeedsDiscard, NeedsSpellDiscard, NeedsOverlay, NeedsAtkCost;
        public double ThreatWeight = 0.5;
        public int MaxCharges = 1;
    }

    private class AzModelV3
    {
        public int InputDim, HiddenDim, ActionFeatDim, ActionEmbedDim;
        public bool UseResidual;
        public float[] W1, B1, W2, B2, Wa, Ba, Wq, Bq, Wab, Wv;
        public float Bv;
    }

    private class ScriptedPlanStep
    {
        public string ActionKey = "";
        public string ActionType = "";
        public string CardName = "";
        public uint CardCode = 0;
        public uint Loc = 0;
        public List<string> SubCardNames = new List<string>();
        public List<int> SubOptions = new List<int>();
        public List<string> SubChains = new List<string>();
    }

    private class PlayerCfg
    {
        public uint[] MainDeck = new uint[0];
        public uint[] ExtraDeck = new uint[0];
        public uint[] FixedHand = new uint[0];
        public uint[] ExactHand = new uint[0];
        public uint[] ExactDeck = new uint[0];
        public uint[] ShuffledDeck = new uint[0];
        public uint[] DrawOrderHand = new uint[0];
        public List<ScriptedPlanStep> T1Plan = null;
        public List<ScriptedPlanStep> T2Plan = null;
        public List<ScriptedPlanStep> T3Plan = null;
        public string ReactMode = "chokepoint"; // greedy | chokepoint | az | counterfactual
        public double ExploreEps = 0.0;
        public int ThinkMs = 600;
        public int RolloutsPerStep = 8;
        public int ActiveRollouts = 0;
        public AzModelV3 G1Model;
        public AzModelV3 G2Model;
        public AzModelV3 ReactModel;

        public Dictionary<string, BossInfo> Bosses = new Dictionary<string, BossInfo>(StringComparer.OrdinalIgnoreCase);
        public Dictionary<string, BossInfo> Settable = new Dictionary<string, BossInfo>(StringComparer.OrdinalIgnoreCase);
        public Dictionary<string, BossInfo> GyDisrupts = new Dictionary<string, BossInfo>(StringComparer.OrdinalIgnoreCase);
        public Dictionary<uint, int> CardCaps = new Dictionary<uint, int>();
        public Dictionary<string, double> BridgeScores = new Dictionary<string, double>(StringComparer.OrdinalIgnoreCase);
        public Dictionary<string, double> GyTargetScores = new Dictionary<string, double>(StringComparer.OrdinalIgnoreCase);
        public HashSet<string> Handtraps = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        public HashSet<string> DefNegates = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        public HashSet<string> OppTurnOnly = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        public HashSet<string> TurnLocks = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        public HashSet<string> Chokepoints = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        public HashSet<string> DeckEdSummoners = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        public HashSet<string> GyActive = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        public HashSet<string> BanishActive = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        public HashSet<string> DrawPhaseQP = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        public Dictionary<uint, OppProfile> OppProfiles = new Dictionary<uint, OppProfile>();
    }

    private class RecordedChoice
    {
        public byte Player;
        public int PromptType; // MSG_SELECT_CHAIN or MSG_SELECT_EFFECTYN
        public int PrefixLen;
        public int[] CandRespIndices;
        public string[] CandNames;
        public uint[] CandCodes;
        public float[] StateVec;
        public float[][] ActFeats;
        public int NumOptions;
        public int ChosenK; // 0 = PASS, 1.. = candidate
        public uint TriggerCode;
        public uint TriggerLoc;
        public int TurnNum;
        public List<string> SnapFiredP0;
        public List<string> SnapFiredP1;
        public bool SnapDrawHt0;
        public bool SnapDrawHt1;
        public int SnapMacro0;
        public int SnapMacro1;
        public int SnapT1Cursor;
        public int SnapT2Cursor;
        public int SnapT3Cursor;
        public bool SnapT1Failed;
        public bool SnapT2Failed;
        public bool SnapT3Failed;
        public uint SnapLastResCode0;
        public uint SnapLastResCode1;
        public uint SnapLastResLoc0;
        public uint SnapLastResLoc1;
    }

    private class DuelState
    {
        public int TurnNum;
        public ushort CurrentPhase;
        public int P0LP = 8000;
        public int P1LP = 8000;
        public int WinPlayer = -1;
        public int TurnSummonCount;
        public int CurrentChainLen;
        public int AttackCount;
        public int PendingAttackerAtk;
        public uint LastTriggerCode;
        public uint LastTriggerLoc;
        public int LastTriggerPlayer = -1;
        public uint[] LastResolvedCodeByPlayer = new uint[2];
        public uint[] LastResolvedLocByPlayer = new uint[2];
        public string LastActCardP0 = "";
        public string LastActTypeP0 = "";
        public string LastActCardP1 = "";
        public string LastActTypeP1 = "";
        public bool[] DrawHtFired = new bool[2];
        public int[] MacroStepsThisTurn = new int[2];
        public int P0T1BoardInt;
        public int P0T1FieldInt;
        public int P1HandtrapsFired;
        public int P0InterruptsFired;
        public int P1InterruptsFired;
        public int P0HandtrapsFired;
        public ScriptedPlanStep ActiveScriptedStep = null;
        public int SubCardCursor = 0;
        public int SubOptCursor = 0;
        public int SubChainCursor = 0;
        public int T1PlanCursor = 0;
        public int T2PlanCursor = 0;
        public int T3PlanCursor = 0;
        public bool T1PlanFailed = false;
        public bool T2PlanFailed = false;
        public bool T3PlanFailed = false;
        public int T1PlanStepsMatched = 0;
        public int T1PlanStepsTotal = 0;
        public int T2PlanStepsMatched = 0;
        public int T2PlanStepsTotal = 0;
        public int T3PlanStepsMatched = 0;
        public int T3PlanStepsTotal = 0;
        public bool StopAtTurn2Start = false;
        public bool StoppedAtTurn2Start = false;
        public bool StopAtTurn3Start = false;
        public bool StoppedAtTurn3Start = false;
        public bool StopOnT1PlanBreak = false;
        public bool StoppedOnT1PlanBreak = false;
        public List<string> P0PrefixResps = new List<string>();
        public List<uint> P1PublicRevealedCodes = new List<uint>();
        public List<Dictionary<string, object>> P1ChainActs = new List<Dictionary<string, object>>();
        public List<Dictionary<string, object>> P1EffYnActs = new List<Dictionary<string, object>>();
        public List<Dictionary<string, object>> P1SubActs = new List<Dictionary<string, object>>();
        public HashSet<string>[] FiredCards = new HashSet<string>[]
        {
            new HashSet<string>(StringComparer.OrdinalIgnoreCase),
            new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        };
        public List<byte[]> Responses = new List<byte[]>();
        public List<RecordedChoice> ReactChoices = new List<RecordedChoice>();
        public bool ExportReactSamples;
        public bool ForceReplay;
        public List<byte[]> ReplayPrefix;
        public int ReplayIdx;
        public int OverrideAtIdx = -1;
        public byte[] OverrideResp;
        public RecordedChoice OverrideSnapshot;
        public int OverrideCandK;
        public int MaxTurns = 6;
        public bool IsCounterfactualFork;
        public int PlanningForPlayer = -1;
        public int StopAfterTurn = 0;
        public double PlanTemp = 0.0;
        public List<Tuple<int, byte[], int>> RecordedPlan = null;
        public List<Tuple<int, byte[]>> ActivePlan = null;
        public int ActivePlanTurn = -1;
        public int ActivePlanPlayer = -1;
        public int ActivePlanCursor = 0;
        public bool OppActedSincePlan = false;
        public int ReplanCountThisTurn = 0;
        public int RestoreAtReplayEnd = -1;
        public RecordedChoice PlanStateSnap = null;
    }

    private static readonly JavaScriptSerializer _ser = new JavaScriptSerializer { MaxJsonLength = 128 * 1024 * 1024 };
    private static readonly Dictionary<uint, CardEntry> _cards = new Dictionary<uint, CardEntry>();
    private static readonly Dictionary<string, string> _scriptPaths = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
    private static readonly ConcurrentDictionary<string, byte[]> _scriptCache = new ConcurrentDictionary<string, byte[]>(StringComparer.OrdinalIgnoreCase);
    private static readonly Dictionary<string, Tuple<DateTime, AzModelV3>> _modelCache = new Dictionary<string, Tuple<DateTime, AzModelV3>>(StringComparer.OrdinalIgnoreCase);

    private static readonly OCG_DataReader _cardReaderDel = OnReadCard;
    private static readonly OCG_DataReaderDone _cardReaderDoneDel = OnReadCardDone;
    private static readonly OCG_ScriptReader _scriptReaderDel = OnReadScript;
    private static readonly OCG_LogHandler _logHandlerDel = OnLog;

    private static readonly HashSet<uint> _drawHtCodes = new HashSet<uint> { 23434538u, 42141493u, 84192580u, 87126721u };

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
    private static void OnLog(IntPtr payload, string str, int type)
    {
        if (Environment.GetEnvironmentVariable("ARENA_DIAG") == "1") Console.Error.WriteLine("[LOG:" + type + "] " + str);
    }

    private static int OnReadScript(IntPtr payload, IntPtr duel, string name)
    {
        if (string.IsNullOrEmpty(name)) return 0;
        byte[] bytes = _scriptCache.GetOrAdd(name, delegate(string n)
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
        if (bytes == null)
        {
            if (Environment.GetEnvironmentVariable("ARENA_DIAG") == "1") Console.Error.WriteLine("[SCRIPT_MISS] " + name);
            return 0;
        }
        int ok = OCG_LoadScript(duel, bytes, (uint)bytes.Length, name);
        if (Environment.GetEnvironmentVariable("ARENA_DIAG") == "1" && ok == 0) Console.Error.WriteLine("[SCRIPT_FAIL] " + name);
        return ok;
    }

    private static string CardName(uint code)
    {
        CardEntry ce;
        if (_cards.TryGetValue(code, out ce) && !string.IsNullOrEmpty(ce.Name)) return ce.Name;
        return "#" + code;
    }

    private static int CountSetBits(uint v)
    {
        int c = 0;
        while (v != 0) { c += (int)(v & 1u); v >>= 1; }
        return c;
    }

    private static bool SharesSetcode(ushort[] a, ushort[] b)
    {
        if (a == null || b == null || a.Length == 0 || b.Length == 0) return false;
        for (int i = 0; i < a.Length; i++)
        {
            ushort sa = a[i]; if (sa == 0) continue;
            for (int j = 0; j < b.Length; j++) if (b[j] == sa) return true;
        }
        return false;
    }

    private static float[] ToFloatArr(object o)
    {
        var arr = o as ArrayList;
        if (arr == null) return new float[0];
        var res = new float[arr.Count];
        for (int i = 0; i < arr.Count; i++) res[i] = Convert.ToSingle(arr[i], CultureInfo.InvariantCulture);
        return res;
    }

    private static uint[] ToUintArr(object o)
    {
        var arr = o as ArrayList;
        if (arr == null) return new uint[0];
        var res = new uint[arr.Count];
        for (int i = 0; i < arr.Count; i++) res[i] = Convert.ToUInt32(arr[i]);
        return res;
    }

    private static byte[] Int32Bytes(int v) { return BitConverter.GetBytes(v); }

    private static byte[] EncodeCardIndices(List<int> idxs)
    {
        var ms = new MemoryStream();
        using (var bw = new BinaryWriter(ms))
        {
            bw.Write((uint)0);
            bw.Write((uint)idxs.Count);
            foreach (int i in idxs) bw.Write((uint)i);
        }
        return ms.ToArray();
    }

    private static byte[] EncodeUnselect(int idx, bool finish)
    {
        var ms = new MemoryStream();
        using (var bw = new BinaryWriter(ms))
        {
            if (finish) bw.Write(-1);
            else { bw.Write(1); bw.Write(idx); }
        }
        return ms.ToArray();
    }

    private static void LoadDatabase(string root, Dictionary<string, object> cfg)
    {
        var subset = (cfg != null && cfg.ContainsKey("cardsSubset")) ? cfg["cardsSubset"] as Dictionary<string, object> : null;
        Dictionary<string, object> map = null;
        if (subset != null && subset.Count > 0) map = subset;
        else if (_cards.Count == 0)
        {
            string p = Path.Combine(root, "data", "ocg-cards.json");
            if (File.Exists(p))
            {
                var doc = _ser.Deserialize<Dictionary<string, object>>(File.ReadAllText(p));
                if (doc != null && doc.ContainsKey("cards")) map = doc["cards"] as Dictionary<string, object>;
            }
        }
        if (map != null)
        {
            foreach (var kv in map)
            {
                uint id;
                if (!uint.TryParse(kv.Key, out id) || _cards.ContainsKey(id)) continue;
                var o = kv.Value as Dictionary<string, object>;
                if (o == null) continue;
                var scArr = o.ContainsKey("sc") ? o["sc"] as ArrayList : null;
                ushort[] scs = new ushort[(scArr != null ? scArr.Count : 0) + 1];
                if (scArr != null) for (int i = 0; i < scArr.Count; i++) scs[i] = Convert.ToUInt16(scArr[i]);
                scs[scs.Length - 1] = 0;
                IntPtr ptr = Marshal.AllocHGlobal(scs.Length * 2);
                for (int i = 0; i < scs.Length; i++) Marshal.WriteInt16(ptr, i * 2, (short)scs[i]);
                var nzList = new List<ushort>();
                if (scArr != null)
                {
                    for (int i = 0; i < scArr.Count; i++)
                    {
                        ushort sv = Convert.ToUInt16(scArr[i]);
                        if (sv != 0) nzList.Add(sv);
                    }
                }
                _cards[id] = new CardEntry
                {
                    Code = id,
                    Alias = o.ContainsKey("al") ? Convert.ToUInt32(o["al"]) : 0u,
                    SetcodesPtr = ptr,
                    Setcodes = nzList.ToArray(),
                    Type = o.ContainsKey("t") ? Convert.ToUInt32(o["t"]) : 0u,
                    Level = o.ContainsKey("lv") ? Convert.ToUInt32(o["lv"]) : 0u,
                    Attribute = o.ContainsKey("at") ? Convert.ToUInt32(o["at"]) : 0u,
                    Race = o.ContainsKey("ra") ? ulong.Parse(Convert.ToString(o["ra"])) : 0UL,
                    Attack = o.ContainsKey("ak") ? Convert.ToInt32(o["ak"]) : 0,
                    Defense = o.ContainsKey("df") ? Convert.ToInt32(o["df"]) : 0,
                    LScale = o.ContainsKey("ls") ? Convert.ToUInt32(o["ls"]) : 0u,
                    RScale = o.ContainsKey("rs") ? Convert.ToUInt32(o["rs"]) : 0u,
                    LinkMarker = o.ContainsKey("lm") ? Convert.ToUInt32(o["lm"]) : 0u,
                    Name = o.ContainsKey("n") ? Convert.ToString(o["n"]) : ("#" + id)
                };
            }
        }
        var scriptsSub = (cfg != null && cfg.ContainsKey("scriptsSubset")) ? cfg["scriptsSubset"] as Dictionary<string, object> : null;
        if (scriptsSub != null && scriptsSub.Count > 0)
        {
            foreach (var kv in scriptsSub) _scriptPaths[kv.Key.ToLowerInvariant()] = Convert.ToString(kv.Value);
        }
        else if (_scriptPaths.Count == 0)
        {
            string sp = Path.Combine(root, "data", "ocg-scripts.json");
            if (File.Exists(sp))
            {
                var raw = _ser.Deserialize<Dictionary<string, object>>(File.ReadAllText(sp));
                if (raw != null) foreach (var kv in raw) _scriptPaths[kv.Key.ToLowerInvariant()] = Convert.ToString(kv.Value);
            }
        }
    }

    private static AzModelV3 LoadModelCached(string modelPath, int expectedDim)
    {
        if (string.IsNullOrEmpty(modelPath) || !File.Exists(modelPath)) return null;
        DateTime mt = File.GetLastWriteTimeUtc(modelPath);
        Tuple<DateTime, AzModelV3> cached;
        if (_modelCache.TryGetValue(modelPath, out cached) && cached.Item1 == mt)
        {
            return (expectedDim <= 0 || cached.Item2.InputDim == expectedDim) ? cached.Item2 : null;
        }
        var obj = _ser.Deserialize<Dictionary<string, object>>(File.ReadAllText(modelPath));
        int fv = obj.ContainsKey("featureVersion") ? Convert.ToInt32(obj["featureVersion"]) : 2;
        if (fv < 3) return null;
        var m = new AzModelV3
        {
            InputDim = Convert.ToInt32(obj["inputDim"]),
            HiddenDim = Convert.ToInt32(obj["hiddenDim"]),
            ActionFeatDim = Convert.ToInt32(obj["actionFeatDim"]),
            ActionEmbedDim = Convert.ToInt32(obj["actionEmbedDim"]),
            UseResidual = obj.ContainsKey("useResidual") && Convert.ToBoolean(obj["useResidual"]),
            W1 = ToFloatArr(obj["W1"]),
            B1 = ToFloatArr(obj["B1"]),
            W2 = ToFloatArr(obj["W2"]),
            B2 = ToFloatArr(obj["B2"]),
            Wa = ToFloatArr(obj["Wa"]),
            Ba = ToFloatArr(obj["Ba"]),
            Wq = ToFloatArr(obj["Wq"]),
            Bq = ToFloatArr(obj["Bq"]),
            Wab = ToFloatArr(obj["Wab"]),
            Wv = ToFloatArr(obj["Wv"]),
            Bv = Convert.ToSingle(obj["Bv"], CultureInfo.InvariantCulture)
        };
        _modelCache[modelPath] = Tuple.Create(mt, m);
        return (expectedDim <= 0 || m.InputDim == expectedDim) ? m : null;
    }

    private static void AddProfileNames(Dictionary<string, object> prof, string key, HashSet<string> target)
    {
        if (!prof.ContainsKey(key) || !(prof[key] is ArrayList)) return;
        foreach (object item in (ArrayList)prof[key])
        {
            if (item is Dictionary<string, object>)
            {
                var d = (Dictionary<string, object>)item;
                if (d.ContainsKey("name")) target.Add(Convert.ToString(d["name"]));
            }
            else
            {
                string nm = Convert.ToString(item);
                if (!string.IsNullOrEmpty(nm)) target.Add(nm);
            }
        }
    }

    private static void ParseBossMap(Dictionary<string, object> prof, string key, Dictionary<string, BossInfo> target)
    {
        if (!prof.ContainsKey(key) || !(prof[key] is Dictionary<string, object>)) return;
        foreach (var kv in (Dictionary<string, object>)prof[key])
        {
            var d = kv.Value as Dictionary<string, object>;
            if (d == null) continue;
            target[kv.Key] = new BossInfo
            {
                IntCount = d.ContainsKey("intCount") ? Convert.ToInt32(d["intCount"]) : 1,
                Score = d.ContainsKey("score") ? Convert.ToDouble(d["score"], CultureInfo.InvariantCulture) : 1.85,
                ScaleByOverlay = d.ContainsKey("scaleByOverlay") && Convert.ToBoolean(d["scaleByOverlay"]),
                ScaleByAtk800 = d.ContainsKey("scaleByAtk800") && Convert.ToBoolean(d["scaleByAtk800"]),
                ScaleByCoLink = d.ContainsKey("scaleByCoLink") && Convert.ToBoolean(d["scaleByCoLink"]),
                Zone = d.ContainsKey("zone") ? Convert.ToString(d["zone"]) : "MZONE"
            };
        }
    }

    private static List<ScriptedPlanStep> ParseScriptedPlan(object o)
    {
        var arr = o as ArrayList;
        if (arr == null || arr.Count == 0) return null;
        var list = new List<ScriptedPlanStep>(arr.Count);
        foreach (object item in arr)
        {
            var d = item as Dictionary<string, object>;
            if (d == null) continue;
            var step = new ScriptedPlanStep
            {
                ActionKey = d.ContainsKey("actionKey") ? Convert.ToString(d["actionKey"]) : "",
                ActionType = d.ContainsKey("actionType") ? Convert.ToString(d["actionType"]).ToUpperInvariant() : "",
                CardName = d.ContainsKey("cardName") ? Convert.ToString(d["cardName"]) : "",
                CardCode = d.ContainsKey("cardCode") ? Convert.ToUInt32(d["cardCode"]) : 0u,
                Loc = d.ContainsKey("loc") ? Convert.ToUInt32(d["loc"]) : 0u
            };
            if (d.ContainsKey("subCardNames") && d["subCardNames"] is ArrayList)
                foreach (object s in (ArrayList)d["subCardNames"]) step.SubCardNames.Add(Convert.ToString(s));
            if (d.ContainsKey("subOptions") && d["subOptions"] is ArrayList)
                foreach (object x in (ArrayList)d["subOptions"]) step.SubOptions.Add(Convert.ToInt32(x));
            if (d.ContainsKey("subChains") && d["subChains"] is ArrayList)
                foreach (object c in (ArrayList)d["subChains"]) step.SubChains.Add(Convert.ToString(c));
            list.Add(step);
        }
        return list.Count > 0 ? list : null;
    }

    private static PlayerCfg ParsePlayerCfg(Dictionary<string, object> d, Dictionary<uint, OppProfile> sharedOpp)
    {
        var pc = new PlayerCfg();
        if (d == null) return pc;
        if (d.ContainsKey("mainDeck")) pc.MainDeck = ToUintArr(d["mainDeck"]);
        if (d.ContainsKey("extraDeck")) pc.ExtraDeck = ToUintArr(d["extraDeck"]);
        if (d.ContainsKey("hand")) pc.FixedHand = ToUintArr(d["hand"]);
        if (d.ContainsKey("exactHand")) pc.ExactHand = ToUintArr(d["exactHand"]);
        if (d.ContainsKey("exactDeck")) pc.ExactDeck = ToUintArr(d["exactDeck"]);
        if (d.ContainsKey("t1Plan")) pc.T1Plan = ParseScriptedPlan(d["t1Plan"]);
        if (d.ContainsKey("t2Plan")) pc.T2Plan = ParseScriptedPlan(d["t2Plan"]);
        if (d.ContainsKey("t3Plan")) pc.T3Plan = ParseScriptedPlan(d["t3Plan"]);
        if (d.ContainsKey("reactMode")) pc.ReactMode = Convert.ToString(d["reactMode"]).ToLowerInvariant();
        if (d.ContainsKey("exploreEps")) pc.ExploreEps = Convert.ToDouble(d["exploreEps"], CultureInfo.InvariantCulture);
        if (d.ContainsKey("thinkMs")) pc.ThinkMs = Math.Max(0, Convert.ToInt32(d["thinkMs"]));
        if (d.ContainsKey("rolloutsPerStep")) pc.RolloutsPerStep = Math.Max(0, Convert.ToInt32(d["rolloutsPerStep"]));
        if (d.ContainsKey("activeRollouts")) pc.ActiveRollouts = Math.Max(0, Convert.ToInt32(d["activeRollouts"]));
        if (d.ContainsKey("g1ModelPath")) pc.G1Model = LoadModelCached(Convert.ToString(d["g1ModelPath"]), UNIV_OWN_DIM);
        if (d.ContainsKey("g2ModelPath")) pc.G2Model = LoadModelCached(Convert.ToString(d["g2ModelPath"]), UNIV_OWN_DIM + OPP_FEAT_DIM);
        if (d.ContainsKey("reactModelPath")) pc.ReactModel = LoadModelCached(Convert.ToString(d["reactModelPath"]), REACT_STATE_DIM);

        foreach (var s in new[] { "Ash Blossom & Joyous Spring", "Droll & Lock Bird", "Ghost Ogre & Snow Rabbit", "Ghost Belle & Haunted Mansion", "Maxx \"C\"", "Mulcharmy Fuwalos", "Mulcharmy Purulia", "Mulcharmy Meowls", "Nibiru, the Primal Being", "Effect Veiler", "Fydraulis Harmonia", "Infinite Impermanence", "Dominus Impulse", "Dominus Purge" })
            pc.Handtraps.Add(s);

        if (d.ContainsKey("deckProfile") && d["deckProfile"] is Dictionary<string, object>)
        {
            var prof = (Dictionary<string, object>)d["deckProfile"];
            ParseBossMap(prof, "bossProfiles", pc.Bosses);
            ParseBossMap(prof, "settableDisruptions", pc.Settable);
            ParseBossMap(prof, "gyDisruptions", pc.GyDisrupts);
            AddProfileNames(prof, "handtraps", pc.Handtraps);
            AddProfileNames(prof, "defensiveChainNegates", pc.DefNegates);
            AddProfileNames(prof, "oppTurnOnlyActs", pc.OppTurnOnly);
            AddProfileNames(prof, "turnLockingEffects", pc.TurnLocks);
            AddProfileNames(prof, "chokepoints", pc.Chokepoints);
            AddProfileNames(prof, "deckEdSummoners", pc.DeckEdSummoners);
            AddProfileNames(prof, "gyActiveNames", pc.GyActive);
            AddProfileNames(prof, "banishActiveNames", pc.BanishActive);
            AddProfileNames(prof, "drawPhaseQuickPlays", pc.DrawPhaseQP);
            if (prof.ContainsKey("cardCapabilities") && prof["cardCapabilities"] is Dictionary<string, object>)
            {
                foreach (var kv in (Dictionary<string, object>)prof["cardCapabilities"])
                {
                    uint cid;
                    if (uint.TryParse(kv.Key, out cid)) pc.CardCaps[cid] = Convert.ToInt32(kv.Value);
                }
            }
            if (prof.ContainsKey("cardBridgeScores") && prof["cardBridgeScores"] is Dictionary<string, object>)
            {
                foreach (var kv in (Dictionary<string, object>)prof["cardBridgeScores"])
                {
                    try { pc.BridgeScores[kv.Key] = Convert.ToDouble(kv.Value, CultureInfo.InvariantCulture); } catch { }
                }
            }
            if (prof.ContainsKey("gyTargetScores") && prof["gyTargetScores"] is Dictionary<string, object>)
            {
                foreach (var kv in (Dictionary<string, object>)prof["gyTargetScores"])
                {
                    try { pc.GyTargetScores[kv.Key] = Convert.ToDouble(kv.Value, CultureInfo.InvariantCulture); } catch { }
                }
            }
        }
        if (sharedOpp != null) foreach (var kv in sharedOpp) pc.OppProfiles[kv.Key] = kv.Value;
        if (d.ContainsKey("oppProfiles") && d["oppProfiles"] is Dictionary<string, object>)
        {
            foreach (var kv in (Dictionary<string, object>)d["oppProfiles"])
            {
                uint cid;
                if (!uint.TryParse(kv.Key, out cid)) continue;
                var od = kv.Value as Dictionary<string, object>;
                if (od == null) continue;
                pc.OppProfiles[cid] = ParseOppProfile(od);
            }
        }
        return pc;
    }

    private static OppProfile ParseOppProfile(Dictionary<string, object> d)
    {
        return new OppProfile
        {
            OmniNegate = d.ContainsKey("omniNegate") && Convert.ToBoolean(d["omniNegate"]),
            MonsterNegate = d.ContainsKey("monsterNegate") && Convert.ToBoolean(d["monsterNegate"]),
            SpellTrapNegate = d.ContainsKey("spellTrapNegate") && Convert.ToBoolean(d["spellTrapNegate"]),
            TargetedRemoval = d.ContainsKey("targetedRemoval") && Convert.ToBoolean(d["targetedRemoval"]),
            NonTargetedRemoval = d.ContainsKey("nonTargetedRemoval") && Convert.ToBoolean(d["nonTargetedRemoval"]),
            GyDisruption = d.ContainsKey("gyDisruption") && Convert.ToBoolean(d["gyDisruption"]),
            QuickTagOut = d.ContainsKey("quickTagOut") && Convert.ToBoolean(d["quickTagOut"]),
            FloatingTrigger = d.ContainsKey("floatingTrigger") && Convert.ToBoolean(d["floatingTrigger"]),
            GyLock = d.ContainsKey("gyLock") && Convert.ToBoolean(d["gyLock"]),
            SsLock = d.ContainsKey("ssLock") && Convert.ToBoolean(d["ssLock"]),
            SpellLock = d.ContainsKey("spellLock") && Convert.ToBoolean(d["spellLock"]),
            MonsterEffLock = d.ContainsKey("monsterEffLock") && Convert.ToBoolean(d["monsterEffLock"]),
            SearchLock = d.ContainsKey("searchLock") && Convert.ToBoolean(d["searchLock"]),
            TargetImmune = d.ContainsKey("targetImmune") && Convert.ToBoolean(d["targetImmune"]),
            DestroyImmune = d.ContainsKey("destroyImmune") && Convert.ToBoolean(d["destroyImmune"]),
            Unaffected = d.ContainsKey("unaffected") && Convert.ToBoolean(d["unaffected"]),
            NeedsDiscard = d.ContainsKey("needsDiscard") && Convert.ToBoolean(d["needsDiscard"]),
            NeedsSpellDiscard = d.ContainsKey("needsSpellDiscard") && Convert.ToBoolean(d["needsSpellDiscard"]),
            NeedsOverlay = d.ContainsKey("needsOverlay") && Convert.ToBoolean(d["needsOverlay"]),
            NeedsAtkCost = d.ContainsKey("needsAtkCost") && Convert.ToBoolean(d["needsAtkCost"]),
            ThreatWeight = d.ContainsKey("threatWeight") ? Convert.ToDouble(d["threatWeight"], CultureInfo.InvariantCulture) : 0.5,
            MaxCharges = d.ContainsKey("maxCharges") ? Math.Max(1, Convert.ToInt32(d["maxCharges"])) : 1
        };
    }

    private static int GetCap(PlayerCfg pc, PlayerCfg other, uint code, string name)
    {
        int cap;
        if (pc.CardCaps.TryGetValue(code, out cap)) return cap;
        if (other != null && other.CardCaps.TryGetValue(code, out cap)) return cap;
        cap = 0;
        if (!string.IsNullOrEmpty(name))
        {
            if (pc.GyActive.Contains(name)) cap |= (1 << 4);
            if (pc.Bosses.ContainsKey(name) || pc.Settable.ContainsKey(name) || pc.GyDisrupts.ContainsKey(name)) cap |= (1 << 5);
            if (pc.Handtraps.Contains(name)) cap |= (1 << 6);
        }
        return cap;
    }

    private static double GetBridgeScore(PlayerCfg pc, PlayerCfg other, string name)
    {
        double v;
        if (!string.IsNullOrEmpty(name))
        {
            if (pc.BridgeScores.TryGetValue(name, out v)) return v;
            if (other != null && other.BridgeScores.TryGetValue(name, out v)) return v;
        }
        return 0.45;
    }

    private static OppProfile GetOppProfile(PlayerCfg pc, uint code)
    {
        OppProfile p;
        if (pc.OppProfiles.TryGetValue(code, out p)) return p;
        return new OppProfile();
    }

    private static List<ZoneCard> QueryZone(IntPtr duel, byte con, uint loc)
    {
        var list = new List<ZoneCard>();
        uint qFlags = loc == LOCATION_MZONE
            ? (QUERY_CODE | QUERY_POSITION | QUERY_TYPE | QUERY_LEVEL | QUERY_ATTACK | QUERY_DEFENSE | QUERY_OVERLAY_CARD)
            : (QUERY_CODE | QUERY_POSITION | QUERY_TYPE | QUERY_LEVEL);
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
            int atk = 0, def = 0, ovCnt = 0;
            while (pos + 2 <= buf.Length)
            {
                ushort flen = BitConverter.ToUInt16(buf, pos);
                pos += 2;
                if (flen == 0) break;
                if (pos + flen > buf.Length) { pos = buf.Length; break; }
                uint flag = flen >= 4 ? BitConverter.ToUInt32(buf, pos) : 0;
                if (flag == 0x80000000u) { pos += flen; break; }
                if (flag == QUERY_CODE && flen >= 8) code = BitConverter.ToUInt32(buf, pos + 4);
                else if (flag == QUERY_POSITION && flen >= 8) cpos = BitConverter.ToUInt32(buf, pos + 4);
                else if (flag == QUERY_TYPE && flen >= 8) type = BitConverter.ToUInt32(buf, pos + 4);
                else if (flag == QUERY_LEVEL && flen >= 8) level = BitConverter.ToUInt32(buf, pos + 4) & 0xff;
                else if (flag == QUERY_ATTACK && flen >= 8) atk = BitConverter.ToInt32(buf, pos + 4);
                else if (flag == QUERY_DEFENSE && flen >= 8) def = BitConverter.ToInt32(buf, pos + 4);
                else if (flag == QUERY_OVERLAY_CARD && flen >= 8) ovCnt = (int)BitConverter.ToUInt32(buf, pos + 4);
                pos += flen;
            }
            if (code != 0)
            {
                CardEntry ce;
                uint dbType = (_cards.TryGetValue(code, out ce) && ce.Type != 0) ? ce.Type : type;
                list.Add(new ZoneCard { Code = code, Type = dbType, Level = level, Pos = cpos, Seq = seq, Attack = atk, Defense = def, OverlayCount = ovCnt, Name = CardName(code) });
            }
            seq++;
        }
        return list;
    }

    private static BoardState GetBoard(IntPtr duel, byte me)
    {
        byte opp = (byte)(1 - me);
        return new BoardState
        {
            Hand = QueryZone(duel, me, LOCATION_HAND),
            MZone = QueryZone(duel, me, LOCATION_MZONE),
            SZone = QueryZone(duel, me, LOCATION_SZONE),
            GY = QueryZone(duel, me, LOCATION_GRAVE),
            Banished = QueryZone(duel, me, LOCATION_REMOVED),
            Extra = QueryZone(duel, me, LOCATION_EXTRA),
            OppMZone = QueryZone(duel, opp, LOCATION_MZONE),
            OppSZone = QueryZone(duel, opp, LOCATION_SZONE),
            OppGY = QueryZone(duel, opp, LOCATION_GRAVE),
            OppHandCount = (int)OCG_DuelQueryCount(duel, opp, LOCATION_HAND),
            OppExtraCount = (int)OCG_DuelQueryCount(duel, opp, LOCATION_EXTRA)
        };
    }

    private static int CountCoLinksAt(List<ZoneCard> mz, int selfSeq, uint selfLm)
    {
        if (selfLm == 0) return 0;
        int co = 0;
        int selfX = selfSeq == 5 ? 1 : (selfSeq == 6 ? 3 : selfSeq);
        int selfY = selfSeq >= 5 ? 0 : 1;
        foreach (var o in mz)
        {
            if (o.Seq == selfSeq) continue;
            CardEntry oce;
            if (!_cards.TryGetValue(o.Code, out oce) || oce.LinkMarker == 0) continue;
            int ox = o.Seq == 5 ? 1 : (o.Seq == 6 ? 3 : o.Seq);
            int oy = o.Seq >= 5 ? 0 : 1;
            int dx = ox - selfX, dy = oy - selfY;
            if (Math.Abs(dx) > 1 || Math.Abs(dy) > 1 || (dx == 0 && dy == 0)) continue;
            uint dir = 0u, opp = 0u;
            if (dx == -1 && dy == 1) { dir = 0x001u; opp = 0x100u; }
            else if (dx == 0 && dy == 1) { dir = 0x002u; opp = 0x080u; }
            else if (dx == 1 && dy == 1) { dir = 0x004u; opp = 0x040u; }
            else if (dx == -1 && dy == 0) { dir = 0x008u; opp = 0x020u; }
            else if (dx == 1 && dy == 0) { dir = 0x020u; opp = 0x008u; }
            else if (dx == -1 && dy == -1) { dir = 0x040u; opp = 0x004u; }
            else if (dx == 0 && dy == -1) { dir = 0x080u; opp = 0x002u; }
            else if (dx == 1 && dy == -1) { dir = 0x100u; opp = 0x001u; }
            if ((selfLm & dir) != 0 && (oce.LinkMarker & opp) != 0) co++;
        }
        return co;
    }

    private static void EvaluatePlayerBoardFieldOnly(BoardState b, PlayerCfg pc, out int fieldInts, out double fieldScore)
    {
        fieldInts = 0;
        fieldScore = 0.0;
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var m in b.MZone)
        {
            if ((m.Pos & POS_FACEUP) == 0) continue;
            BossInfo bi;
            if (pc.Bosses.TryGetValue(m.Name, out bi) && bi.Zone == "MZONE" && seen.Add(m.Name))
            {
                if (bi.ScaleByAtk800) { int n = Math.Max(1, Math.Min(4, m.Attack / 800)); fieldInts += n; fieldScore += n * 1.45; }
                else if (bi.ScaleByOverlay) { int n = Math.Max(0, Math.Min(3, m.OverlayCount)); if (n > 0) { fieldInts += n; fieldScore += bi.Score + (n - 1) * 1.15; } }
                else if (bi.ScaleByCoLink)
                {
                    CardEntry mce;
                    uint lm = _cards.TryGetValue(m.Code, out mce) ? mce.LinkMarker : 0u;
                    int co = CountCoLinksAt(b.MZone, m.Seq, lm);
                    if (co > 0) { int n = Math.Min(3, co); fieldInts += n; fieldScore += bi.Score + (n - 1) * 1.15; }
                }
                else { fieldInts += bi.IntCount; fieldScore += bi.Score; }
            }
            else if (m.Attack >= 2000) fieldScore += 0.25;
        }
        foreach (var sz in b.SZone)
        {
            BossInfo bi;
            if (pc.Bosses.TryGetValue(sz.Name, out bi) && bi.Zone == "SZONE" && seen.Add("SZ:" + sz.Name))
            { fieldInts += bi.IntCount; fieldScore += bi.Score; }
            else if (pc.Settable.TryGetValue(sz.Name, out bi) && seen.Add("SET:" + sz.Name))
            { fieldInts += bi.IntCount; fieldScore += bi.Score; }
        }
        foreach (var g in b.GY)
        {
            BossInfo bi;
            if (pc.GyDisrupts.TryGetValue(g.Name, out bi) && seen.Add("GY:" + g.Name))
            { fieldInts += bi.IntCount; fieldScore += bi.Score; }
        }
    }

    private static void EvaluatePlayerBoard(BoardState b, PlayerCfg pc, out int ints, out double score)
    {
        ints = 0;
        score = 0.0;
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var m in b.MZone)
        {
            if ((m.Pos & POS_FACEUP) == 0) continue;
            BossInfo bi;
            if (pc.Bosses.TryGetValue(m.Name, out bi) && bi.Zone == "MZONE" && seen.Add(m.Name))
            {
                if (bi.ScaleByAtk800)
                {
                    int n = Math.Max(1, Math.Min(4, m.Attack / 800));
                    ints += n; score += n * 1.45;
                }
                else if (bi.ScaleByOverlay)
                {
                    int n = Math.Max(0, Math.Min(3, m.OverlayCount));
                    if (n > 0) { ints += n; score += bi.Score + (n - 1) * 1.15; }
                }
                else if (bi.ScaleByCoLink)
                {
                    CardEntry mce;
                    uint lm = _cards.TryGetValue(m.Code, out mce) ? mce.LinkMarker : 0u;
                    int co = CountCoLinksAt(b.MZone, m.Seq, lm);
                    if (co > 0) { int n = Math.Min(3, co); ints += n; score += bi.Score + (n - 1) * 1.15; }
                }
                else { ints += bi.IntCount; score += bi.Score; }
            }
            else if (m.Attack >= 2000) score += 0.25;
        }
        foreach (var sz in b.SZone)
        {
            BossInfo bi;
            if (pc.Bosses.TryGetValue(sz.Name, out bi) && bi.Zone == "SZONE" && seen.Add("SZ:" + sz.Name))
            { ints += bi.IntCount; score += bi.Score; }
            else if (pc.Settable.TryGetValue(sz.Name, out bi) && seen.Add("SET:" + sz.Name))
            { ints += bi.IntCount; score += bi.Score; }
        }
        foreach (var g in b.GY)
        {
            BossInfo bi;
            if (pc.GyDisrupts.TryGetValue(g.Name, out bi) && seen.Add("GY:" + g.Name))
            { ints += bi.IntCount; score += bi.Score; }
        }
        var seenHt = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var h in b.Hand)
        {
            if (pc.Handtraps.Contains(h.Name) && seenHt.Add(h.Name)) { ints += 1; score += 1.25; }
        }
    }

    private static void FillZoneFeaturesV3(float[] x, int offset, List<ZoneCard> zone, PlayerCfg pc, PlayerCfg other, bool isExtraZone, bool isMZone)
    {
        if (zone == null || zone.Count == 0) return;
        int n = zone.Count;
        int mon = 0, spl = 0, trp = 0, tun = 0, nonTunMain = 0, pend = 0, exType = 0;
        int lv14 = 0, lv58 = 0, lv9p = 0, lnk = 0, xyz = 0, synFusRit = 0;
        double sumAtk = 0.0; int maxAtk = 0, monAtkCnt = 0, totalOv = 0;
        var scCounts = new Dictionary<ushort, int>();
        var lvCounts = new Dictionary<uint, int>();
        var attrs = new HashSet<uint>();
        int[] capBits = new int[] { 0, 1, 2, 3, 4, 5, 6, 7, 8, 10, 11, 15 };
        int[] capHits = new int[capBits.Length];
        int graveFusRit = 0;

        foreach (var zc in zone)
        {
            CardEntry ce; _cards.TryGetValue(zc.Code, out ce);
            uint tp = zc.Type != 0 ? zc.Type : (ce != null ? ce.Type : 0u);
            uint lv = zc.Level != 0 ? zc.Level : (ce != null ? ce.Level : 0u);
            bool isMon = (tp & TYPE_MONSTER) != 0;
            bool isEx = (tp & (TYPE_FUSION | TYPE_SYNCHRO | TYPE_XYZ | TYPE_LINK)) != 0;
            if (isMon)
            {
                mon++;
                if ((tp & TYPE_TUNER) != 0) tun++;
                else if (!isEx) nonTunMain++;
                if ((tp & TYPE_PENDULUM) != 0) pend++;
                if (isEx) exType++;
                if ((tp & TYPE_LINK) != 0)
                {
                    lnk++;
                    int lr = (ce != null && ce.LinkMarker != 0) ? CountSetBits(ce.LinkMarker) : (int)Math.Min(6u, lv);
                    if (lr >= 3) lv9p++; else lv14++;
                }
                else
                {
                    if ((tp & TYPE_XYZ) != 0) xyz++;
                    if ((tp & (TYPE_SYNCHRO | TYPE_FUSION | TYPE_RITUAL)) != 0) synFusRit++;
                    if (lv >= 1 && lv <= 4) lv14++;
                    else if (lv >= 5 && lv <= 8) lv58++;
                    else if (lv >= 9) lv9p++;
                    if (lv > 0) { int lc; lvCounts.TryGetValue(lv, out lc); lvCounts[lv] = lc + 1; }
                }
                int ak = zc.Attack > 0 ? zc.Attack : (ce != null && ce.Attack > 0 ? ce.Attack : 0);
                if (ak > 0) { sumAtk += ak; monAtkCnt++; if (ak > maxAtk) maxAtk = ak; }
                if (ce != null && ce.Attribute != 0) attrs.Add(ce.Attribute);
            }
            else if ((tp & TYPE_SPELL) != 0) spl++;
            else if ((tp & TYPE_TRAP) != 0) trp++;

            totalOv += zc.OverlayCount;
            if (ce != null && ce.Setcodes != null)
            {
                foreach (ushort sc in ce.Setcodes) { if (sc == 0) continue; int cnt; scCounts.TryGetValue(sc, out cnt); scCounts[sc] = cnt + 1; }
            }
            int cap = GetCap(pc, other, zc.Code, zc.Name);
            for (int bi = 0; bi < capBits.Length; bi++) if ((cap & (1 << capBits[bi])) != 0) capHits[bi]++;
            if ((cap & ((1 << 14) | (1 << 12))) != 0) graveFusRit++;
        }
        int maxSc = 0; foreach (var kv in scCounts) if (kv.Value > maxSc) maxSc = kv.Value;
        int maxLv = 0; foreach (var kv in lvCounts) if (kv.Value > maxLv) maxLv = kv.Value;

        x[offset + 0] = Math.Min(1.5f, n / (isExtraZone ? 15f : 6f));
        x[offset + 1] = Math.Min(1.5f, mon / 5f);
        x[offset + 2] = Math.Min(1.5f, spl / 5f);
        x[offset + 3] = Math.Min(1.5f, trp / 5f);
        x[offset + 4] = Math.Min(1.5f, tun / 3f);
        x[offset + 5] = Math.Min(1.5f, nonTunMain / 4f);
        x[offset + 6] = Math.Min(1.5f, pend / 3f);
        x[offset + 7] = Math.Min(1.5f, exType / (isExtraZone ? 15f : 4f));
        x[offset + 8] = Math.Min(1.5f, lv14 / 4f);
        x[offset + 9] = Math.Min(1.5f, lv58 / 4f);
        x[offset + 10] = Math.Min(1.5f, lv9p / 3f);
        x[offset + 11] = Math.Min(1.5f, lnk / 4f);
        x[offset + 12] = Math.Min(1.5f, xyz / 4f);
        x[offset + 13] = Math.Min(1.5f, synFusRit / 4f);
        x[offset + 14] = monAtkCnt > 0 ? Math.Min(1.5f, (float)((sumAtk / monAtkCnt) / 3000.0)) : 0f;
        x[offset + 15] = Math.Min(1.5f, maxAtk / 4000f);
        for (int bi = 0; bi < capBits.Length; bi++) x[offset + 16 + bi] = Math.Min(1.5f, capHits[bi] / 3f);
        x[offset + 28] = Math.Min(1.5f, graveFusRit / 3f);
        x[offset + 29] = Math.Min(1.5f, maxSc / 4f);
        x[offset + 30] = Math.Min(1.5f, maxLv / 3f);
        x[offset + 31] = isMZone ? Math.Min(1.5f, totalOv / 6f) : Math.Min(1.5f, attrs.Count / 6f);
    }

    private static float[] EncodeState(int inputDim, BoardState b, DuelState st, byte me, PlayerCfg pc, PlayerCfg other, uint triggerCode, int ownRemInts, bool canBattle, uint triggerLocOverride = 0u)
    {
        float[] x = new float[inputDim];
        FillZoneFeaturesV3(x, 0, b.Hand, pc, other, false, false);
        FillZoneFeaturesV3(x, 32, b.MZone, pc, other, false, true);
        FillZoneFeaturesV3(x, 64, b.SZone, pc, other, false, false);
        FillZoneFeaturesV3(x, 96, b.GY, pc, other, false, false);
        FillZoneFeaturesV3(x, 128, b.Banished, pc, other, false, false);
        FillZoneFeaturesV3(x, 160, b.Extra, pc, other, true, false);

        int myLp = me == 0 ? st.P0LP : st.P1LP;
        int oppLp = me == 0 ? st.P1LP : st.P0LP;
        int g = 192;
        x[g + 0] = Math.Min(1.5f, st.TurnSummonCount / 10f);
        x[g + 1] = st.MacroStepsThisTurn[me] > 0 ? 1f : 0f;
        x[g + 2] = st.DrawHtFired[1 - me] ? 1f : 0f;
        x[g + 3] = st.FiredCards[1 - me].Count > 0 ? 1f : 0f;
        x[g + 4] = 0f;
        x[g + 5] = Math.Min(1.5f, st.MacroStepsThisTurn[me] / 36f);
        x[g + 6] = Math.Min(1.5f, b.Hand.Count / 7f);
        x[g + 7] = Math.Min(1.5f, b.MZone.Count / 6f);
        foreach (var fn in st.FiredCards[1 - me])
        {
            if (fn.IndexOf("Ash Blossom", StringComparison.OrdinalIgnoreCase) >= 0) x[g + 8] = 1f;
            if (fn.IndexOf("Impermanence", StringComparison.OrdinalIgnoreCase) >= 0) x[g + 9] = 1f;
            if (fn.IndexOf("Droll", StringComparison.OrdinalIgnoreCase) >= 0) x[g + 10] = 1f;
            if (fn.IndexOf("Nibiru", StringComparison.OrdinalIgnoreCase) >= 0) x[g + 11] = 1f;
            if (fn.IndexOf("Ghost Ogre", StringComparison.OrdinalIgnoreCase) >= 0) x[g + 12] = 1f;
            if (fn.IndexOf("Maxx", StringComparison.OrdinalIgnoreCase) >= 0) x[g + 13] = 1f;
            if (fn.IndexOf("Fydraulis", StringComparison.OrdinalIgnoreCase) >= 0 || fn.IndexOf("Purulia", StringComparison.OrdinalIgnoreCase) >= 0) x[g + 14] = 1f;
        }
        int t = 208;
        int mainM = b.MZone.Count(c => c.Seq < 5);
        int mainS = b.SZone.Count(c => c.Seq < 5);
        bool hasTuner = b.MZone.Any(c => (c.Type & TYPE_TUNER) != 0);
        bool hasNonTuner = b.MZone.Any(c => (c.Type & TYPE_TUNER) == 0 && (c.Type & TYPE_MONSTER) != 0);
        int totAtk = 0, maxAtk = 0;
        foreach (var c in b.MZone) if ((c.Pos & POS_FACEUP_ATTACK) != 0 && c.Attack > 0) { totAtk += c.Attack; if (c.Attack > maxAtk) maxAtk = c.Attack; }
        x[t + 0] = Math.Max(0f, (5 - mainM) / 5f);
        x[t + 1] = Math.Max(0f, (5 - mainS) / 5f);
        x[t + 2] = (hasTuner && hasNonTuner) ? 1f : 0f;
        x[t + 4] = Math.Min(1.5f, b.SZone.Count(c => (c.Type & TYPE_PENDULUM) != 0 && (c.Seq == 0 || c.Seq == 4)) / 2f);
        x[t + 6] = Math.Min(1.5f, totAtk / 8000f);
        x[t + 7] = Math.Min(1.5f, Math.Max(0, myLp) / 8000f);
        x[t + 8] = Math.Min(1.5f, Math.Max(0, oppLp) / 8000f);
        x[t + 11] = b.Extra.Any(e => (e.Type & TYPE_LINK) != 0) ? 1f : 0f;
        x[t + 12] = b.Extra.Any(e => (e.Type & TYPE_SYNCHRO) != 0) ? 1f : 0f;
        x[t + 13] = b.Extra.Any(e => (e.Type & TYPE_XYZ) != 0) ? 1f : 0f;
        x[t + 14] = b.Extra.Any(e => (e.Type & TYPE_FUSION) != 0) ? 1f : 0f;
        x[t + 15] = st.MacroStepsThisTurn[me] == 0 ? 1f : 0f;

        if (inputDim >= UNIV_OWN_DIM + OPP_FEAT_DIM)
        {
            int o = UNIV_OWN_DIM;
            int omni = 0, monNeg = 0, stNeg = 0, tgtRem = 0, ntRem = 0, gyDis = 0, tagOut = 0, floaters = 0;
            int totalCharges = 0, oppFaceDownST = 0, oppFaceUpST = 0, oppMaxAtk = 0, oppMinStat = 99999, oppDefCount = 0;
            double remThreat = 0.0;
            foreach (var m in b.OppMZone)
            {
                if ((m.Pos & POS_FACEUP_DEFENSE) != 0 || (m.Pos & POS_FACEDOWN_DEFENSE) != 0) oppDefCount++;
                if ((m.Pos & POS_FACEUP) == 0) { if (1500 < oppMinStat) oppMinStat = 1500; continue; }
                int stat = (m.Pos & POS_FACEUP_DEFENSE) != 0 ? m.Defense : m.Attack;
                if (m.Attack > oppMaxAtk) oppMaxAtk = m.Attack;
                if (stat < oppMinStat) oppMinStat = stat;
                var op = GetOppProfile(pc, m.Code);
                if (op.OmniNegate) omni++; if (op.MonsterNegate) monNeg++; if (op.SpellTrapNegate) stNeg++;
                if (op.TargetedRemoval) tgtRem++; if (op.NonTargetedRemoval) ntRem++; if (op.QuickTagOut) tagOut++;
                if (op.FloatingTrigger) floaters++;
                totalCharges += op.MaxCharges; remThreat += op.ThreatWeight;
            }
            foreach (var s in b.OppSZone)
            {
                if ((s.Pos & POS_FACEUP) == 0) { oppFaceDownST++; continue; }
                oppFaceUpST++;
                var op = GetOppProfile(pc, s.Code);
                if (op.OmniNegate) omni++; if (op.SpellTrapNegate) stNeg++; if (op.TargetedRemoval) tgtRem++; if (op.NonTargetedRemoval) ntRem++;
                remThreat += op.ThreatWeight;
            }
            foreach (var gc in b.OppGY)
            {
                var op = GetOppProfile(pc, gc.Code);
                if (op.GyDisruption) { gyDis++; totalCharges++; remThreat += op.ThreatWeight; }
            }
            if (oppMinStat == 99999) oppMinStat = 0;
            x[o + 0] = Math.Min(1.5f, omni / 3f);
            x[o + 1] = Math.Min(1.5f, monNeg / 3f);
            x[o + 2] = Math.Min(1.5f, stNeg / 3f);
            x[o + 3] = Math.Min(1.5f, tgtRem / 4f);
            x[o + 4] = Math.Min(1.5f, ntRem / 4f);
            x[o + 5] = Math.Min(1.5f, gyDis / 3f);
            x[o + 6] = Math.Min(1.5f, tagOut / 3f);
            x[o + 7] = Math.Min(1.5f, floaters / 3f);
            x[o + 8] = Math.Min(1.5f, totalCharges / 6f);
            x[o + 9] = Math.Min(1.5f, st.FiredCards[1 - me].Count / 6f);
            x[o + 10] = Math.Min(1.5f, (float)(remThreat / 20.0));
            x[o + 23] = Math.Min(1.5f, oppFaceDownST / 5f);
            x[o + 24] = Math.Min(1.5f, b.OppHandCount / 6f);
            x[o + 25] = Math.Min(1.5f, oppFaceUpST / 5f);
            x[o + 26] = Math.Min(1.5f, b.OppGY.Count / 15f);
            x[o + 27] = Math.Min(1.5f, b.OppExtraCount / 15f);
            x[o + 28] = Math.Min(1.5f, Math.Max(0, oppLp) / 8000f);
            x[o + 29] = Math.Min(1.5f, Math.Max(0, myLp) / 8000f);
            x[o + 30] = Math.Min(2.0f, totAtk / 8000f);
            x[o + 31] = Math.Min(1.5f, maxAtk / 4000f);
            x[o + 32] = Math.Min(1.5f, oppMaxAtk / 4000f);
            x[o + 33] = Math.Min(1.5f, oppMinStat / 4000f);
            x[o + 34] = Math.Min(1.5f, b.OppMZone.Count / 5f);
            x[o + 35] = Math.Min(1.5f, oppDefCount / 5f);
            x[o + 36] = st.CurrentPhase == PHASE_MAIN1 ? 1f : 0f;
            x[o + 37] = st.CurrentPhase == PHASE_MAIN2 ? 1f : 0f;
            x[o + 38] = canBattle ? 1f : 0f;
            x[o + 39] = (b.OppMZone.Count == 0 && b.OppSZone.Count == 0) ? 1f : 0f;
        }

        if (inputDim >= REACT_STATE_DIM)
        {
            bool isMyOwnTurn = (st.TurnNum % 2 == 1 ? (me == 0) : (me == 1));
            var htSeen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (var h in b.Hand) if (pc.Handtraps.Contains(h.Name)) htSeen.Add(h.Name);
            uint trigLoc = triggerLocOverride != 0 ? triggerLocOverride : st.LastTriggerLoc;
            x[196] = isMyOwnTurn ? 1f : 0f;
            x[207] = Math.Min(1.5f, htSeen.Count / 3f);
            x[211] = trigLoc == LOCATION_HAND ? 1f : 0f;
            x[213] = trigLoc == LOCATION_MZONE ? 1f : 0f;
            x[217] = trigLoc == LOCATION_SZONE ? 1f : 0f;
            x[218] = (trigLoc == LOCATION_GRAVE || trigLoc == LOCATION_REMOVED) ? 1f : 0f;

            int r = UNIV_OWN_DIM + OPP_FEAT_DIM;
            string trigName = triggerCode != 0 ? CardName(triggerCode) : "";
            int trigCap = triggerCode != 0 ? GetCap(other, pc, triggerCode, trigName) : 0;
            for (int bi = 0; bi < 16; bi++) x[r + bi] = (trigCap & (1 << bi)) != 0 ? 1f : 0f;
            CardEntry tce = null;
            if (triggerCode != 0) _cards.TryGetValue(triggerCode, out tce);
            bool trigIsEx = tce != null && (tce.Type & (TYPE_FUSION | TYPE_SYNCHRO | TYPE_XYZ | TYPE_LINK)) != 0;
            bool trigIsChoke = !string.IsNullOrEmpty(trigName) &&
                ((other != null && (other.Chokepoints.Contains(trigName) || other.DeckEdSummoners.Contains(trigName))) || trigIsEx);
            x[r + 16] = (float)GetBridgeScore(other, pc, trigName);
            x[r + 17] = trigIsChoke ? 1f : 0f;
            x[r + 18] = trigIsEx ? 1f : 0f;
            x[r + 19] = Math.Min(1.5f, st.CurrentChainLen / 4f);
            x[r + 20] = Math.Min(1.5f, st.TurnNum / 6f);
            x[r + 21] = st.TurnNum == 1 ? 1f : 0f;
            x[r + 22] = Math.Min(1.5f, st.TurnSummonCount / 6f);
            x[r + 23] = Math.Min(1.5f, ownRemInts / 5f);
        }
        return x;
    }

    private static float[] EncodeActiveActionV3(string actType, uint code, uint loc, string cardName, BoardState b, PlayerCfg pc, PlayerCfg other, bool isBp, bool isEnd)
    {
        var a = new float[UNIV_ACT_DIM];
        CardEntry ce; _cards.TryGetValue(code, out ce);
        uint tp = ce != null ? ce.Type : 0u;
        bool isEx = (tp & (TYPE_FUSION | TYPE_SYNCHRO | TYPE_XYZ | TYPE_LINK)) != 0;
        if (actType == "NS") a[0] = 1f;
        else if (actType == "SP")
        {
            if ((tp & TYPE_SYNCHRO) != 0) a[3] = 1f;
            else if ((tp & TYPE_XYZ) != 0) a[4] = 1f;
            else if ((tp & TYPE_FUSION) != 0) a[5] = 1f;
            else a[1] = 1f;
        }
        else if (actType == "LINK") a[2] = 1f;
        else if (actType == "PENDULUM" || actType == "SCALE") a[6] = 1f;
        else if (actType == "ACT") a[7] = 1f;
        else a[8] = 1f;
        if (loc == LOCATION_HAND) a[9] = 1f;
        else if (loc == LOCATION_MZONE) a[10] = 1f;
        else if (loc == LOCATION_SZONE) a[11] = 1f;
        else if (loc == LOCATION_GRAVE || loc == LOCATION_REMOVED) a[12] = 1f;
        if (isBp) a[14] = 1f;
        if (isEnd) a[15] = 1f;
        if (isBp || isEnd) return a;
        if ((tp & TYPE_MONSTER) != 0) a[16] = 1f;
        if ((tp & TYPE_SPELL) != 0) a[17] = 1f;
        if ((tp & TYPE_TRAP) != 0) a[18] = 1f;
        if ((tp & TYPE_TUNER) != 0) a[19] = 1f;
        if (isEx) a[20] = 1f;
        if (ce != null)
        {
            int lr = (tp & TYPE_LINK) != 0 ? (ce.LinkMarker != 0 ? CountSetBits(ce.LinkMarker) : (int)Math.Min(6u, ce.Level)) : (int)(ce.Level & 0xffu);
            a[21] = Math.Min(1.5f, lr / 12f);
            a[22] = ce.Attack > 0 ? Math.Min(1.5f, ce.Attack / 4000f) : 0f;
        }
        int cap = GetCap(pc, other, code, cardName);
        if ((cap & (1 << 0)) != 0) a[23] = 1f;
        if ((cap & (1 << 2)) != 0) a[24] = 1f;
        if ((cap & (1 << 3)) != 0) a[25] = 1f;
        if ((cap & (1 << 4)) != 0) a[26] = 1f;
        if ((cap & (1 << 5)) != 0) a[27] = 1f;
        if ((cap & (1 << 7)) != 0) a[28] = 1f;
        if ((cap & (1 << 10)) != 0) a[29] = 1f;
        if ((cap & ((1 << 11) | (1 << 14) | (1 << 15))) != 0) a[30] = 1f;
        bool syn = false;
        if (ce != null && ce.Setcodes != null && b != null)
        {
            foreach (var z in new[] { b.Hand, b.MZone, b.GY })
            {
                foreach (var zc in z)
                {
                    if (zc.Code == code) continue;
                    CardEntry oce;
                    if (_cards.TryGetValue(zc.Code, out oce) && SharesSetcode(ce.Setcodes, oce.Setcodes)) { syn = true; break; }
                }
                if (syn) break;
            }
        }
        a[31] = syn ? 1f : 0f;
        return a;
    }

    private static float[] EncodeReactAction(bool isPass, CardRef ch, PlayerCfg pc, PlayerCfg other, uint triggerCode, int turnSummons)
    {
        var a = new float[UNIV_ACT_DIM];
        string trigName = triggerCode != 0 ? CardName(triggerCode) : "";
        CardEntry tce = null;
        if (triggerCode != 0) _cards.TryGetValue(triggerCode, out tce);
        bool trigIsEx = tce != null && (tce.Type & (TYPE_FUSION | TYPE_SYNCHRO | TYPE_XYZ | TYPE_LINK)) != 0;
        bool trigIsChoke = !string.IsNullOrEmpty(trigName) &&
            ((other != null && (other.Chokepoints.Contains(trigName) || other.DeckEdSummoners.Contains(trigName))) || trigIsEx);

        if (isPass)
        {
            a[0] = 1f;
            a[30] = trigIsChoke ? 1f : 0f;
            a[31] = turnSummons >= 3 ? 1f : 0f;
            return a;
        }
        a[1] = 1f;
        if (pc.Handtraps.Contains(ch.Name)) a[2] = 1f;
        if (ch.Loc == LOCATION_HAND) a[3] = 1f;
        if (ch.Loc == LOCATION_MZONE) a[4] = 1f;
        if (ch.Loc == LOCATION_SZONE) a[5] = 1f;
        if (ch.Loc == LOCATION_GRAVE || ch.Loc == LOCATION_REMOVED) a[6] = 1f;
        if (pc.DefNegates.Contains(ch.Name)) a[7] = 1f;
        BossInfo bi;
        if (pc.Bosses.TryGetValue(ch.Name, out bi)) { a[8] = 1f; a[11] = Math.Min(1.5f, (float)(bi.Score / 3.0)); }
        else if (pc.Settable.TryGetValue(ch.Name, out bi)) { a[8] = 1f; a[11] = Math.Min(1.5f, (float)(bi.Score / 3.0)); }
        if (_drawHtCodes.Contains(ch.Code)) a[9] = 1f;
        a[10] = (float)GetBridgeScore(pc, other, ch.Name);
        int cap = GetCap(pc, other, ch.Code, ch.Name);
        for (int i = 0; i < 16; i++) a[12 + i] = (cap & (1 << i)) != 0 ? 1f : 0f;
        a[28] = trigIsChoke ? 1f : 0f;
        a[29] = turnSummons >= 3 ? 1f : 0f;
        var chProf = GetOppProfile(pc, ch.Code);
        a[30] = (chProf.OmniNegate || chProf.MonsterNegate || chProf.SpellTrapNegate) ? 1f : 0f;
        a[31] = (chProf.TargetedRemoval || chProf.NonTargetedRemoval || chProf.GyDisruption) ? 1f : 0f;
        return a;
    }

    private static float[] ForwardLogitsV3(AzModelV3 m, float[] x, float[][] actFeats, out float value)
    {
        int D = Math.Min(m.InputDim, x.Length), H = m.HiddenDim, F = m.ActionFeatDim, E = m.ActionEmbedDim;
        var h1 = new float[H];
        var h2 = new float[H];
        for (int j = 0; j < H; j++)
        {
            float sum = m.B1[j];
            for (int i = 0; i < D; i++) { float xi = x[i]; if (xi != 0f) sum += xi * m.W1[i * H + j]; }
            h1[j] = sum > 0f ? sum : 0f;
        }
        for (int j = 0; j < H; j++)
        {
            float sum = m.B2[j] + (m.UseResidual ? h1[j] : 0f);
            for (int i = 0; i < H; i++) { float hi = h1[i]; if (hi != 0f) sum += hi * m.W2[i * H + j]; }
            h2[j] = sum > 0f ? sum : 0f;
        }
        float vRaw = m.Bv;
        for (int j = 0; j < H; j++) { float hj = h2[j]; if (hj != 0f) vRaw += hj * m.Wv[j]; }
        value = (float)Math.Tanh(vRaw);
        int K = actFeats.Length;
        var logits = new float[K];
        var q = new float[E];
        for (int e = 0; e < E; e++)
        {
            float sum = m.Bq[e];
            for (int j = 0; j < H; j++) { float hj = h2[j]; if (hj != 0f) sum += hj * m.Wq[j * E + e]; }
            q[e] = sum;
        }
        float invSqrtE = 1f / (float)Math.Sqrt(Math.Max(1, E));
        for (int k = 0; k < K; k++)
        {
            float[] af = actFeats[k];
            float dot = 0f;
            for (int e = 0; e < E; e++)
            {
                float sum = m.Ba[e];
                for (int f = 0; f < F; f++) { float aff = af[f]; if (aff != 0f) sum += aff * m.Wa[f * E + e]; }
                if (sum > 0f) dot += q[e] * sum;
            }
            float lin = 0f;
            for (int f = 0; f < F; f++) { float aff = af[f]; if (aff != 0f) lin += aff * m.Wab[f]; }
            logits[k] = dot * invSqrtE + lin;
        }
        return logits;
    }

    private static int PickSoftmax(float[] logits, Random rng, double temp)
    {
        if (logits.Length <= 1) return 0;
        if (temp <= 0.01)
        {
            int bi = 0; float bv = logits[0];
            for (int i = 1; i < logits.Length; i++) if (logits[i] > bv) { bv = logits[i]; bi = i; }
            return bi;
        }
        float maxL = logits[0];
        for (int i = 1; i < logits.Length; i++) if (logits[i] > maxL) maxL = logits[i];
        double sum = 0.0;
        var probs = new double[logits.Length];
        for (int i = 0; i < logits.Length; i++) { probs[i] = Math.Exp(Math.Max(-20.0, (logits[i] - maxL) / temp)); sum += probs[i]; }
        double r = rng.NextDouble() * sum, acc = 0.0;
        for (int i = 0; i < probs.Length; i++) { acc += probs[i]; if (acc >= r) return i; }
        return probs.Length - 1;
    }

    private static byte[] PickPlace(byte pid, byte count, uint flag, IntPtr duel, string actCard, string actType)
    {
        var avail = new List<Tuple<byte, byte, byte>>();
        for (int i = 0; i < 32; i++)
        {
            if ((flag & (1u << i)) != 0) continue;
            byte p = (i < 16) ? pid : (byte)(1 - pid);
            int bit = i % 16;
            byte loc = (bit < 8) ? (byte)LOCATION_MZONE : (byte)LOCATION_SZONE;
            byte seq = (byte)(bit % 8);
            avail.Add(Tuple.Create(p, loc, seq));
        }
        if (avail.Count == 0) return new byte[] { pid, (byte)LOCATION_MZONE, 0 };
        var pick = avail[0];
        // Deterministic EMZ-first placement (100% identical across Phase A, Phase B replay, PlanTurn, and counterfactual forks!)
        foreach (var a in avail)
        {
            if (a.Item1 == pid && a.Item2 == LOCATION_MZONE && a.Item3 >= 5) { pick = a; break; }
        }
        byte[] r = new byte[Math.Max(1, (int)count) * 3];
        for (int k = 0; k < Math.Max(1, (int)count); k++) { r[k * 3] = pick.Item1; r[k * 3 + 1] = pick.Item2; r[k * 3 + 2] = pick.Item3; }
        return r;
    }

    private static bool EvalAnnounceFilter(CardEntry ce, ulong[] ops)
    {
        if (ce == null) return false;
        if (ops == null || ops.Length == 0) return true;
        bool allowAliases = false;
        bool allowTokens = false;
        var st = new Stack<ulong>(ops.Length + 4);
        for (int i = 0; i < ops.Length; i++)
        {
            ulong op = ops[i];
            if (op == 0x4000000000000000UL) { if (st.Count < 2) return false; ulong b = st.Pop(), a = st.Pop(); st.Push(a + b); }
            else if (op == 0x4000000100000000UL) { if (st.Count < 2) return false; ulong b = st.Pop(), a = st.Pop(); st.Push(a - b); }
            else if (op == 0x4000000200000000UL) { if (st.Count < 2) return false; ulong b = st.Pop(), a = st.Pop(); st.Push(a * b); }
            else if (op == 0x4000000300000000UL) { if (st.Count < 2) return false; ulong b = st.Pop(), a = st.Pop(); st.Push(b != 0 ? a / b : 0UL); }
            else if (op == 0x4000000400000000UL) { if (st.Count < 2) return false; ulong b = st.Pop(), a = st.Pop(); st.Push((a != 0 && b != 0) ? 1UL : 0UL); }
            else if (op == 0x4000000500000000UL) { if (st.Count < 2) return false; ulong b = st.Pop(), a = st.Pop(); st.Push((a != 0 || b != 0) ? 1UL : 0UL); }
            else if (op == 0x4000000600000000UL) { if (st.Count < 1) return false; ulong a = st.Pop(); st.Push((ulong)(-(long)a)); }
            else if (op == 0x4000000700000000UL) { if (st.Count < 1) return false; ulong a = st.Pop(); st.Push(a == 0 ? 1UL : 0UL); }
            else if (op == 0x4000000800000000UL) { if (st.Count < 2) return false; ulong b = st.Pop(), a = st.Pop(); st.Push(a & b); }
            else if (op == 0x4000000900000000UL) { if (st.Count < 2) return false; ulong b = st.Pop(), a = st.Pop(); st.Push(a | b); }
            else if (op == 0x4000001000000000UL) { if (st.Count < 1) return false; ulong a = st.Pop(); st.Push(~a); }
            else if (op == 0x4000001100000000UL) { if (st.Count < 2) return false; ulong b = st.Pop(), a = st.Pop(); st.Push(a ^ b); }
            else if (op == 0x4000001200000000UL) { if (st.Count < 2) return false; ulong b = st.Pop(), a = st.Pop(); st.Push(a << (int)(b & 63UL)); }
            else if (op == 0x4000001300000000UL) { if (st.Count < 2) return false; ulong b = st.Pop(), a = st.Pop(); st.Push(a >> (int)(b & 63UL)); }
            else if (op == 0x4000001400000000UL) { allowAliases = true; }
            else if (op == 0x4000001500000000UL) { allowTokens = true; }
            else if (op == 0x4000010000000000UL)
            {
                if (st.Count < 1) return false;
                uint c = (uint)st.Pop();
                st.Push((ce.Code == c || (allowAliases && ce.Alias == c)) ? 1UL : 0UL);
            }
            else if (op == 0x4000010100000000UL)
            {
                if (st.Count < 1) return false;
                ushort sc = (ushort)(st.Pop() & 0xffffUL);
                bool hit = false;
                if (ce.Setcodes != null)
                {
                    for (int k = 0; k < ce.Setcodes.Length; k++)
                    {
                        ushort s = ce.Setcodes[k];
                        if ((s & 0x0fff) == (sc & 0x0fff) && (s & sc) == sc) { hit = true; break; }
                    }
                }
                st.Push(hit ? 1UL : 0UL);
            }
            else if (op == 0x4000010200000000UL) { if (st.Count < 1) return false; uint t = (uint)st.Pop(); st.Push((ce.Type & t) != 0 ? 1UL : 0UL); }
            else if (op == 0x4000010300000000UL) { if (st.Count < 1) return false; ulong r = st.Pop(); st.Push((ce.Race & r) != 0 ? 1UL : 0UL); }
            else if (op == 0x4000010400000000UL) { if (st.Count < 1) return false; uint a = (uint)st.Pop(); st.Push((ce.Attribute & a) != 0 ? 1UL : 0UL); }
            else if (op == 0x4000010500000000UL) { st.Push(ce.Code); }
            else if (op == 0x4000010600000000UL) { st.Push((ce.Setcodes != null && ce.Setcodes.Length > 0) ? ce.Setcodes[0] : 0UL); }
            else if (op == 0x4000010700000000UL) { st.Push(ce.Type); }
            else if (op == 0x4000010800000000UL) { st.Push(ce.Race); }
            else if (op == 0x4000010900000000UL) { st.Push(ce.Attribute); }
            else { st.Push(op); }
        }
        if (!allowTokens && (ce.Type & 0x4000u) != 0) return false;
        return st.Count > 0 && st.Peek() != 0;
    }

    private static uint PickAnnouncedCard(byte pid, ulong[] ops, DuelState st, PlayerCfg[] players)
    {
        CardEntry ce;
        if (ops != null && ops.Length > 0)
        {
            if (st.LastTriggerCode != 0 && _cards.TryGetValue(st.LastTriggerCode, out ce) && EvalAnnounceFilter(ce, ops))
                return st.LastTriggerCode;
            var mainMe = players[pid].MainDeck;
            for (int i = 0; i < mainMe.Length; i++)
                if (_cards.TryGetValue(mainMe[i], out ce) && EvalAnnounceFilter(ce, ops)) return mainMe[i];
            var mainOpp = players[1 - pid].MainDeck;
            for (int i = 0; i < mainOpp.Length; i++)
                if (_cards.TryGetValue(mainOpp[i], out ce) && EvalAnnounceFilter(ce, ops)) return mainOpp[i];
            foreach (var v in _cards.Values)
                if (EvalAnnounceFilter(v, ops)) return v.Code;
        }
        if (st.LastTriggerCode != 0) return st.LastTriggerCode;
        if (players[pid].MainDeck.Length > 0) return players[pid].MainDeck[0];
        return 89631139u;
    }

    private static Prompt Advance(IntPtr duel, DuelState st, PlayerCfg[] players, ref ulong lastHint)
    {
        int guard = 0;
        while (guard++ < 220)
        {
            int status = OCG_DuelProcess(duel);
            uint mlen;
            IntPtr mptr = OCG_DuelGetMessage(duel, out mlen);
            bool responded = false;
            Prompt prompt = null;
            if (mptr != IntPtr.Zero && mlen > 0)
            {
                byte[] buf = new byte[mlen];
                Marshal.Copy(mptr, buf, 0, (int)mlen);
                int off = 0;
                while (off + 5 <= buf.Length)
                {
                    int mLen = BitConverter.ToInt32(buf, off);
                    off += 4;
                    if (mLen <= 0 || off + mLen > buf.Length) break;
                    int mEnd = off + mLen;
                    byte mType = buf[off];
                    try
                    {
                        using (var ms = new MemoryStream(buf, off + 1, mLen - 1))
                        using (var br = new BinaryReader(ms))
                        {
                            if (mType == MSG_RETRY) return new Prompt { Type = MSG_RETRY };
                            else if (mType == MSG_WIN) { st.WinPlayer = br.ReadByte(); return new Prompt { Type = MSG_WIN }; }
                            else if (mType == MSG_HINT) { byte ht = br.ReadByte(); br.ReadByte(); ulong hd = br.ReadUInt64(); if (ht == 3) lastHint = hd; }
                            else if (mType == MSG_NEW_TURN)
                            {
                                br.ReadByte();
                                st.TurnNum++;
                                st.TurnSummonCount = 0;
                                st.CurrentChainLen = 0;
                                st.AttackCount = 0;
                                st.PendingAttackerAtk = 0;
                                st.LastTriggerCode = 0;
                                st.LastTriggerLoc = 0;
                                st.LastTriggerPlayer = -1;
                                st.LastResolvedCodeByPlayer[0] = 0;
                                st.LastResolvedCodeByPlayer[1] = 0;
                                st.LastResolvedLocByPlayer[0] = 0;
                                st.LastResolvedLocByPlayer[1] = 0;
                                st.MacroStepsThisTurn[0] = 0;
                                st.MacroStepsThisTurn[1] = 0;
                                st.FiredCards[0].Clear();
                                st.FiredCards[1].Clear();
                                st.DrawHtFired[0] = false;
                                st.DrawHtFired[1] = false;
                                st.ReplanCountThisTurn = 0;
                                st.ActivePlan = null;
                                st.ActivePlanCursor = 0;
                                st.ActivePlanTurn = -1;
                                st.ActivePlanPlayer = -1;
                                st.OppActedSincePlan = false;
                                if (st.StopAfterTurn > 0 && st.TurnNum > st.StopAfterTurn) return new Prompt { Type = MSG_WIN };
                                if (st.TurnNum > st.MaxTurns) return new Prompt { Type = MSG_WIN };
                            }
                            else if (mType == MSG_NEW_PHASE)
                            {
                                st.CurrentPhase = br.ReadUInt16();
                                st.CurrentChainLen = 0;
                                st.PendingAttackerAtk = 0;
                                st.LastTriggerCode = 0;
                                st.LastTriggerLoc = 0;
                                st.LastTriggerPlayer = -1;
                                st.LastResolvedCodeByPlayer[0] = 0;
                                st.LastResolvedCodeByPlayer[1] = 0;
                                st.LastResolvedLocByPlayer[0] = 0;
                                st.LastResolvedLocByPlayer[1] = 0;
                            }
                            else if (mType == MSG_SUMMONING || mType == MSG_SPSUMMONING)
                            {
                                if (ms.Length - ms.Position >= 5)
                                {
                                    br.ReadUInt32();
                                    br.ReadByte();
                                    st.TurnSummonCount++;
                                }
                            }
                            else if (mType == MSG_CHAINING)
                            {
                                if (ms.Length - ms.Position >= 6)
                                {
                                    uint code = br.ReadUInt32();
                                    byte con = br.ReadByte();
                                    byte loc = br.ReadByte();
                                    st.CurrentChainLen++;
                                    st.LastTriggerCode = code;
                                    st.LastTriggerPlayer = con;
                                    st.LastTriggerLoc = loc;
                                    if (con < 2)
                                    {
                                        st.LastResolvedCodeByPlayer[con] = code;
                                        st.LastResolvedLocByPlayer[con] = loc;
                                    }
                                }
                            }
                            else if (mType == MSG_CHAIN_END)
                            {
                                st.CurrentChainLen = 0;
                                st.LastTriggerCode = 0;
                                st.LastTriggerLoc = 0;
                                st.LastTriggerPlayer = -1;
                            }
                            else if (mType == MSG_DAMAGE) { byte p = br.ReadByte(); int v = br.ReadInt32(); if (p == 0) st.P0LP -= v; else st.P1LP -= v; }
                            else if (mType == MSG_RECOVER) { byte p = br.ReadByte(); int v = br.ReadInt32(); if (p == 0) st.P0LP += v; else st.P1LP += v; }
                            else if (mType == MSG_LPUPDATE) { byte p = br.ReadByte(); int v = br.ReadInt32(); if (p == 0) st.P0LP = v; else st.P1LP = v; }
                            else if (mType == MSG_SELECT_PLACE || mType == MSG_SELECT_DISFIELD)
                            {
                                byte pid = br.ReadByte(), cnt = br.ReadByte(); uint fl = br.ReadUInt32();
                                string ac = pid == 0 ? st.LastActCardP0 : st.LastActCardP1;
                                string at = pid == 0 ? st.LastActTypeP0 : st.LastActTypeP1;
                                byte[] r = PickPlace(pid, cnt, fl, duel, ac, at);
                                OCG_DuelSetResponse(duel, r, (uint)r.Length);
                                responded = true;
                            }
                            else if (mType == MSG_SELECT_POSITION)
                            {
                                byte pid = br.ReadByte(); br.ReadUInt32(); byte pos = br.ReadByte();
                                int pick = (pos & (byte)POS_FACEUP_ATTACK) != 0 ? (int)POS_FACEUP_ATTACK : ((pos & (byte)POS_FACEUP_DEFENSE) != 0 ? (int)POS_FACEUP_DEFENSE : 1);
                                OCG_DuelSetResponse(duel, Int32Bytes(pick), 4); responded = true;
                            }
                            else if (mType == MSG_SELECT_COUNTER)
                            {
                                byte pid = br.ReadByte(); br.ReadUInt16(); ushort cnt = br.ReadUInt16(); ushort ccnt = br.ReadUInt16();
                                long remBytes = ms.Length - ms.Position;
                                bool is32Seq = (ccnt > 0 && remBytes >= ccnt * 12);
                                var availCnt = new ushort[ccnt];
                                for (int i = 0; i < ccnt; i++)
                                {
                                    br.ReadUInt32(); br.ReadByte(); br.ReadByte();
                                    if (is32Seq) br.ReadUInt32(); else br.ReadByte();
                                    availCnt[i] = br.ReadUInt16();
                                }
                                var alloc = new ushort[ccnt]; int rem = cnt;
                                for (int i = 0; i < ccnt && rem > 0; i++) { int t = Math.Min(rem, availCnt[i]); alloc[i] = (ushort)t; rem -= t; }
                                byte[] r = new byte[Math.Max(2, ccnt * 2)];
                                for (int i = 0; i < ccnt; i++) { r[i * 2] = (byte)(alloc[i] & 0xff); r[i * 2 + 1] = (byte)((alloc[i] >> 8) & 0xff); }
                                OCG_DuelSetResponse(duel, r, (uint)r.Length); responded = true;
                            }
                            else if (mType == MSG_SORT_CARD) { OCG_DuelSetResponse(duel, new byte[] { 0xFF }, 1); responded = true; }
                            else if (mType == MSG_ANNOUNCE_RACE || mType == MSG_ANNOUNCE_ATTRIB)
                            {
                                br.ReadByte(); br.ReadByte(); uint av = br.ReadUInt32(); uint bit = 1;
                                while (bit != 0 && (av & bit) == 0) bit <<= 1;
                                OCG_DuelSetResponse(duel, BitConverter.GetBytes(bit), 4); responded = true;
                            }
                            else if (mType == MSG_ANNOUNCE_CARD)
                            {
                                byte pid = ms.Position < ms.Length ? br.ReadByte() : (byte)0;
                                long rem = ms.Length - ms.Position;
                                uint cnt = 0;
                                if (rem >= 4 && ((rem - 4) % 8 == 0)) cnt = br.ReadUInt32();
                                else if (rem >= 1 && ((rem - 1) % 8 == 0)) cnt = br.ReadByte();
                                uint maxOps = (uint)Math.Max(0L, (ms.Length - ms.Position) / 8);
                                if (cnt > maxOps) cnt = maxOps;
                                var ops = new ulong[cnt];
                                for (uint i = 0; i < cnt; i++) ops[i] = br.ReadUInt64();
                                uint code = PickAnnouncedCard(pid > 1 ? (byte)0 : pid, ops, st, players);
                                OCG_DuelSetResponse(duel, BitConverter.GetBytes(code), 4); responded = true;
                            }
                            else if (mType == MSG_SELECT_BATTLECMD)
                            {
                                st.PendingAttackerAtk = 0;
                                byte pid = br.ReadByte();
                                uint actCnt = br.ReadUInt32();
                                var bActs = new List<CardRef>((int)actCnt);
                                for (uint i = 0; i < actCnt; i++)
                                {
                                    uint code = br.ReadUInt32(); byte con = br.ReadByte(), loc = br.ReadByte();
                                    uint seq = br.ReadUInt32(); br.ReadUInt64(); br.ReadByte();
                                    bActs.Add(new CardRef { Index = (int)i, Con = con, Code = code, Loc = loc, Seq = seq, Name = CardName(code) });
                                }
                                uint atkCnt = br.ReadUInt32();
                                var atks = new List<CardRef>((int)atkCnt);
                                for (uint i = 0; i < atkCnt; i++)
                                {
                                    uint code = br.ReadUInt32(); byte con = br.ReadByte(), loc = br.ReadByte();
                                    uint seq = br.ReadByte(); br.ReadByte();
                                    atks.Add(new CardRef { Index = (int)i, Con = con, Code = code, Loc = loc, Seq = seq, Name = CardName(code) });
                                }
                                byte toM2 = br.ReadByte(); br.ReadByte();
                                prompt = new Prompt { Type = MSG_SELECT_BATTLECMD, Player = pid, Attacks = atks, Activates = bActs, CanMain2 = toM2 != 0 };
                            }
                            else if (mType == MSG_SELECT_IDLECMD)
                            {
                                st.PendingAttackerAtk = 0;
                                byte pid = br.ReadByte();
                                Func<bool, List<CardRef>> readList = delegate(bool isPos)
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
                                    uint seq = br.ReadUInt32(); ulong desc = br.ReadUInt64(); br.ReadByte();
                                    acts.Add(new CardRef { Index = (int)i, Con = con, Code = code, Loc = loc, Seq = seq, Desc = desc, Name = CardName(code) });
                                }
                                byte toBp = br.ReadByte(); br.ReadByte(); br.ReadByte();
                                prompt = new Prompt { Type = MSG_SELECT_IDLECMD, Player = pid, Summons = sums, SpSummons = sps, SSets = ssets, Activates = acts, CanBattle = toBp != 0 };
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
                                    uint seq = br.ReadUInt32(); br.ReadUInt32(); ulong desc = br.ReadUInt64(); br.ReadByte();
                                    ch.Add(new CardRef { Index = (int)i, Con = con, Code = code, Loc = loc, Seq = seq, Desc = desc, Name = CardName(code) });
                                }
                                if (Environment.GetEnvironmentVariable("ARENA_DIAG") == "1" && cnt > 0)
                                    Console.Error.WriteLine("[RAW_CHAIN] T=" + st.TurnNum + " pid=" + pid + " cnt=" + cnt + " forced=" + forced + " [" + string.Join(",", ch.Select(x => x.Name + "@" + x.Loc).ToArray()) + "]");
                                if (cnt == 0) { OCG_DuelSetResponse(duel, Int32Bytes(-1), 4); responded = true; }
                                else prompt = new Prompt { Type = MSG_SELECT_CHAIN, Player = pid, Forced = forced != 0, Chains = ch };
                            }
                            else if (mType == MSG_SELECT_EFFECTYN)
                            {
                                byte pid = br.ReadByte(); uint code = br.ReadUInt32();
                                br.ReadByte(); byte loc = br.ReadByte(); br.ReadUInt32(); br.ReadUInt32(); br.ReadUInt64();
                                prompt = new Prompt { Type = MSG_SELECT_EFFECTYN, Player = pid, SingleCode = code, SingleLoc = loc };
                            }
                            else if (mType == MSG_SELECT_YESNO)
                            {
                                byte pid = br.ReadByte(); br.ReadUInt64();
                                prompt = new Prompt { Type = MSG_SELECT_YESNO, Player = pid, Hint = lastHint };
                            }
                            else if (mType == MSG_SELECT_OPTION || mType == MSG_ANNOUNCE_NUMBER)
                            {
                                byte pid = br.ReadByte(); byte cnt = br.ReadByte();
                                var opts = new List<ulong>();
                                for (int i = 0; i < cnt; i++) opts.Add(br.ReadUInt64());
                                prompt = new Prompt { Type = mType, Player = pid, Options = opts, Hint = lastHint };
                            }
                            else if (mType == MSG_SELECT_CARD || mType == MSG_SELECT_TRIBUTE)
                            {
                                byte pid = br.ReadByte(), canc = br.ReadByte();
                                uint min = br.ReadUInt32(), max = br.ReadUInt32(), cnt = br.ReadUInt32();
                                var cs = new List<CardRef>((int)cnt);
                                for (uint i = 0; i < cnt; i++)
                                {
                                    uint code = br.ReadUInt32(); byte con = br.ReadByte(), loc = br.ReadByte();
                                    uint seq = br.ReadUInt32();
                                    if (mType == MSG_SELECT_TRIBUTE) br.ReadByte(); else br.ReadUInt32();
                                    cs.Add(new CardRef { Index = (int)i, Con = con, Code = code, Loc = loc, Seq = seq, Name = CardName(code) });
                                }
                                prompt = new Prompt { Type = mType, Player = pid, Cancelable = canc != 0, Min = min, Max = max, Hint = lastHint, Cards = cs };
                            }
                            else if (mType == MSG_SELECT_UNSELECT_CARD)
                            {
                                byte pid = br.ReadByte(), fin = br.ReadByte(), canc = br.ReadByte();
                                uint min = br.ReadUInt32(), max = br.ReadUInt32(), selCnt = br.ReadUInt32();
                                var sel = new List<CardRef>((int)selCnt);
                                for (uint i = 0; i < selCnt; i++)
                                {
                                    uint code = br.ReadUInt32(); byte con = br.ReadByte(), loc = br.ReadByte();
                                    uint seq = br.ReadUInt32(); br.ReadUInt32();
                                    sel.Add(new CardRef { Index = (int)i, Con = con, Code = code, Loc = loc, Seq = seq, Name = CardName(code) });
                                }
                                uint unselCnt = br.ReadUInt32();
                                for (uint i = 0; i < unselCnt; i++) { br.ReadUInt32(); br.ReadByte(); br.ReadByte(); br.ReadUInt32(); br.ReadUInt32(); }
                                prompt = new Prompt { Type = MSG_SELECT_UNSELECT_CARD, Player = pid, Finishable = fin != 0, Cancelable = canc != 0, Min = min, Max = max, Hint = lastHint, Cards = sel };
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
                                    uint code = br.ReadUInt32(); byte con = br.ReadByte(), loc = br.ReadByte();
                                    uint seq = br.ReadUInt32(); br.ReadUInt32(); uint sp = br.ReadUInt32();
                                    sel.Add(new CardRef { Index = (int)i, Con = con, Code = code, Loc = loc, Seq = seq, SumParam = sp, Name = CardName(code) });
                                }
                                prompt = new Prompt { Type = MSG_SELECT_SUM, Player = pid, TargetSum = acc, Min = min, Max = max, Must = must, Cards = sel };
                            }
                        }
                    }
                    catch (EndOfStreamException ex) { if (Environment.GetEnvironmentVariable("ARENA_DIAG") == "1") Console.Error.WriteLine("[EOS] mType=" + mType + " " + ex.Message); }
                    off = mEnd;
                }
            }
            if (prompt != null) return prompt;
            if (status == 0) return new Prompt { Type = MSG_WIN };
            if (status == 1 && !responded) return new Prompt { Type = MSG_RETRY };
        }
        return new Prompt { Type = MSG_WIN };
    }

    private static uint[] ShuffleDeck(uint[] src, Random rng)
    {
        var arr = (uint[])src.Clone();
        for (int i = arr.Length - 1; i > 0; i--)
        {
            int j = rng.Next(i + 1);
            uint tmp = arr[i]; arr[i] = arr[j]; arr[j] = tmp;
        }
        return arr;
    }

    private static void DealPlayerCards(IntPtr duel, byte team, PlayerCfg pc)
    {
        uint hSeq = 0;
        foreach (uint cid in pc.DrawOrderHand)
        {
            var nc = new OCG_NewCardInfo { team = team, duelist = 0, code = cid, con = team, loc = LOCATION_HAND, seq = hSeq++, pos = POS_FACEDOWN_DEFENSE };
            OCG_DuelNewCard(duel, ref nc);
        }
        uint dSeq = 0;
        foreach (uint cid in pc.ShuffledDeck)
        {
            var nc = new OCG_NewCardInfo { team = team, duelist = 0, code = cid, con = team, loc = LOCATION_DECK, seq = dSeq++, pos = POS_FACEDOWN_DEFENSE };
            OCG_DuelNewCard(duel, ref nc);
        }
        uint eSeq = 0;
        foreach (uint cid in pc.ExtraDeck)
        {
            var nc = new OCG_NewCardInfo { team = team, duelist = 0, code = cid, con = team, loc = LOCATION_EXTRA, seq = eSeq++, pos = POS_FACEDOWN_DEFENSE };
            OCG_DuelNewCard(duel, ref nc);
        }
    }

    private static void PrepareHandsAndDecks(PlayerCfg pc, Random rng)
    {
        if (pc.ExactHand != null && pc.ExactHand.Length > 0 && pc.ExactDeck != null)
        {
            pc.DrawOrderHand = pc.ExactHand;
            pc.ShuffledDeck = pc.ExactDeck;
            return;
        }
        var rem = new List<uint>(pc.MainDeck);
        var hand = new List<uint>();
        if (pc.FixedHand != null && pc.FixedHand.Length > 0)
        {
            foreach (uint cid in pc.FixedHand)
            {
                int idx = rem.IndexOf(cid);
                if (idx >= 0) { hand.Add(cid); rem.RemoveAt(idx); }
            }
        }
        var shuf = ShuffleDeck(rem.ToArray(), rng);
        int shufPos = 0;
        while (hand.Count < 5 && shufPos < shuf.Length) hand.Add(shuf[shufPos++]);
        pc.DrawOrderHand = hand.ToArray();
        var rest = new List<uint>();
        for (int i = shufPos; i < shuf.Length; i++) rest.Add(shuf[i]);
        pc.ShuffledDeck = rest.ToArray();
    }

    private static IntPtr CreateDuelInstance(PlayerCfg[] players, ulong seed)
    {
        var opts = new OCG_DuelOptions
        {
            seed0 = seed,
            seed1 = seed ^ 0x9E3779B97F4A7C15UL,
            seed2 = seed ^ 0xBF58476D1CE4E5B9UL,
            seed3 = seed ^ 0x94D049BB133111EBUL,
            flags = DUEL_TEST_MODE | DUEL_MODE_MR5,
            team1 = new OCG_Player { startingLP = 8000, startingDrawCount = 0, drawCountPerTurn = 1 },
            team2 = new OCG_Player { startingLP = 8000, startingDrawCount = 0, drawCountPerTurn = 1 },
            cardReader = Marshal.GetFunctionPointerForDelegate(_cardReaderDel),
            cardReaderDone = Marshal.GetFunctionPointerForDelegate(_cardReaderDoneDel),
            scriptReader = Marshal.GetFunctionPointerForDelegate(_scriptReaderDel),
            logHandler = Marshal.GetFunctionPointerForDelegate(_logHandlerDel),
            enableUnsafeLibraries = 0
        };
        IntPtr duel;
        int ok = OCG_CreateDuel(out duel, ref opts);
        if (ok != 0 || duel == IntPtr.Zero) throw new Exception("OCG_CreateDuel failed: " + ok);
        OnReadScript(IntPtr.Zero, duel, "constant.lua");
        byte[] compatShim = System.Text.Encoding.UTF8.GetBytes("if Duel and not Duel.GetReasonEffect then Duel.GetReasonEffect=function() return nil end end\nif Duel and not Duel.GetReasonPlayer then Duel.GetReasonPlayer=function() return 0 end end\n");
        OCG_LoadScript(duel, compatShim, (uint)compatShim.Length, "arena_compat_shim.lua");
        OnReadScript(IntPtr.Zero, duel, "utility.lua");
        DealPlayerCards(duel, 0, players[0]);
        DealPlayerCards(duel, 1, players[1]);
        OCG_StartDuel(duel);
        return duel;
    }

    private static void SendAndRecord(IntPtr duel, DuelState st, byte[] resp)
    {
        if (!st.ForceReplay) st.Responses.Add(resp);
        OCG_DuelSetResponse(duel, resp, (uint)resp.Length);
    }

    private static byte[] ChooseActiveIdle(IntPtr duel, DuelState st, PlayerCfg[] players, Prompt p, Random rng)
    {
        byte me = p.Player;
        byte opp = (byte)(1 - me);
        var pc = players[me];
        var other = players[opp];
        if (st.MacroStepsThisTurn[me] >= 48)
        {
            if (p.CanBattle && st.TurnNum >= 2) return Int32Bytes(6);
            return Int32Bytes(7);
        }
        var b = GetBoard(duel, me);
        var cands = new List<Tuple<int, string, uint, uint, string>>();
        foreach (var sp in p.SpSummons)
        {
            if (pc.Handtraps.Contains(sp.Name) && sp.Loc == LOCATION_HAND) continue;
            CardEntry spCe;
            _cards.TryGetValue(sp.Code, out spCe);
            string spType = (spCe != null && (spCe.Type & TYPE_LINK) != 0) ? "LINK"
                : ((spCe != null && (spCe.Type & TYPE_PENDULUM) != 0 && sp.Loc == LOCATION_HAND) ? "PENDULUM" : "SP");
            cands.Add(Tuple.Create((sp.Index << 16) | 1, spType, sp.Code, sp.Loc, sp.Name));
        }
        foreach (var sm in p.Summons)
        {
            if (pc.Handtraps.Contains(sm.Name) && b.MZone.Count == 0 && !b.Extra.Any(e => (e.Type & TYPE_LINK) != 0)) continue;
            cands.Add(Tuple.Create((sm.Index << 16) | 0, "NS", sm.Code, sm.Loc, sm.Name));
        }
        foreach (var act in p.Activates)
        {
            if (pc.Handtraps.Contains(act.Name) && act.Loc == LOCATION_HAND) continue;
            if (pc.OppTurnOnly.Contains(act.Name)) continue;
            cands.Add(Tuple.Create((act.Index << 16) | 5, act.Desc == 1160 ? "SCALE" : "ACT", act.Code, act.Loc, act.Name));
        }
        foreach (var ss in p.SSets)
        {
            if (!pc.Settable.ContainsKey(ss.Name)) continue;
            cands.Add(Tuple.Create((ss.Index << 16) | 4, "SET", ss.Code, ss.Loc, ss.Name));
        }
        if (p.CanBattle && st.TurnNum >= 2 && b.MZone.Any(m => (m.Pos & POS_FACEUP_ATTACK) != 0 && m.Attack > 0))
            cands.Add(Tuple.Create(6, "BP", 0u, 0u, "ENTER_BP"));
        cands.Add(Tuple.Create(7, "END", 0u, 0u, "END_PHASE"));

        if (cands.Count == 1) return Int32Bytes(cands[0].Item1);

        AzModelV3 model = (st.TurnNum == 1 && pc.G1Model != null) ? pc.G1Model : (pc.G2Model != null ? pc.G2Model : pc.G1Model);
        float[] nnLogits = null;
        if (model != null)
        {
            float[] sVec = EncodeState(model.InputDim, b, st, me, pc, other, 0u, 0, p.CanBattle);
            var afs = new float[cands.Count][];
            for (int i = 0; i < cands.Count; i++)
                afs[i] = EncodeActiveActionV3(cands[i].Item2, cands[i].Item3, cands[i].Item4, cands[i].Item5, b, pc, other, cands[i].Item2 == "BP", cands[i].Item2 == "END");
            float v;
            nnLogits = ForwardLogitsV3(model, sVec, afs, out v);
        }

        int totAtk = 0, myMaxAtk = 0;
        foreach (var m in b.MZone) if ((m.Pos & POS_FACEUP_ATTACK) != 0 && m.Attack > 0) { totAtk += m.Attack; if (m.Attack > myMaxAtk) myMaxAtk = m.Attack; }
        int oppMaxStat = 0, oppMinStat = 99999, oppTotAtk = 0;
        foreach (var om in b.OppMZone)
        {
            bool fd = (om.Pos & POS_FACEUP) == 0;
            int stVal = fd ? 1500 : (((om.Pos & POS_FACEUP_DEFENSE) != 0) ? om.Defense : om.Attack);
            if (stVal > oppMaxStat) oppMaxStat = stVal;
            if (stVal < oppMinStat) oppMinStat = stVal;
            if (!fd && om.Attack > 0) oppTotAtk += om.Attack;
        }
        if (oppMinStat == 99999) oppMinStat = 0;
        int oppLp = me == 0 ? st.P1LP : st.P0LP;
        bool hasProbableLethal = (b.OppMZone.Count == 0 && totAtk >= oppLp) ||
            (b.OppMZone.Count > 0 && myMaxAtk >= oppMaxStat && b.MZone.Count >= b.OppMZone.Count + 1 && (totAtk - oppTotAtk) >= oppLp);
        int ownInts; double ownBoardSc;
        EvaluatePlayerBoard(b, pc, out ownInts, out ownBoardSc);
        bool inPlanExplore = (st.PlanningForPlayer == me && st.PlanTemp > 0.01);

        double bestScore = -1e9;
        int bestIdx = cands.Count - 1;
        var scores = new double[cands.Count];
        for (int i = 0; i < cands.Count; i++)
        {
            var c = cands[i];
            double s = 0.0;
            if (c.Item2 == "END")
            {
                if (inPlanExplore && st.MacroStepsThisTurn[me] >= 2)
                    s = (st.TurnNum == 1 && ownInts >= 2) ? 0.65 : 0.20;
                else if (st.TurnNum == 1 && ownInts >= 3 && st.MacroStepsThisTurn[me] >= 4)
                    s = 0.95;
                else
                    s = -0.75;
            }
            else if (c.Item2 == "BP")
            {
                if (hasProbableLethal) s = 2.60;
                else if (inPlanExplore && totAtk > 0) s = 0.60;
                else s = (st.MacroStepsThisTurn[me] >= 18 && (b.OppMZone.Count == 0 || myMaxAtk >= oppMinStat)) ? 0.35 : -0.15;
            }
            else
            {
                double br = GetBridgeScore(pc, other, c.Item5);
                s = 0.55 + br * 0.90;
                if (c.Item2 == "SET") s = (st.CurrentPhase == PHASE_MAIN2 || st.MacroStepsThisTurn[me] >= 6 || (st.TurnNum == 1 && ownInts >= 2)) ? 1.25 : 0.35;
                if (pc.TurnLocks.Contains(c.Item5)) s -= (cands.Count > 2 ? 1.25 : 0.45);
                if (pc.Bosses.ContainsKey(c.Item5)) s += 0.35;
            }
            if (nnLogits != null) s += nnLogits[i] * 0.85;
            if (pc.ExploreEps > 0.0 && st.PlanningForPlayer < 0 && c.Item2 != "BP" && c.Item2 != "END") s += (rng.NextDouble() - 0.5) * pc.ExploreEps;
            scores[i] = s;
            if (s > bestScore) { bestScore = s; bestIdx = i; }
        }
        if (inPlanExplore && cands.Count > 1)
        {
            var fScores = new float[scores.Length];
            for (int i = 0; i < scores.Length; i++) fScores[i] = (float)scores[i];
            bestIdx = PickSoftmax(fScores, rng, st.PlanTemp);
        }
        var chosen = cands[bestIdx];
        if (chosen.Item2 != "END" && chosen.Item2 != "BP")
        {
            st.MacroStepsThisTurn[me]++;
            st.LastTriggerCode = chosen.Item3;
            st.LastTriggerLoc = chosen.Item4;
            st.LastTriggerPlayer = me;
            if (me == 0) { st.LastActCardP0 = chosen.Item5; st.LastActTypeP0 = chosen.Item2; }
            else { st.LastActCardP1 = chosen.Item5; st.LastActTypeP1 = chosen.Item2; }
        }
        if (Environment.GetEnvironmentVariable("ARENA_DIAG") == "1" && st.PlanningForPlayer < 0)
            Console.Error.WriteLine("[IDLE] T=" + st.TurnNum + " me=" + me + " pick=" + chosen.Item2 + ":" + chosen.Item5 + " (sums=" + p.Summons.Count + " sps=" + p.SpSummons.Count + " acts=" + p.Activates.Count + " sets=" + p.SSets.Count + ")");
        return Int32Bytes(chosen.Item1);
    }

    private static byte[] ChooseBattleCmd(IntPtr duel, DuelState st, Prompt p)
    {
        byte me = p.Player;
        if (p.Attacks.Count == 0 || st.AttackCount >= 10) return Int32Bytes(p.CanMain2 ? 2 : 3);
        var b = GetBoard(duel, me);
        int bestAtkIdx = -1;
        int bestScore = -1;
        foreach (var atk in p.Attacks)
        {
            var mz = b.MZone.FirstOrDefault(m => m.Seq == (int)atk.Seq);
            int myAtk = mz != null ? mz.Attack : 0;
            if (myAtk <= 0) continue;
            if (b.OppMZone.Count == 0)
            {
                if (myAtk > bestScore) { bestScore = myAtk; bestAtkIdx = atk.Index; }
            }
            else
            {
                bool canKillAny = false;
                foreach (var om in b.OppMZone)
                {
                    if ((om.Pos & POS_FACEUP) == 0) { if (myAtk >= 1500) { canKillAny = true; break; } continue; }
                    int os = (om.Pos & POS_FACEUP_DEFENSE) != 0 ? om.Defense : om.Attack;
                    if (myAtk >= os) { canKillAny = true; break; }
                }
                if (canKillAny && myAtk > bestScore) { bestScore = myAtk; bestAtkIdx = atk.Index; }
            }
        }
        if (bestAtkIdx < 0) return Int32Bytes(p.CanMain2 ? 2 : 3);
        st.PendingAttackerAtk = bestScore;
        st.AttackCount++;
        return Int32Bytes((bestAtkIdx << 16) | 1);
    }

    private static byte[] ChooseReactiveChain(IntPtr duel, DuelState st, PlayerCfg[] players, Prompt p, Random rng)
    {
        byte me = p.Player;
        byte opp = (byte)(1 - me);
        var pc = players[me];
        var other = players[opp];
        bool isMyOwnTurn = (st.TurnNum % 2 == 1 ? (me == 0) : (me == 1));
        bool oppTriggered = (st.LastTriggerPlayer == opp);
        bool isPlanOpp = (st.PlanningForPlayer >= 0 && me != st.PlanningForPlayer);

        // Scripted own-turn chain match FIRST (fixes True Light / Maliss traps in Turn-1 combos!)
        if (st.PlanningForPlayer < 0 && st.ActiveScriptedStep != null && st.SubChainCursor < st.ActiveScriptedStep.SubChains.Count)
        {
            string wantCh = st.ActiveScriptedStep.SubChains[st.SubChainCursor];
            var chMatch = p.Chains.FirstOrDefault(c => string.Equals(c.Name, wantCh, StringComparison.OrdinalIgnoreCase));
            if (chMatch != null)
            {
                st.SubChainCursor++;
                st.CurrentChainLen++;
                st.LastTriggerCode = chMatch.Code;
                st.LastTriggerLoc = chMatch.Loc;
                st.LastTriggerPlayer = me;
                return Int32Bytes(chMatch.Index);
            }
        }

        // Prevent self-chain piling on opponent's turn (wait for CL2 interruption to resolve before chaining another!)
        if (!isMyOwnTurn && !p.Forced && st.CurrentChainLen > 0 && st.LastTriggerPlayer == me)
            return Int32Bytes(-1);

        bool oppFieldEmpty = false;
        if (!isMyOwnTurn && !p.Forced)
        {
            var oppChkBoard = GetBoard(duel, me);
            oppFieldEmpty = (oppChkBoard.OppMZone.Count == 0 && oppChkBoard.OppSZone.Count == 0);
        }

        // Filter candidates to legal proactive/reactive plays
        var valid = new List<CardRef>();
        bool hasSelfDrollCand = false;
        foreach (var ch in p.Chains)
        {
            // Strict Zero-Peeking during active player's turn planning: never peek/activate opp hidden hand!
            if (isPlanOpp && ch.Loc == LOCATION_HAND) continue;
            // Allow own-turn Self-Droll (Droll & Lock Bird / SearchLock) to counter opponent's active Maxx "C" / Mulcharmy
            bool isSelfDroll = isMyOwnTurn && st.DrawHtFired[opp] && (ch.Code == 94145021u || GetOppProfile(pc, ch.Code).SearchLock);
            // On own turn with no opp trigger, never waste handtraps, opp-turn traps, negates, or disruption bosses (except Self-Droll vs draw HT)
            if (!isSelfDroll && isMyOwnTurn && !oppTriggered && (pc.Handtraps.Contains(ch.Name) || pc.OppTurnOnly.Contains(ch.Name) || pc.DefNegates.Contains(ch.Name) || pc.Bosses.ContainsKey(ch.Name) || pc.Settable.ContainsKey(ch.Name))) continue;
            // In opp Draw/Standby Phase before any opp trigger, only allow Maxx C / Mulcharmy or Draw-Phase QPs
            if (!isMyOwnTurn && st.CurrentPhase < PHASE_MAIN1 && !oppTriggered && !_drawHtCodes.Contains(ch.Code) && !pc.DrawPhaseQP.Contains(ch.Name)) continue;
            // Prevent empty-field pure-removal self-pop suicide (e.g. Detonator/Drident firing with zero opponent field targets!)
            if (oppFieldEmpty && !pc.Handtraps.Contains(ch.Name) && !_drawHtCodes.Contains(ch.Code))
            {
                var cProf = GetOppProfile(pc, ch.Code);
                bool pureFieldRemoval = (cProf.TargetedRemoval || cProf.NonTargetedRemoval) &&
                    !cProf.OmniNegate && !cProf.MonsterNegate && !cProf.SpellTrapNegate &&
                    !cProf.GyDisruption && !cProf.QuickTagOut;
                if (pureFieldRemoval) continue;
            }
            if (st.FiredCards[me].Contains(ch.Name) && ch.Loc != LOCATION_MZONE) continue;
            if (isSelfDroll) hasSelfDrollCand = true;
            valid.Add(ch);
        }
        if (Environment.GetEnvironmentVariable("ARENA_DIAG") == "1" && st.PlanningForPlayer < 0)
            Console.Error.WriteLine("[CH] T=" + st.TurnNum + " ph=" + st.CurrentPhase + " me=" + me + " myTurn=" + isMyOwnTurn + " oppTrig=" + oppTriggered + " lastP=" + st.LastTriggerPlayer + " forced=" + p.Forced + " raw=" + p.Chains.Count + " valid=" + valid.Count + " [" + string.Join(",", p.Chains.Select(x => x.Name).ToArray()) + "]");
        if (valid.Count == 0) return Int32Bytes(p.Forced ? 0 : -1);

        // Auto-chain forced or self-combo triggers without polluting reactive samples (exclude Self-Droll so it uses reactive policy/forks)
        if (p.Forced || (isMyOwnTurn && !oppTriggered && !hasSelfDrollCand))
        {
            var c0 = valid[0];
            st.CurrentChainLen++;
            st.LastTriggerCode = c0.Code;
            st.LastTriggerLoc = c0.Loc;
            st.LastTriggerPlayer = me;
            return Int32Bytes(c0.Index);
        }

        // Reactive decision vs opponent! (Fallback to last resolved opp trigger for post-chain windows like Droll)
        uint effTrigCode = st.LastTriggerCode != 0 ? st.LastTriggerCode : st.LastResolvedCodeByPlayer[opp];
        uint effTrigLoc = st.LastTriggerLoc != 0 ? st.LastTriggerLoc : st.LastResolvedLocByPlayer[opp];
        var b = GetBoard(duel, me);
        int ownInts; double ownSc;
        EvaluatePlayerBoard(b, pc, out ownInts, out ownSc);
        int K = valid.Count + 1;
        var afs = new float[K][];
        afs[0] = EncodeReactAction(true, null, pc, other, effTrigCode, st.TurnSummonCount);
        for (int i = 0; i < valid.Count; i++)
            afs[i + 1] = EncodeReactAction(false, valid[i], pc, other, effTrigCode, st.TurnSummonCount);
        float[] sVec = EncodeState(REACT_STATE_DIM, b, st, me, pc, other, effTrigCode, ownInts, false, effTrigLoc);

        int chosenK = 0; // 0 = PASS
        string mode = pc.ReactMode;
        string effMode = isPlanOpp ? "chokepoint" : ((mode == "counterfactual") ? (pc.ReactModel != null ? "az" : "chokepoint") : mode);
        double eps = (st.IsCounterfactualFork || st.PlanningForPlayer >= 0) ? 0.0 : (pc.ExploreEps > 0.0 ? pc.ExploreEps : (mode == "counterfactual" ? 0.20 : 0.0));
        if (effMode == "greedy")
        {
            // "Hit the first thing": pick highest-priority legal response immediately
            int bestV = 0; double bestW = -1.0;
            for (int i = 0; i < valid.Count; i++)
            {
                double w = _drawHtCodes.Contains(valid[i].Code) ? 3.0 : (pc.DefNegates.Contains(valid[i].Name) ? 2.5 : (pc.Handtraps.Contains(valid[i].Name) ? 2.0 : 1.5));
                if (w > bestW) { bestW = w; bestV = i; }
            }
            chosenK = bestV + 1;
        }
        else if (effMode == "chokepoint")
        {
            if (isMyOwnTurn && !oppTriggered && hasSelfDrollCand)
            {
                int sdIdx = valid.FindIndex(c => c.Code == 94145021u || GetOppProfile(pc, c.Code).SearchLock);
                chosenK = (sdIdx >= 0 && st.MacroStepsThisTurn[me] >= 2) ? (sdIdx + 1) : 0;
            }
            else
            {
                string trigName = effTrigCode != 0 ? CardName(effTrigCode) : "";
                CardEntry tce = null;
                if (effTrigCode != 0) _cards.TryGetValue(effTrigCode, out tce);
                bool trigIsEx = tce != null && (tce.Type & (TYPE_FUSION | TYPE_SYNCHRO | TYPE_XYZ | TYPE_LINK)) != 0;
                bool trigIsChoke = !string.IsNullOrEmpty(trigName) && (other.Chokepoints.Contains(trigName) || other.DeckEdSummoners.Contains(trigName) || trigIsEx);
                int drawIdx = valid.FindIndex(c => _drawHtCodes.Contains(c.Code));
                if (drawIdx >= 0 && !st.DrawHtFired[me]) chosenK = drawIdx + 1;
                else if (trigIsChoke || st.TurnSummonCount >= 3 || st.CurrentPhase >= PHASE_MAIN2)
                {
                    int bestV = 0; double bestW = -1.0;
                    for (int i = 0; i < valid.Count; i++)
                    {
                        if (_drawHtCodes.Contains(valid[i].Code) && st.DrawHtFired[me]) continue;
                        double w = pc.DefNegates.Contains(valid[i].Name) ? 2.5 : (pc.Handtraps.Contains(valid[i].Name) ? 2.0 : 1.5);
                        if (w > bestW) { bestW = w; bestV = i; }
                    }
                    chosenK = bestV + 1;
                }
                else chosenK = 0;
            }
            if (!st.IsCounterfactualFork && eps > 0.0 && rng.NextDouble() < eps)
            {
                chosenK = (chosenK == 0 ? (1 + rng.Next(valid.Count)) : 0);
            }
        }
        else if (effMode == "az" && pc.ReactModel != null)
        {
            float v;
            var logits = ForwardLogitsV3(pc.ReactModel, sVec, afs, out v);
            chosenK = PickSoftmax(logits, rng, st.IsCounterfactualFork ? 0.0 : eps);
        }
        else
        {
            chosenK = valid.Count > 0 ? 1 : 0;
        }

        if (!st.IsCounterfactualFork && st.PlanningForPlayer < 0 && !st.ForceReplay && st.ExportReactSamples && st.ReactChoices.Count < 16)
        {
            var cResps = new int[K];
            var cNames = new string[K];
            var cCodes = new uint[K];
            cResps[0] = -1;
            cNames[0] = "PASS";
            cCodes[0] = 0u;
            for (int i = 0; i < valid.Count; i++)
            {
                cResps[i + 1] = valid[i].Index;
                cNames[i + 1] = valid[i].Name;
                cCodes[i + 1] = valid[i].Code;
            }
            st.ReactChoices.Add(new RecordedChoice
            {
                Player = me,
                PromptType = MSG_SELECT_CHAIN,
                PrefixLen = st.Responses.Count,
                CandRespIndices = cResps,
                CandNames = cNames,
                CandCodes = cCodes,
                StateVec = sVec,
                ActFeats = afs,
                NumOptions = K,
                ChosenK = chosenK,
                TriggerCode = effTrigCode,
                TriggerLoc = effTrigLoc,
                TurnNum = st.TurnNum,
                SnapFiredP0 = new List<string>(st.FiredCards[0]),
                SnapFiredP1 = new List<string>(st.FiredCards[1]),
                SnapDrawHt0 = st.DrawHtFired[0],
                SnapDrawHt1 = st.DrawHtFired[1],
                SnapMacro0 = st.MacroStepsThisTurn[0],
                SnapMacro1 = st.MacroStepsThisTurn[1],
                SnapT1Cursor = st.T1PlanCursor,
                SnapT2Cursor = st.T2PlanCursor,
                SnapT3Cursor = st.T3PlanCursor,
                SnapT1Failed = st.T1PlanFailed,
                SnapT2Failed = st.T2PlanFailed,
                SnapT3Failed = st.T3PlanFailed,
                SnapLastResCode0 = st.LastResolvedCodeByPlayer[0],
                SnapLastResCode1 = st.LastResolvedCodeByPlayer[1],
                SnapLastResLoc0 = st.LastResolvedLocByPlayer[0],
                SnapLastResLoc1 = st.LastResolvedLocByPlayer[1]
            });
        }

        if (chosenK > 0)
        {
            var picked = valid[chosenK - 1];
            st.FiredCards[me].Add(picked.Name);
            st.CurrentChainLen++;
            st.LastTriggerCode = picked.Code;
            st.LastTriggerLoc = picked.Loc;
            st.LastTriggerPlayer = me;
            if (_drawHtCodes.Contains(picked.Code)) st.DrawHtFired[me] = true;
            if (me == 1 && st.TurnNum == 1) st.P1HandtrapsFired++;
            else if (me == 0 && st.TurnNum == 2) st.P0InterruptsFired++;
            else if (me == 1 && st.TurnNum >= 2) st.P1InterruptsFired++;
            else if (me == 0 && st.TurnNum >= 3) st.P0HandtrapsFired++;
            if (!st.IsCounterfactualFork && st.PlanningForPlayer < 0 && st.ActivePlan != null && st.ActivePlanPlayer >= 0 && me != st.ActivePlanPlayer)
                st.OppActedSincePlan = true;
            return Int32Bytes(picked.Index);
        }
        return Int32Bytes(-1);
    }

    private static byte[] ChooseSubPrompt(IntPtr duel, DuelState st, PlayerCfg[] players, Prompt p, Random rng)
    {
        byte me = p.Player;
        byte opp = (byte)(1 - me);
        var pc = players[me];
        var other = players[opp];

        if (p.Type == MSG_SELECT_EFFECTYN)
        {
            if (st.PlanningForPlayer >= 0 && me != st.PlanningForPlayer && p.SingleLoc == LOCATION_HAND)
                return Int32Bytes(0);
            string nm = CardName(p.SingleCode);
            bool isMyOwnTurn = (st.TurnNum % 2 == 1 ? (me == 0) : (me == 1));
            bool oppTriggered = (st.LastTriggerPlayer == opp);
            bool isPlanOpp = (st.PlanningForPlayer >= 0 && me != st.PlanningForPlayer);
            int yn = 1;
            if (isMyOwnTurn && !oppTriggered)
            {
                yn = (pc.Handtraps.Contains(nm) || pc.OppTurnOnly.Contains(nm)) ? 0 : 1;
            }
            else if (pc.Handtraps.Contains(nm) || pc.OppTurnOnly.Contains(nm) || pc.Bosses.ContainsKey(nm) || pc.Settable.ContainsKey(nm) || pc.DefNegates.Contains(nm))
            {
                if (!isMyOwnTurn && !pc.Handtraps.Contains(nm) && !_drawHtCodes.Contains(p.SingleCode))
                {
                    var effB = GetBoard(duel, me);
                    if (effB.OppMZone.Count == 0 && effB.OppSZone.Count == 0)
                    {
                        var cProf = GetOppProfile(pc, p.SingleCode);
                        bool pureFieldRemoval = (cProf.TargetedRemoval || cProf.NonTargetedRemoval) &&
                            !cProf.OmniNegate && !cProf.MonsterNegate && !cProf.SpellTrapNegate &&
                            !cProf.GyDisruption && !cProf.QuickTagOut;
                        if (pureFieldRemoval) return Int32Bytes(0);
                    }
                }
                string mode = pc.ReactMode;
                string effMode = isPlanOpp ? "chokepoint" : ((mode == "counterfactual") ? (pc.ReactModel != null ? "az" : "chokepoint") : mode);
                uint effTrigCode = st.LastTriggerCode != 0 ? st.LastTriggerCode : st.LastResolvedCodeByPlayer[opp];
                uint effTrigLoc = st.LastTriggerLoc != 0 ? st.LastTriggerLoc : st.LastResolvedLocByPlayer[opp];
                if (effMode == "greedy") yn = 1;
                else if (effMode == "chokepoint")
                {
                    string trigName = effTrigCode != 0 ? CardName(effTrigCode) : "";
                    CardEntry tce = null;
                    if (effTrigCode != 0) _cards.TryGetValue(effTrigCode, out tce);
                    bool trigIsEx = tce != null && (tce.Type & (TYPE_FUSION | TYPE_SYNCHRO | TYPE_XYZ | TYPE_LINK)) != 0;
                    bool trigIsChoke = !string.IsNullOrEmpty(trigName) && (other.Chokepoints.Contains(trigName) || other.DeckEdSummoners.Contains(trigName) || trigIsEx);
                    yn = ((_drawHtCodes.Contains(p.SingleCode) && !st.DrawHtFired[me]) || trigIsChoke || st.TurnSummonCount >= 3 || st.CurrentPhase >= PHASE_MAIN2) ? 1 : 0;
                }
                else if (effMode == "az" && pc.ReactModel != null)
                {
                    var b = GetBoard(duel, me);
                    int ownInts; double ownSc;
                    EvaluatePlayerBoard(b, pc, out ownInts, out ownSc);
                    var synth = new CardRef { Code = p.SingleCode, Loc = p.SingleLoc, Name = nm };
                    var afs = new float[2][];
                    afs[0] = EncodeReactAction(true, null, pc, other, effTrigCode, st.TurnSummonCount);
                    afs[1] = EncodeReactAction(false, synth, pc, other, effTrigCode, st.TurnSummonCount);
                    float[] sVec = EncodeState(REACT_STATE_DIM, b, st, me, pc, other, effTrigCode, ownInts, false, effTrigLoc);
                    float v;
                    var logits = ForwardLogitsV3(pc.ReactModel, sVec, afs, out v);
                    yn = (logits[1] > logits[0]) ? 1 : 0;
                }
                else yn = 1;
            }
            if (yn == 1 && !st.ForceReplay)
            {
                st.FiredCards[me].Add(nm);
                if (_drawHtCodes.Contains(p.SingleCode)) st.DrawHtFired[me] = true;
                if (me == 1 && st.TurnNum == 1 && pc.Handtraps.Contains(nm)) st.P1HandtrapsFired++;
                else if (me == 0 && st.TurnNum == 2) st.P0InterruptsFired++;
                else if (me == 1 && st.TurnNum >= 2) st.P1InterruptsFired++;
                else if (me == 0 && st.TurnNum >= 3) st.P0HandtrapsFired++;
                if (!st.IsCounterfactualFork && st.PlanningForPlayer < 0 && st.ActivePlan != null && st.ActivePlanPlayer >= 0 && me != st.ActivePlanPlayer)
                    st.OppActedSincePlan = true;
            }
            return Int32Bytes(yn);
        }
        if (p.Type == MSG_SELECT_YESNO) return Int32Bytes(1);
        if (p.Type == MSG_SELECT_OPTION || p.Type == MSG_ANNOUNCE_NUMBER)
        {
            if (st.PlanningForPlayer < 0 && st.ActiveScriptedStep != null && st.SubOptCursor < st.ActiveScriptedStep.SubOptions.Count)
            {
                int spOpt = st.ActiveScriptedStep.SubOptions[st.SubOptCursor++];
                if (spOpt >= 0 && spOpt < p.Options.Count) return Int32Bytes(spOpt);
            }
            return Int32Bytes(p.Options.Count > 1 ? ((st.PlanningForPlayer < 0 || st.PlanTemp <= 0.01) ? 0 : rng.Next(p.Options.Count)) : 0);
        }
        if (p.Type == MSG_SELECT_CARD || p.Type == MSG_SELECT_TRIBUTE)
        {
            int take = Math.Max(1, Math.Min((int)p.Min, p.Cards.Count));
            if (st.PlanningForPlayer < 0 && st.ActiveScriptedStep != null && st.SubCardCursor < st.ActiveScriptedStep.SubCardNames.Count)
            {
                var matchedIdxs = new List<int>();
                var used = new HashSet<int>();
                int scan = st.SubCardCursor;
                while (matchedIdxs.Count < take && scan < st.ActiveScriptedStep.SubCardNames.Count)
                {
                    string want = st.ActiveScriptedStep.SubCardNames[scan];
                    var hit = p.Cards.FirstOrDefault(c => !used.Contains(c.Index) && string.Equals(c.Name, want, StringComparison.OrdinalIgnoreCase));
                    if (hit != null) { matchedIdxs.Add(hit.Index); used.Add(hit.Index); scan++; }
                    else break;
                }
                if (matchedIdxs.Count == take)
                {
                    st.SubCardCursor = scan;
                    return EncodeCardIndices(matchedIdxs);
                }
            }
            bool isHandDiscard = p.Cards.Count > 0 && p.Cards.All(c => c.Con == me && c.Loc == LOCATION_HAND) && (p.Hint == 501 || p.Hint == 504);
            bool isDeckMill = !isHandDiscard && p.Hint == 504 && p.Cards.Count > 0 && p.Cards.All(c => c.Loc == LOCATION_DECK);
            bool hasOppTargets = p.Cards.Any(c => c.Con == opp && (c.Loc == LOCATION_MZONE || c.Loc == LOCATION_SZONE || c.Loc == LOCATION_GRAVE));
            if (st.PendingAttackerAtk > 0 && hasOppTargets && p.Cards.All(c => c.Con == opp && c.Loc == LOCATION_MZONE))
            {
                int atkVal = st.PendingAttackerAtk;
                st.PendingAttackerAtk = 0;
                var bpB = GetBoard(duel, me);
                var battleRanked = p.Cards.OrderByDescending(c =>
                {
                    var zm = bpB.OppMZone.FirstOrDefault(m => m.Code == c.Code && m.Seq == (int)c.Seq);
                    bool fd = zm == null || (zm.Pos & POS_FACEUP) == 0;
                    int stVal = fd ? 1500 : (((zm.Pos & POS_FACEUP_DEFENSE) != 0) ? zm.Defense : zm.Attack);
                    bool canBeat = atkVal >= stVal;
                    var prof = GetOppProfile(pc, c.Code);
                    double tSc = (canBeat ? 50.0 : -50.0) + (fd ? 2.0 : prof.ThreatWeight * 4.0) + ((zm != null && (zm.Pos & POS_FACEUP_ATTACK) != 0) ? Math.Max(0, atkVal - stVal) / 400.0 : 0.0);
                    if (!fd && prof.FloatingTrigger) tSc -= 3.0;
                    return tSc;
                }).Take(take).Select(c => c.Index).ToList();
                return EncodeCardIndices(battleRanked);
            }
            bool isOwnFieldCost = !hasOppTargets && !isHandDiscard && !isDeckMill && p.Cards.Count > 0 && p.Cards.All(c => c.Con == me && (c.Loc == LOCATION_MZONE || c.Loc == LOCATION_SZONE));
            bool addJitter = (st.PlanningForPlayer == me && st.PlanTemp > 0.01 && !isHandDiscard && !hasOppTargets);
            var ranked = p.Cards.OrderByDescending(c =>
            {
                double sc;
                if (hasOppTargets && c.Con == opp) sc = 100.0 + (other.Bosses.ContainsKey(c.Name) ? 20.0 : 0.0);
                else if (isHandDiscard) sc = pc.Handtraps.Contains(c.Name) ? 10.0 : (1.0 - GetBridgeScore(pc, other, c.Name));
                else if (isDeckMill) { double gs; sc = pc.GyTargetScores.TryGetValue(c.Name, out gs) ? (gs * 5.0) : (pc.GyActive.Contains(c.Name) ? 4.0 : 0.5); }
                else if (isOwnFieldCost)
                {
                    sc = (st.FiredCards[me].Contains(c.Name) ? 1.5 : 0.0) - GetBridgeScore(pc, other, c.Name);
                    if (pc.Bosses.ContainsKey(c.Name)) sc -= 4.0;
                    if (pc.Settable.ContainsKey(c.Name)) sc -= 2.5;
                }
                else
                {
                    sc = GetBridgeScore(pc, other, c.Name);
                    if (c.Con == me && c.Loc == LOCATION_MZONE && pc.Bosses.ContainsKey(c.Name)) sc -= 2.5;
                    else if (pc.Bosses.ContainsKey(c.Name)) sc -= 0.4;
                }
                if (addJitter) sc += (rng.NextDouble() - 0.5) * st.PlanTemp * 1.2;
                return sc;
            }).Take(take).Select(c => c.Index).ToList();
            return EncodeCardIndices(ranked);
        }
        if (p.Type == MSG_SELECT_UNSELECT_CARD)
        {
            if (p.Cards.Count == 0) return EncodeUnselect(0, true);
            if (st.PlanningForPlayer < 0 && st.ActiveScriptedStep != null && st.SubCardCursor < st.ActiveScriptedStep.SubCardNames.Count)
            {
                string want = st.ActiveScriptedStep.SubCardNames[st.SubCardCursor];
                var hit = p.Cards.FirstOrDefault(c => string.Equals(c.Name, want, StringComparison.OrdinalIgnoreCase));
                if (hit != null)
                {
                    st.SubCardCursor++;
                    return EncodeUnselect(hit.Index, false);
                }
            }
            if (p.Finishable && p.Cards.All(c => c.Loc != LOCATION_DECK)) return EncodeUnselect(0, true);
            bool isOwnFieldMat = p.Cards.All(c => c.Con == me && (c.Loc == LOCATION_MZONE || c.Loc == LOCATION_SZONE));
            bool addJitter = (st.PlanningForPlayer == me && st.PlanTemp > 0.01);
            var best = p.Cards.OrderByDescending(c =>
            {
                double sc;
                if (isOwnFieldMat)
                {
                    sc = (st.FiredCards[me].Contains(c.Name) ? 1.5 : 0.0) - GetBridgeScore(pc, other, c.Name);
                    if (pc.Bosses.ContainsKey(c.Name)) sc -= 4.0;
                    if (pc.Settable.ContainsKey(c.Name)) sc -= 2.5;
                }
                else
                {
                    sc = (c.Con == opp ? 100.0 : 0.0) + GetBridgeScore(pc, other, c.Name);
                    if (c.Con == me && c.Loc == LOCATION_MZONE && pc.Bosses.ContainsKey(c.Name)) sc -= 2.5;
                    else if (c.Con == me && pc.Bosses.ContainsKey(c.Name)) sc -= 0.5;
                }
                if (addJitter) sc += (rng.NextDouble() - 0.5) * st.PlanTemp * 1.2;
                return sc;
            }).First();
            return EncodeUnselect(best.Index, false);
        }
        if (p.Type == MSG_SELECT_SUM)
        {
            int mustSum = 0; foreach (var m in p.Must) mustSum += (int)(m.SumParam & 0xffff);
            int need = (int)p.TargetSum - mustSum;
            List<int> sol = null;
            Action<int, List<int>, int> dfs = null;
            dfs = delegate(int start, List<int> chosen, int accSum)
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
            if (sol == null) return EncodeCardIndices(new List<int> { 0 });
            return EncodeCardIndices(sol);
        }
        return Int32Bytes(0);
    }

    private static double CalcPublicThreat(BoardState b, PlayerCfg pc)
    {
        double threat = 0.0;
        foreach (var m in b.OppMZone)
        {
            if ((m.Pos & POS_FACEUP) == 0) { threat += 0.35; continue; }
            var op = GetOppProfile(pc, m.Code);
            threat += op.ThreatWeight + Math.Max(0, m.Attack) / 5000.0;
        }
        foreach (var s in b.OppSZone)
        {
            if ((s.Pos & POS_FACEUP) == 0) { threat += 0.25; continue; }
            var op = GetOppProfile(pc, s.Code);
            threat += op.ThreatWeight * 0.7;
        }
        foreach (var g in b.OppGY)
        {
            var op = GetOppProfile(pc, g.Code);
            if (op.GyDisruption) threat += op.ThreatWeight * 0.5;
        }
        return threat;
    }

    private static double ScoreTurnPlan(BoardState b, DuelState st, byte me, PlayerCfg pc, int turnNum, int startOppLP, int startOppMZone, double startOppThreat, int steps)
    {
        int myLP = me == 0 ? st.P0LP : st.P1LP;
        int oppLP = me == 0 ? st.P1LP : st.P0LP;
        if (st.WinPlayer == me || oppLP <= 0) return 100.0 - steps * 0.02;
        if (st.WinPlayer == (1 - me) || myLP <= 0) return -100.0;
        int ownInts; double ownSc;
        EvaluatePlayerBoard(b, pc, out ownInts, out ownSc);
        int gyFollow = 0;
        foreach (var g in b.GY) if (pc.GyActive.Contains(g.Name) || pc.GyDisrupts.ContainsKey(g.Name)) gyFollow++;
        if (turnNum == 1)
        {
            bool emptyMZone = b.MZone.Count == 0;
            return ownSc * 2.5 + ownInts * 1.6 + b.Hand.Count * 0.25 + Math.Min(3, gyFollow) * 0.35 - (emptyMZone ? 2.0 : 0.0);
        }
        double endOppThreat = CalcPublicThreat(b, pc);
        bool cleared = (startOppMZone > 0 && b.OppMZone.Count == 0);
        return ((startOppLP - oppLP) / 700.0) + ((startOppThreat - endOppThreat) * 2.4) + (cleared ? 3.5 : 0.0) + ownSc * 1.35 + ownInts * 0.85 + b.Hand.Count * 0.25;
    }

    private static bool ValidatePlanResponse(Prompt p, byte[] resp)
    {
        if (resp == null || resp.Length == 0) return false;
        if (p.Type == MSG_SELECT_IDLECMD)
        {
            if (resp.Length < 4) return false;
            int cmd = BitConverter.ToInt32(resp, 0);
            int act = cmd & 0xffff;
            int idx = (cmd >> 16) & 0xffff;
            if (act == 7) return true;
            if (act == 6) return p.CanBattle;
            if (act == 0) return idx < p.Summons.Count;
            if (act == 1) return idx < p.SpSummons.Count;
            if (act == 4) return idx < p.SSets.Count;
            if (act == 5) return idx < p.Activates.Count;
            return false;
        }
        if (p.Type == MSG_SELECT_BATTLECMD)
        {
            if (resp.Length < 4) return false;
            int cmd = BitConverter.ToInt32(resp, 0);
            int act = cmd & 0xffff;
            int idx = (cmd >> 16) & 0xffff;
            if (act == 3) return true;
            if (act == 2) return p.CanMain2;
            if (act == 1) return idx < p.Attacks.Count;
            if (act == 0) return idx < p.Activates.Count;
            return false;
        }
        if (p.Type == MSG_SELECT_CARD || p.Type == MSG_SELECT_TRIBUTE)
        {
            if (resp.Length < 8) return false;
            uint cnt = BitConverter.ToUInt32(resp, 4);
            if (cnt < p.Min || cnt > p.Max || resp.Length != 8 + (int)cnt * 4) return false;
            for (int i = 0; i < (int)cnt; i++)
            {
                uint idx = BitConverter.ToUInt32(resp, 8 + i * 4);
                if (idx >= (uint)p.Cards.Count) return false;
            }
            return true;
        }
        if (p.Type == MSG_SELECT_UNSELECT_CARD)
        {
            if (resp.Length == 4) return BitConverter.ToInt32(resp, 0) == -1 && p.Finishable;
            if (resp.Length == 8)
            {
                int flag = BitConverter.ToInt32(resp, 0);
                int idx = BitConverter.ToInt32(resp, 4);
                return flag == 1 && idx >= 0 && idx < p.Cards.Count;
            }
            return false;
        }
        if (p.Type == MSG_SELECT_OPTION || p.Type == MSG_ANNOUNCE_NUMBER)
        {
            if (resp.Length != 4) return false;
            int idx = BitConverter.ToInt32(resp, 0);
            return idx >= 0 && idx < p.Options.Count;
        }
        if (p.Type == MSG_SELECT_EFFECTYN || p.Type == MSG_SELECT_YESNO)
        {
            if (resp.Length != 4) return false;
            int val = BitConverter.ToInt32(resp, 0);
            return val == 0 || val == 1;
        }
        if (p.Type == MSG_SELECT_SUM)
        {
            if (resp.Length < 8) return false;
            uint cnt = BitConverter.ToUInt32(resp, 4);
            if (cnt < p.Min || cnt > p.Max || resp.Length != 8 + (int)cnt * 4) return false;
            for (int i = 0; i < (int)cnt; i++)
            {
                uint idx = BitConverter.ToUInt32(resp, 8 + i * 4);
                if (idx >= (uint)p.Cards.Count) return false;
            }
            return true;
        }
        return false;
    }

    private static double RunSinglePlanRollout(
        PlayerCfg[] players, ulong seed, int maxTurns, byte me, int planTurnNum,
        int startOppLP, int startOppMZone, double startOppThreat,
        List<byte[]> replayPrefix, int restoreAtReplayEnd, RecordedChoice snap,
        double temp, int rSeed,
        out List<Tuple<int, byte[], int>> recPlan, out List<byte[]> fullResps)
    {
        var planRng = new Random(rSeed);
        var pst = new DuelState
        {
            MaxTurns = maxTurns,
            PlanningForPlayer = me,
            StopAfterTurn = planTurnNum,
            PlanTemp = temp,
            RecordedPlan = new List<Tuple<int, byte[], int>>(),
            ForceReplay = restoreAtReplayEnd > 0,
            ReplayPrefix = restoreAtReplayEnd > 0 ? replayPrefix : null,
            ReplayIdx = 0,
            RestoreAtReplayEnd = restoreAtReplayEnd,
            PlanStateSnap = snap
        };
        IntPtr pduel = CreateDuelInstance(players, seed);
        try
        {
            ulong phint = 0;
            Prompt pp = Advance(pduel, pst, players, ref phint);
            int pg = 0;
            while (pg++ < 220 && pp.Type != MSG_WIN && pp.Type != MSG_RETRY)
            {
                if (pst.ForceReplay && pst.ReplayPrefix != null && pst.ReplayIdx < pst.RestoreAtReplayEnd)
                {
                    byte[] preResp = pst.ReplayPrefix[pst.ReplayIdx++];
                    pst.Responses.Add(preResp);
                    OCG_DuelSetResponse(pduel, preResp, (uint)preResp.Length);
                    pp = Advance(pduel, pst, players, ref phint);
                    if (pst.ReplayIdx == pst.RestoreAtReplayEnd)
                    {
                        pst.ForceReplay = false;
                        pst.FiredCards[0] = new HashSet<string>(snap.SnapFiredP0, StringComparer.OrdinalIgnoreCase);
                        pst.FiredCards[1] = new HashSet<string>(snap.SnapFiredP1, StringComparer.OrdinalIgnoreCase);
                        pst.DrawHtFired[0] = snap.SnapDrawHt0;
                        pst.DrawHtFired[1] = snap.SnapDrawHt1;
                        pst.MacroStepsThisTurn[0] = snap.SnapMacro0;
                        pst.MacroStepsThisTurn[1] = snap.SnapMacro1;
                    }
                    continue;
                }
                if (pst.ForceReplay)
                {
                    pst.ForceReplay = false;
                    pst.FiredCards[0] = new HashSet<string>(snap.SnapFiredP0, StringComparer.OrdinalIgnoreCase);
                    pst.FiredCards[1] = new HashSet<string>(snap.SnapFiredP1, StringComparer.OrdinalIgnoreCase);
                    pst.DrawHtFired[0] = snap.SnapDrawHt0;
                    pst.DrawHtFired[1] = snap.SnapDrawHt1;
                    pst.MacroStepsThisTurn[0] = snap.SnapMacro0;
                    pst.MacroStepsThisTurn[1] = snap.SnapMacro1;
                }
                byte[] pr;
                if (pp.Type == MSG_SELECT_IDLECMD) pr = ChooseActiveIdle(pduel, pst, players, pp, planRng);
                else if (pp.Type == MSG_SELECT_BATTLECMD) pr = ChooseBattleCmd(pduel, pst, pp);
                else if (pp.Type == MSG_SELECT_CHAIN) pr = ChooseReactiveChain(pduel, pst, players, pp, planRng);
                else pr = ChooseSubPrompt(pduel, pst, players, pp, planRng);
                int rIdx = pst.Responses.Count;
                if (pp.Player == me && pp.Type != MSG_SELECT_CHAIN)
                    pst.RecordedPlan.Add(Tuple.Create(pp.Type, pr, rIdx));
                pst.Responses.Add(pr);
                OCG_DuelSetResponse(pduel, pr, (uint)pr.Length);
                pp = Advance(pduel, pst, players, ref phint);
            }
            var endBoard = GetBoard(pduel, me);
            recPlan = pst.RecordedPlan;
            fullResps = pst.Responses;
            return ScoreTurnPlan(endBoard, pst, me, players[me], planTurnNum, startOppLP, startOppMZone, startOppThreat, pst.MacroStepsThisTurn[me]);
        }
        finally
        {
            OCG_DestroyDuel(pduel);
        }
    }

    private static List<Tuple<int, byte[]>> PlanTurn(PlayerCfg[] players, ulong seed, DuelState liveSt, byte me, BoardState liveStartBoard)
    {
        if (liveSt.TurnNum >= 7) return null;
        int baseRollouts = players[me].ActiveRollouts;
        int nRoll = liveSt.IsCounterfactualFork ? Math.Max(4, baseRollouts / 2)
            : (liveSt.TurnNum == 1 ? baseRollouts
            : (liveSt.TurnNum == 2 ? baseRollouts : Math.Max(4, baseRollouts / 2)));
        if (liveSt.OppActedSincePlan) nRoll = Math.Max(4, nRoll / 2);
        int timeCapMs = 15000; // generous safety watchdog only (deterministic rollout count under load)
        int prefixLen = liveSt.Responses.Count;
        var prefixCopy = new List<byte[]>(liveSt.Responses);
        int planTurnNum = liveSt.TurnNum;
        int replanIdx = liveSt.ReplanCountThisTurn;
        int startOppLP = me == 0 ? liveSt.P1LP : liveSt.P0LP;
        int startOppMZone = liveStartBoard.OppMZone.Count;
        double startOppThreat = CalcPublicThreat(liveStartBoard, players[me]);

        var snap = new RecordedChoice
        {
            SnapFiredP0 = new List<string>(liveSt.FiredCards[0]),
            SnapFiredP1 = new List<string>(liveSt.FiredCards[1]),
            SnapDrawHt0 = liveSt.DrawHtFired[0],
            SnapDrawHt1 = liveSt.DrawHtFired[1],
            SnapMacro0 = liveSt.MacroStepsThisTurn[0],
            SnapMacro1 = liveSt.MacroStepsThisTurn[1]
        };

        var sw = Stopwatch.StartNew();
        double bestScore = -1e18;
        List<Tuple<int, byte[], int>> bestPlan = null;
        List<byte[]> bestResponses = null;

        // Stage 1: Root rollouts
        for (int r = 0; r < nRoll; r++)
        {
            if (r > 0 && sw.ElapsedMilliseconds >= timeCapMs) break;
            double temp = (r == 0) ? 0.0 : (r <= nRoll / 2 ? 0.65 : 1.10);
            int rSeed = (int)((seed ^ (ulong)(planTurnNum * 10007 + replanIdx * 997 + r * 31337)) & 0x7FFFFFFFUL);
            List<Tuple<int, byte[], int>> recPlan;
            List<byte[]> fullResps;
            double sc = RunSinglePlanRollout(players, seed, liveSt.MaxTurns, me, planTurnNum, startOppLP, startOppMZone, startOppThreat, prefixCopy, prefixLen, snap, temp, rSeed, out recPlan, out fullResps);
            if (sc > bestScore && recPlan != null && recPlan.Count > 0)
            {
                bestScore = sc;
                bestPlan = recPlan;
                bestResponses = fullResps;
                if (sc >= 95.0) break;
            }
        }

        // Stage 2: Turn-1 Midpoint Beam Refinement (zero Turn-1 prefix cost, big combo ceiling jump!)
        if (!liveSt.IsCounterfactualFork && planTurnNum == 1 && !liveSt.OppActedSincePlan && bestPlan != null && bestResponses != null && bestResponses.Count > prefixLen + 4)
        {
            int midRespLen = prefixLen + (bestResponses.Count - prefixLen) / 2;
            var prefixBeforeMid = new List<Tuple<int, byte[], int>>();
            int prefixIdleCount = snap.SnapMacro0;
            if (me == 1) prefixIdleCount = snap.SnapMacro1;
            foreach (var step in bestPlan)
            {
                if (step.Item3 < midRespLen)
                {
                    prefixBeforeMid.Add(step);
                    if (step.Item1 == MSG_SELECT_IDLECMD) prefixIdleCount++;
                }
            }
            var midSnap = new RecordedChoice
            {
                SnapFiredP0 = new List<string>(snap.SnapFiredP0),
                SnapFiredP1 = new List<string>(snap.SnapFiredP1),
                SnapDrawHt0 = snap.SnapDrawHt0,
                SnapDrawHt1 = snap.SnapDrawHt1,
                SnapMacro0 = me == 0 ? prefixIdleCount : snap.SnapMacro0,
                SnapMacro1 = me == 1 ? prefixIdleCount : snap.SnapMacro1
            };
            var midPrefix = bestResponses.Take(midRespLen).ToList();
            int nStage2 = Math.Max(6, baseRollouts);
            for (int r = 0; r < nStage2; r++)
            {
                if (sw.ElapsedMilliseconds >= timeCapMs) break;
                double temp = (r < nStage2 / 2) ? 0.70 : 1.05;
                int rSeed = (int)((seed ^ (ulong)(planTurnNum * 10007 + 777000 + r * 31337)) & 0x7FFFFFFFUL);
                List<Tuple<int, byte[], int>> s2Plan;
                List<byte[]> s2Resps;
                double sc = RunSinglePlanRollout(players, seed, liveSt.MaxTurns, me, planTurnNum, startOppLP, startOppMZone, startOppThreat, midPrefix, midRespLen, midSnap, temp, rSeed, out s2Plan, out s2Resps);
                if (sc > bestScore && s2Plan != null && s2Plan.Count > 0)
                {
                    bestScore = sc;
                    var stitched = new List<Tuple<int, byte[], int>>(prefixBeforeMid);
                    stitched.AddRange(s2Plan);
                    bestPlan = stitched;
                    if (sc >= 95.0) break;
                }
            }
        }

        if (bestPlan == null) return null;
        var outPlan = new List<Tuple<int, byte[]>>(bestPlan.Count);
        foreach (var step in bestPlan) outPlan.Add(Tuple.Create(step.Item1, step.Item2));
        return outPlan;
    }

    private static bool TryMatchScriptedStep(Prompt p, ScriptedPlanStep step, out int cmd, out string aType, out string aName, out uint aCode)
    {
        cmd = 0; aType = ""; aName = ""; aCode = 0u;
        if (step == null) return false;
        string st = step.ActionType ?? "";
        if (st == "STOP" || st == "END")
        {
            cmd = 7; aType = "END"; aName = "END_PHASE";
            return true;
        }
        if (st == "BP" || st == "ENTER_BP")
        {
            if (!p.CanBattle) return false;
            cmd = 6; aType = "BP"; aName = "ENTER_BP";
            return true;
        }
        if (st == "NS")
        {
            var m = p.Summons.FirstOrDefault(c => step.CardCode != 0 && c.Code == step.CardCode);
            if (m == null && !string.IsNullOrEmpty(step.CardName))
                m = p.Summons.FirstOrDefault(c => string.Equals(c.Name, step.CardName, StringComparison.OrdinalIgnoreCase));
            if (m == null) return false;
            cmd = (m.Index << 16) | 0; aType = "NS"; aName = m.Name; aCode = m.Code;
            return true;
        }
        if (st == "SET")
        {
            var m = p.SSets.FirstOrDefault(c => step.CardCode != 0 && c.Code == step.CardCode);
            if (m == null && !string.IsNullOrEmpty(step.CardName))
                m = p.SSets.FirstOrDefault(c => string.Equals(c.Name, step.CardName, StringComparison.OrdinalIgnoreCase));
            if (m == null) return false;
            cmd = (m.Index << 16) | 4; aType = "SET"; aName = m.Name; aCode = m.Code;
            return true;
        }
        if (st == "SP" || st == "LINK" || st == "SYNCHRO" || st == "XYZ" || st == "FUSION" || st == "SS" || st == "PENDULUM")
        {
            var m = p.SpSummons.FirstOrDefault(c => step.CardCode != 0 && c.Code == step.CardCode);
            if (m == null && !string.IsNullOrEmpty(step.CardName))
                m = p.SpSummons.FirstOrDefault(c => string.Equals(c.Name, step.CardName, StringComparison.OrdinalIgnoreCase));
            if (m == null) return false;
            CardEntry ce; _cards.TryGetValue(m.Code, out ce);
            aType = (ce != null && (ce.Type & TYPE_LINK) != 0) ? "LINK" : "SP";
            cmd = (m.Index << 16) | 1; aName = m.Name; aCode = m.Code;
            return true;
        }
        if (st == "ACT" || st == "DP_ACT" || st == "SCALE")
        {
            CardRef m = null;
            if (step.CardCode != 0 && step.Loc != 0)
                m = p.Activates.FirstOrDefault(c => c.Code == step.CardCode && c.Loc == step.Loc);
            if (m == null && step.CardCode != 0)
                m = p.Activates.FirstOrDefault(c => c.Code == step.CardCode);
            if (m == null && !string.IsNullOrEmpty(step.CardName) && step.Loc != 0)
                m = p.Activates.FirstOrDefault(c => c.Loc == step.Loc && string.Equals(c.Name, step.CardName, StringComparison.OrdinalIgnoreCase));
            if (m == null && !string.IsNullOrEmpty(step.CardName))
                m = p.Activates.FirstOrDefault(c => string.Equals(c.Name, step.CardName, StringComparison.OrdinalIgnoreCase));
            if (m == null) return false;
            cmd = (m.Index << 16) | 5; aType = st == "SCALE" ? "SCALE" : "ACT"; aName = m.Name; aCode = m.Code;
            return true;
        }
        return false;
    }

    private static double PlayOutDuel(PlayerCfg[] players, ulong seed, int maxTurns, bool isFork, bool exportReactSamples, List<byte[]> replayPrefix, int overrideIdx, byte[] overrideResp, RecordedChoice overrideSnap, int overrideCandK, out DuelState finalState)
    {
        return PlayOutDuelEx(players, seed, maxTurns, isFork, exportReactSamples, replayPrefix, overrideIdx, overrideResp, overrideSnap, overrideCandK, false, false, false, null, out finalState);
    }

    private static double PlayOutDuelEx(PlayerCfg[] players, ulong seed, int maxTurns, bool isFork, bool exportReactSamples, List<byte[]> replayPrefix, int overrideIdx, byte[] overrideResp, RecordedChoice overrideSnap, int overrideCandK, bool stopAtTurn2Start, bool stopAtTurn3Start, bool stopOnT1PlanBreak, List<byte[]> resumePrefix, out DuelState finalState)
    {
        var rng = new Random((int)(seed & 0x7FFFFFFFUL));
        bool isResume = (resumePrefix != null && resumePrefix.Count > 0);
        var st = new DuelState
        {
            MaxTurns = maxTurns,
            IsCounterfactualFork = isFork,
            ExportReactSamples = exportReactSamples,
            StopAtTurn2Start = stopAtTurn2Start,
            StopAtTurn3Start = stopAtTurn3Start,
            StopOnT1PlanBreak = stopOnT1PlanBreak,
            ForceReplay = isResume ? true : (replayPrefix != null),
            ReplayPrefix = isResume ? resumePrefix : replayPrefix,
            ReplayIdx = 0,
            OverrideAtIdx = isResume ? (resumePrefix.Count - 1) : overrideIdx,
            OverrideResp = isResume ? null : overrideResp,
            OverrideSnapshot = isResume ? null : overrideSnap,
            OverrideCandK = isResume ? -1 : overrideCandK,
            T1PlanStepsTotal = (players[0].T1Plan != null) ? players[0].T1Plan.Count : 0,
            T2PlanStepsTotal = (players[1].T2Plan != null) ? players[1].T2Plan.Count : 0,
            T3PlanStepsTotal = (players[0].T3Plan != null) ? players[0].T3Plan.Count : 0
        };
        IntPtr duel = CreateDuelInstance(players, seed);
        try
        {
            ulong hint = 0;
            Prompt p = Advance(duel, st, players, ref hint);
            int guard = 0;
            bool capturedT1 = false;
            while (guard++ < 1400 && p.Type != MSG_WIN && p.Type != MSG_RETRY)
            {
                if (!capturedT1 && st.TurnNum >= 2)
                {
                    capturedT1 = true;
                    var t1B = GetBoard(duel, 0);
                    int t1Int, t1FInt; double t1Sc, t1FSc;
                    EvaluatePlayerBoard(t1B, players[0], out t1Int, out t1Sc);
                    EvaluatePlayerBoardFieldOnly(t1B, players[0], out t1FInt, out t1FSc);
                    st.P0T1BoardInt = t1Int;
                    st.P0T1FieldInt = t1FInt;
                }
                if (st.StopAtTurn2Start && st.TurnNum == 2 && p.Type == MSG_SELECT_IDLECMD && p.Player == 1)
                {
                    st.StoppedAtTurn2Start = true;
                    break;
                }
                if (st.StopAtTurn3Start && st.TurnNum == 3 && p.Type == MSG_SELECT_IDLECMD && p.Player == 0)
                {
                    st.StoppedAtTurn3Start = true;
                    break;
                }
                byte[] resp;
                if (st.ForceReplay && st.ReplayPrefix != null && st.ReplayIdx <= st.OverrideAtIdx)
                {
                    if (st.ReplayIdx == st.OverrideAtIdx && st.OverrideResp != null)
                    {
                        if (st.OverrideSnapshot != null)
                        {
                            st.FiredCards[0] = new HashSet<string>(st.OverrideSnapshot.SnapFiredP0, StringComparer.OrdinalIgnoreCase);
                            st.FiredCards[1] = new HashSet<string>(st.OverrideSnapshot.SnapFiredP1, StringComparer.OrdinalIgnoreCase);
                            st.DrawHtFired[0] = st.OverrideSnapshot.SnapDrawHt0;
                            st.DrawHtFired[1] = st.OverrideSnapshot.SnapDrawHt1;
                            st.MacroStepsThisTurn[0] = st.OverrideSnapshot.SnapMacro0;
                            st.MacroStepsThisTurn[1] = st.OverrideSnapshot.SnapMacro1;
                            st.T1PlanCursor = st.OverrideSnapshot.SnapT1Cursor;
                            st.T2PlanCursor = st.OverrideSnapshot.SnapT2Cursor;
                            st.T3PlanCursor = st.OverrideSnapshot.SnapT3Cursor;
                            st.T1PlanFailed = st.OverrideSnapshot.SnapT1Failed;
                            st.T2PlanFailed = st.OverrideSnapshot.SnapT2Failed;
                            st.T3PlanFailed = st.OverrideSnapshot.SnapT3Failed;
                            st.LastResolvedCodeByPlayer[0] = st.OverrideSnapshot.SnapLastResCode0;
                            st.LastResolvedCodeByPlayer[1] = st.OverrideSnapshot.SnapLastResCode1;
                            st.LastResolvedLocByPlayer[0] = st.OverrideSnapshot.SnapLastResLoc0;
                            st.LastResolvedLocByPlayer[1] = st.OverrideSnapshot.SnapLastResLoc1;
                            if (st.OverrideCandK > 0 && st.OverrideCandK < st.OverrideSnapshot.CandNames.Length)
                            {
                                st.FiredCards[st.OverrideSnapshot.Player].Add(st.OverrideSnapshot.CandNames[st.OverrideCandK]);
                                if (_drawHtCodes.Contains(st.OverrideSnapshot.CandCodes[st.OverrideCandK]))
                                    st.DrawHtFired[st.OverrideSnapshot.Player] = true;
                            }
                        }
                        resp = st.OverrideResp;
                        st.ForceReplay = false;
                    }
                    else
                    {
                        resp = st.ReplayPrefix[st.ReplayIdx];
                        if (isResume) st.Responses.Add(resp);
                    }
                    st.ReplayIdx++;
                    if (isResume && st.ReplayIdx > st.OverrideAtIdx) st.ForceReplay = false;
                    OCG_DuelSetResponse(duel, resp, (uint)resp.Length);
                    p = Advance(duel, st, players, ref hint);
                    continue;
                }
                st.ForceReplay = false;
                if (Environment.GetEnvironmentVariable("ARENA_DIAG") == "1")
                    Console.Error.WriteLine("[PROMPT] T=" + st.TurnNum + " ph=" + st.CurrentPhase + " pType=" + p.Type + " pid=" + p.Player + " code=" + p.SingleCode + " cards=" + p.Cards.Count + " chains=" + p.Chains.Count);

                // Semantic Scripted Plan Execution (Turn 1 from real v4_5 MCTS; Turn 2 & Turn 3 from real v3_3 MCTS!)
                byte[] scriptedResp = null;
                if (st.PlanningForPlayer < 0 && p.Type == MSG_SELECT_IDLECMD)
                {
                    st.ActiveScriptedStep = null;
                    st.SubCardCursor = 0;
                    st.SubOptCursor = 0;
                    st.SubChainCursor = 0;
                    bool tryT1 = (st.TurnNum == 1 && p.Player == 0 && players[0].T1Plan != null && !st.T1PlanFailed);
                    bool tryT2 = (st.TurnNum == 2 && p.Player == 1 && players[1].T2Plan != null && !st.T2PlanFailed);
                    bool tryT3 = (st.TurnNum == 3 && p.Player == 0 && players[0].T3Plan != null && !st.T3PlanFailed);
                    if (tryT1 || tryT2 || tryT3)
                    {
                        var planList = tryT1 ? players[0].T1Plan : (tryT2 ? players[1].T2Plan : players[0].T3Plan);
                        int cur = tryT1 ? st.T1PlanCursor : (tryT2 ? st.T2PlanCursor : st.T3PlanCursor);
                        int matchedIdx = -1;
                        int mCmd = 0; string mType = "", mName = ""; uint mCode = 0u;
                        for (int look = 0; look <= 2 && cur + look < planList.Count; look++)
                        {
                            if (TryMatchScriptedStep(p, planList[cur + look], out mCmd, out mType, out mName, out mCode))
                            {
                                matchedIdx = cur + look;
                                break;
                            }
                        }
                        if (matchedIdx >= 0)
                        {
                            var ms = planList[matchedIdx];
                            st.ActiveScriptedStep = ms;
                            st.SubCardCursor = 0;
                            st.SubOptCursor = 0;
                            st.SubChainCursor = 0;
                            if (tryT1) { st.T1PlanCursor = matchedIdx + 1; st.T1PlanStepsMatched++; }
                            else if (tryT2) { st.T2PlanCursor = matchedIdx + 1; st.T2PlanStepsMatched++; }
                            else { st.T3PlanCursor = matchedIdx + 1; st.T3PlanStepsMatched++; }
                            if (mType != "END" && mType != "BP")
                            {
                                st.MacroStepsThisTurn[p.Player]++;
                                st.LastTriggerCode = mCode;
                                st.LastTriggerPlayer = p.Player;
                                if (p.Player == 0) { st.LastActCardP0 = mName; st.LastActTypeP0 = mType; }
                                else { st.LastActCardP1 = mName; st.LastActTypeP1 = mType; }
                            }
                            if (Environment.GetEnvironmentVariable("ARENA_DIAG") == "1")
                                Console.Error.WriteLine("[SCRIPT_IDLE] T=" + st.TurnNum + " me=" + p.Player + " pick=" + mType + ":" + mName + " (" + (matchedIdx + 1) + "/" + planList.Count + ")");
                            scriptedResp = Int32Bytes(mCmd);
                        }
                        else if (cur < planList.Count)
                        {
                            if (tryT1) st.T1PlanFailed = true;
                            else if (tryT2) st.T2PlanFailed = true;
                            else st.T3PlanFailed = true;
                        }
                    }
                    if (!st.IsCounterfactualFork && st.StopOnT1PlanBreak && st.TurnNum == 1 && p.Player == 0 && scriptedResp == null)
                    {
                        int nNonEnd = p.Summons.Count + p.SpSummons.Count + p.Activates.Count + p.SSets.Count;
                        if (nNonEnd > 0 && (st.T1PlanFailed || (st.P1HandtrapsFired > 0 && players[0].T1Plan != null && st.T1PlanCursor >= players[0].T1Plan.Count)))
                        {
                            st.StoppedOnT1PlanBreak = true;
                            break;
                        }
                    }
                }

                // Single-Turn Zero-Peeking Neural Rollout Planner (recovery / Turns 2-4 when no scripted plan active)
                if (scriptedResp == null && st.PlanningForPlayer < 0 && st.TurnNum <= 4 && p.Type == MSG_SELECT_IDLECMD && players[p.Player].ActiveRollouts > 0)
                {
                    int nActiveOpts = p.Summons.Count + p.SpSummons.Count + p.Activates.Count + p.SSets.Count;
                    bool needNewPlan = (st.ActivePlan == null || st.ActivePlanTurn != st.TurnNum || st.ActivePlanPlayer != p.Player);
                    bool needReplan = (st.OppActedSincePlan && st.TurnNum <= 2 && st.ReplanCountThisTurn < 1);
                    if (nActiveOpts >= 2 && (needNewPlan || needReplan))
                    {
                        if (needReplan && !needNewPlan) st.ReplanCountThisTurn++;
                        var liveBoard = GetBoard(duel, p.Player);
                        st.ActivePlan = PlanTurn(players, seed, st, p.Player, liveBoard);
                        st.ActivePlanTurn = st.TurnNum;
                        st.ActivePlanPlayer = p.Player;
                        st.ActivePlanCursor = 0;
                        st.OppActedSincePlan = false;
                    }
                }

                byte[] plannedResp = null;
                if (scriptedResp == null && st.PlanningForPlayer < 0 && p.Type != MSG_SELECT_CHAIN &&
                    st.ActivePlan != null && st.ActivePlanPlayer == p.Player && st.ActivePlanTurn == st.TurnNum &&
                    st.ActivePlanCursor < st.ActivePlan.Count && !st.OppActedSincePlan)
                {
                    var stepEntry = st.ActivePlan[st.ActivePlanCursor];
                    if (stepEntry.Item1 == p.Type && ValidatePlanResponse(p, stepEntry.Item2))
                    {
                        plannedResp = stepEntry.Item2;
                        st.ActivePlanCursor++;
                        if (p.Type == MSG_SELECT_IDLECMD)
                        {
                            int cmd = BitConverter.ToInt32(plannedResp, 0);
                            int act = cmd & 0xffff;
                            int idx = (cmd >> 16) & 0xffff;
                            string aName = "", aType = "";
                            uint aCode = 0u;
                            if (act == 0 && idx < p.Summons.Count) { aType = "NS"; aName = p.Summons[idx].Name; aCode = p.Summons[idx].Code; }
                            else if (act == 1 && idx < p.SpSummons.Count)
                            {
                                aCode = p.SpSummons[idx].Code; aName = p.SpSummons[idx].Name;
                                CardEntry pce; _cards.TryGetValue(aCode, out pce);
                                aType = (pce != null && (pce.Type & TYPE_LINK) != 0) ? "LINK" : "SP";
                            }
                            else if (act == 4 && idx < p.SSets.Count) { aType = "SET"; aName = p.SSets[idx].Name; aCode = p.SSets[idx].Code; }
                            else if (act == 5 && idx < p.Activates.Count) { aType = "ACT"; aName = p.Activates[idx].Name; aCode = p.Activates[idx].Code; }
                            if (aType != "")
                            {
                                st.MacroStepsThisTurn[p.Player]++;
                                st.LastTriggerCode = aCode;
                                st.LastTriggerPlayer = p.Player;
                                if (p.Player == 0) { st.LastActCardP0 = aName; st.LastActTypeP0 = aType; }
                                else { st.LastActCardP1 = aName; st.LastActTypeP1 = aType; }
                                if (Environment.GetEnvironmentVariable("ARENA_DIAG") == "1")
                                    Console.Error.WriteLine("[PLAN_IDLE] T=" + st.TurnNum + " me=" + p.Player + " pick=" + aType + ":" + aName);
                            }
                        }
                        else if (p.Type == MSG_SELECT_BATTLECMD)
                        {
                            int cmd = BitConverter.ToInt32(plannedResp, 0);
                            int act = cmd & 0xffff;
                            int idx = (cmd >> 16) & 0xffff;
                            if (act == 1 && idx < p.Attacks.Count)
                            {
                                var bpB = GetBoard(duel, p.Player);
                                var mz = bpB.MZone.FirstOrDefault(m => m.Seq == (int)p.Attacks[idx].Seq);
                                st.PendingAttackerAtk = mz != null ? mz.Attack : 0;
                                st.AttackCount++;
                            }
                        }
                    }
                    else
                    {
                        st.ActivePlan = null;
                    }
                }

                if (scriptedResp != null) resp = scriptedResp;
                else if (plannedResp != null) resp = plannedResp;
                else if (p.Type == MSG_SELECT_IDLECMD) resp = ChooseActiveIdle(duel, st, players, p, rng);
                else if (p.Type == MSG_SELECT_BATTLECMD) resp = ChooseBattleCmd(duel, st, p);
                else if (p.Type == MSG_SELECT_CHAIN) resp = ChooseReactiveChain(duel, st, players, p, rng);
                else resp = ChooseSubPrompt(duel, st, players, p, rng);
                if (st.StopOnT1PlanBreak && st.TurnNum == 1 && !st.ForceReplay && !st.IsCounterfactualFork && st.PlanningForPlayer < 0)
                {
                    if (p.Player == 0)
                    {
                        st.P0PrefixResps.Add(Convert.ToBase64String(resp));
                    }
                    else if (p.Player == 1)
                    {
                        int p0Idx = st.P0PrefixResps.Count;
                        if (p.Type == MSG_SELECT_CHAIN && resp.Length >= 4)
                        {
                            int chIdx = BitConverter.ToInt32(resp, 0);
                            if (chIdx >= 0 && chIdx < p.Chains.Count)
                            {
                                var ch = p.Chains[chIdx];
                                st.P1ChainActs.Add(new Dictionary<string, object> { { "p0Idx", p0Idx }, { "code", ch.Code } });
                                if (ch.Loc == LOCATION_HAND && st.P1PublicRevealedCodes.Count < 5)
                                    st.P1PublicRevealedCodes.Add(ch.Code);
                            }
                        }
                        else if (p.Type == MSG_SELECT_EFFECTYN && resp.Length >= 4)
                        {
                            int yn = BitConverter.ToInt32(resp, 0);
                            if (yn == 1)
                            {
                                st.P1EffYnActs.Add(new Dictionary<string, object> { { "p0Idx", p0Idx }, { "code", p.SingleCode }, { "yn", 1 } });
                                if (p.SingleLoc == LOCATION_HAND && st.P1PublicRevealedCodes.Count < 5)
                                    st.P1PublicRevealedCodes.Add(p.SingleCode);
                            }
                        }
                        else if ((p.Type == MSG_SELECT_CARD || p.Type == MSG_SELECT_TRIBUTE) && resp.Length >= 8)
                        {
                            uint cnt = BitConverter.ToUInt32(resp, 4);
                            var sCodes = new List<uint>();
                            var sCons = new List<int>();
                            var sLocs = new List<uint>();
                            for (int si = 0; si < (int)cnt && 8 + si * 4 + 4 <= resp.Length; si++)
                            {
                                uint idx = BitConverter.ToUInt32(resp, 8 + si * 4);
                                if (idx < (uint)p.Cards.Count)
                                {
                                    sCodes.Add(p.Cards[(int)idx].Code);
                                    sCons.Add(p.Cards[(int)idx].Con);
                                    sLocs.Add(p.Cards[(int)idx].Loc);
                                }
                            }
                            st.P1SubActs.Add(new Dictionary<string, object>
                            {
                                { "type", p.Type },
                                { "codes", sCodes.ToArray() },
                                { "cons", sCons.ToArray() },
                                { "locs", sLocs.ToArray() }
                            });
                        }
                        else if (p.Type == MSG_SELECT_UNSELECT_CARD && resp.Length >= 4)
                        {
                            int flag = BitConverter.ToInt32(resp, 0);
                            if (flag == -1)
                            {
                                st.P1SubActs.Add(new Dictionary<string, object> { { "type", MSG_SELECT_UNSELECT_CARD }, { "finish", true }, { "code", 0u } });
                            }
                            else if (resp.Length >= 8)
                            {
                                int idx = BitConverter.ToInt32(resp, 4);
                                uint uCode = (idx >= 0 && idx < p.Cards.Count) ? p.Cards[idx].Code : 0u;
                                st.P1SubActs.Add(new Dictionary<string, object> { { "type", MSG_SELECT_UNSELECT_CARD }, { "finish", false }, { "code", uCode } });
                            }
                        }
                        else
                        {
                            st.P1SubActs.Add(new Dictionary<string, object> { { "type", p.Type }, { "r", Convert.ToBase64String(resp) } });
                        }
                    }
                }
                SendAndRecord(duel, st, resp);
                p = Advance(duel, st, players, ref hint);
            }
            if (!capturedT1)
            {
                var t1B = GetBoard(duel, 0);
                int t1Int, t1FInt; double t1Sc, t1FSc;
                EvaluatePlayerBoard(t1B, players[0], out t1Int, out t1Sc);
                EvaluatePlayerBoardFieldOnly(t1B, players[0], out t1FInt, out t1FSc);
                st.P0T1BoardInt = t1Int;
                st.P0T1FieldInt = t1FInt;
            }
            finalState = st;
            if (st.StoppedAtTurn2Start || st.StoppedAtTurn3Start || st.StoppedOnT1PlanBreak) return 0.0;
            if (st.WinPlayer == 0 || st.P1LP <= 0) return 1.0;
            if (st.WinPlayer == 1 || st.P0LP <= 0) return -1.0;
            var b0 = GetBoard(duel, 0);
            var b1 = GetBoard(duel, 1);
            int i0, i1; double s0, s1;
            EvaluatePlayerBoard(b0, players[0], out i0, out s0);
            EvaluatePlayerBoard(b1, players[1], out i1, out s1);
            double edge = ((st.P0LP - st.P1LP) / 4000.0) + (s0 - s1) * 0.25 + (b0.Hand.Count - b1.Hand.Count) * 0.12;
            return Math.Max(-0.95, Math.Min(0.95, Math.Tanh(edge)));
        }
        finally
        {
            OCG_DestroyDuel(duel);
        }
    }

    private static Dictionary<string, object> RunDuelRequest(string root, Dictionary<string, object> req)
    {
        var sw = Stopwatch.StartNew();
        LoadDatabase(root, req);
        var sharedOpp = new Dictionary<uint, OppProfile>();
        if (req.ContainsKey("oppProfiles") && req["oppProfiles"] is Dictionary<string, object>)
        {
            foreach (var kv in (Dictionary<string, object>)req["oppProfiles"])
            {
                uint cid;
                if (!uint.TryParse(kv.Key, out cid)) continue;
                var od = kv.Value as Dictionary<string, object>;
                if (od != null) sharedOpp[cid] = ParseOppProfile(od);
            }
        }
        var p0 = ParsePlayerCfg(req.ContainsKey("p0") ? req["p0"] as Dictionary<string, object> : null, sharedOpp);
        var p1 = ParsePlayerCfg(req.ContainsKey("p1") ? req["p1"] as Dictionary<string, object> : null, sharedOpp);
        if (req.ContainsKey("activeRollouts"))
        {
            int topRoll = Math.Max(0, Convert.ToInt32(req["activeRollouts"]));
            if (p0.ActiveRollouts <= 0) p0.ActiveRollouts = topRoll;
            if (p1.ActiveRollouts <= 0) p1.ActiveRollouts = topRoll;
        }
        ulong seed = req.ContainsKey("seed") ? Convert.ToUInt64(req["seed"]) : 20270101UL;
        int maxTurns = req.ContainsKey("maxTurns") ? Math.Max(2, Convert.ToInt32(req["maxTurns"])) : 6;
        bool exportSamples = req.ContainsKey("exportReactSamples") && Convert.ToBoolean(req["exportReactSamples"]);
        int cfBudget = req.ContainsKey("counterfactualBudget") ? Math.Max(1, Convert.ToInt32(req["counterfactualBudget"])) : 4;
        bool stopAtT2Start = req.ContainsKey("stopAtTurn2Start") && Convert.ToBoolean(req["stopAtTurn2Start"]);
        bool stopAtT3Start = req.ContainsKey("stopAtTurn3Start") && Convert.ToBoolean(req["stopAtTurn3Start"]);
        bool stopOnT1PlanBreak = req.ContainsKey("stopOnT1PlanBreak") && Convert.ToBoolean(req["stopOnT1PlanBreak"]);
        List<byte[]> resumePrefix = null;
        if (req.ContainsKey("resumePrefixBase64") && req["resumePrefixBase64"] is ArrayList)
        {
            resumePrefix = new List<byte[]>();
            foreach (object b64 in (ArrayList)req["resumePrefixBase64"])
                resumePrefix.Add(Convert.FromBase64String(Convert.ToString(b64)));
        }

        var dealRng = new Random((int)(seed & 0x7FFFFFFFUL));
        PrepareHandsAndDecks(p0, dealRng);
        PrepareHandsAndDecks(p1, dealRng);

        DuelState mainSt;
        double duelScore = PlayOutDuelEx(new PlayerCfg[] { p0, p1 }, seed, maxTurns, false, exportSamples, null, -1, null, null, -1, stopAtT2Start, stopAtT3Start, stopOnT1PlanBreak, resumePrefix, out mainSt);
        int winner = (mainSt.StoppedAtTurn2Start || mainSt.StoppedAtTurn3Start || mainSt.StoppedOnT1PlanBreak) ? -1 : (mainSt.WinPlayer >= 0 ? mainSt.WinPlayer : (mainSt.P1LP <= 0 ? 0 : (mainSt.P0LP <= 0 ? 1 : -1)));
        string winReason = mainSt.StoppedOnT1PlanBreak ? "T1_PLAN_BREAK" : (mainSt.StoppedAtTurn2Start ? "TURN2_HANDOFF" : (mainSt.StoppedAtTurn3Start ? "TURN3_HANDOFF" : (winner >= 0 ? "WIN" : "TURN_CAP")));

        Dictionary<string, object> t1BreakSnapshot = null;
        if (mainSt.StoppedOnT1PlanBreak)
        {
            var p1PublicHand = new List<uint>(mainSt.P1PublicRevealedCodes);
            while (p1PublicHand.Count < 5) p1PublicHand.Add(70368879u);
            t1BreakSnapshot = new Dictionary<string, object>
            {
                { "p0ExactDeck", p0.ShuffledDeck },
                { "p1PublicHand", p1PublicHand.ToArray() },
                { "arenaSeed", seed },
                { "p0PrefixResps", mainSt.P0PrefixResps },
                { "p1ChainActs", mainSt.P1ChainActs },
                { "p1EffYnActs", mainSt.P1EffYnActs },
                { "p1SubActs", mainSt.P1SubActs },
                { "prefixResponsesBase64", mainSt.Responses.Select(b => Convert.ToBase64String(b)).ToArray() },
                { "committedMacroSteps", mainSt.MacroStepsThisTurn[0] },
                { "p1HandtrapsFired", mainSt.P1HandtrapsFired }
            };
        }

        Dictionary<string, object> t2Snapshot = null;
        if (mainSt.StoppedAtTurn2Start)
        {
            IntPtr snapDuel = CreateDuelInstance(new PlayerCfg[] { p0, p1 }, seed);
            try
            {
                var sst = new DuelState { MaxTurns = maxTurns, ForceReplay = true };
                ulong shint = 0;
                Advance(snapDuel, sst, new PlayerCfg[] { p0, p1 }, ref shint);
                foreach (var rb in mainSt.Responses)
                {
                    OCG_DuelSetResponse(snapDuel, rb, (uint)rb.Length);
                    Advance(snapDuel, sst, new PlayerCfg[] { p0, p1 }, ref shint);
                }
                var p0b = GetBoard(snapDuel, 0);
                var p1b = GetBoard(snapDuel, 1);
                var mzOut = new List<Dictionary<string, object>>();
                foreach (var m in p0b.MZone)
                {
                    var ovList = new List<uint>();
                    for (int k = 0; k < m.OverlayCount; k++) ovList.Add(70368879u);
                    mzOut.Add(new Dictionary<string, object> {
                        { "code", m.Code },
                        { "pos", m.Pos },
                        { "def", (m.Pos & POS_FACEUP_DEFENSE) != 0 },
                        { "atk", m.Attack },
                        { "overlayCount", m.OverlayCount },
                        { "overlays", ovList }
                    });
                }
                var szOut = new List<Dictionary<string, object>>();
                foreach (var s in p0b.SZone)
                {
                    szOut.Add(new Dictionary<string, object> {
                        { "code", s.Code },
                        { "faceDown", (s.Pos & POS_FACEUP) == 0 }
                    });
                }
                t2Snapshot = new Dictionary<string, object>
                {
                    { "p0MZone", mzOut },
                    { "p0SZone", szOut },
                    { "p0GY", p0b.GY.Select(x => x.Code).ToArray() },
                    { "p0Extra", p0b.Extra.Select(x => x.Code).ToArray() },
                    { "p0HandCount", p0b.Hand.Count }, // ZERO PEEKING: never send P0 hand IDs!
                    { "p1Hand", p1b.Hand.Select(x => x.Code).ToArray() },
                    { "p0LP", mainSt.P0LP },
                    { "p1LP", mainSt.P1LP },
                    { "p0T1FieldInt", mainSt.P0T1FieldInt },
                    { "p0T1BoardInt", mainSt.P0T1BoardInt },
                    { "p1HandtrapsFired", mainSt.P1HandtrapsFired },
                    { "prefixResponsesBase64", mainSt.Responses.Select(b => Convert.ToBase64String(b)).ToArray() }
                };
            }
            finally { OCG_DestroyDuel(snapDuel); }
        }

        Dictionary<string, object> t3Snapshot = null;
        if (mainSt.StoppedAtTurn3Start)
        {
            IntPtr snapDuel = CreateDuelInstance(new PlayerCfg[] { p0, p1 }, seed);
            try
            {
                var sst = new DuelState { MaxTurns = maxTurns, ForceReplay = true };
                ulong shint = 0;
                Advance(snapDuel, sst, new PlayerCfg[] { p0, p1 }, ref shint);
                foreach (var rb in mainSt.Responses)
                {
                    OCG_DuelSetResponse(snapDuel, rb, (uint)rb.Length);
                    Advance(snapDuel, sst, new PlayerCfg[] { p0, p1 }, ref shint);
                }
                var p0b = GetBoard(snapDuel, 0);
                var p1b = GetBoard(snapDuel, 1);
                var p0Deck = QueryZone(snapDuel, 0, LOCATION_DECK);

                var p0MzOut = new List<Dictionary<string, object>>();
                foreach (var m in p0b.MZone)
                {
                    var ovList = new List<uint>();
                    for (int k = 0; k < m.OverlayCount; k++) ovList.Add(70368879u);
                    p0MzOut.Add(new Dictionary<string, object> {
                        { "code", m.Code },
                        { "pos", m.Pos },
                        { "def", (m.Pos & POS_FACEUP_DEFENSE) != 0 || (m.Pos & POS_FACEDOWN_DEFENSE) != 0 },
                        { "atk", m.Attack },
                        { "overlayCount", m.OverlayCount },
                        { "overlays", ovList }
                    });
                }
                var p0SzOut = new List<Dictionary<string, object>>();
                foreach (var s in p0b.SZone)
                {
                    p0SzOut.Add(new Dictionary<string, object> {
                        { "code", s.Code },
                        { "faceDown", (s.Pos & POS_FACEUP) == 0 }
                    });
                }

                // STRICT ZERO-PEEKING on P1: public info only (mask face-down field/extra, NEVER send P1 hand IDs!)
                var p1MzOut = new List<Dictionary<string, object>>();
                foreach (var m in p1b.MZone)
                {
                    bool faceDown = (m.Pos & POS_FACEUP) == 0;
                    var ovList = new List<uint>();
                    if (!faceDown) for (int k = 0; k < m.OverlayCount; k++) ovList.Add(70368879u);
                    p1MzOut.Add(new Dictionary<string, object> {
                        { "code", faceDown ? 70368879u : m.Code },
                        { "pos", m.Pos },
                        { "def", faceDown ? true : ((m.Pos & POS_FACEUP_DEFENSE) != 0) },
                        { "atk", faceDown ? 0 : m.Attack },
                        { "overlayCount", faceDown ? 0 : m.OverlayCount },
                        { "overlays", ovList }
                    });
                }
                var p1SzOut = new List<Dictionary<string, object>>();
                foreach (var s in p1b.SZone)
                {
                    bool faceDown = (s.Pos & POS_FACEUP) == 0;
                    p1SzOut.Add(new Dictionary<string, object> {
                        { "code", faceDown ? 70368879u : s.Code },
                        { "faceDown", faceDown }
                    });
                }
                var p1ExtraPublic = p1b.Extra.Select(x => (x.Pos & POS_FACEUP) != 0 ? x.Code : 70368879u).ToArray();

                t3Snapshot = new Dictionary<string, object>
                {
                    { "p0Hand", p0b.Hand.Select(x => x.Code).ToArray() },
                    { "p0Deck", p0Deck.Select(x => x.Code).ToArray() },
                    { "p0Extra", p0b.Extra.Select(x => x.Code).ToArray() },
                    { "p0MZone", p0MzOut },
                    { "p0SZone", p0SzOut },
                    { "p0GY", p0b.GY.Select(x => x.Code).ToArray() },
                    { "p0Banished", p0b.Banished.Select(x => x.Code).ToArray() },
                    { "p0LP", mainSt.P0LP },
                    { "p1MZone", p1MzOut },
                    { "p1SZone", p1SzOut },
                    { "p1GY", p1b.GY.Select(x => x.Code).ToArray() },
                    { "p1Extra", p1ExtraPublic },
                    { "p1HandCount", p1b.Hand.Count },
                    { "p1LP", mainSt.P1LP },
                    { "prefixResponsesBase64", mainSt.Responses.Select(b => Convert.ToBase64String(b)).ToArray() }
                };
            }
            finally { OCG_DestroyDuel(snapDuel); }
        }

        var reactSamples = new List<Dictionary<string, object>>();
        if (exportSamples && mainSt.ReactChoices.Count > 0)
        {
            var selectedChoices = new List<RecordedChoice>();
            if (mainSt.ReactChoices.Count <= cfBudget)
            {
                selectedChoices.AddRange(mainSt.ReactChoices);
            }
            else
            {
                for (int fi = 0; fi < cfBudget; fi++)
                {
                    int idx = (int)Math.Round(fi * (double)(mainSt.ReactChoices.Count - 1) / Math.Max(1, cfBudget - 1));
                    if (idx < 0) idx = 0;
                    if (idx >= mainSt.ReactChoices.Count) idx = mainSt.ReactChoices.Count - 1;
                    if (selectedChoices.Count == 0 || selectedChoices[selectedChoices.Count - 1] != mainSt.ReactChoices[idx])
                        selectedChoices.Add(mainSt.ReactChoices[idx]);
                }
            }

            for (int fi = 0; fi < selectedChoices.Count; fi++)
            {
                var rc = selectedChoices[fi];
                var evalSlots = new List<int>();
                evalSlots.Add(0); // PASS
                if (rc.ChosenK > 0 && rc.ChosenK < rc.NumOptions) evalSlots.Add(rc.ChosenK);
                for (int k = 1; k < rc.NumOptions && evalSlots.Count < 4; k++)
                {
                    if (!evalSlots.Contains(k)) evalSlots.Add(k);
                }
                if (evalSlots.Count < 2) continue;

                var qVals = new double[evalSlots.Count];
                double maxQ = -1e9, minQ = 1e9, qPass = 0.0, qBestAct = -1e9;
                string bestActName = "";
                for (int ei = 0; ei < evalSlots.Count; ei++)
                {
                    int slotK = evalSlots[ei];
                    byte[] forkResp = Int32Bytes(rc.CandRespIndices[slotK]);
                    DuelState sFork;
                    double qP0 = PlayOutDuel(new PlayerCfg[] { p0, p1 }, seed, maxTurns, true, false, mainSt.Responses, rc.PrefixLen, forkResp, rc, slotK, out sFork);
                    double q = rc.Player == 0 ? qP0 : -qP0;
                    qVals[ei] = q;
                    if (q > maxQ) maxQ = q;
                    if (q < minQ) minQ = q;
                    if (slotK == 0) qPass = q;
                    else if (q > qBestAct) { qBestAct = q; bestActName = rc.CandNames[slotK]; }
                }
                double spread = maxQ - minQ;
                if (spread < 0.005 && !(reactSamples.Count == 0 && fi == selectedChoices.Count - 1)) continue;

                var probs = new double[evalSlots.Count];
                double temp = 0.20;
                double sumE = 0.0;
                for (int ei = 0; ei < evalSlots.Count; ei++)
                {
                    double ex = Math.Exp(Math.Max(-20.0, (qVals[ei] - maxQ) / temp));
                    probs[ei] = ex;
                    sumE += ex;
                }
                if (sumE > 0.0) for (int ei = 0; ei < evalSlots.Count; ei++) probs[ei] = Math.Round(probs[ei] / sumE, 5);

                var afOut = new double[evalSlots.Count][];
                for (int ei = 0; ei < evalSlots.Count; ei++)
                {
                    int slotK = evalSlots[ei];
                    afOut[ei] = new double[UNIV_ACT_DIM];
                    for (int f = 0; f < UNIV_ACT_DIM; f++) afOut[ei][f] = Math.Round(rc.ActFeats[slotK][f], 4);
                }
                var svOut = new double[REACT_STATE_DIM];
                for (int i = 0; i < REACT_STATE_DIM; i++) svOut[i] = Math.Round(rc.StateVec[i], 4);
                double wSample = spread < 0.015 ? 0.15 : Math.Min(4.5, 0.5 + spread * 3.0);

                reactSamples.Add(new Dictionary<string, object>
                {
                    { "state", svOut },
                    { "actFeats", afOut },
                    { "actProbs", probs },
                    { "value", Math.Round(maxQ, 4) },
                    { "weight", Math.Round(wSample, 3) },
                    { "meta", new Dictionary<string, object> {
                        { "player", rc.Player },
                        { "turn", rc.TurnNum },
                        { "candidate", bestActName },
                        { "trigger", CardName(rc.TriggerCode) },
                        { "triggerLoc", rc.TriggerLoc },
                        { "qPass", Math.Round(qPass, 4) },
                        { "qBestAct", Math.Round(qBestAct, 4) },
                        { "spread", Math.Round(spread, 4) },
                        { "evalCount", evalSlots.Count }
                    }}
                });
            }
        }

        sw.Stop();
        var resultObj = new Dictionary<string, object>
        {
            { "type", "duel_result" },
            { "winner", winner },
            { "winReason", winReason },
            { "turns", Math.Min(maxTurns, mainSt.TurnNum) },
            { "p0LP", mainSt.P0LP },
            { "p1LP", mainSt.P1LP },
            { "p0T1BoardInt", mainSt.P0T1BoardInt },
            { "p0T1FieldInt", mainSt.P0T1FieldInt },
            { "t1PlanStepsMatched", mainSt.T1PlanStepsMatched },
            { "t1PlanStepsTotal", mainSt.T1PlanStepsTotal },
            { "t2PlanStepsMatched", mainSt.T2PlanStepsMatched },
            { "t2PlanStepsTotal", mainSt.T2PlanStepsTotal },
            { "t3PlanStepsMatched", mainSt.T3PlanStepsMatched },
            { "t3PlanStepsTotal", mainSt.T3PlanStepsTotal },
            { "duelScore", Math.Round(duelScore, 4) },
            { "p1HandtrapsFired", mainSt.P1HandtrapsFired },
            { "p0InterruptsFired", mainSt.P0InterruptsFired },
            { "p1InterruptsFired", mainSt.P1InterruptsFired },
            { "p0HandtrapsFired", mainSt.P0HandtrapsFired },
            { "reactiveChoicesSeen", mainSt.ReactChoices.Count },
            { "durationMs", sw.ElapsedMilliseconds },
            { "reactSamples", reactSamples }
        };
        if (t2Snapshot != null) resultObj["t2Snapshot"] = t2Snapshot;
        if (t3Snapshot != null) resultObj["t3Snapshot"] = t3Snapshot;
        if (t1BreakSnapshot != null) resultObj["t1BreakSnapshot"] = t1BreakSnapshot;
        return resultObj;
    }

    static int Main(string[] args)
    {
        if (args.Length < 2)
        {
            Console.Error.WriteLine("Usage: ocg_full_duel_arena_v1.exe <rootDir> (--daemon | <reqJsonPath>)");
            return 1;
        }
        string root = args[0];
        if (Directory.Exists(@"C:\ProjectIgnis")) SetDllDirectory(@"C:\ProjectIgnis");
        if (args[1] == "--daemon")
        {
            Console.WriteLine(_ser.Serialize(new Dictionary<string, object> { { "type", "ready" } }));
            Console.Out.Flush();
            string line;
            while ((line = Console.ReadLine()) != null)
            {
                if (string.IsNullOrWhiteSpace(line)) continue;
                try
                {
                    var req = _ser.Deserialize<Dictionary<string, object>>(line);
                    if (req == null) continue;
                    string cmd = req.ContainsKey("cmd") ? Convert.ToString(req["cmd"]) : "duel";
                    if (cmd == "stop") break;
                    var res = RunDuelRequest(root, req);
                    if (req.ContainsKey("runId")) res["runId"] = req["runId"];
                    Console.WriteLine(_ser.Serialize(res));
                    Console.Out.Flush();
                }
                catch (Exception ex)
                {
                    Console.WriteLine(_ser.Serialize(new Dictionary<string, object> { { "type", "error" }, { "error", ex.Message } }));
                    Console.Out.Flush();
                }
            }
            return 0;
        }
        try
        {
            var req = _ser.Deserialize<Dictionary<string, object>>(File.ReadAllText(args[1]));
            var res = RunDuelRequest(root, req);
            Console.WriteLine(_ser.Serialize(res));
            return 0;
        }
        catch (Exception ex)
        {
            Console.Error.WriteLine("FATAL: " + ex);
            return 1;
        }
    }
}
