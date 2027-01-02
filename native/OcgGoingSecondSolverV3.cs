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

// Witchcrafter-Zero Stage C: Universal Going-Second AlphaZero Solver on real EDOPro ocgcore.dll v11.0 (x86, MR5).
// 100% Card-ID-Agnostic Opponent Modeling:
//   - Accepts ANY opponent cards (past, present, or future) + their auto-decomposed Lua interaction profiles
//   - Encodes state as [Own-Deck 310-dim v2 Features] + [40 Universal Decomposed Opponent Interaction & Tempo Features] = 350 dims
//   - Multi-World Blind EV (4 worlds: identical visible board, varied unknown set backrow, hidden opp hand, defender patience, & deck topdecks)
//   - Full Turn-2 MP1 -> Tactical Battle Phase -> MP2 Rebuild -> Real End Phase
//   - Persistent --daemon mode + Neural PUCT (AzModel) + smooth azSamples export for native/az_trainer.exe
public class OcgGoingSecondSolverV3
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
    private const uint TYPE_RITUAL    = 0x80;
    private const uint TYPE_TUNER     = 0x1000;
    private const uint TYPE_SYNCHRO   = 0x2000;
    private const uint TYPE_QUICKPLAY = 0x10000;
    private const uint TYPE_FIELD     = 0x80000;
    private const uint TYPE_XYZ       = 0x800000;
    private const uint TYPE_PENDULUM  = 0x1000000;
    private const uint TYPE_LINK      = 0x4000000;

    private const uint POS_FACEUP_ATTACK    = 0x1;
    private const uint POS_FACEDOWN_ATTACK  = 0x2;
    private const uint POS_FACEUP_DEFENSE   = 0x4;
    private const uint POS_FACEDOWN_DEFENSE = 0x8;
    private const uint POS_FACEUP           = POS_FACEUP_ATTACK | POS_FACEUP_DEFENSE;

    private const ulong DUEL_TEST_MODE = 0x01UL;
    private const ulong DUEL_MODE_MR5  = 0x800UL | 0x2000UL | 0x4000UL | 0x8000UL | 0x20000UL;

    // EDOPro ocgcore query flags (QUERY_TYPE is 0x8, NOT 0x4 which is ALIAS!)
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
    private const ushort PHASE_MAIN2        = 0x100;
    private const ushort PHASE_END          = 0x200;

    private const int OPP_FEATURE_DIM = 40;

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

    private class CardRef { public int Index; public byte Con; public uint Code, Loc, Seq, SumParam; public ulong Desc; public string Name; }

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
        public List<ZoneCard> Banished = new List<ZoneCard>();
        public List<ZoneCard> Extra = new List<ZoneCard>();
        public List<ZoneCard> OppMZone = new List<ZoneCard>();
        public List<ZoneCard> OppSZone = new List<ZoneCard>();
        public List<ZoneCard> OppGY = new List<ZoneCard>();
        public int OppHandCount;
        public int OppExtraCount;
    }

    private class BossProfile
    {
        public int IntCount;
        public double Score;
        public bool ScaleByOverlay;
        public bool ScaleByAtk800;
        public string Zone;
    }

    // Card-ID-Agnostic Universal Opponent Interaction Profile (auto-decomposed from Lua!)
    private class OppCardProfile
    {
        public string Name;
        public bool OmniNegate, MonsterNegate, SpellTrapNegate;
        public bool TargetedRemoval, NonTargetedRemoval, GyDisruption, QuickTagOut, FloatingTrigger;
        public bool GyLock, SsLock, SpellLock, MonsterEffLock, SearchLock;
        public bool TargetImmune, DestroyImmune, Unaffected;
        public bool NeedsDiscard, NeedsSpellDiscard, NeedsOverlay, NeedsAtkCost;
        public double ThreatWeight;
        public int MaxCharges;
    }

    private class OppMonsterSpec
    {
        public uint Code;
        public uint Pos = POS_FACEUP_ATTACK;
        public List<uint> Overlays = new List<uint>();
        public List<uint> Equips = new List<uint>();
        public int AtkOverride = 0;
    }

    private class OppSpellSpec
    {
        public uint Code;
        public bool FaceDown = false;
    }

    private class OppBoardWorld
    {
        public List<OppMonsterSpec> Monsters = new List<OppMonsterSpec>();
        public List<OppSpellSpec> Spells = new List<OppSpellSpec>();
        public uint[] GyIds = new uint[0];
        public uint[] ExtraIds = new uint[0];
        public uint[] HandIds = new uint[0];
        public int DefenderPatience = 0; // 0 = greedy, 1 = selective, 2 = patient
        public int InitialOppLP = 8000;
        public int InitialMyLP = 8000;
    }

    private class MyBoardSpec
    {
        public List<OppMonsterSpec> Monsters = new List<OppMonsterSpec>();
        public List<OppSpellSpec> Spells = new List<OppSpellSpec>();
        public uint[] GyIds = new uint[0];
        public uint[] BanishedIds = new uint[0];
        public uint[] ExtraIds = new uint[0];
        public uint[] DeckIds = new uint[0];
    }

    private class DuelTracker
    {
        public int TurnNum = 0;
        public ushort CurrentPhase = PHASE_DRAW;
        public int P0LP = 8000;
        public int P1LP = 8000;
        public int WinPlayer = -1;
        public bool PassiveDefender = false;
        public int DefenderPatience = 0;
        public int OppChainSkipBudget = 0;
        public bool OppChainedOnCurrentChain = false;
        public uint LastOppChainCode = 0;
        public string LastP0ActCard = "";
        public string LastP0ActType = "";
        public int OppFiredCount = 0;
        public double OppBaitedWeight = 0.0;
        public List<string> OppFiredCards = new List<string>();
        public Dictionary<string, int> OppCardFires = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
        public HashSet<uint> NeutralizedOppCodes = new HashSet<uint>();
        public int AttackCount = 0;
        public int SummonCount = 0;
        public bool NsUsed = false;
        public int DrawsDuringCombo = 0;
        public bool FuwalosFired = false;
        public bool SeleneUsedT1 = false;
        public int InitialOppHandCount = 0;
        public Random Rng;
    }

    // Sparse Row-Major Residual MLP (compatible with native/az_trainer.exe at any InputDim, e.g. 350!)
    private class AzModel
    {
        public int InputDim, HiddenDim, ActionDim, ActionFeatDim, ActionEmbedDim, FeatureVersion;
        public bool UseResidual;
        public List<string> CardVocab = new List<string>();
        public Dictionary<string, int> CardToIdx = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
        public Dictionary<string, int> ActionToIdx = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
        public float[] W1, B1, W2, B2, Wp, Bp, Wv;
        public float[] Wa = new float[0], Ba = new float[0], Wq = new float[0], Bq = new float[0], Wab = new float[0];
        public float Bv;

        public void Evaluate(float[] x, List<string> legalKeys, out double[] priors, out double value)
        {
            int D = InputDim, H = HiddenDim, A = ActionDim;
            float[] h1 = new float[H];
            for (int j = 0; j < H; j++) h1[j] = B1[j];
            int xLim = Math.Min(D, x.Length);
            for (int i = 0; i < xLim; i++)
            {
                float xi = x[i];
                if (xi == 0f) continue;
                int row = i * H;
                for (int j = 0; j < H; j++) h1[j] += xi * W1[row + j];
            }
            for (int j = 0; j < H; j++) if (h1[j] < 0f) h1[j] = 0f;

            float[] h2 = new float[H];
            for (int j = 0; j < H; j++) h2[j] = B2[j] + (UseResidual ? h1[j] : 0f);
            for (int i = 0; i < H; i++)
            {
                float hi = h1[i];
                if (hi == 0f) continue;
                int row = i * H;
                for (int j = 0; j < H; j++) h2[j] += hi * W2[row + j];
            }
            for (int j = 0; j < H; j++) if (h2[j] < 0f) h2[j] = 0f;

            float vSum = Bv;
            for (int i = 0; i < H; i++) vSum += h2[i] * Wv[i];
            value = 1.0 / (1.0 + Math.Exp(-Math.Max(-10.0, Math.Min(10.0, vSum))));

            int n = legalKeys.Count;
            priors = new double[n];
            if (n == 0) return;
            double[] logits = new double[n];
            double maxL = -1e9;
            for (int k = 0; k < n; k++)
            {
                int ai;
                double ls = 0.0;
                if (ActionToIdx.TryGetValue(legalKeys[k], out ai))
                {
                    ls = Bp[ai];
                    for (int i = 0; i < H; i++) { float hi = h2[i]; if (hi != 0f) ls += hi * Wp[i * A + ai]; }
                }
                ls *= 0.5; // T = 2.0 smooth inference temperature
                logits[k] = ls;
                if (ls > maxL) maxL = ls;
            }
            double sumE = 0.0;
            for (int k = 0; k < n; k++) { priors[k] = Math.Exp(Math.Max(-20.0, logits[k] - maxL)); sumE += priors[k]; }
            if (sumE <= 0.0) { for (int k = 0; k < n; k++) priors[k] = 1.0 / n; }
            else { for (int k = 0; k < n; k++) priors[k] /= sumE; }
        }

        public void EvaluateV3(float[] x, List<float[]> actFeats, out double[] priors, out double value)
        {
            int H = HiddenDim;
            int xLim = Math.Min(InputDim, x.Length);
            float[] h1 = new float[H];
            for (int j = 0; j < H; j++) h1[j] = B1[j];
            for (int i = 0; i < xLim; i++)
            {
                float xi = x[i];
                if (xi == 0f) continue;
                int row = i * H;
                for (int j = 0; j < H; j++) h1[j] += xi * W1[row + j];
            }
            for (int j = 0; j < H; j++) if (h1[j] < 0f) h1[j] = 0f;

            float[] h2 = new float[H];
            for (int j = 0; j < H; j++) h2[j] = B2[j] + (UseResidual ? h1[j] : 0f);
            for (int i = 0; i < H; i++)
            {
                float hi = h1[i];
                if (hi == 0f) continue;
                int row = i * H;
                for (int j = 0; j < H; j++) h2[j] += hi * W2[row + j];
            }
            for (int j = 0; j < H; j++) if (h2[j] < 0f) h2[j] = 0f;

            float vSum = Bv;
            for (int i = 0; i < H; i++) vSum += h2[i] * Wv[i];
            value = 1.0 / (1.0 + Math.Exp(-Math.Max(-10.0, Math.Min(10.0, vSum))));

            int n = actFeats.Count;
            priors = new double[n];
            if (n == 0) return;
            int F = ActionFeatDim, E = ActionEmbedDim;
            float invSqrtE = 1.0f / (float)Math.Sqrt(Math.Max(1, E));
            float[] q = new float[E];
            for (int e = 0; e < E; e++)
            {
                float sum = Bq[e];
                for (int j = 0; j < H; j++) { float hj = h2[j]; if (hj != 0f) sum += hj * Wq[j * E + e]; }
                q[e] = sum;
            }
            double[] logits = new double[n];
            double maxL = -1e9;
            for (int k = 0; k < n; k++)
            {
                float[] af = actFeats[k];
                float dotQE = 0f;
                for (int e = 0; e < E; e++)
                {
                    float sum = Ba[e];
                    for (int f = 0; f < F; f++) { float aff = af[f]; if (aff != 0f) sum += aff * Wa[f * E + e]; }
                    if (sum > 0f) dotQE += q[e] * sum;
                }
                float lin = 0f;
                for (int f = 0; f < F; f++) { float aff = af[f]; if (aff != 0f) lin += aff * Wab[f]; }
                double ls = (dotQE * invSqrtE + lin) * 0.5; // T = 2.0 smooth inference temperature
                logits[k] = ls;
                if (ls > maxL) maxL = ls;
            }
            double sumE = 0.0;
            for (int k = 0; k < n; k++) { priors[k] = Math.Exp(Math.Max(-20.0, logits[k] - maxL)); sumE += priors[k]; }
            if (sumE <= 0.0) { for (int k = 0; k < n; k++) priors[k] = 1.0 / n; }
            else { for (int k = 0; k < n; k++) priors[k] /= sumE; }
        }
    }

    private class ActionStat
    {
        public int Visits;
        public double MaxReward;
        public double SumReward;
        public double[] WorldMax;
        public int[] WorldVisits;
    }

    private class TtNode
    {
        public int TotalVisits;
        public int WorldReachMask;
        public Dictionary<string, ActionStat> Actions = new Dictionary<string, ActionStat>();
        public Dictionary<string, double> Priors;
        public double NetValue = -1.0;
    }

    private class DecisionRecord { public TtNode Node; public string ActionKey; public int StepIdx; }

    private class StepSampleRec
    {
        public string StateSig;
        public float[] AzState;
        public string ChosenKey;
        public List<string> LegalKeys;
        public List<float[]> LegalFeats;
        public TtNode Node;
        public bool IsPostBranch;
    }

    private class G2PlanStep
    {
        public string actionKey;
        public string actionType;
        public string cardName;
        public uint cardCode;
        public uint loc;
        public List<string> subCardNames = new List<string>();
        public List<int> subOptions = new List<int>();
    }

    private class WorldBest
    {
        public int Visits;
        public double BestScore = -1e9;
        public bool IsOtk;
        public bool BoardCleared;
        public int OppRemainingCards;
        public int OppLP = 8000;
        public int DamageDealt;
        public int Mp2Int;
        public string EndboardSummary = "(none)";
        public List<string> Steps = new List<string>();
        public List<G2PlanStep> PlanSteps = new List<G2PlanStep>();
        public List<string> BaitedOppCards = new List<string>();
        public List<StepSampleRec> Samples = new List<StepSampleRec>();
    }

    private class BranchResult
    {
        public string FirstActionKey;
        public string FirstLabel;
        public int Visits;
        public double BestScore = -1e9;
        public double EvScore;
        public bool IsOtk;
        public bool BoardCleared;
        public int OppRemainingCards;
        public int OppLP = 8000;
        public int DamageDealt;
        public int Mp2Int;
        public List<string> Steps = new List<string>();
        public List<G2PlanStep> PlanSteps = new List<G2PlanStep>();
        public List<string> BaitedOppCards = new List<string>();
        public string EndboardSummary = "(none)";
        public WorldBest[] Worlds;
    }

    private static Dictionary<uint, CardEntry> _cards = new Dictionary<uint, CardEntry>();
    private static Dictionary<string, string> _scriptPaths = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
    private static ConcurrentDictionary<string, byte[]> _scriptCache = new ConcurrentDictionary<string, byte[]>(StringComparer.OrdinalIgnoreCase);
    private static JavaScriptSerializer _ser = new JavaScriptSerializer { MaxJsonLength = 120 * 1024 * 1024 };

    private static OCG_DataReader _cbCardReader;
    private static OCG_DataReaderDone _cbCardReaderDone;
    private static OCG_ScriptReader _cbScriptReader;
    private static OCG_LogHandler _cbLogHandler;

    private static uint[] _p0MainIds;
    private static uint[] _p0ExtraIds;
    private static uint[] _p0HandIds;
    private static List<OppBoardWorld> _oppWorlds = new List<OppBoardWorld>();
    private static MyBoardSpec _myBoard = null;
    private static ulong[] _deckSeeds = new ulong[] { 101UL };
    private static int _worldCount = 1;

    private static Dictionary<uint, OppCardProfile> _oppProfiles = new Dictionary<uint, OppCardProfile>();
    private class BossFuelRule
    {
        public bool NeedsDiscard;
        public bool NeedsSpellDiscard;
        public bool NeedsOverlay;
        public bool NeedsAtkCost;
        public bool QuickTagOut;
        public int MaxCharges = 1;
    }

    private static Dictionary<string, BossProfile> _dynamicBosses = new Dictionary<string, BossProfile>(StringComparer.OrdinalIgnoreCase);
    private static Dictionary<string, BossProfile> _settableDisruptions = new Dictionary<string, BossProfile>(StringComparer.OrdinalIgnoreCase);
    private static Dictionary<string, BossProfile> _gyDisruptions = new Dictionary<string, BossProfile>(StringComparer.OrdinalIgnoreCase);
    private static Dictionary<string, BossFuelRule> _bossFuelRules = new Dictionary<string, BossFuelRule>(StringComparer.OrdinalIgnoreCase);
    private static HashSet<string> _nonComboHandtraps = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
    private static HashSet<string> _oppTurnOnlyActs = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
    private static HashSet<string> _gyActiveNames = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
    private static HashSet<string> _chainDodgers = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
    private static HashSet<string> _g2Breakers = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
    private static HashSet<string> _settableComboCards = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

    private static CardEntry FindCardByName(string name)
    {
        if (string.IsNullOrEmpty(name)) return null;
        foreach (var kv in _cards)
            if (string.Equals(kv.Value.Name, name, StringComparison.OrdinalIgnoreCase)) return kv.Value;
        return null;
    }

    private static AzModel _azModel = null;
    private static string _loadedModelPath = "";
    private static DateTime _loadedModelMtime = DateTime.MinValue;
    private static double _azCPuct = 1.65;
    private static bool _exportAzSamples = false;

    private static ConcurrentDictionary<string, TtNode> _tt = new ConcurrentDictionary<string, TtNode>();
    private static readonly object _lock = new object();
    private static Dictionary<string, BranchResult> _bestByFirst = new Dictionary<string, BranchResult>();
    private static int _totalRollouts = 0;
    private static double _globalBestScore = 40.0;
    private static string _lastErr = "";
    private static bool _diagTrace = false;
    private static List<string> _diagLines = new List<string>();
    private static int _diagRolloutDone = 0;
    private static void DiagLog(string msg) { if (!_diagTrace) return; lock (_diagLines) { if (_diagLines.Count < 80) _diagLines.Add(msg); } }

    private static string CardName(uint code) { CardEntry ce; return _cards.TryGetValue(code, out ce) && !string.IsNullOrEmpty(ce.Name) ? ce.Name : ("#" + code); }

    private static OppCardProfile GetOppProfile(uint code)
    {
        OppCardProfile op;
        if (_oppProfiles.TryGetValue(code, out op)) return op;
        CardEntry ce;
        double baseW = 0.4;
        if (_cards.TryGetValue(code, out ce) && (ce.Type & TYPE_MONSTER) != 0 && ce.Attack >= 2500) baseW = 0.8;
        return new OppCardProfile { Name = CardName(code), ThreatWeight = baseW, MaxCharges = 0 };
    }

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
        if (_diagTrace && !string.IsNullOrEmpty(str)) DiagLog("OCG_LOG[" + type + "]: " + str);
    }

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

    private static void LoadDatabase(string root, Dictionary<string, object> cfg, bool loadAllIfEmpty)
    {
        var subset = (cfg != null && cfg.ContainsKey("cardsSubset")) ? cfg["cardsSubset"] as Dictionary<string, object> : null;
        Dictionary<string, object> map = null;
        if (subset != null && subset.Count > 0) map = subset;
        else if (loadAllIfEmpty && _cards.Count == 0)
            map = _ser.Deserialize<Dictionary<string, object>>(File.ReadAllText(Path.Combine(root, "data", "ocg-cards.json")))["cards"] as Dictionary<string, object>;
        if (map != null)
        {
            foreach (var kv in map)
            {
                uint id;
                if (!uint.TryParse(kv.Key, out id) || _cards.ContainsKey(id)) continue;
                var o = kv.Value as Dictionary<string, object>;
                if (o == null) continue;
                var scArr = o["sc"] as ArrayList;
                ushort[] scs = new ushort[(scArr != null ? scArr.Count : 0) + 1];
                if (scArr != null) for (int i = 0; i < scArr.Count; i++) scs[i] = Convert.ToUInt16(scArr[i]);
                scs[scs.Length - 1] = 0;
                IntPtr ptr = Marshal.AllocHGlobal(scs.Length * 2);
                for (int i = 0; i < scs.Length; i++) Marshal.WriteInt16(ptr, i * 2, (short)scs[i]);
                ushort[] nzScs = (scArr != null && scArr.Count > 0) ? scArr.Cast<object>().Select(v => Convert.ToUInt16(v)).Where(v => v != 0).ToArray() : new ushort[0];
                _cards[id] = new CardEntry
                {
                    Code = id, Alias = Convert.ToUInt32(o["al"]), SetcodesPtr = ptr, Setcodes = nzScs,
                    Type = Convert.ToUInt32(o["t"]), Level = Convert.ToUInt32(o["lv"]),
                    Attribute = Convert.ToUInt32(o["at"]), Race = ulong.Parse(Convert.ToString(o["ra"])),
                    Attack = Convert.ToInt32(o["ak"]), Defense = Convert.ToInt32(o["df"]),
                    LScale = Convert.ToUInt32(o["ls"]), RScale = Convert.ToUInt32(o["rs"]),
                    LinkMarker = Convert.ToUInt32(o["lm"]), Name = Convert.ToString(o["n"])
                };
            }
        }
        var scriptsSub = (cfg != null && cfg.ContainsKey("scriptsSubset")) ? cfg["scriptsSubset"] as Dictionary<string, object> : null;
        if (scriptsSub != null && scriptsSub.Count > 0)
            foreach (var kv in scriptsSub) _scriptPaths[kv.Key.ToLowerInvariant()] = Convert.ToString(kv.Value);
        else if (loadAllIfEmpty && _scriptPaths.Count == 0)
        {
            var rawScripts = _ser.Deserialize<Dictionary<string, object>>(File.ReadAllText(Path.Combine(root, "data", "ocg-scripts.json")));
            foreach (var kv in rawScripts) _scriptPaths[kv.Key.ToLowerInvariant()] = Convert.ToString(kv.Value);
        }
    }

    private static float[] ToFloatArr(object o)
    {
        var arr = o as ArrayList;
        if (arr == null) return new float[0];
        var res = new float[arr.Count];
        for (int i = 0; i < arr.Count; i++) res[i] = Convert.ToSingle(arr[i]);
        return res;
    }

    private static void LoadAzModelIfNeeded(string modelPath)
    {
        if (string.IsNullOrEmpty(modelPath) || !File.Exists(modelPath)) { _azModel = null; return; }
        DateTime mt = File.GetLastWriteTimeUtc(modelPath);
        if (_azModel != null && _loadedModelPath == modelPath && _loadedModelMtime == mt) return;
        var obj = _ser.Deserialize<Dictionary<string, object>>(File.ReadAllText(modelPath));
        var m = new AzModel
        {
            InputDim = Convert.ToInt32(obj["inputDim"]),
            HiddenDim = Convert.ToInt32(obj["hiddenDim"]),
            ActionDim = obj.ContainsKey("actionDim") ? Convert.ToInt32(obj["actionDim"]) : 0,
            ActionFeatDim = obj.ContainsKey("actionFeatDim") ? Convert.ToInt32(obj["actionFeatDim"]) : 0,
            ActionEmbedDim = obj.ContainsKey("actionEmbedDim") ? Convert.ToInt32(obj["actionEmbedDim"]) : 0,
            FeatureVersion = obj.ContainsKey("featureVersion") ? Convert.ToInt32(obj["featureVersion"]) : 2,
            UseResidual = obj.ContainsKey("useResidual") && Convert.ToBoolean(obj["useResidual"]),
            W1 = ToFloatArr(obj["W1"]), B1 = ToFloatArr(obj["B1"]),
            W2 = ToFloatArr(obj["W2"]), B2 = ToFloatArr(obj["B2"]),
            Wp = obj.ContainsKey("Wp") ? ToFloatArr(obj["Wp"]) : new float[0],
            Bp = obj.ContainsKey("Bp") ? ToFloatArr(obj["Bp"]) : new float[0],
            Wa = obj.ContainsKey("Wa") ? ToFloatArr(obj["Wa"]) : new float[0],
            Ba = obj.ContainsKey("Ba") ? ToFloatArr(obj["Ba"]) : new float[0],
            Wq = obj.ContainsKey("Wq") ? ToFloatArr(obj["Wq"]) : new float[0],
            Bq = obj.ContainsKey("Bq") ? ToFloatArr(obj["Bq"]) : new float[0],
            Wab = obj.ContainsKey("Wab") ? ToFloatArr(obj["Wab"]) : new float[0],
            Wv = ToFloatArr(obj["Wv"]), Bv = Convert.ToSingle(obj["Bv"])
        };
        var cv = obj.ContainsKey("cardVocab") ? obj["cardVocab"] as ArrayList : null;
        if (cv != null) for (int i = 0; i < cv.Count; i++) { string nm = Convert.ToString(cv[i]); m.CardVocab.Add(nm); m.CardToIdx[nm] = i; }
        var av = obj.ContainsKey("actionVocab") ? obj["actionVocab"] as ArrayList : null;
        if (av != null) for (int i = 0; i < av.Count; i++) m.ActionToIdx[Convert.ToString(av[i])] = i;
        _azModel = m;
        _loadedModelPath = modelPath;
        _loadedModelMtime = mt;
    }

    private static Dictionary<uint, int> _cardCapabilities = new Dictionary<uint, int>();
    private const int UNIV_OWN_DIM = 224;
    private const int UNIV_ACT_DIM = 32;

    private static int GetCardCap(uint code, string name)
    {
        int cap;
        if (_cardCapabilities.TryGetValue(code, out cap)) return cap;
        cap = 0;
        if (!string.IsNullOrEmpty(name))
        {
            if (_gyActiveNames.Contains(name)) cap |= (1 << 4);
            if (_dynamicBosses.ContainsKey(name) || _settableDisruptions.ContainsKey(name) || _gyDisruptions.ContainsKey(name)) cap |= (1 << 5);
            if (_nonComboHandtraps.Contains(name)) cap |= (1 << 6);
            if (_g2Breakers.Contains(name)) cap |= (1 << 7);
            if (_chainDodgers.Contains(name) || _tributeDodgerWcs.Contains(name)) cap |= (1 << 8);
            if (_settableComboCards.Contains(name)) cap |= (1 << 9);
        }
        return cap;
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

    private static void FillZoneFeaturesV3(float[] x, int offset, List<ZoneCard> zone, bool isExtraZone, bool isMZone)
    {
        if (zone == null || zone.Count == 0) return;
        int n = zone.Count;
        int mon = 0, spl = 0, trp = 0, tun = 0, nonTunMain = 0, pend = 0, exType = 0;
        int lv14 = 0, lv58 = 0, lv9p = 0, lnk = 0, xyz = 0, synFusRit = 0;
        double sumAtk = 0.0; int maxAtk = 0, monAtkCnt = 0;
        int totalOv = 0;
        var scCounts = new Dictionary<ushort, int>();
        var lvCounts = new Dictionary<uint, int>();
        var attrs = new HashSet<uint>();
        int[] capBits = new int[] { 0, 1, 2, 3, 4, 5, 6, 7, 8, 10, 11, 15 };
        int[] capHits = new int[capBits.Length];
        int graveFusRit = 0;

        foreach (var zc in zone)
        {
            CardEntry ce;
            _cards.TryGetValue(zc.Code, out ce);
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
                foreach (ushort sc in ce.Setcodes)
                {
                    if (sc == 0) continue;
                    int cnt; scCounts.TryGetValue(sc, out cnt); scCounts[sc] = cnt + 1;
                }
            }
            int cap = GetCardCap(zc.Code, zc.Name);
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

    private static void FillOwnStateV3(float[] x, BoardState b, DuelTracker tr, int stepIdx, int curMp2Int)
    {
        FillZoneFeaturesV3(x, 0, b.Hand, false, false);
        FillZoneFeaturesV3(x, 32, b.MZone, false, true);
        FillZoneFeaturesV3(x, 64, b.SZone, false, false);
        FillZoneFeaturesV3(x, 96, b.GY, false, false);
        FillZoneFeaturesV3(x, 128, b.Banished, false, false);
        FillZoneFeaturesV3(x, 160, b.Extra, true, false);

        int g = 192;
        x[g + 0] = Math.Min(1.5f, tr.SummonCount / 10f);
        x[g + 1] = tr.NsUsed ? 1f : 0f;
        x[g + 2] = tr.FuwalosFired ? 1f : 0f;
        x[g + 3] = tr.OppFiredCount > 0 ? 1f : 0f;
        x[g + 4] = Math.Min(1.5f, tr.DrawsDuringCombo / 4f);
        x[g + 5] = Math.Min(1.5f, stepIdx / 36f);
        x[g + 6] = Math.Min(1.5f, b.Hand.Count / 7f);
        x[g + 7] = Math.Min(1.5f, b.MZone.Count / 6f);
        foreach (var fn in tr.OppFiredCards)
        {
            if (fn.IndexOf("Ash Blossom", StringComparison.OrdinalIgnoreCase) >= 0) x[g + 8] = 1f;
            if (fn.IndexOf("Impermanence", StringComparison.OrdinalIgnoreCase) >= 0) x[g + 9] = 1f;
            if (fn.IndexOf("Droll", StringComparison.OrdinalIgnoreCase) >= 0) x[g + 10] = 1f;
            if (fn.IndexOf("Nibiru", StringComparison.OrdinalIgnoreCase) >= 0) x[g + 11] = 1f;
            if (fn.IndexOf("Ghost Ogre", StringComparison.OrdinalIgnoreCase) >= 0) x[g + 12] = 1f;
            if (fn.IndexOf("Maxx", StringComparison.OrdinalIgnoreCase) >= 0) x[g + 13] = 1f;
            if (fn.IndexOf("Fydraulis", StringComparison.OrdinalIgnoreCase) >= 0 || fn.IndexOf("Purulia", StringComparison.OrdinalIgnoreCase) >= 0) x[g + 14] = 1f;
        }
        x[g + 15] = 0f;

        int t = 208;
        int mainM = b.MZone.Count(c => c.Seq < 5);
        int mainS = b.SZone.Count(c => c.Seq < 5);
        bool hasTuner = b.MZone.Any(c => (c.Type & TYPE_TUNER) != 0);
        bool hasNonTuner = b.MZone.Any(c => (c.Type & TYPE_TUNER) == 0 && (c.Type & TYPE_MONSTER) != 0);
        var mzLvs = new Dictionary<uint, int>();
        int totAtk = 0;
        foreach (var c in b.MZone)
        {
            if ((c.Pos & POS_FACEUP_ATTACK) != 0 && c.Attack > 0) totAtk += c.Attack;
            if ((c.Type & (TYPE_XYZ | TYPE_LINK)) == 0 && c.Level > 0)
            {
                int lc; mzLvs.TryGetValue(c.Level, out lc); mzLvs[c.Level] = lc + 1;
            }
        }
        bool hasSameLv = mzLvs.Values.Any(v => v >= 2);
        int pendInS = b.SZone.Count(c => (c.Type & TYPE_PENDULUM) != 0 && (c.Seq == 0 || c.Seq == 4));
        int overlap = 0;
        var fgCodes = new HashSet<ushort>();
        foreach (var c in b.MZone) { CardEntry ce; if (_cards.TryGetValue(c.Code, out ce) && ce.Setcodes != null) foreach (var sc in ce.Setcodes) if (sc != 0) fgCodes.Add(sc); }
        foreach (var c in b.GY) { CardEntry ce; if (_cards.TryGetValue(c.Code, out ce) && ce.Setcodes != null) foreach (var sc in ce.Setcodes) if (sc != 0) fgCodes.Add(sc); }
        if (fgCodes.Count > 0)
        {
            foreach (var c in b.Hand)
            {
                CardEntry ce;
                if (_cards.TryGetValue(c.Code, out ce) && ce.Setcodes != null && ce.Setcodes.Any(sc => sc != 0 && fgCodes.Contains(sc))) overlap++;
            }
        }

        x[t + 0] = Math.Max(0f, (5 - mainM) / 5f);
        x[t + 1] = Math.Max(0f, (5 - mainS) / 5f);
        x[t + 2] = (hasTuner && hasNonTuner) ? 1f : 0f;
        x[t + 3] = hasSameLv ? 1f : 0f;
        x[t + 4] = Math.Min(1.5f, pendInS / 2f);
        x[t + 5] = Math.Min(1.5f, curMp2Int / 6f);
        x[t + 6] = Math.Min(1.5f, totAtk / 8000f);
        x[t + 7] = Math.Min(1.5f, Math.Max(0, tr.P0LP) / 8000f);
        x[t + 8] = Math.Min(1.5f, Math.Max(0, tr.P1LP) / 8000f);
        x[t + 9] = 0f;
        x[t + 10] = b.Hand.Count > 0 ? Math.Min(1.5f, (float)overlap / b.Hand.Count) : 0f;
        x[t + 11] = b.Extra.Any(e => (e.Type & TYPE_LINK) != 0) ? 1f : 0f;
        x[t + 12] = b.Extra.Any(e => (e.Type & TYPE_SYNCHRO) != 0) ? 1f : 0f;
        x[t + 13] = b.Extra.Any(e => (e.Type & TYPE_XYZ) != 0) ? 1f : 0f;
        x[t + 14] = b.Extra.Any(e => (e.Type & TYPE_FUSION) != 0) ? 1f : 0f;
        x[t + 15] = stepIdx == 0 ? 1f : 0f;
    }

    private static float[] EncodeActionV3(string key, string actType, uint code, uint loc, string cardName, BoardState b, DuelTracker tr)
    {
        var a = new float[UNIV_ACT_DIM];
        bool isBp = (key == "ENTER_BP" || actType == "BP");
        bool isStop = (key == "STOP" || actType == "STOP");
        CardEntry ce;
        _cards.TryGetValue(code, out ce);
        uint tp = ce != null ? ce.Type : 0u;
        bool isEx = (tp & (TYPE_FUSION | TYPE_SYNCHRO | TYPE_XYZ | TYPE_LINK)) != 0;

        if (actType == "NS") a[0] = 1f;
        else if (actType == "SP" || actType == "SS")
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
        a[13] = 0f;
        if (isBp) a[14] = 1f;
        if (isStop) a[15] = 1f;

        bool hasOppMon = b != null && b.OppMZone != null && b.OppMZone.Count > 0;
        int oppMinFaceUp = 99999;
        if (hasOppMon)
        {
            foreach (var om in b.OppMZone)
            {
                if ((om.Pos & POS_FACEUP) == 0) continue;
                int st = ((om.Pos & POS_FACEUP_DEFENSE) != 0) ? om.Defense : om.Attack;
                if (st < oppMinFaceUp) oppMinFaceUp = st;
            }
        }
        if (oppMinFaceUp == 99999) oppMinFaceUp = 1500;

        if (isBp)
        {
            int totAtk = 0, myMaxAtk = 0;
            foreach (var m in b.MZone)
            {
                if ((m.Pos & POS_FACEUP_ATTACK) != 0 && m.Attack > 0)
                {
                    totAtk += m.Attack;
                    if (m.Attack > myMaxAtk) myMaxAtk = m.Attack;
                }
            }
            a[13] = (!hasOppMon && totAtk >= tr.P1LP) ? 1f : 0f;
            a[28] = (hasOppMon && myMaxAtk >= oppMinFaceUp) ? 1f : 0f;
            a[31] = Math.Min(2.0f, totAtk / 8000f);
            return a;
        }
        if (isStop) return a;

        bool isMonSummon = (actType == "NS" || actType == "SP" || actType == "SS" || actType == "LINK");
        if (isMonSummon && hasOppMon && ce != null && ce.Attack > 0 && ce.Attack >= oppMinFaceUp) a[13] = 1f;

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
        int cap = GetCardCap(code, cardName);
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

    private static void LoadProfile(Dictionary<string, object> cfg)
    {
        _dynamicBosses.Clear(); _settableDisruptions.Clear(); _gyDisruptions.Clear(); _bossFuelRules.Clear();
        _nonComboHandtraps.Clear(); _oppTurnOnlyActs.Clear(); _gyActiveNames.Clear(); _chainDodgers.Clear(); _g2Breakers.Clear(); _settableComboCards.Clear(); _cardCapabilities.Clear();
        foreach (var s in new[] { "Ash Blossom & Joyous Spring", "Droll & Lock Bird", "Ghost Ogre & Snow Rabbit", "Ghost Belle & Haunted Mansion", "Maxx \"C\"", "Mulcharmy Fuwalos", "Mulcharmy Purulia", "Mulcharmy Meowls", "Nibiru, the Primal Being", "Effect Veiler", "Fydraulis Harmonia" })
            _nonComboHandtraps.Add(s);

        if (cfg.ContainsKey("oppProfiles") && cfg["oppProfiles"] is Dictionary<string, object>)
        {
            var opMap = (Dictionary<string, object>)cfg["oppProfiles"];
            foreach (var kv in opMap)
            {
                uint cid;
                if (!uint.TryParse(kv.Key, out cid)) continue;
                var d = kv.Value as Dictionary<string, object>;
                if (d == null) continue;
                Func<string, bool> gb = (k) => d.ContainsKey(k) && Convert.ToBoolean(d[k]);
                _oppProfiles[cid] = new OppCardProfile
                {
                    Name = d.ContainsKey("name") ? Convert.ToString(d["name"]) : CardName(cid),
                    OmniNegate = gb("omniNegate"),
                    MonsterNegate = gb("monsterNegate"),
                    SpellTrapNegate = gb("spellTrapNegate"),
                    TargetedRemoval = gb("targetedRemoval"),
                    NonTargetedRemoval = gb("nonTargetedRemoval"),
                    GyDisruption = gb("gyDisruption"),
                    QuickTagOut = gb("quickTagOut"),
                    FloatingTrigger = gb("floatingTrigger"),
                    GyLock = gb("gyLock"),
                    SsLock = gb("ssLock"),
                    SpellLock = gb("spellLock"),
                    MonsterEffLock = gb("monsterEffLock"),
                    SearchLock = gb("searchLock"),
                    TargetImmune = gb("targetImmune"),
                    DestroyImmune = gb("destroyImmune"),
                    Unaffected = gb("unaffected"),
                    NeedsDiscard = gb("needsDiscard"),
                    NeedsSpellDiscard = gb("needsSpellDiscard"),
                    NeedsOverlay = gb("needsOverlay"),
                    NeedsAtkCost = gb("needsAtkCost"),
                    ThreatWeight = d.ContainsKey("threatWeight") ? Convert.ToDouble(d["threatWeight"]) : 0.5,
                    MaxCharges = d.ContainsKey("maxCharges") ? Convert.ToInt32(d["maxCharges"]) : 0
                };
            }
        }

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
        if (prof.ContainsKey("gyActiveNames") && prof["gyActiveNames"] is ArrayList)
            foreach (object item in (ArrayList)prof["gyActiveNames"]) _gyActiveNames.Add(Convert.ToString(item));
        if (prof.ContainsKey("oppTurnOnlyActs") && prof["oppTurnOnlyActs"] is ArrayList)
            foreach (object item in (ArrayList)prof["oppTurnOnlyActs"])
            {
                string nm = Convert.ToString(item);
                // Going second: allow board breakers & offensive pops/banishes/negates!
                if (nm == "Infinite Impermanence" || nm == "Forbidden Droplet" || nm == "Forbidden Crown" ||
                    nm == "Triple Tactics Talent" || nm == "Baronne de Fleur" || nm == "S:P Little Knight" ||
                    nm == "Ryzeal Detonator" || nm == "Witchcrafter Haine" || nm == "Witchcrafter Madame Verre" ||
                    nm == "Witchcrafter Pupils" || nm == "Red-Eyes Dark Dragoon" || nm == "Dark Magician, the Pharaoh's Servant" ||
                    nm == "Selene, Queen of the Master Magicians") continue;
                _oppTurnOnlyActs.Add(nm);
            }
        // Phase 4 Universal Profile Ingestion (additive — never breaks legacy deckProfile JSONs!)
        Action<string, HashSet<string>> addNames = (key, target) =>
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
        };
        addNames("tributeDodgers", _tributeDodgerWcs);
        addNames("chokepoints", _highValueChokepoints);
        addNames("chainDodgers", _chainDodgers);
        addNames("g2Breakers", _g2Breakers);
        addNames("settableComboCards", _settableComboCards);
        if (prof.ContainsKey("bossFuelRules") && prof["bossFuelRules"] is Dictionary<string, object>)
        {
            foreach (var kv in (Dictionary<string, object>)prof["bossFuelRules"])
            {
                var d = kv.Value as Dictionary<string, object>;
                if (d == null) continue;
                _bossFuelRules[kv.Key] = new BossFuelRule
                {
                    NeedsDiscard = d.ContainsKey("needsDiscard") && Convert.ToBoolean(d["needsDiscard"]),
                    NeedsSpellDiscard = d.ContainsKey("needsSpellDiscard") && Convert.ToBoolean(d["needsSpellDiscard"]),
                    NeedsOverlay = d.ContainsKey("needsOverlay") && Convert.ToBoolean(d["needsOverlay"]),
                    NeedsAtkCost = d.ContainsKey("needsAtkCost") && Convert.ToBoolean(d["needsAtkCost"]),
                    QuickTagOut = d.ContainsKey("quickTagOut") && Convert.ToBoolean(d["quickTagOut"]),
                    MaxCharges = d.ContainsKey("maxCharges") ? Convert.ToInt32(d["maxCharges"]) : 1
                };
            }
        }
        if (prof.ContainsKey("cardCapabilities") && prof["cardCapabilities"] is Dictionary<string, object>)
        {
            foreach (var kv in (Dictionary<string, object>)prof["cardCapabilities"])
            {
                uint cid;
                if (uint.TryParse(kv.Key, out cid)) _cardCapabilities[cid] = Convert.ToInt32(kv.Value);
            }
        }
    }

    private static List<CardRef> GetOpenG2Cl2Responses(IntPtr duel, DuelTracker tr, List<CardRef> chains)
    {
        var result = new List<CardRef>();
        if (chains == null || chains.Count == 0) return result;
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var ch in chains)
        {
            if (seen.Contains(ch.Name)) continue;
            if (ch.Name == "Maxx \"C\"" || ch.Name == "Mulcharmy Fuwalos" || ch.Name == "Mulcharmy Purulia" || ch.Name == "Mulcharmy Meowls") continue;
            if (ch.Name == "Black Rose Dragon") continue;
            if (ch.Name == "Crossout Designator")
            {
                if (tr == null || tr.LastOppChainCode == 0) continue;
                var deckNow = QueryZone(duel, 0, LOCATION_DECK);
                if (!deckNow.Any(d => d.Code == tr.LastOppChainCode)) continue;
            }
            if (seen.Add(ch.Name)) result.Add(ch);
        }
        return result;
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
            OppMZone = QueryZone(duel, 1, LOCATION_MZONE),
            OppSZone = QueryZone(duel, 1, LOCATION_SZONE),
            OppGY = QueryZone(duel, 1, LOCATION_GRAVE),
            OppHandCount = (int)OCG_DuelQueryCount(duel, 1, LOCATION_HAND),
            OppExtraCount = (int)OCG_DuelQueryCount(duel, 1, LOCATION_EXTRA)
        };
    }

    // Universal State Encoder: v2 [Own 310-dim + 40 Opp] OR v3 [Universal 224-dim + 40 Opp = 264 dims]
    private static float[] EncodeState(AzModel az, BoardState b, DuelTracker tr, int step, bool canBattle, int curMp2Int = 0)
    {
        float[] x = new float[az.InputDim];
        int o;
        if (az.FeatureVersion >= 3)
        {
            FillOwnStateV3(x, b, tr, step, curMp2Int);
            o = UNIV_OWN_DIM;
        }
        else
        {
            int C = az.CardVocab.Count;
            int g = C * 6;
            // 1. Own-Deck 310-dim features (EXACT parity with OcgLiveSolver.cs so v3-selene warm-start transfers cleanly!)
            foreach (var c in b.Hand) { int i; if (az.CardToIdx.TryGetValue(c.Name, out i) && i * 6 + 5 < g) x[i * 6 + 0] += 0.34f; }
            foreach (var c in b.MZone) { int i; if (az.CardToIdx.TryGetValue(c.Name, out i) && i * 6 + 5 < g) x[i * 6 + 1] += 0.5f; }
            foreach (var c in b.SZone) { int i; if (az.CardToIdx.TryGetValue(c.Name, out i) && i * 6 + 5 < g) x[i * 6 + 2] += 0.5f; }
            foreach (var c in b.GY) { int i; if (az.CardToIdx.TryGetValue(c.Name, out i) && i * 6 + 5 < g) x[i * 6 + 3] += 0.34f; }
            foreach (var c in b.Banished) { int i; if (az.CardToIdx.TryGetValue(c.Name, out i) && i * 6 + 5 < g) x[i * 6 + 4] += 0.34f; }
            foreach (var c in b.Extra) { int i; if (az.CardToIdx.TryGetValue(c.Name, out i) && i * 6 + 5 < g) x[i * 6 + 5] += 0.5f; }

            if (g + 16 <= x.Length)
            {
                x[g + 0] = Math.Min(1.5f, tr.SummonCount / 10f);
                x[g + 1] = tr.NsUsed ? 1f : 0f;
                x[g + 2] = tr.FuwalosFired ? 1f : 0f;
                x[g + 3] = tr.OppFiredCount > 0 ? 1f : 0f;
                x[g + 4] = Math.Min(1.5f, tr.DrawsDuringCombo / 4f);
                x[g + 5] = Math.Min(1.5f, step / 36f);
                x[g + 6] = Math.Min(1.5f, b.Hand.Count / 7f);
                x[g + 7] = Math.Min(1.5f, b.MZone.Count / 6f);
                // Zero-peeking fired-HT flags (strictly only cards opponent has ALREADY revealed/fired!)
                foreach (var fn in tr.OppFiredCards)
                {
                    if (fn.IndexOf("Ash Blossom", StringComparison.OrdinalIgnoreCase) >= 0) x[g + 8] = 1f;
                    if (fn.IndexOf("Impermanence", StringComparison.OrdinalIgnoreCase) >= 0) x[g + 9] = 1f;
                    if (fn.IndexOf("Droll", StringComparison.OrdinalIgnoreCase) >= 0) x[g + 10] = 1f;
                    if (fn.IndexOf("Nibiru", StringComparison.OrdinalIgnoreCase) >= 0) x[g + 11] = 1f;
                    if (fn.IndexOf("Ghost Ogre", StringComparison.OrdinalIgnoreCase) >= 0) x[g + 12] = 1f;
                    if (fn.IndexOf("Maxx", StringComparison.OrdinalIgnoreCase) >= 0) x[g + 13] = 1f;
                    if (fn.IndexOf("Fydraulis", StringComparison.OrdinalIgnoreCase) >= 0 || fn.IndexOf("Purulia", StringComparison.OrdinalIgnoreCase) >= 0) x[g + 14] = 1f;
                }
                x[g + 15] = 0f;
            }
            o = g + 16;
        }

        // 2. Universal Card-ID-Free Opponent Interaction & Tempo Features (40 dims starting at o!)
        if (o + OPP_FEATURE_DIM <= x.Length)
        {
            int omni = 0, monNeg = 0, stNeg = 0, tgtRem = 0, ntRem = 0, gyDis = 0, tagOut = 0, floaters = 0;
            int totalCharges = 0, tgtImm = 0, desImm = 0, unaff = 0;
            int needDisc = 0, totalOv = 0, atkNegs = 0, needTrib = 0;
            bool gyLock = false, ssLock = false, spLock = false, monLock = false, srchLock = false;
            double remThreat = 0.0;
            int oppFaceDownST = 0, oppFaceUpST = 0;
            int oppMaxAtk = 0, oppMinStat = 99999, oppDefCount = 0;

            foreach (var m in b.OppMZone)
            {
                bool faceUp = (m.Pos & POS_FACEUP) != 0;
                if ((m.Pos & POS_FACEUP_DEFENSE) != 0 || (m.Pos & POS_FACEDOWN_DEFENSE) != 0) oppDefCount++;
                if (!faceUp) { if (1500 < oppMinStat) oppMinStat = 1500; continue; }
                int stat = ((m.Pos & POS_FACEUP_DEFENSE) != 0) ? m.Defense : m.Attack;
                if (m.Attack > oppMaxAtk) oppMaxAtk = m.Attack;
                if (stat < oppMinStat) oppMinStat = stat;
                totalOv += m.OverlayCount;

                var prof = GetOppProfile(m.Code);
                bool isNeutralized = tr.NeutralizedOppCodes.Contains(m.Code);
                int fires; tr.OppCardFires.TryGetValue(m.Name, out fires);
                int maxCh = prof.NeedsAtkCost ? Math.Max(0, m.Attack / 800) : (prof.NeedsOverlay ? Math.Min(3, m.OverlayCount) : Math.Max(1, prof.MaxCharges));
                int remCh = isNeutralized ? 0 : Math.Max(0, maxCh - fires);
                if (prof.NeedsOverlay && m.OverlayCount <= 0) remCh = 0;
                if (prof.NeedsDiscard && b.OppHandCount <= 0) remCh = 0;

                if (remCh > 0)
                {
                    if (prof.OmniNegate) omni++;
                    if (prof.MonsterNegate) monNeg++;
                    if (prof.SpellTrapNegate) stNeg++;
                    if (prof.TargetedRemoval) tgtRem++;
                    if (prof.NonTargetedRemoval) ntRem++;
                    if (prof.QuickTagOut) tagOut++;
                    totalCharges += remCh;
                    remThreat += prof.ThreatWeight;
                }
                if (!isNeutralized)
                {
                    if (prof.FloatingTrigger) floaters++;
                    if (prof.GyLock) gyLock = true;
                    if (prof.SsLock) ssLock = true;
                    if (prof.SpellLock) spLock = true;
                    if (prof.MonsterEffLock) monLock = true;
                    if (prof.SearchLock) srchLock = true;
                    if (prof.TargetImmune) tgtImm++;
                    if (prof.DestroyImmune) desImm++;
                    if (prof.Unaffected) unaff++;
                }
                if (prof.NeedsDiscard || prof.NeedsSpellDiscard) needDisc++;
                if (prof.NeedsAtkCost) atkNegs += Math.Max(0, m.Attack / 800);
                if (prof.NeedsOverlay && m.OverlayCount > 0) needTrib++;
            }

            foreach (var s in b.OppSZone)
            {
                bool faceUp = (s.Pos & POS_FACEUP) != 0;
                if (!faceUp) { oppFaceDownST++; continue; } // ZERO PEEKING on face-down backrow!
                oppFaceUpST++;
                var prof = GetOppProfile(s.Code);
                int fires; tr.OppCardFires.TryGetValue(s.Name, out fires);
                int remCh = Math.Max(0, Math.Max(1, prof.MaxCharges) - fires);
                if (remCh > 0)
                {
                    if (prof.OmniNegate) omni++;
                    if (prof.MonsterNegate) monNeg++;
                    if (prof.SpellTrapNegate) stNeg++;
                    if (prof.TargetedRemoval) tgtRem++;
                    if (prof.NonTargetedRemoval) ntRem++;
                    totalCharges += remCh;
                    remThreat += prof.ThreatWeight;
                }
                if (prof.GyLock) gyLock = true;
                if (prof.SsLock) ssLock = true;
                if (prof.SpellLock) spLock = true;
                if (prof.MonsterEffLock) monLock = true;
                if (prof.SearchLock) srchLock = true;
            }

            foreach (var gc in b.OppGY)
            {
                var prof = GetOppProfile(gc.Code);
                if (prof.GyDisruption)
                {
                    int fires; tr.OppCardFires.TryGetValue(gc.Name, out fires);
                    if (fires == 0) { gyDis++; totalCharges++; remThreat += prof.ThreatWeight; }
                }
            }

            int myTotAtk = 0, myMaxAtk = 0;
            foreach (var m in b.MZone)
            {
                if ((m.Pos & POS_FACEUP_ATTACK) != 0 && m.Attack > 0)
                {
                    myTotAtk += m.Attack;
                    if (m.Attack > myMaxAtk) myMaxAtk = m.Attack;
                }
            }
            if (oppMinStat == 99999) oppMinStat = 0;

            x[o + 0]  = Math.Min(1.5f, omni / 3f);
            x[o + 1]  = Math.Min(1.5f, monNeg / 3f);
            x[o + 2]  = Math.Min(1.5f, stNeg / 3f);
            x[o + 3]  = Math.Min(1.5f, tgtRem / 4f);
            x[o + 4]  = Math.Min(1.5f, ntRem / 4f);
            x[o + 5]  = Math.Min(1.5f, gyDis / 3f);
            x[o + 6]  = Math.Min(1.5f, tagOut / 3f);
            x[o + 7]  = Math.Min(1.5f, floaters / 3f);
            x[o + 8]  = Math.Min(1.5f, totalCharges / 6f);
            x[o + 9]  = Math.Min(1.5f, tr.OppFiredCount / 6f);
            x[o + 10] = Math.Min(1.5f, (float)(remThreat / 20.0));
            x[o + 11] = gyLock ? 1f : 0f;
            x[o + 12] = ssLock ? 1f : 0f;
            x[o + 13] = spLock ? 1f : 0f;
            x[o + 14] = monLock ? 1f : 0f;
            x[o + 15] = srchLock ? 1f : 0f;
            x[o + 16] = Math.Min(1.5f, tgtImm / 3f);
            x[o + 17] = Math.Min(1.5f, desImm / 3f);
            x[o + 18] = Math.Min(1.5f, unaff / 2f);
            x[o + 19] = Math.Min(1.5f, needDisc / 3f);
            x[o + 20] = Math.Min(1.5f, totalOv / 6f);
            x[o + 21] = Math.Min(1.5f, atkNegs / 4f);
            x[o + 22] = Math.Min(1.5f, needTrib / 3f);
            x[o + 23] = Math.Min(1.5f, oppFaceDownST / 5f);
            x[o + 24] = Math.Min(1.5f, b.OppHandCount / 6f);
            x[o + 25] = Math.Min(1.5f, oppFaceUpST / 5f);
            x[o + 26] = Math.Min(1.5f, b.OppGY.Count / 15f);
            x[o + 27] = Math.Min(1.5f, b.OppExtraCount / 15f);
            x[o + 28] = Math.Min(1.5f, Math.Max(0, tr.P1LP) / 8000f);
            x[o + 29] = Math.Min(1.5f, Math.Max(0, tr.P0LP) / 8000f);
            x[o + 30] = Math.Min(2.0f, myTotAtk / 8000f);
            x[o + 31] = Math.Min(1.5f, myMaxAtk / 4000f);
            x[o + 32] = Math.Min(1.5f, oppMaxAtk / 4000f);
            x[o + 33] = Math.Min(1.5f, oppMinStat / 4000f);
            x[o + 34] = Math.Min(1.5f, b.OppMZone.Count / 5f);
            x[o + 35] = Math.Min(1.5f, oppDefCount / 5f);
            x[o + 36] = tr.CurrentPhase == PHASE_MAIN1 ? 1f : 0f;
            x[o + 37] = tr.CurrentPhase == PHASE_MAIN2 ? 1f : 0f;
            x[o + 38] = canBattle ? 1f : 0f;
            x[o + 39] = (b.OppMZone.Count == 0 && b.OppSZone.Count == 0) ? 1f : 0f;
        }
        return x;
    }

    private static byte[] Int32Bytes(int v) { return BitConverter.GetBytes(v); }
    private static byte[] EncodeCardIndices(List<int> idxs)
    {
        var ms = new MemoryStream();
        using (var bw = new BinaryWriter(ms)) { bw.Write((uint)0); bw.Write((uint)idxs.Count); foreach (int i in idxs) bw.Write((uint)i); }
        return ms.ToArray();
    }
    private static byte[] EncodeUnselect(int idx, bool finish)
    {
        var ms = new MemoryStream();
        using (var bw = new BinaryWriter(ms)) { if (finish) bw.Write(-1); else { bw.Write(1); bw.Write(idx); } }
        return ms.ToArray();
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
        if (pid == 0 && duel != IntPtr.Zero && avail[0].Item2 == LOCATION_MZONE)
        {
            var mz = QueryZone(duel, 0, LOCATION_MZONE);
            bool emzAvail = avail.Any(a => a.Item3 >= 5);
            if (actType == "LINK" && emzAvail)
            {
                var occupied = new HashSet<int>(mz.Select(m => m.Seq));
                int lOpen = 0, rOpen = 0;
                if (actCard == "Selene, Queen of the Master Magicians" || actCard == "Cross-Sheep")
                {
                    int[] lz = actCard == "Selene, Queen of the Master Magicians" ? new[] { 0, 1, 2 } : new[] { 0, 2 };
                    int[] rz = actCard == "Selene, Queen of the Master Magicians" ? new[] { 2, 3, 4 } : new[] { 2, 4 };
                    lOpen = lz.Count(z => !occupied.Contains(z));
                    rOpen = rz.Count(z => !occupied.Contains(z));
                }
                else
                {
                    CardEntry lce = FindCardByName(actCard);
                    if (lce != null && lce.LinkMarker != 0)
                    {
                        uint lm = lce.LinkMarker;
                        if ((lm & 0x1u) != 0) { if (!occupied.Contains(0)) lOpen++; if (!occupied.Contains(2)) rOpen++; }
                        if ((lm & 0x2u) != 0) { if (!occupied.Contains(1)) lOpen++; if (!occupied.Contains(3)) rOpen++; }
                        if ((lm & 0x4u) != 0) { if (!occupied.Contains(2)) lOpen++; if (!occupied.Contains(4)) rOpen++; }
                    }
                }
                byte pref = (rOpen > lOpen && avail.Any(a => a.Item3 == 6)) ? (byte)6 : (byte)5;
                pick = avail.FirstOrDefault(a => a.Item3 == pref) ?? avail.First(a => a.Item3 >= 5);
            }
            else if (avail.Any(a => a.Item3 < 5))
            {
                pick = avail.First(a => a.Item3 < 5);
            }
        }
        return new byte[] { pick.Item1, pick.Item2, pick.Item3 };
    }

    private static readonly HashSet<string> _tributeDodgerWcs = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
    {
        "Witchcrafter Schmietta", "Witchcrafter Genni", "Witchcrafter Pittore", "Witchcrafter Potterie"
    };

    private static readonly HashSet<string> _highValueChokepoints = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
    {
        "Witchcrafter Vice-Madame", "Witchcrafter Pupils", "Dark Magician of Destruction",
        "Predaplant Verte Anaconda", "Selene, Queen of the Master Magicians", "Cross-Sheep",
        "Cyberse Contract Witch", "S:P Little Knight", "W:P Fancy Ball", "Red-Eyes Dark Dragoon",
        "Triple Tactics Talent", "Magicians' Souls", "Witchcrafter Creation", "Witchcrafter Walpurgis",
        "Verre Magic - Lacrima of Light", "Verre, the Maid of Endymion", "Genni, the Maid of Endymion",
        "Regulus, the Prince of Endymion", "Witchcrafter Haine", "Witchcrafter Madame Verre",
        "Witchcrafter Celebration", "The Gaze of Timaeus", "Magicalized Fusion"
    };

    // Smart Card-ID-Agnostic Defender Chain Selector (combines early-aggressive, smart-chokepoint, patient, & tricky timing across worlds!)
    private static int PickDefenderChain(List<CardRef> ch, IntPtr duel, DuelTracker tr)
    {
        if (tr.PassiveDefender || tr.TurnNum < 2 || tr.TurnNum > 3 || ch.Count == 0) return -1;
        // CRITICAL: Never let opponent chain onto its own chain (prevents Dragoon/Baronne/Ash self-negating own Traps/HTs!)
        if (tr.OppChainedOnCurrentChain) return -1;

        int p0FieldCnt = (int)OCG_DuelQueryCount(duel, 0, LOCATION_MZONE) + (int)OCG_DuelQueryCount(duel, 0, LOCATION_SZONE);
        bool isChokepoint = !string.IsNullOrEmpty(tr.LastP0ActCard) && _highValueChokepoints.Contains(tr.LastP0ActCard);
        bool isTributeDodger = !string.IsNullOrEmpty(tr.LastP0ActCard) && _tributeDodgerWcs.Contains(tr.LastP0ActCard);

        // Patience 0 = early-aggressive (disrupts at the start - usually correct vs Witchcrafter!)
        // Patience 1 = smart-chokepoint (fires early on real starters, holds past low-impact plays / tribute dodgers)
        // Patience 2 = patient-chokepoint (holds 1-2 baits to snipe big Fusion/Link/TTT payoffs)
        // Patience 3 = tricky-mixed (unpredictable mix of early & late timing!)
        if (tr.DefenderPatience == 1 && !isChokepoint && tr.OppChainSkipBudget > 0)
        {
            tr.OppChainSkipBudget--;
            return -1;
        }
        if (tr.DefenderPatience == 2 && tr.OppChainSkipBudget > 0 && (!isChokepoint || tr.SummonCount < 2))
        {
            tr.OppChainSkipBudget--;
            return -1;
        }
        if (tr.DefenderPatience >= 3 && tr.OppChainSkipBudget > 0 && tr.Rng != null && tr.Rng.NextDouble() < 0.45)
        {
            tr.OppChainSkipBudget--;
            return -1;
        }

        int bestIdx = -1;
        double bestScore = -1e9;
        for (int i = 0; i < ch.Count; i++)
        {
            var c = ch[i];
            // Smart Imperm/Veiler: avoid wasting targeted monster negate on a tribute-dodging small WC when patience >= 1
            if (tr.DefenderPatience >= 1 && isTributeDodger && (c.Name == "Infinite Impermanence" || c.Name == "Effect Veiler")) continue;

            int fires; tr.OppCardFires.TryGetValue(c.Name, out fires);
            var prof = GetOppProfile(c.Code);
            // Never fire pure on-field removal/negate (e.g. Detonator, Desirae, Haine) when Player 0 has 0 cards on field (prevents self-popping own board!)
            if (p0FieldCnt == 0 && c.Loc != LOCATION_HAND && !prof.OmniNegate && !prof.GyLock && !prof.SsLock && !prof.GyDisruption && (prof.TargetedRemoval || prof.NonTargetedRemoval || prof.MonsterNegate)) continue;
            int cap = Math.Max(1, Math.Min(4, prof.MaxCharges > 0 ? prof.MaxCharges : 2));
            if (fires >= cap) continue;

            // Prioritize lingering floodgates (Abyss Dweller!), then Omni/Monster negates, then non-targeted & targeted removals
            double sc = prof.ThreatWeight;
            if (prof.GyLock || prof.SsLock) sc += 4.5;
            else if (prof.OmniNegate) sc += 3.2;
            else if (prof.MonsterNegate || prof.SpellTrapNegate) sc += 2.4;
            else if (prof.NonTargetedRemoval) sc += 2.0;
            else if (prof.TargetedRemoval) sc += 1.6;
            if (c.Loc == LOCATION_SZONE) sc += 0.5;
            if (sc > bestScore) { bestScore = sc; bestIdx = i; }
        }
        return bestIdx;
    }

    private static Prompt Advance(IntPtr duel, ref ulong lastHint, DuelTracker tr, string actCard, string actType)
    {
        int guard = 0;
        while (guard++ < 400)
        {
            int status = OCG_DuelProcess(duel);
            uint len;
            IntPtr ptr = OCG_DuelGetMessage(duel, out len);
            Prompt prompt = null;
            bool responded = false;

            if (len > 0 && ptr != IntPtr.Zero)
            {
                byte[] buf = new byte[len];
                Marshal.Copy(ptr, buf, 0, (int)len);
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
                            else if (mType == MSG_WIN) { tr.WinPlayer = br.ReadByte(); return new Prompt { Type = MSG_WIN }; }
                            else if (mType == MSG_HINT) { br.ReadByte(); br.ReadByte(); lastHint = br.ReadUInt64(); }
                            else if (mType == MSG_NEW_TURN) { br.ReadByte(); tr.TurnNum++; tr.OppChainedOnCurrentChain = false; tr.LastOppChainCode = 0; }
                            else if (mType == MSG_NEW_PHASE) { tr.CurrentPhase = br.ReadUInt16(); tr.OppChainedOnCurrentChain = false; tr.LastOppChainCode = 0; }
                            else if (mType == MSG_CHAIN_END) { tr.OppChainedOnCurrentChain = false; tr.LastOppChainCode = 0; }
                            else if (mType == MSG_DAMAGE) { byte p = br.ReadByte(); int v = br.ReadInt32(); if (p == 0) tr.P0LP -= v; else tr.P1LP -= v; }
                            else if (mType == MSG_RECOVER) { byte p = br.ReadByte(); int v = br.ReadInt32(); if (p == 0) tr.P0LP += v; else tr.P1LP += v; }
                            else if (mType == MSG_LPUPDATE) { byte p = br.ReadByte(); int v = br.ReadInt32(); if (p == 0) tr.P0LP = v; else tr.P1LP = v; }
                            else if (mType == MSG_SELECT_PLACE || mType == MSG_SELECT_DISFIELD)
                            {
                                byte pid = br.ReadByte(), cnt = br.ReadByte(); uint fl = br.ReadUInt32();
                                byte[] r = PickPlace(pid, cnt, fl, duel, actCard, actType);
                                OCG_DuelSetResponse(duel, r, (uint)r.Length); responded = true;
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
                                var codes = new uint[ccnt]; var availCnt = new ushort[ccnt];
                                for (int i = 0; i < ccnt; i++)
                                {
                                    codes[i] = br.ReadUInt32(); br.ReadByte(); br.ReadByte();
                                    if (is32Seq) br.ReadUInt32(); else br.ReadByte();
                                    availCnt[i] = br.ReadUInt16();
                                }
                                var alloc = new ushort[ccnt];
                                int rem = cnt;
                                for (int i = 0; i < ccnt && rem > 0; i++) if (codes[i] == 45819647u && availCnt[i] > 0) { int t = Math.Min(rem, availCnt[i]); alloc[i] = (ushort)t; rem -= t; }
                                for (int i = 0; i < ccnt && rem > 0; i++) { int av = availCnt[i] - alloc[i]; if (av > 0) { int t = Math.Min(rem, av); alloc[i] += (ushort)t; rem -= t; } }
                                byte[] r = new byte[Math.Max(2, ccnt * 2)];
                                for (int i = 0; i < ccnt; i++) { r[i * 2] = (byte)(alloc[i] & 0xff); r[i * 2 + 1] = (byte)((alloc[i] >> 8) & 0xff); }
                                OCG_DuelSetResponse(duel, r, (uint)r.Length); responded = true;
                            }
                            else if (mType == MSG_SORT_CARD) { OCG_DuelSetResponse(duel, new byte[] { 0xFF }, 1); responded = true; }
                            else if (mType == MSG_ANNOUNCE_RACE || mType == MSG_ANNOUNCE_ATTRIB) { br.ReadByte(); br.ReadByte(); uint av = br.ReadUInt32(); uint bit = 1; while (bit != 0 && (av & bit) == 0) bit <<= 1; OCG_DuelSetResponse(duel, BitConverter.GetBytes(bit), 4); responded = true; }
                            else if (mType == MSG_ANNOUNCE_CARD)
                            {
                                uint pickCode = (tr != null && tr.LastOppChainCode != 0 && _p0MainIds != null && Array.IndexOf(_p0MainIds, tr.LastOppChainCode) >= 0)
                                    ? tr.LastOppChainCode
                                    : (_p0MainIds != null && _p0MainIds.Length > 0 ? _p0MainIds[0] : 46986414u);
                                OCG_DuelSetResponse(duel, BitConverter.GetBytes(pickCode), 4); responded = true;
                            }
                            else if (mType == MSG_SELECT_BATTLECMD)
                            {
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
                                if (pid == 1 || atks.Count == 0 || tr.AttackCount >= 12)
                                { OCG_DuelSetResponse(duel, Int32Bytes(toM2 != 0 ? 2 : 3), 4); responded = true; }
                                else
                                    prompt = new Prompt { Type = MSG_SELECT_BATTLECMD, Player = pid, Attacks = atks, Activates = bActs, CanMain2 = toM2 != 0 };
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
                                    uint seq = br.ReadUInt32(); ulong desc = br.ReadUInt64(); br.ReadByte();
                                    acts.Add(new CardRef { Index = (int)i, Con = con, Code = code, Loc = loc, Seq = seq, Desc = desc, Name = CardName(code) });
                                }
                                byte toBp = br.ReadByte(); br.ReadByte(); br.ReadByte();
                                if (pid == 1) { OCG_DuelSetResponse(duel, Int32Bytes(7), 4); responded = true; }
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
                                    uint seq = br.ReadUInt32(); br.ReadUInt32(); ulong desc = br.ReadUInt64(); br.ReadByte();
                                    ch.Add(new CardRef { Index = (int)i, Con = con, Code = code, Loc = loc, Seq = seq, Desc = desc, Name = CardName(code) });
                                }
                                if (pid == 1)
                                {
                                    int oppPick = PickDefenderChain(ch, duel, tr);
                                    if (_diagTrace && tr.TurnNum >= 2 && ch.Count > 0)
                                        DiagLog("OPP_CHAIN_OFFER turn=" + tr.TurnNum + " ph=" + tr.CurrentPhase + " lastP0=" + tr.LastP0ActCard + " pat=" + tr.DefenderPatience + " skip=" + tr.OppChainSkipBudget + " ch=[" + string.Join(",", ch.Select(x => x.Name + "@" + x.Loc)) + "] => pick=" + (oppPick >= 0 ? ch[oppPick].Name : "PASS"));
                                    if (oppPick >= 0)
                                    {
                                        var picked = ch[oppPick];
                                        int f; tr.OppCardFires.TryGetValue(picked.Name, out f);
                                        tr.OppCardFires[picked.Name] = f + 1;
                                        tr.OppFiredCount++;
                                        tr.OppChainedOnCurrentChain = true;
                                        tr.LastOppChainCode = picked.Code;
                                        tr.OppFiredCards.Add(picked.Name);
                                        tr.OppBaitedWeight += Math.Max(1.0, GetOppProfile(picked.Code).ThreatWeight);
                                        if (picked.Name.IndexOf("Fuwalos", StringComparison.OrdinalIgnoreCase) >= 0) tr.FuwalosFired = true;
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
                                    if (yn == 1)
                                    {
                                        string nm = CardName(code);
                                        int f; tr.OppCardFires.TryGetValue(nm, out f);
                                        tr.OppCardFires[nm] = f + 1;
                                        tr.OppFiredCount++; tr.OppFiredCards.Add(nm);
                                        tr.OppBaitedWeight += Math.Max(1.0, GetOppProfile(code).ThreatWeight);
                                    }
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
                                    // Smart Card-Agnostic Defender Targeting: prioritize high-value chokepoints & bosses, deprioritize tribute-dodging small WCs!
                                    int p0TargetCnt = cs.Count(c => c.Con == 0);
                                    int takeCnt = (max > min && p0TargetCnt > (int)min) ? Math.Min((int)max, p0TargetCnt) : Math.Max(1, (int)min);
                                    var ranked = cs.OrderByDescending(c =>
                                    {
                                        double s = (c.Con == 0 ? 100.0 : 0.0);
                                        if (_dynamicBosses.ContainsKey(c.Name)) s += 28.0;
                                        if (_highValueChokepoints.Contains(c.Name)) s += 18.0;
                                        if (_tributeDodgerWcs.Contains(c.Name)) s -= 15.0;
                                        CardEntry ce;
                                        if (_cards.TryGetValue(c.Code, out ce))
                                        {
                                            if ((ce.Type & (TYPE_FUSION | TYPE_SYNCHRO | TYPE_XYZ | TYPE_LINK)) != 0) s += 15.0;
                                            s += ce.Attack / 200.0;
                                        }
                                        return s;
                                    }).Take(takeCnt).Select(c => c.Index).ToList();
                                    byte[] r = EncodeCardIndices(ranked);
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
                                    var p0c = sel.Where(c => c.Con == 0).OrderByDescending(c => _dynamicBosses.ContainsKey(c.Name) ? 20 : 0).FirstOrDefault();
                                    if (fin != 0 && p0c == null) { byte[] rf = EncodeUnselect(0, true); OCG_DuelSetResponse(duel, rf, (uint)rf.Length); }
                                    else { byte[] rs = EncodeUnselect(p0c != null ? p0c.Index : (sel.Count > 0 ? sel[0].Index : 0), sel.Count == 0); OCG_DuelSetResponse(duel, rs, (uint)rs.Length); }
                                    responded = true;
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
                                    uint code = br.ReadUInt32(); byte con = br.ReadByte(); byte loc = br.ReadByte();
                                    uint seq = br.ReadUInt32(); br.ReadUInt32(); uint sp = br.ReadUInt32();
                                    sel.Add(new CardRef { Index = (int)i, Con = con, Code = code, Loc = loc, Seq = seq, SumParam = sp, Name = CardName(code) });
                                }
                                prompt = new Prompt { Type = MSG_SELECT_SUM, Player = pid, TargetSum = acc, Min = min, Max = max, Must = must, Cards = sel };
                            }
                        }
                    }
                    catch (EndOfStreamException) { _lastErr = "EOS on mType=" + mType; }
                    off = mEnd;
                }
            }
            if (prompt != null) return prompt;
            if (status == 0) return new Prompt { Type = MSG_WIN };
            if (status == 1 && !responded) return new Prompt { Type = MSG_RETRY };
        }
        return new Prompt { Type = MSG_WIN };
    }

    private static ulong SplitMix64(ref ulong state)
    {
        ulong z = (state += 0x9E3779B97F4A7C15UL);
        z = (z ^ (z >> 30)) * 0xBF58476D1CE4E5B9UL;
        z = (z ^ (z >> 27)) * 0x94D049BB133111EBUL;
        return z ^ (z >> 31);
    }

    private static IntPtr CreateGoingSecondDuel(int worldIdx, bool passiveDefender, Random rng, out DuelTracker tr, out Prompt curPrompt)
    {
        var ow = _oppWorlds[worldIdx % _oppWorlds.Count];
        tr = new DuelTracker
        {
            PassiveDefender = passiveDefender,
            DefenderPatience = ow.DefenderPatience,
            OppChainSkipBudget = ow.DefenderPatience,
            P0LP = ow.InitialMyLP,
            P1LP = ow.InitialOppLP,
            InitialOppHandCount = ow.HandIds.Length,
            Rng = rng
        };
        ulong seedState = _deckSeeds[worldIdx % _deckSeeds.Length] ^ 0x517CC1B727220A95UL;
        // Exact hand-size support (works cleanly for 4, 5, 6, 7+ card Going-Second hands after Turn-1 handtrap trades!)
        int initHandLim = Math.Min(5, Math.Max(0, _p0HandIds.Length - 1));
        uint t3DrawCount = (uint)Math.Max(0, _p0HandIds.Length - initHandLim);
        var opts = new OCG_DuelOptions
        {
            seed0 = SplitMix64(ref seedState), seed1 = SplitMix64(ref seedState),
            seed2 = SplitMix64(ref seedState), seed3 = SplitMix64(ref seedState),
            flags = DUEL_MODE_MR5 | DUEL_TEST_MODE,
            team1 = new OCG_Player { startingLP = (uint)Math.Max(100, ow.InitialMyLP), startingDrawCount = 0, drawCountPerTurn = t3DrawCount },
            team2 = new OCG_Player { startingLP = (uint)Math.Max(100, ow.InitialOppLP), startingDrawCount = 0, drawCountPerTurn = 0 },
            cardReader = Marshal.GetFunctionPointerForDelegate(_cbCardReader),
            scriptReader = Marshal.GetFunctionPointerForDelegate(_cbScriptReader),
            logHandler = Marshal.GetFunctionPointerForDelegate(_cbLogHandler),
            cardReaderDone = Marshal.GetFunctionPointerForDelegate(_cbCardReaderDone),
            enableUnsafeLibraries = 0
        };
        IntPtr duel;
        OCG_CreateDuel(out duel, ref opts);
        OnReadScript(IntPtr.Zero, duel, "constant.lua");
        byte[] compatShim = Encoding.UTF8.GetBytes("if Duel and not Duel.GetReasonEffect then Duel.GetReasonEffect=function() return nil end end\n");
        OCG_LoadScript(duel, compatShim, (uint)compatShim.Length, "g2_compat_shim.lua");
        OnReadScript(IntPtr.Zero, duel, "utility.lua");

        // Build shuffled remaining main deck for this world (zero memorized topdecks!)
        var remDeck = new List<uint>();
        uint[] extraToUse = _p0ExtraIds;
        if (_myBoard != null)
        {
            if (_myBoard.DeckIds != null && _myBoard.DeckIds.Length > 0) remDeck.AddRange(_myBoard.DeckIds);
            extraToUse = _myBoard.ExtraIds ?? new uint[0];
        }
        else
        {
            var handRem = new List<uint>(_p0HandIds);
            foreach (uint cid in _p0MainIds)
            {
                int hi = handRem.IndexOf(cid);
                if (hi >= 0) { handRem.RemoveAt(hi); continue; }
                remDeck.Add(cid);
            }
        }
        var deckRng = new Random((int)(_deckSeeds[worldIdx % _deckSeeds.Length] & 0x7fffffff));
        for (int i = remDeck.Count - 1; i > 0; i--)
        {
            int j = deckRng.Next(i + 1);
            uint tmp = remDeck[i]; remDeck[i] = remDeck[j]; remDeck[j] = tmp;
        }
        uint dSeq = 0;
        foreach (uint cid in remDeck)
        {
            var nc = new OCG_NewCardInfo { team = 0, duelist = 0, code = cid, con = 0, loc = LOCATION_DECK, seq = dSeq++, pos = POS_FACEDOWN_DEFENSE };
            OCG_DuelNewCard(duel, ref nc);
        }
        for (int hi = initHandLim; hi < _p0HandIds.Length; hi++)
        {
            var topNc = new OCG_NewCardInfo { team = 0, duelist = 0, code = _p0HandIds[hi], con = 0, loc = LOCATION_DECK, seq = dSeq++, pos = POS_FACEDOWN_DEFENSE };
            OCG_DuelNewCard(duel, ref topNc);
        }
        for (int hi = 0; hi < initHandLim; hi++)
        {
            var nc = new OCG_NewCardInfo { team = 0, duelist = 0, code = _p0HandIds[hi], con = 0, loc = LOCATION_HAND, seq = (uint)hi, pos = POS_FACEDOWN_DEFENSE };
            OCG_DuelNewCard(duel, ref nc);
        }
        for (int ei = 0; ei < extraToUse.Length; ei++)
        {
            var nc = new OCG_NewCardInfo { team = 0, duelist = 0, code = extraToUse[ei], con = 0, loc = LOCATION_EXTRA, seq = (uint)ei, pos = POS_FACEDOWN_DEFENSE };
            OCG_DuelNewCard(duel, ref nc);
        }

        // Player 1 (Opponent World Board!) — spawn monsters, then register a 1-shot Turn-1 Draw Phase GlobalEffect
        // so Duel.Overlay, Duel.Equip (+ EFFECT_EQUIP_LIMIT), EFFECT_SET_BASE_ATTACK, and CompleteProcedure run in a legal ocgcore action context!
        var luaBody = new StringBuilder();
        if (_myBoard != null)
        {
            for (int i = 0; i < _myBoard.Monsters.Count && i < 5; i++)
            {
                var mm = _myBoard.Monsters[i];
                var nc = new OCG_NewCardInfo { team = 0, duelist = 0, code = mm.Code, con = 0, loc = LOCATION_MZONE, seq = (uint)i, pos = mm.Pos };
                OCG_DuelNewCard(duel, ref nc);
                luaBody.AppendLine("  do local c=Duel.GetFieldCard(0,LOCATION_MZONE," + i + "); if c then c:CompleteProcedure()");
                if (mm.Overlays != null && mm.Overlays.Count > 0)
                {
                    luaBody.Append("    local g=Group.CreateGroup()");
                    foreach (uint ovCode in mm.Overlays)
                        luaBody.Append(" g:AddCard(Duel.CreateToken(0," + ovCode + "))");
                    luaBody.AppendLine(" Duel.Overlay(c,g)");
                }
                if (mm.AtkOverride > 0)
                {
                    luaBody.AppendLine("    local ea=Effect.CreateEffect(c); ea:SetType(EFFECT_TYPE_SINGLE); ea:SetCode(EFFECT_SET_BASE_ATTACK); ea:SetValue(" + mm.AtkOverride + "); c:RegisterEffect(ea)");
                }
                luaBody.AppendLine("  end end");
            }
            uint myStSeq = 0;
            for (int i = 0; i < _myBoard.Spells.Count; i++)
            {
                var ms = _myBoard.Spells[i];
                CardEntry ce;
                bool isField = _cards.TryGetValue(ms.Code, out ce) && (ce.Type & TYPE_FIELD) != 0;
                uint sq = isField ? 5u : myStSeq++;
                if (!isField && sq >= 5) continue;
                var nc = new OCG_NewCardInfo { team = 0, duelist = 0, code = ms.Code, con = 0, loc = LOCATION_SZONE, seq = sq, pos = ms.FaceDown ? POS_FACEDOWN_DEFENSE : POS_FACEUP_ATTACK };
                OCG_DuelNewCard(duel, ref nc);
            }
            for (int i = 0; i < _myBoard.GyIds.Length; i++)
            {
                var nc = new OCG_NewCardInfo { team = 0, duelist = 0, code = _myBoard.GyIds[i], con = 0, loc = LOCATION_GRAVE, seq = (uint)i, pos = POS_FACEUP_ATTACK };
                OCG_DuelNewCard(duel, ref nc);
            }
            for (int i = 0; i < _myBoard.BanishedIds.Length; i++)
            {
                var nc = new OCG_NewCardInfo { team = 0, duelist = 0, code = _myBoard.BanishedIds[i], con = 0, loc = LOCATION_REMOVED, seq = (uint)i, pos = POS_FACEUP_ATTACK };
                OCG_DuelNewCard(duel, ref nc);
            }
        }
        for (int i = 0; i < ow.Monsters.Count && i < 5; i++)
        {
            var om = ow.Monsters[i];
            var nc = new OCG_NewCardInfo { team = 1, duelist = 0, code = om.Code, con = 1, loc = LOCATION_MZONE, seq = (uint)i, pos = om.Pos };
            OCG_DuelNewCard(duel, ref nc);
            luaBody.AppendLine("  do local c=Duel.GetFieldCard(1,LOCATION_MZONE," + i + "); if c then c:CompleteProcedure()");
            if (om.Overlays != null && om.Overlays.Count > 0)
            {
                luaBody.Append("    local g=Group.CreateGroup()");
                foreach (uint ovCode in om.Overlays)
                    luaBody.Append(" g:AddCard(Duel.CreateToken(1," + ovCode + "))");
                luaBody.AppendLine(" Duel.Overlay(c,g)");
            }
            if (om.Equips != null && om.Equips.Count > 0)
            {
                foreach (uint eqCode in om.Equips)
                {
                    luaBody.AppendLine("    local eq=Duel.CreateToken(1," + eqCode + "); if Duel.Equip(1,eq,c) then");
                    luaBody.AppendLine("      local eql=Effect.CreateEffect(eq); eql:SetType(EFFECT_TYPE_SINGLE); eql:SetProperty(EFFECT_FLAG_CANNOT_DISABLE); eql:SetCode(EFFECT_EQUIP_LIMIT); eql:SetValue(function(ee,tc) return tc==c end); eql:SetReset(RESET_EVENT+RESETS_STANDARD); eq:RegisterEffect(eql)");
                    if (eqCode == 49867899u)
                        luaBody.AppendLine("      local eqt=Effect.CreateEffect(eq); eqt:SetType(EFFECT_TYPE_EQUIP); eqt:SetProperty(EFFECT_FLAG_IGNORE_IMMUNE); eqt:SetCode(EFFECT_CANNOT_BE_EFFECT_TARGET); eqt:SetValue(aux.tgoval); eqt:SetReset(RESET_EVENT+RESETS_STANDARD); eq:RegisterEffect(eqt)");
                    luaBody.AppendLine("    end");
                }
            }
            int atkOv = om.AtkOverride;
            if (atkOv <= 0 && om.Code == 4280258u) atkOv = 2400; // Default 3-mat Apollousa if spawned without override
            if (atkOv > 0)
            {
                luaBody.AppendLine("    local ea=Effect.CreateEffect(c); ea:SetType(EFFECT_TYPE_SINGLE); ea:SetCode(EFFECT_SET_BASE_ATTACK); ea:SetValue(" + atkOv + "); c:RegisterEffect(ea)");
            }
            luaBody.AppendLine("  end end");
        }
        uint stSeq = 0;
        for (int i = 0; i < ow.Spells.Count; i++)
        {
            var os = ow.Spells[i];
            CardEntry ce;
            bool isField = _cards.TryGetValue(os.Code, out ce) && (ce.Type & TYPE_FIELD) != 0;
            uint sq = isField ? 5u : stSeq++;
            if (!isField && sq >= 5) continue;
            var nc = new OCG_NewCardInfo { team = 1, duelist = 0, code = os.Code, con = 1, loc = LOCATION_SZONE, seq = sq, pos = os.FaceDown ? POS_FACEDOWN_DEFENSE : POS_FACEUP_ATTACK };
            OCG_DuelNewCard(duel, ref nc);
        }
        for (int i = 0; i < ow.GyIds.Length; i++)
        {
            var nc = new OCG_NewCardInfo { team = 1, duelist = 0, code = ow.GyIds[i], con = 1, loc = LOCATION_GRAVE, seq = (uint)i, pos = POS_FACEUP_ATTACK };
            OCG_DuelNewCard(duel, ref nc);
        }
        for (int i = 0; i < ow.ExtraIds.Length; i++)
        {
            var nc = new OCG_NewCardInfo { team = 1, duelist = 0, code = ow.ExtraIds[i], con = 1, loc = LOCATION_EXTRA, seq = (uint)i, pos = POS_FACEDOWN_DEFENSE };
            OCG_DuelNewCard(duel, ref nc);
        }
        for (int i = 0; i < ow.HandIds.Length; i++)
        {
            var nc = new OCG_NewCardInfo { team = 1, duelist = 0, code = ow.HandIds[i], con = 1, loc = LOCATION_HAND, seq = (uint)i, pos = POS_FACEDOWN_DEFENSE };
            OCG_DuelNewCard(duel, ref nc);
        }
        for (uint i = 0; i < 25; i++)
        {
            var nc = new OCG_NewCardInfo { team = 1, duelist = 0, code = 89631139, con = 1, loc = LOCATION_DECK, seq = i, pos = POS_FACEDOWN_DEFENSE };
            OCG_DuelNewCard(duel, ref nc);
        }

        if (luaBody.Length > 0)
        {
            string fullLua = "do\n  local e0=Effect.GlobalEffect()\n  e0:SetType(EFFECT_TYPE_FIELD+EFFECT_TYPE_CONTINUOUS)\n  e0:SetCode(EVENT_PHASE_START+PHASE_DRAW)\n  e0:SetCountLimit(1)\n  e0:SetOperation(function(e,tp,eg,ep,ev,re,r,rp)\n    e:Reset()\n" + luaBody.ToString() + "  end)\n  Duel.RegisterEffect(e0,0)\nend\n";
            byte[] setupBytes = Encoding.UTF8.GetBytes(fullLua);
            OCG_LoadScript(duel, setupBytes, (uint)setupBytes.Length, "g2_opp_setup.lua");
        }
        OCG_StartDuel(duel);
        ulong hint = 0;
        bool savedPassive = tr.PassiveDefender;
        tr.PassiveDefender = true;
        curPrompt = Advance(duel, ref hint, tr, "", "");
        int g = 0;
        while (tr.TurnNum < 3 && g++ < 40 && curPrompt.Type != MSG_WIN)
        {
            if (curPrompt.Type == MSG_SELECT_IDLECMD) OCG_DuelSetResponse(duel, Int32Bytes(7), 4);
            else if (curPrompt.Type == MSG_SELECT_CHAIN) OCG_DuelSetResponse(duel, Int32Bytes(-1), 4);
            else if (curPrompt.Type == MSG_SELECT_EFFECTYN || curPrompt.Type == MSG_SELECT_YESNO) OCG_DuelSetResponse(duel, Int32Bytes(0), 4);
            else break;
            curPrompt = Advance(duel, ref hint, tr, "", "");
        }
        int cg = 0;
        while (curPrompt.Type == MSG_SELECT_CHAIN && cg++ < 10)
        {
            OCG_DuelSetResponse(duel, Int32Bytes(-1), 4);
            curPrompt = Advance(duel, ref hint, tr, "", "");
        }
        tr.PassiveDefender = savedPassive;
        tr.OppFiredCount = 0;
        tr.OppBaitedWeight = 0.0;
        tr.OppFiredCards.Clear();
        tr.OppCardFires.Clear();
        tr.NeutralizedOppCodes.Clear();
        tr.FuwalosFired = false;
        return duel;
    }

    private static readonly HashSet<string> _keptLiveHts = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
    {
        "Ash Blossom & Joyous Spring", "Maxx \"C\"", "Droll & Lock Bird", "Ghost Ogre & Snow Rabbit",
        "Nibiru, the Primal Being", "Effect Veiler", "Ghost Belle & Haunted Mansion", "Fydraulis Harmonia"
    };

    private static void EvaluateMp2Board(BoardState b, DuelTracker tr, out int mp2Int, out double mp2Score, out string summary)
    {
        mp2Int = 0; mp2Score = 0.0;
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var names = new List<string>();
        int spellFuel = b.Hand.Count(h => (h.Type & TYPE_SPELL) != 0);
        // Never double-count kept live handtraps as discard fodder for Dragoon/Gaze!
        int discardFuel = b.Hand.Count(h => !_keptLiveHts.Contains(h.Name));
        bool hasAnyWc = b.MZone.Any(m => m.Name.IndexOf("Witchcrafter", StringComparison.OrdinalIgnoreCase) >= 0);
        bool hasWcSpellInHand = b.Hand.Any(h => (h.Type & TYPE_SPELL) != 0 && h.Name.IndexOf("Witchcrafter", StringComparison.OrdinalIgnoreCase) >= 0);
        bool hasDmTarget = b.MZone.Any(m => m.Name.IndexOf("Dark Magician", StringComparison.OrdinalIgnoreCase) >= 0)
                        || b.GY.Any(g => g.Name.IndexOf("Dark Magician", StringComparison.OrdinalIgnoreCase) >= 0);
        bool hasDragoonInEd = b.Extra.Any(e => e.Name == "Red-Eyes Dark Dragoon");
        bool hasOpenMmz = b.MZone.Count(m => m.Seq < 5) < 5;
        int edQuickLinkBudget = b.Extra.Count(e => e.Name == "S:P Little Knight" || e.Name == "Charmer Quartet in Bloom");
        bool hasFancyBall = b.MZone.Any(m => m.Name == "W:P Fancy Ball");
        bool hasViceMadame = b.MZone.Any(m => m.Name == "Witchcrafter Vice-Madame");
        int nonFusionScTriggers = b.MZone.Count(m =>
            m.Name == "Witchcrafter Haine" || m.Name == "Witchcrafter Madame Verre" ||
            m.Name == "Dark Magician, the Pharaoh's Servant" || m.Name == "Selene, Queen of the Master Magicians" ||
            m.Name == "Witchcrafter Genni" || m.Name == "Witchcrafter Pittore" ||
            m.Name == "Witchcrafter Schmietta" || m.Name == "Witchcrafter Potterie" || m.Name == "Witchcrafter Seed");
        int quickSpellTriggers = b.SZone.Count(s => (s.Type & TYPE_SPELL) != 0 && _settableDisruptions.ContainsKey(s.Name));
        int viceTriggers = nonFusionScTriggers + quickSpellTriggers;
        int totalSpellsFieldGy = b.SZone.Count(s => (s.Type & TYPE_SPELL) != 0) + b.GY.Count(g => (g.Type & TYPE_SPELL) != 0);
        int seleneReqSpells = tr.SeleneUsedT1 ? 6 : 3;
        Func<ZoneCard, bool> isSeleneTarget = (ZoneCard g) =>
            g.Name == "Red-Eyes Dark Dragoon" || g.Name == "Witchcrafter Haine" || g.Name == "Witchcrafter Madame Verre" ||
            g.Name == "Dark Magician, the Pharaoh's Servant" || g.Name == "Witchcrafter Vice-Madame" || g.Name == "Witchcrafter Seed";
        bool hasSeleneLiveTarget = b.GY.Any(isSeleneTarget) || b.Hand.Any(isSeleneTarget);
        bool seedAvail = !b.MZone.Any(m => m.Name == "Witchcrafter Seed") && !b.GY.Any(g => g.Name == "Witchcrafter Seed") && !b.Banished.Any(r => r.Name == "Witchcrafter Seed");
        bool bigWcAvail = (!b.MZone.Any(m => m.Name == "Witchcrafter Madame Verre") && !b.GY.Any(g => g.Name == "Witchcrafter Madame Verre") && !b.Banished.Any(r => r.Name == "Witchcrafter Madame Verre"))
                       || (!b.MZone.Any(m => m.Name == "Witchcrafter Haine") && !b.GY.Any(g => g.Name == "Witchcrafter Haine") && !b.Banished.Any(r => r.Name == "Witchcrafter Haine"));

        foreach (var m in b.MZone)
        {
            if (m.Name == "Witchcrafter Pupils" && !hasWcSpellInHand) continue;
            if (m.Name == "Witchcrafter Vice-Madame" && viceTriggers == 0) continue;
            if (m.Name == "Selene, Queen of the Master Magicians" && (totalSpellsFieldGy < seleneReqSpells || !hasOpenMmz || !hasSeleneLiveTarget)) continue;
            if (m.Name == "Witchcrafter Madame Verre" || m.Name == "Witchcrafter Haine" || m.Name == "Dark Magician, the Pharaoh's Servant")
            {
                if (spellFuel <= 0) continue;
                spellFuel--;
                discardFuel = Math.Max(0, discardFuel - 1);
            }
            if (m.Name == "Red-Eyes Dark Dragoon")
            {
                if (discardFuel <= 0) continue;
                discardFuel--;
            }
            if (m.Name == "I:P Masquerena")
            {
                if (b.MZone.Count < 2 || edQuickLinkBudget <= 0) continue;
                edQuickLinkBudget--;
            }
            // Universal Lua-driven Boss Fuel Rules (for ANY archetype not handled by explicit Witchcrafter checks above)
            if (m.Name != "Witchcrafter Madame Verre" && m.Name != "Witchcrafter Haine" && m.Name != "Dark Magician, the Pharaoh's Servant" && m.Name != "Red-Eyes Dark Dragoon" && m.Name != "Witchcrafter Pupils")
            {
                BossFuelRule bfr;
                if (_bossFuelRules.TryGetValue(m.Name, out bfr))
                {
                    if (bfr.NeedsSpellDiscard) { if (spellFuel <= 0) continue; spellFuel--; discardFuel = Math.Max(0, discardFuel - 1); }
                    else if (bfr.NeedsDiscard) { if (discardFuel <= 0) continue; discardFuel--; }
                }
            }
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
            if (s.Name == "The Gaze of Timaeus")
            {
                if (!hasDmTarget || !hasDragoonInEd || discardFuel <= 0) continue;
                discardFuel--;
            }
            if (s.Name == "Witchcrafter Celebration" && !hasAnyWc) continue;
            if (s.Name == "Witchcrafter Distortion" && !b.MZone.Any(m => m.Level >= 5 && m.Name.IndexOf("Witchcrafter", StringComparison.OrdinalIgnoreCase) >= 0)) continue;
            if (s.Name == "Verre Magic - Lacrima of Light")
            {
                bool viaSeed = hasOpenMmz && hasAnyWc && seedAvail;
                bool viaBigWc = hasOpenMmz && spellFuel > 0 && bigWcAvail;
                if (!viaSeed && !viaBigWc) continue;
                if (!viaSeed) { spellFuel--; discardFuel = Math.Max(0, discardFuel - 1); }
            }
            BossProfile sbp;
            if ((_settableDisruptions.TryGetValue(s.Name, out sbp) || (_dynamicBosses.TryGetValue(s.Name, out sbp) && sbp.Zone == "SZONE")) && seen.Add("SZ:" + s.Name))
            {
                mp2Int += sbp.IntCount; mp2Score += 1.8; names.Add(s.Name);
            }
        }
        foreach (var g in b.GY)
        {
            BossProfile gbp;
            if (_gyDisruptions.TryGetValue(g.Name, out gbp) && seen.Add("GY:" + g.Name))
            {
                mp2Int += gbp.IntCount; mp2Score += 1.6; names.Add(g.Name + " (GY)");
            }
        }
        // Full synergy parity with OcgLiveSolver (Fancy Ball -> Opp-Turn Link, Vice-Madame 2nd eff, kept live HTs!)
        if (hasFancyBall && b.MZone.Count >= 2 && edQuickLinkBudget > 0 && seen.Add("SYN:FancyBallLink"))
        {
            edQuickLinkBudget--;
            mp2Int += 1; mp2Score += 1.9;
            names.Add("Fancy Ball -> Opp-Turn Link");
        }
        if (hasViceMadame && seen.Contains("Witchcrafter Vice-Madame") && (viceTriggers >= 2 || (viceTriggers >= 1 && spellFuel >= 1)) && seen.Add("SYN:ViceMadame2nd"))
        {
            mp2Int += 1; mp2Score += 1.8;
            names.Add("Vice-Madame (2nd eff)");
        }
        var keptHts = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var h in b.Hand) if (_keptLiveHts.Contains(h.Name)) keptHts.Add(h.Name);
        int htCnt = Math.Min(3, keptHts.Count);
        if (htCnt > 0)
        {
            mp2Int += htCnt; mp2Score += htCnt * 1.4;
            names.Add("[+" + htCnt + " Hand HT]");
        }
        summary = names.Count > 0 ? string.Join(" + ", names) : "(none)";
    }

    private static double ScoreGoingSecondState(BoardState b, DuelTracker tr, int initOppCards, double initOppThreat, int initOppLP, int stepCount, out bool isOtk, out bool cleared, out int mp2Int, out string endSum)
    {
        isOtk = (tr.WinPlayer == 0 || tr.P1LP <= 0);
        // Count remaining ACTIVE (non-neutralized) opponent monsters & S/T so Forbidden Crown / Imperm neutralization is properly credited!
        int activeOppMons = b.OppMZone.Count(m => !tr.NeutralizedOppCodes.Contains(m.Code));
        int oppRemTotal = b.OppMZone.Count + b.OppSZone.Count;
        // True Board Clear requires actually removing opponent's cards (Crowned/Impermed monsters still wake up on Turn 4!)
        cleared = (oppRemTotal == 0);

        double mp2Score;
        EvaluateMp2Board(b, tr, out mp2Int, out mp2Score, out endSum);
        if (isOtk) return Math.Max(92.0, 100.0 - stepCount * 0.12);

        int dmg = Math.Max(0, initOppLP - Math.Max(0, tr.P1LP));

        // Smooth Threat-Neutralized ratio (0..1) — ZERO +25 discontinuous cliff!
        // A neutralized (Crowned/Impermed) monster still sitting on opp's field counts as 60% neutralized (40% remains since it wakes up next turn!)
        double remThreat = 0.0;
        foreach (var m in b.OppMZone)
        {
            if ((m.Pos & POS_FACEUP) == 0) { remThreat += 0.8; continue; }
            double tw = Math.Max(0.5, GetOppProfile(m.Code).ThreatWeight);
            remThreat += tr.NeutralizedOppCodes.Contains(m.Code) ? (tw * 0.40) : tw;
        }
        foreach (var s in b.OppSZone)
        {
            remThreat += ((s.Pos & POS_FACEUP) != 0) ? Math.Max(0.4, GetOppProfile(s.Code).ThreatWeight) : 1.2;
        }
        double threatClearFrac = initOppThreat > 0.1
            ? Math.Max(0.0, Math.Min(1.0, (initOppThreat - remThreat) / initOppThreat))
            : (oppRemTotal == 0 ? 1.0 : 0.0);
        double effRemCards = activeOppMons + (b.OppMZone.Count - activeOppMons) * 0.45 + b.OppSZone.Count;
        double cardClearFrac = initOppCards > 0
            ? Math.Max(0.0, Math.Min(1.0, (initOppCards - effRemCards) / (double)initOppCards))
            : 1.0;

        // Smooth Going-Second Score (0..90): rewards neutralizing threats (including Forbidden Crown!), ACTUALLY removing them, building real MP2 INTs, & damage!
        double clearBonus = (oppRemTotal == 0) ? 7.5 : (b.OppMZone.Count == 0 ? 4.0 : (activeOppMons == 0 ? 2.0 : 0.0));
        double baseScore =
            threatClearFrac * 26.0 +
            cardClearFrac * 10.0 +
            clearBonus +
            Math.Min(36.0, mp2Int * 5.2) +
            Math.Min(12.0, dmg / 650.0) +
            Math.Min(6.0, tr.OppBaitedWeight * 0.45) -
            Math.Min(10.0, remThreat * 0.45);

        return Math.Max(0.0, Math.Min(90.0, baseScore - stepCount * 0.04));
    }

    private static int PickTtChoice(string stateKey, List<string> keys, List<DecisionRecord> decisions, int stepIdx, Random rng, int worldIdx, float[] azState, bool isRoot, out TtNode outNode, List<float[]> azActFeats = null)
    {
        TtNode node = _tt.GetOrAdd(stateKey, _ => new TtNode());
        outNode = node;
        var az = _azModel;
        if (az != null && azState != null && node.Priors == null)
        {
            double[] pr; double nv;
            if (az.FeatureVersion >= 3 && azActFeats != null && azActFeats.Count == keys.Count)
                az.EvaluateV3(azState, azActFeats, out pr, out nv);
            else
                az.Evaluate(azState, keys, out pr, out nv);
            var map = new Dictionary<string, double>(keys.Count);
            for (int i = 0; i < keys.Count; i++) map[keys[i]] = pr[i];
            lock (node) { if (node.Priors == null) { node.Priors = map; node.NetValue = nv; } }
        }

        double rScale = Math.Max(40.0, Volatile.Read(ref _globalBestScore));
        int wc = Math.Max(1, _worldCount);
        int wSlot = worldIdx % wc;

        int bestIdx = 0;
        string chosenKey;
        lock (node)
        {
            if (wSlot < 31) node.WorldReachMask |= (1 << wSlot);
            int parentV = Math.Max(1, node.TotalVisits);
            double logN = Math.Log(parentV + 1.0);
            double sqrtN = Math.Sqrt(parentV + 1.0);
            double bestVal = -1e9;
            bool usePuct = node.Priors != null && node.Priors.Count > 0;
            double priorValFallback = (node.NetValue >= 0 ? node.NetValue : 0.35);

            for (int i = 0; i < keys.Count; i++)
            {
                ActionStat st;
                node.Actions.TryGetValue(keys[i], out st);
                double val;
                if (usePuct)
                {
                    double prior;
                    if (!node.Priors.TryGetValue(keys[i], out prior)) prior = 1.0 / Math.Max(1, keys.Count);
                    bool isG2FloorKey = keys[i] == "ACT:Forbidden Crown@2" || keys[i] == "ACT:Infinite Impermanence@2" || keys[i] == "ACT:Triple Tactics Talent@2" || keys[i] == "SP:S:P Little Knight" || keys[i] == "ACT:Witchcrafter Haine@4" || keys[i] == "ACT:Witchcrafter Madame Verre@4";
                    if (!isG2FloorKey && _g2Breakers.Count > 0 && keys[i].StartsWith("ACT:"))
                    {
                        int atIdx = keys[i].IndexOf('@');
                        string cn = atIdx > 4 ? keys[i].Substring(4, atIdx - 4) : keys[i].Substring(4);
                        if (_g2Breakers.Contains(cn)) isG2FloorKey = true;
                    }
                    if (_exportAzSamples && isG2FloorKey)
                        prior = Math.Max(prior, 0.16);
                    if (isRoot) prior = 0.68 * prior + 0.32 * (0.5 + rng.NextDouble()) / Math.Max(1, keys.Count);
                    int v = st == null ? 0 : st.Visits;
                    double q;
                    double wBonus = 0.0;
                    if (v > 0 && wc > 1 && st.WorldMax != null && st.WorldMax.Length == wc)
                    {
                        double sumWMax = 0.0;
                        int activeW = 0;
                        double priorRaw = priorValFallback * rScale;
                        for (int w = 0; w < wc; w++)
                        {
                            if (w < 31 && (node.WorldReachMask & (1 << w)) == 0) continue;
                            activeW++;
                            sumWMax += (st.WorldVisits[w] > 0 && st.WorldMax[w] > -1e8) ? st.WorldMax[w] : priorRaw;
                        }
                        double evMax = activeW > 0 ? (sumWMax / activeW) : priorRaw;
                        q = (0.72 * evMax + 0.28 * (st.SumReward / v)) / rScale;
                        if (st.WorldVisits[wSlot] == 0) wBonus = 0.12 * _azCPuct * prior;
                    }
                    else
                    {
                        q = (v > 0) ? ((0.72 * st.MaxReward + 0.28 * (st.SumReward / v)) / rScale) : priorValFallback;
                    }
                    val = q + _azCPuct * prior * sqrtN / (1.0 + v) + wBonus + rng.NextDouble() * 0.02;
                }
                else
                {
                    int minV = isRoot ? 3 : 1;
                    if (st == null || st.Visits < minV)
                        val = 200.0 - (st == null ? 0 : st.Visits) * 10.0 + rng.NextDouble() * 2.0;
                    else
                        val = (0.75 * st.MaxReward + 0.25 * (st.SumReward / st.Visits)) / rScale + (isRoot ? 1.5 : 1.1) * Math.Sqrt(logN / st.Visits) + rng.NextDouble() * 0.05;
                }
                if (val > bestVal) { bestVal = val; bestIdx = i; }
            }
            chosenKey = keys[bestIdx];
            if (!node.Actions.ContainsKey(chosenKey))
            {
                var ns = new ActionStat();
                if (wc > 1) { ns.WorldMax = new double[wc]; ns.WorldVisits = new int[wc]; for (int w = 0; w < wc; w++) ns.WorldMax[w] = -1e9; }
                node.Actions[chosenKey] = ns;
            }
        }
        decisions.Add(new DecisionRecord { Node = node, ActionKey = chosenKey, StepIdx = stepIdx });
        return bestIdx;
    }

    private static void RunRealEndPhase(IntPtr duel, ref ulong hint, DuelTracker tr, Prompt p)
    {
        if (p.Type != MSG_SELECT_IDLECMD) return;
        OCG_DuelSetResponse(duel, Int32Bytes(7), 4);
        p = Advance(duel, ref hint, tr, "", "");
        int guard = 0;
        while (p.Type != MSG_WIN && p.Type != MSG_RETRY && tr.CurrentPhase == PHASE_END && guard++ < 28)
        {
            if (p.Type == MSG_SELECT_CHAIN)
            {
                int pick = -1;
                for (int i = 0; i < p.Chains.Count; i++) if (p.Chains[i].Name == "Witchcrafter Pupils") { pick = i; break; }
                if (pick < 0)
                {
                    for (int i = 0; i < p.Chains.Count; i++)
                    {
                        if (_nonComboHandtraps.Contains(p.Chains[i].Name)) continue;
                        if (p.Chains[i].Loc == LOCATION_GRAVE || p.Chains[i].Loc == LOCATION_MZONE) { pick = i; break; }
                    }
                }
                OCG_DuelSetResponse(duel, Int32Bytes(pick >= 0 ? pick : (p.Forced ? 0 : -1)), 4);
                p = Advance(duel, ref hint, tr, "", "");
            }
            else if (p.Type == MSG_SELECT_EFFECTYN || p.Type == MSG_SELECT_YESNO)
            {
                OCG_DuelSetResponse(duel, Int32Bytes(1), 4);
                p = Advance(duel, ref hint, tr, "", "");
            }
            else if (p.Type == MSG_SELECT_CARD)
            {
                var idxs = p.Cards.Take(Math.Max(1, (int)p.Min)).Select(c => c.Index).ToList();
                byte[] r = EncodeCardIndices(idxs);
                OCG_DuelSetResponse(duel, r, (uint)r.Length);
                p = Advance(duel, ref hint, tr, "", "");
            }
            else if (p.Type == MSG_SELECT_OPTION)
            {
                OCG_DuelSetResponse(duel, Int32Bytes(0), 4);
                p = Advance(duel, ref hint, tr, "", "");
            }
            else break;
        }
    }

    private static void RunOneRollout(Random rng, int worldIdx, bool passiveDefender, Stopwatch sw, long hardDeadlineMs)
    {
        DuelTracker tr;
        Prompt p;
        IntPtr duel = CreateGoingSecondDuel(worldIdx, passiveDefender, rng, out tr, out p);
        try
        {
            bool traceMe = _diagTrace && Interlocked.Exchange(ref _diagRolloutDone, 1) == 0;
            ulong hint = 0;
            int initOppLP = tr.P1LP;
            BoardState initB = GetBoard(duel);
            if (traceMe)
            {
                DiagLog("INIT_T3 turn=" + tr.TurnNum + " ph=" + tr.CurrentPhase + " pType=" + p.Type + " oppMZ=[" + string.Join("; ", initB.OppMZone.Select(m => m.Name + "(atk=" + m.Attack + ",ov=" + m.OverlayCount + ",pos=" + m.Pos + ")")) + "] oppSZ=[" + string.Join("; ", initB.OppSZone.Select(s => s.Name + "(pos=" + s.Pos + ")")) + "]");
            }
            int initOppCards = initB.OppMZone.Count + initB.OppSZone.Count;
            double initOppThreat = 0.0;
            foreach (var m in initB.OppMZone) initOppThreat += ((m.Pos & POS_FACEUP) != 0) ? Math.Max(0.5, GetOppProfile(m.Code).ThreatWeight) : 0.8;
            foreach (var s in initB.OppSZone) initOppThreat += ((s.Pos & POS_FACEUP) != 0) ? Math.Max(0.4, GetOppProfile(s.Code).ThreatWeight) : 1.2;

            var decisions = new List<DecisionRecord>();
            var steps = new List<string>();
            var planSteps = new List<G2PlanStep>();
            var stepSamples = new List<StepSampleRec>();
            var visited = new HashSet<string>();
            string firstKey = null, firstLabel = null;
            bool enteredBattle = false;

            double bestScore = -1e9;
            bool bestOtk = false, bestCleared = false;
            int bestOppRem = initOppCards, bestOppLP = initOppLP, bestMp2Int = 0;
            string bestSum = "(none)";
            List<string> bestSteps = new List<string>();
            List<G2PlanStep> bestPlanSteps = new List<G2PlanStep>();
            List<string> bestBaited = new List<string>();

            for (int step = 0; step < 38; step++)
            {
                if (sw != null && sw.ElapsedMilliseconds >= hardDeadlineMs) break;
                if (p.Type == MSG_WIN || p.Type == MSG_RETRY || tr.P1LP <= 0 || tr.WinPlayer == 0)
                {
                    if (traceMe) DiagLog("EXIT_TOP step=" + step + " pType=" + p.Type + " oppLP=" + tr.P1LP + " win=" + tr.WinPlayer + " lastErr=" + _lastErr);
                    break;
                }

                // Tactical Battle Phase!
                if (p.Type == MSG_SELECT_BATTLECMD)
                {
                    tr.AttackCount++;
                    BoardState bpB = GetBoard(duel);
                    // Pick attacker cleanly: highest ATK monster, targeting either direct attack or highest-threat opp monster we can beat!
                    var bestAtk = p.Attacks.OrderByDescending(a =>
                    {
                        var zm = bpB.MZone.FirstOrDefault(m => m.Code == a.Code && m.Seq == (int)a.Seq);
                        return zm != null ? zm.Attack : 0;
                    }).First();
                    var atkZm = bpB.MZone.FirstOrDefault(m => m.Code == bestAtk.Code && m.Seq == (int)bestAtk.Seq);
                    int atkVal = atkZm != null ? atkZm.Attack : 0;

                    // If opp has monsters and NONE of our attackers can beat any opp monster, end Battle Phase instead of suiciding!
                    if (bpB.OppMZone.Count > 0)
                    {
                        bool anyBeatable = bpB.OppMZone.Any(om =>
                        {
                            bool fd = (om.Pos & POS_FACEUP) == 0;
                            if (fd) return atkVal >= 1800;
                            int stVal = ((om.Pos & POS_FACEUP_DEFENSE) != 0) ? om.Defense : om.Attack;
                            return atkVal >= stVal;
                        });
                        if (!anyBeatable)
                        {
                            OCG_DuelSetResponse(duel, Int32Bytes(p.CanMain2 ? 2 : 3), 4);
                            p = Advance(duel, ref hint, tr, "", "");
                            continue;
                        }
                    }

                    steps.Add("Attack with " + bestAtk.Name);
                    OCG_DuelSetResponse(duel, Int32Bytes((bestAtk.Index << 16) | 1), 4);
                    p = Advance(duel, ref hint, tr, bestAtk.Name, "ATTACK");
                    int bg = 0;
                    while (p.Type != MSG_SELECT_BATTLECMD && p.Type != MSG_SELECT_IDLECMD && p.Type != MSG_WIN && p.Type != MSG_RETRY && bg++ < 25)
                    {
                        if (p.Type == MSG_SELECT_CARD)
                        {
                            // Smart attack target: prioritize beatable floodgates/threats with highest ThreatWeight!
                            var oppTargets = p.Cards.Where(c => c.Con == 1).ToList();
                            int ti = 0;
                            if (oppTargets.Count > 0)
                            {
                                var pickT = oppTargets.OrderByDescending(c =>
                                {
                                    var zm = bpB.OppMZone.FirstOrDefault(m => m.Code == c.Code && m.Seq == (int)c.Seq);
                                    bool fd = zm == null || (zm.Pos & POS_FACEUP) == 0;
                                    int stVal = fd ? 1500 : (((zm.Pos & POS_FACEUP_DEFENSE) != 0) ? zm.Defense : zm.Attack);
                                    bool canBeat = atkVal >= stVal;
                                    var prof = GetOppProfile(c.Code);
                                    double tSc = (canBeat ? 50.0 : -50.0) + (fd ? 2.0 : prof.ThreatWeight * 4.0) + ((zm != null && (zm.Pos & POS_FACEUP_ATTACK) != 0) ? Math.Max(0, atkVal - stVal) / 400.0 : 0.0);
                                    if (!fd && prof.FloatingTrigger) tSc -= 3.0;
                                    return tSc;
                                }).First();
                                ti = pickT.Index;
                            }
                            byte[] r = EncodeCardIndices(new List<int> { ti });
                            OCG_DuelSetResponse(duel, r, (uint)r.Length); p = Advance(duel, ref hint, tr, bestAtk.Name, "ATTACK"); continue;
                        }
                        if (p.Type == MSG_SELECT_CHAIN) { OCG_DuelSetResponse(duel, Int32Bytes(p.Forced ? 0 : -1), 4); p = Advance(duel, ref hint, tr, "", ""); continue; }
                        if (p.Type == MSG_SELECT_EFFECTYN || p.Type == MSG_SELECT_YESNO) { OCG_DuelSetResponse(duel, Int32Bytes(1), 4); p = Advance(duel, ref hint, tr, "", ""); continue; }
                        if (p.Type == MSG_SELECT_OPTION) { OCG_DuelSetResponse(duel, Int32Bytes(0), 4); p = Advance(duel, ref hint, tr, "", ""); continue; }
                        break;
                    }
                    BoardState afterAtk = GetBoard(duel);
                    bool iOtk, iClr; int iMp2; string iSum;
                    double sc = ScoreGoingSecondState(afterAtk, tr, initOppCards, initOppThreat, initOppLP, steps.Count, out iOtk, out iClr, out iMp2, out iSum);
                    if (iOtk) { bestScore = sc; bestOtk = iOtk; bestCleared = iClr; bestOppRem = afterAtk.OppMZone.Count + afterAtk.OppSZone.Count; bestOppLP = tr.P1LP; bestMp2Int = iMp2; bestSum = iSum; bestSteps = new List<string>(steps); bestPlanSteps = new List<G2PlanStep>(planSteps); bestBaited = new List<string>(tr.OppFiredCards); break; }
                    continue;
                }

                if (p.Type != MSG_SELECT_IDLECMD) { if (traceMe) DiagLog("EXIT_NON_IDLE step=" + step + " pType=" + p.Type); break; }

                BoardState board = GetBoard(duel);
                bool curOtk, curClr; int curMp2; string curSum;
                double curSc = ScoreGoingSecondState(board, tr, initOppCards, initOppThreat, initOppLP, steps.Count, out curOtk, out curClr, out curMp2, out curSum);
                if (curOtk)
                {
                    bestScore = curSc; bestOtk = curOtk; bestCleared = curClr; bestOppRem = board.OppMZone.Count + board.OppSZone.Count;
                    bestOppLP = tr.P1LP; bestMp2Int = curMp2; bestSum = curSum; bestSteps = new List<string>(steps); bestBaited = new List<string>(tr.OppFiredCards);
                    break;
                }

                // Blind state signature (NEVER includes face-down opp card codes or unrevealed opp hand codes!)
                string oppVis = string.Join(",", board.OppMZone.Select(m => (m.Pos & POS_FACEUP) != 0 ? (m.Code + ":" + m.OverlayCount) : "FD"));
                string oppStVis = string.Join(",", board.OppSZone.Select(s => (s.Pos & POS_FACEUP) != 0 ? s.Code.ToString() : "FD"));
                string sig = tr.CurrentPhase + "|" + string.Join(",", board.MZone.Select(m => m.Code)) + "|" + string.Join(",", board.Hand.Select(h => h.Code)) + "|" + oppVis + "|" + oppStVis + "|" + tr.OppFiredCount + "|" + tr.P1LP;
                if (!visited.Add(sig)) { if (traceMe) DiagLog("EXIT_VISITED step=" + step + " sig=" + sig); break; }

                var keys = new List<string>();
                var codes = new List<int>();
                var labels = new List<string>();
                var actCards = new List<string>();
                var actTypes = new List<string>();
                var actCodes = new List<uint>();
                var actLocs = new List<uint>();
                var seen = new HashSet<string>();

                foreach (var sp in p.SpSummons)
                {
                    if (_nonComboHandtraps.Contains(sp.Name)) continue;
                    string k = "SP:" + sp.Name;
                    if (!seen.Add(k)) continue;
                    CardEntry ce;
                    string at = (_cards.TryGetValue(sp.Code, out ce) && (ce.Type & TYPE_LINK) != 0) ? "LINK" : "SP";
                    keys.Add(k); codes.Add((sp.Index << 16) | 1); labels.Add("Special Summon " + sp.Name); actCards.Add(sp.Name); actTypes.Add(at); actCodes.Add(sp.Code); actLocs.Add(sp.Loc);
                }
                foreach (var act in p.Activates)
                {
                    if (_nonComboHandtraps.Contains(act.Name) || _oppTurnOnlyActs.Contains(act.Name)) continue;
                    bool isPendScale = act.Desc == 1160 && act.Loc == LOCATION_HAND;
                    string k = isPendScale
                        ? ("SCALE:" + act.Name)
                        : ("ACT:" + act.Name + "@" + act.Loc + (act.Desc != 0 ? ("#" + act.Desc) : ""));
                    if (!seen.Add(k)) continue;
                    string at = isPendScale ? "SCALE" : "ACT";
                    string lbl = isPendScale ? ("Place Scale " + act.Name) : ("Activate " + act.Name);
                    keys.Add(k); codes.Add((act.Index << 16) | 5); labels.Add(lbl); actCards.Add(act.Name); actTypes.Add(at); actCodes.Add(act.Code); actLocs.Add(act.Loc);
                }
                foreach (var sm in p.Summons)
                {
                    if (_nonComboHandtraps.Contains(sm.Name) && board.MZone.Count == 0 && board.Extra.All(e => (e.Type & (TYPE_LINK | TYPE_SYNCHRO | TYPE_XYZ)) == 0)) continue;
                    string k = "NS:" + sm.Name;
                    if (!seen.Add(k)) continue;
                    keys.Add(k); codes.Add((sm.Index << 16) | 0); labels.Add("Normal Summon " + sm.Name); actCards.Add(sm.Name); actTypes.Add("NS"); actCodes.Add(sm.Code); actLocs.Add(sm.Loc);
                }
                bool meaningfulBp = false;
                if (p.CanBattle && !enteredBattle)
                {
                    int myMaxAtk = 0;
                    foreach (var zm in board.MZone) if ((zm.Pos & POS_FACEUP_ATTACK) != 0 && zm.Attack > myMaxAtk) myMaxAtk = zm.Attack;
                    meaningfulBp = myMaxAtk > 0 && (board.OppMZone.Count == 0 || board.OppMZone.Any(om =>
                    {
                        if ((om.Pos & POS_FACEUP) == 0) return myMaxAtk >= 1500;
                        int stVal = ((om.Pos & POS_FACEUP_DEFENSE) != 0) ? om.Defense : om.Attack;
                        return myMaxAtk >= stVal;
                    }));
                    if (meaningfulBp)
                    {
                        keys.Add("ENTER_BP"); codes.Add(6); labels.Add("[Enter Battle Phase]"); actCards.Add(""); actTypes.Add("BP"); actCodes.Add(0); actLocs.Add(0);
                    }
                }
                if (tr.CurrentPhase == PHASE_MAIN2 || (tr.CurrentPhase == PHASE_MAIN1 && !meaningfulBp))
                {
                    foreach (var ss in p.SSets)
                    {
                        if (!_settableDisruptions.ContainsKey(ss.Name) && !_settableComboCards.Contains(ss.Name)) continue;
                        string k = "SET:" + ss.Name;
                        if (!seen.Add(k)) continue;
                        keys.Add(k); codes.Add((ss.Index << 16) | 4); labels.Add("Set " + ss.Name); actCards.Add(ss.Name); actTypes.Add("SET"); actCodes.Add(ss.Code); actLocs.Add(ss.Loc);
                    }
                    if (tr.CurrentPhase == PHASE_MAIN2 || keys.Count == 0)
                    {
                        keys.Add("STOP"); codes.Add(7); labels.Add("[End Turn]"); actCards.Add(""); actTypes.Add("STOP"); actCodes.Add(0); actLocs.Add(0);
                    }
                }
                if (keys.Count == 0) { if (traceMe) DiagLog("EXIT_NO_KEYS step=" + step); break; }

                float[] azState = (_azModel != null) ? EncodeState(_azModel, board, tr, step, p.CanBattle && !enteredBattle, curMp2) : null;
                List<float[]> azActFeats = null;
                if (_azModel != null && _azModel.FeatureVersion >= 3)
                {
                    azActFeats = new List<float[]>(keys.Count);
                    for (int ai = 0; ai < keys.Count; ai++)
                        azActFeats.Add(EncodeActionV3(keys[ai], actTypes[ai], actCodes[ai], actLocs[ai], actCards[ai], board, tr));
                }
                TtNode chosenNode;
                int pickA = PickTtChoice(sig, keys, decisions, step, rng, worldIdx, azState, step == 0, out chosenNode, azActFeats);

                if (_exportAzSamples && azState != null)
                {
                    stepSamples.Add(new StepSampleRec
                    {
                        StateSig = sig,
                        AzState = azState,
                        ChosenKey = keys[pickA],
                        LegalKeys = (_azModel != null && _azModel.FeatureVersion >= 3) ? new List<string>(keys) : null,
                        LegalFeats = (_azModel != null && _azModel.FeatureVersion >= 3) ? azActFeats : null,
                        Node = chosenNode,
                        IsPostBranch = (tr.OppFiredCount > 0 || tr.DrawsDuringCombo > 0)
                    });
                }

                if (step == 0) { firstKey = keys[pickA]; firstLabel = labels[pickA]; }
                if (actTypes[pickA] == "STOP")
                {
                    RunRealEndPhase(duel, ref hint, tr, p);
                    steps.Add("[End Phase]");
                    break;
                }
                if (codes[pickA] == 6) enteredBattle = true;
                if (actTypes[pickA] == "NS") { tr.NsUsed = true; tr.SummonCount++; }
                else if (actTypes[pickA] == "SP" || actTypes[pickA] == "LINK") tr.SummonCount++;
                if (actTypes[pickA] == "ACT" && actCards[pickA] == "Selene, Queen of the Master Magicians") tr.SeleneUsedT1 = true;
                tr.LastP0ActCard = actCards[pickA];
                tr.LastP0ActType = actTypes[pickA];
                steps.Add(labels[pickA]);
                var curPlanStep = new G2PlanStep
                {
                    actionKey = keys[pickA],
                    actionType = actTypes[pickA],
                    cardName = actCards[pickA],
                    cardCode = actCodes[pickA],
                    loc = actLocs[pickA]
                };
                planSteps.Add(curPlanStep);
                if (traceMe) DiagLog("STEP " + step + ": " + labels[pickA] + " (" + keys[pickA] + ")");

                int handBefore = board.Hand.Count;
                OCG_DuelSetResponse(duel, Int32Bytes(codes[pickA]), 4);
                p = Advance(duel, ref hint, tr, actCards[pickA], actTypes[pickA]);

                int subG = 0;
                while (p.Type != MSG_SELECT_IDLECMD && p.Type != MSG_SELECT_BATTLECMD && p.Type != MSG_WIN && p.Type != MSG_RETRY && subG++ < 38)
                {
                    if (p.Type == MSG_SELECT_CHAIN)
                    {
                        if (tr.OppChainedOnCurrentChain)
                        {
                            var openCl2 = GetOpenG2Cl2Responses(duel, tr, p.Chains);
                            if (openCl2.Count > 0)
                            {
                                var dk = openCl2.Select(c => "CL2:" + c.Name).ToList(); dk.Add("CL2:PASS");
                                TtNode dn;
                                int di = PickTtChoice(sig + "|" + keys[pickA] + "|CL2" + subG, dk, decisions, step, rng, worldIdx, null, false, out dn);
                                if (di < openCl2.Count)
                                {
                                    tr.OppChainedOnCurrentChain = false;
                                    steps.Add("CL2 " + openCl2[di].Name);
                                    OCG_DuelSetResponse(duel, Int32Bytes(openCl2[di].Index), 4);
                                    p = Advance(duel, ref hint, tr, actCards[pickA], actTypes[pickA]); continue;
                                }
                                OCG_DuelSetResponse(duel, Int32Bytes(p.Forced ? 0 : -1), 4);
                                p = Advance(duel, ref hint, tr, actCards[pickA], actTypes[pickA]); continue;
                            }
                        }
                        int chPick = -1;
                        for (int i = 0; i < p.Chains.Count; i++)
                        {
                            var ch = p.Chains[i];
                            if (_nonComboHandtraps.Contains(ch.Name) || _oppTurnOnlyActs.Contains(ch.Name) || ch.Name == "Selene, Queen of the Master Magicians") continue;
                            chPick = i; break;
                        }
                        OCG_DuelSetResponse(duel, Int32Bytes(chPick >= 0 ? chPick : (p.Forced ? 0 : -1)), 4);
                        p = Advance(duel, ref hint, tr, actCards[pickA], actTypes[pickA]); continue;
                    }
                    if (p.Type == MSG_SELECT_EFFECTYN)
                    {
                        string nm = CardName(p.SingleCode);
                        int yn = (_nonComboHandtraps.Contains(nm) || _oppTurnOnlyActs.Contains(nm)) ? 0 : 1;
                        OCG_DuelSetResponse(duel, Int32Bytes(yn), 4); p = Advance(duel, ref hint, tr, actCards[pickA], actTypes[pickA]); continue;
                    }
                    if (p.Type == MSG_SELECT_YESNO) { OCG_DuelSetResponse(duel, Int32Bytes(1), 4); p = Advance(duel, ref hint, tr, actCards[pickA], actTypes[pickA]); continue; }
                    if (p.Type == MSG_SELECT_OPTION || p.Type == MSG_ANNOUNCE_NUMBER)
                    {
                        int oi = 0;
                        if (p.Options.Count > 1)
                        {
                            var ok = new List<string>();
                            for (int k = 0; k < p.Options.Count; k++) ok.Add("OPT:" + k);
                            TtNode dn;
                            oi = PickTtChoice(sig + "|" + keys[pickA] + "|OPT" + subG, ok, decisions, step, rng, worldIdx, null, false, out dn);
                        }
                        curPlanStep.subOptions.Add(oi);
                        OCG_DuelSetResponse(duel, Int32Bytes(oi), 4); p = Advance(duel, ref hint, tr, actCards[pickA], actTypes[pickA]); continue;
                    }
                    if (p.Type == MSG_SELECT_CARD || p.Type == MSG_SELECT_TRIBUTE)
                    {
                        if (p.Cards.Count == 0) break;
                        var oppC = p.Cards.Where(c => c.Con == 1).ToList();
                        List<CardRef> chosen;
                        if (oppC.Count >= (int)p.Min)
                        {
                            // Smart TT targeting on opponent cards ranked by Universal ThreatWeight!
                            var rankedOpp = oppC.OrderByDescending(c => GetOppProfile(c.Code).ThreatWeight).ToList();
                            if (p.Min == 1 && p.Max == 1 && rankedOpp.Count > 1)
                            {
                                var ck = rankedOpp.Select((c, idx) => "OPP_TGT:" + idx + ":" + c.Code).ToList();
                                TtNode dn;
                                int ci = PickTtChoice(sig + "|" + keys[pickA] + "|OTGT" + subG, ck, decisions, step, rng, worldIdx, null, false, out dn);
                                chosen = new List<CardRef> { rankedOpp[ci] };
                            }
                            else chosen = rankedOpp.Take(Math.Max(1, (int)p.Min)).ToList();
                            if (actCards[pickA] == "Forbidden Crown" || actCards[pickA] == "Infinite Impermanence" || actCards[pickA] == "Forbidden Droplet" ||
                                actCards[pickA] == "Dark Ruler No More" || actCards[pickA] == "Book of Moon" || actCards[pickA] == "Effect Veiler")
                            {
                                foreach (var tc in chosen) tr.NeutralizedOppCodes.Add(tc.Code);
                            }
                        }
                        else
                        {
                            var dist = new List<CardRef>(); var sn = new HashSet<string>();
                            foreach (var c in p.Cards) if (sn.Add(c.Name + "@" + c.Loc)) dist.Add(c);
                            if (dist.Count > 8 && dist.All(c => c.Loc == LOCATION_DECK))
                            {
                                var eng = dist.Where(c => !_nonComboHandtraps.Contains(c.Name) || _gyActiveNames.Contains(c.Name)).ToList();
                                if (eng.Count > 0) dist = eng;
                            }
                            if (p.Min == 1 && p.Max == 1 && dist.Count > 1)
                            {
                                var ck = dist.Select(c => "C:" + c.Name).ToList();
                                TtNode dn;
                                int ci = PickTtChoice(sig + "|" + keys[pickA] + "|C" + subG, ck, decisions, step, rng, worldIdx, null, false, out dn);
                                chosen = new List<CardRef> { dist[ci] };
                            }
                            else if (keys[pickA].Contains("Forbidden Droplet") && p.Max > 1)
                            {
                                int want = Math.Max((int)p.Min, Math.Min((int)p.Max, Math.Max(1, board.OppMZone.Count)));
                                chosen = p.Cards.OrderBy(c => _nonComboHandtraps.Contains(c.Name) ? 0 : 1).ThenBy(_ => rng.Next()).Take(Math.Min(want, p.Cards.Count)).ToList();
                            }
                            else chosen = p.Cards.OrderBy(c => _dynamicBosses.ContainsKey(c.Name) ? 1 : 0).ThenBy(_ => rng.Next()).Take(Math.Max(1, (int)p.Min)).ToList();
                        }
                        foreach (var cc in chosen) curPlanStep.subCardNames.Add(cc.Name);
                        byte[] r = EncodeCardIndices(chosen.Select(c => c.Index).ToList());
                        OCG_DuelSetResponse(duel, r, (uint)r.Length); p = Advance(duel, ref hint, tr, actCards[pickA], actTypes[pickA]); continue;
                    }
                    if (p.Type == MSG_SELECT_UNSELECT_CARD)
                    {
                        if (p.Finishable || p.Cards.Count == 0) { byte[] rf = EncodeUnselect(0, true); OCG_DuelSetResponse(duel, rf, (uint)rf.Length); p = Advance(duel, ref hint, tr, actCards[pickA], actTypes[pickA]); continue; }
                        var oppC = p.Cards.Where(c => c.Con == 1).OrderByDescending(c => GetOppProfile(c.Code).ThreatWeight).FirstOrDefault();
                        int pi;
                        if (oppC != null) pi = oppC.Index;
                        else
                        {
                            var dist = new List<CardRef>(); var sn = new HashSet<string>();
                            foreach (var c in p.Cards) if (sn.Add(c.Name + "@" + c.Loc)) dist.Add(c);
                            if (actTypes[pickA] == "LINK" && dist.Count > 1 && dist.All(c => c.Loc == LOCATION_MZONE))
                            {
                                var climbers = dist.Where(c => c.Name == "Artemis, the Magistus Moon Maiden" || c.Name == "Cross-Sheep" || c.Name == "Cyberse Contract Witch" || c.Name == "Dark Magician of Destruction" || !_dynamicBosses.ContainsKey(c.Name)).ToList();
                                if (climbers.Count > 0) dist = climbers;
                            }
                            if (dist.Count > 1)
                            {
                                var mk = dist.Select(c => "M:" + c.Name).ToList();
                                TtNode dn;
                                int mi = PickTtChoice(sig + "|" + keys[pickA] + "|U" + subG, mk, decisions, step, rng, worldIdx, null, false, out dn);
                                pi = dist[mi].Index;
                            }
                            else pi = dist[0].Index;
                        }
                        if (pi >= 0 && pi < p.Cards.Count) curPlanStep.subCardNames.Add(p.Cards[pi].Name);
                        byte[] r = EncodeUnselect(pi, false); OCG_DuelSetResponse(duel, r, (uint)r.Length); p = Advance(duel, ref hint, tr, actCards[pickA], actTypes[pickA]); continue;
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
                        byte[] r = EncodeCardIndices(sol); OCG_DuelSetResponse(duel, r, (uint)r.Length); p = Advance(duel, ref hint, tr, actCards[pickA], actTypes[pickA]); continue;
                    }
                    if (traceMe) DiagLog("SUB_BREAK step=" + step + " subG=" + subG + " pType=" + p.Type + " pPlayer=" + p.Player + " cards=" + p.Cards.Count);
                    break;
                }
                int handAfter = (int)OCG_DuelQueryCount(duel, 0, LOCATION_HAND);
                if (handAfter > handBefore + 1) tr.DrawsDuringCombo += (handAfter - handBefore);
            }

            // If ended in MP1 or MP2 without clicking STOP, run Real End Phase cleanly for WC spell recycles!
            if (p.Type == MSG_SELECT_IDLECMD && (tr.CurrentPhase == PHASE_MAIN1 || tr.CurrentPhase == PHASE_MAIN2) && tr.P1LP > 0 && tr.WinPlayer != 0)
            {
                RunRealEndPhase(duel, ref hint, tr, p);
            }

            BoardState fb = GetBoard(duel);
            bool fOtk, fClr; int fMp2; string fSum;
            double fSc = ScoreGoingSecondState(fb, tr, initOppCards, initOppThreat, initOppLP, steps.Count, out fOtk, out fClr, out fMp2, out fSum);
            if (!bestOtk)
            {
                bestScore = fSc; bestOtk = fOtk; bestCleared = fClr; bestOppRem = fb.OppMZone.Count + fb.OppSZone.Count;
                bestOppLP = tr.P1LP; bestMp2Int = fMp2; bestSum = fSum; bestSteps = new List<string>(steps); bestPlanSteps = new List<G2PlanStep>(planSteps); bestBaited = new List<string>(tr.OppFiredCards);
            }
            if (bestScore > Volatile.Read(ref _globalBestScore)) Volatile.Write(ref _globalBestScore, bestScore);

            // Backprop (including per-world WorldMax / WorldVisits for Multi-World EV!)
            int wc = Math.Max(1, _worldCount);
            int wSlot = worldIdx % wc;
            foreach (var dec in decisions)
            {
                lock (dec.Node)
                {
                    dec.Node.TotalVisits++;
                    ActionStat st;
                    if (!dec.Node.Actions.TryGetValue(dec.ActionKey, out st))
                    {
                        st = new ActionStat();
                        if (wc > 1) { st.WorldMax = new double[wc]; st.WorldVisits = new int[wc]; for (int w = 0; w < wc; w++) st.WorldMax[w] = -1e9; }
                        dec.Node.Actions[dec.ActionKey] = st;
                    }
                    st.Visits++;
                    st.SumReward += bestScore;
                    if (bestScore > st.MaxReward) st.MaxReward = bestScore;
                    if (wc > 1 && st.WorldMax != null && st.WorldMax.Length == wc)
                    {
                        st.WorldVisits[wSlot]++;
                        if (bestScore > st.WorldMax[wSlot]) st.WorldMax[wSlot] = bestScore;
                    }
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
                        br = new BranchResult { FirstActionKey = firstKey, FirstLabel = firstLabel, BestScore = -1e9, Worlds = new WorldBest[wc] };
                        for (int w = 0; w < wc; w++) br.Worlds[w] = new WorldBest();
                        _bestByFirst[firstKey] = br;
                    }
                    br.Visits++;
                    var wb = br.Worlds[wSlot];
                    wb.Visits++;
                    if (bestScore > wb.BestScore)
                    {
                        wb.BestScore = bestScore; wb.IsOtk = bestOtk; wb.BoardCleared = bestCleared;
                        wb.OppRemainingCards = bestOppRem; wb.OppLP = bestOppLP; wb.DamageDealt = Math.Max(0, initOppLP - Math.Max(0, bestOppLP));
                        wb.Mp2Int = bestMp2Int; wb.EndboardSummary = bestSum; wb.Steps = bestSteps; wb.PlanSteps = bestPlanSteps; wb.BaitedOppCards = bestBaited;
                        if (_exportAzSamples) wb.Samples = stepSamples;
                    }
                    if (bestScore > br.BestScore)
                    {
                        br.BestScore = bestScore; br.IsOtk = bestOtk; br.BoardCleared = bestCleared;
                        br.OppRemainingCards = bestOppRem; br.OppLP = bestOppLP; br.DamageDealt = Math.Max(0, initOppLP - Math.Max(0, bestOppLP));
                        br.Mp2Int = bestMp2Int; br.EndboardSummary = bestSum; br.Steps = bestSteps; br.PlanSteps = bestPlanSteps; br.BaitedOppCards = bestBaited;
                    }
                }
            }
        }
        finally { OCG_DestroyDuel(duel); }
    }

    private static OppBoardWorld ParseOppBoard(Dictionary<string, object> oppBoard)
    {
        var ow = new OppBoardWorld();
        if (oppBoard == null) return ow;
        if (oppBoard.ContainsKey("defenderPatience")) ow.DefenderPatience = Convert.ToInt32(oppBoard["defenderPatience"]);
        if (oppBoard.ContainsKey("oppLP")) ow.InitialOppLP = Convert.ToInt32(oppBoard["oppLP"]);
        if (oppBoard.ContainsKey("myLP")) ow.InitialMyLP = Convert.ToInt32(oppBoard["myLP"]);
        if (oppBoard.ContainsKey("mzone") && oppBoard["mzone"] is ArrayList)
        {
            foreach (object o in (ArrayList)oppBoard["mzone"])
            {
                var m = o as Dictionary<string, object>;
                if (m == null) continue;
                var spec = new OppMonsterSpec
                {
                    Code = Convert.ToUInt32(m["code"]),
                    Pos = (m.ContainsKey("def") && Convert.ToBoolean(m["def"])) ? POS_FACEUP_DEFENSE : POS_FACEUP_ATTACK,
                    AtkOverride = m.ContainsKey("atkOverride") ? Convert.ToInt32(m["atkOverride"]) : 0
                };
                if (m.ContainsKey("overlays") && m["overlays"] is ArrayList)
                    foreach (object ov in (ArrayList)m["overlays"]) spec.Overlays.Add(Convert.ToUInt32(ov));
                if (m.ContainsKey("equips") && m["equips"] is ArrayList)
                    foreach (object eq in (ArrayList)m["equips"]) spec.Equips.Add(Convert.ToUInt32(eq));
                ow.Monsters.Add(spec);
            }
        }
        if (oppBoard.ContainsKey("szone") && oppBoard["szone"] is ArrayList)
        {
            foreach (object o in (ArrayList)oppBoard["szone"])
            {
                var s = o as Dictionary<string, object>;
                if (s == null) continue;
                ow.Spells.Add(new OppSpellSpec { Code = Convert.ToUInt32(s["code"]), FaceDown = s.ContainsKey("faceDown") && Convert.ToBoolean(s["faceDown"]) });
            }
        }
        if (oppBoard.ContainsKey("gy") && oppBoard["gy"] is ArrayList)
            ow.GyIds = ((ArrayList)oppBoard["gy"]).Cast<object>().Select(x => Convert.ToUInt32(x)).ToArray();
        if (oppBoard.ContainsKey("extra") && oppBoard["extra"] is ArrayList)
            ow.ExtraIds = ((ArrayList)oppBoard["extra"]).Cast<object>().Select(x => Convert.ToUInt32(x)).ToArray();
        if (oppBoard.ContainsKey("hand") && oppBoard["hand"] is ArrayList)
            ow.HandIds = ((ArrayList)oppBoard["hand"]).Cast<object>().Select(x => Convert.ToUInt32(x)).ToArray();
        return ow;
    }

    private static MyBoardSpec ParseMyBoard(Dictionary<string, object> d)
    {
        if (d == null) return null;
        var mb = new MyBoardSpec();
        if (d.ContainsKey("mzone") && d["mzone"] is ArrayList)
        {
            foreach (object o in (ArrayList)d["mzone"])
            {
                var m = o as Dictionary<string, object>;
                if (m == null) continue;
                var spec = new OppMonsterSpec
                {
                    Code = Convert.ToUInt32(m["code"]),
                    Pos = (m.ContainsKey("def") && Convert.ToBoolean(m["def"])) ? POS_FACEUP_DEFENSE : POS_FACEUP_ATTACK,
                    AtkOverride = m.ContainsKey("atkOverride") ? Convert.ToInt32(m["atkOverride"]) : 0
                };
                if (m.ContainsKey("overlays") && m["overlays"] is ArrayList)
                    foreach (object ov in (ArrayList)m["overlays"]) spec.Overlays.Add(Convert.ToUInt32(ov));
                mb.Monsters.Add(spec);
            }
        }
        if (d.ContainsKey("szone") && d["szone"] is ArrayList)
        {
            foreach (object o in (ArrayList)d["szone"])
            {
                var s = o as Dictionary<string, object>;
                if (s == null) continue;
                mb.Spells.Add(new OppSpellSpec { Code = Convert.ToUInt32(s["code"]), FaceDown = s.ContainsKey("faceDown") && Convert.ToBoolean(s["faceDown"]) });
            }
        }
        if (d.ContainsKey("gy") && d["gy"] is ArrayList)
            mb.GyIds = ((ArrayList)d["gy"]).Cast<object>().Select(x => Convert.ToUInt32(x)).ToArray();
        if (d.ContainsKey("banished") && d["banished"] is ArrayList)
            mb.BanishedIds = ((ArrayList)d["banished"]).Cast<object>().Select(x => Convert.ToUInt32(x)).ToArray();
        if (d.ContainsKey("extra") && d["extra"] is ArrayList)
            mb.ExtraIds = ((ArrayList)d["extra"]).Cast<object>().Select(x => Convert.ToUInt32(x)).ToArray();
        if (d.ContainsKey("deck") && d["deck"] is ArrayList)
            mb.DeckIds = ((ArrayList)d["deck"]).Cast<object>().Select(x => Convert.ToUInt32(x)).ToArray();
        return mb;
    }

    private static Dictionary<string, object> SolveRequest(string rootDir, Dictionary<string, object> cfg)
    {
        LoadDatabase(rootDir, cfg, true);
        LoadProfile(cfg);
        LoadAzModelIfNeeded(cfg.ContainsKey("azModelPath") ? Convert.ToString(cfg["azModelPath"]) : "");

        _p0MainIds  = ((ArrayList)cfg["mainDeck"]).Cast<object>().Select(x => Convert.ToUInt32(x)).ToArray();
        _p0ExtraIds = ((ArrayList)cfg["extraDeck"]).Cast<object>().Select(x => Convert.ToUInt32(x)).ToArray();
        _p0HandIds  = ((ArrayList)cfg["hand"]).Cast<object>().Select(x => Convert.ToUInt32(x)).ToArray();

        _oppWorlds.Clear();
        if (cfg.ContainsKey("worldOppBoards") && cfg["worldOppBoards"] is ArrayList)
        {
            foreach (object o in (ArrayList)cfg["worldOppBoards"])
                if (o is Dictionary<string, object>) _oppWorlds.Add(ParseOppBoard((Dictionary<string, object>)o));
        }
        if (_oppWorlds.Count == 0)
            _oppWorlds.Add(ParseOppBoard(cfg.ContainsKey("oppBoard") ? cfg["oppBoard"] as Dictionary<string, object> : null));
        _myBoard = (cfg.ContainsKey("myBoard") && cfg["myBoard"] is Dictionary<string, object>)
            ? ParseMyBoard((Dictionary<string, object>)cfg["myBoard"])
            : null;

        if (cfg.ContainsKey("deckSeeds") && cfg["deckSeeds"] is ArrayList)
            _deckSeeds = ((ArrayList)cfg["deckSeeds"]).Cast<object>().Select(x => Convert.ToUInt64(x)).ToArray();
        else
            _deckSeeds = new ulong[] { 101UL, 202UL, 303UL, 404UL };

        _worldCount = Math.Max(1, Math.Max(_oppWorlds.Count, cfg.ContainsKey("worldOppBoards") ? _oppWorlds.Count : 1));
        _azCPuct = cfg.ContainsKey("azCPuct") ? Convert.ToDouble(cfg["azCPuct"]) : 1.65;
        _exportAzSamples = cfg.ContainsKey("exportAzSamples") && Convert.ToBoolean(cfg["exportAzSamples"]);

        int maxMs = cfg.ContainsKey("maxMs") ? Convert.ToInt32(cfg["maxMs"]) : 6000;
        int threads = cfg.ContainsKey("threads") ? Convert.ToInt32(cfg["threads"]) : Math.Min(6, Environment.ProcessorCount);
        bool passive = cfg.ContainsKey("passiveDefender") && Convert.ToBoolean(cfg["passiveDefender"]);
        int runId = cfg.ContainsKey("runId") ? Convert.ToInt32(cfg["runId"]) : 1;

        _tt.Clear();
        _bestByFirst.Clear();
        _totalRollouts = 0;
        _globalBestScore = 45.0;
        _lastErr = "";
        _diagTrace = cfg.ContainsKey("diagTrace") && Convert.ToBoolean(cfg["diagTrace"]);
        _diagLines.Clear();
        _diagRolloutDone = 0;

        var sw = Stopwatch.StartNew();
        long hardDeadlineMs = maxMs + 3000;
        var tasks = new Task[threads];
        int rollCounter = 0;
        int baseSeed = cfg.ContainsKey("seed")
            ? Convert.ToInt32(cfg["seed"])
            : (int)((DateTime.UtcNow.Ticks ^ (runId * 104729)) & 0x7fffffff);
        for (int t = 0; t < threads; t++)
        {
            int seed = (int)((baseSeed ^ (t * 7919 + 104729)) & 0x7fffffff);
            tasks[t] = Task.Run(() =>
            {
                var rng = new Random(seed);
                while (sw.ElapsedMilliseconds < maxMs)
                {
                    int wIdx = Interlocked.Increment(ref rollCounter) % _worldCount;
                    try { RunOneRollout(rng, wIdx, passive, sw, hardDeadlineMs); }
                    catch (Exception ex) { _lastErr = ex.GetType().Name + ": " + ex.Message; break; }
                }
            });
        }
        bool allDone = Task.WaitAll(tasks, maxMs + 8000);
        if (!allDone) _lastErr = "WorkerWaitTimeout";

        // Compute Multi-World EV per opener branch
        var ranked = new List<BranchResult>();
        foreach (var br in _bestByFirst.Values)
        {
            double sumEv = 0.0;
            int wOtk = 0, wClr = 0;
            for (int w = 0; w < _worldCount; w++)
            {
                var wb = br.Worlds[w];
                if (wb != null && wb.Visits > 0 && wb.BestScore > -1e8)
                {
                    sumEv += wb.BestScore;
                    if (wb.IsOtk) wOtk++;
                    if (wb.BoardCleared) wClr++;
                }
            }
            br.EvScore = Math.Round(sumEv / _worldCount, 2);
            ranked.Add(br);
        }
        ranked = ranked.OrderByDescending(b => b.EvScore).ThenByDescending(b => b.BestScore).Take(6).ToList();
        var top = ranked.FirstOrDefault();

        // Export smooth AlphaZero training samples (exact az_trainer.exe schema!)
        var azSamples = new List<object>();
        if (_exportAzSamples && top != null && _azModel != null)
        {
            var exportBranches = new List<BranchResult>();
            exportBranches.Add(top);
            if (_azModel.FeatureVersion >= 3 && ranked.Count > 1 && ranked[1].EvScore >= top.EvScore - 6.0 && ranked[1].EvScore >= 40.0)
                exportBranches.Add(ranked[1]);

            var sigSum = new Dictionary<string, double>();
            var sigCnt = new Dictionary<string, int>();
            foreach (var eb in exportBranches)
            {
                for (int w = 0; w < _worldCount; w++)
                {
                    var wb = eb.Worlds[w];
                    if (wb == null || wb.Visits == 0 || wb.Samples == null) continue;
                    foreach (var sr in wb.Samples)
                    {
                        double cur; sigSum.TryGetValue(sr.StateSig, out cur);
                        sigSum[sr.StateSig] = cur + wb.BestScore;
                        int cnt; sigCnt.TryGetValue(sr.StateSig, out cnt);
                        sigCnt[sr.StateSig] = cnt + 1;
                    }
                }
            }
            var emitted = new HashSet<string>();
            foreach (var eb in exportBranches)
            {
                for (int w = 0; w < _worldCount; w++)
                {
                    var wb = eb.Worlds[w];
                    if (wb == null || wb.Visits == 0 || wb.Samples == null) continue;
                    foreach (var sr in wb.Samples)
                    {
                        if (!emitted.Add(sr.StateSig)) continue;
                        var pol = new Dictionary<string, double>();
                        double sumW = 0.0;
                        int nActs = 0;
                        lock (sr.Node)
                        {
                            nActs = sr.Node.Actions.Count;
                            foreach (var kv in sr.Node.Actions)
                            {
                                if (kv.Value.Visits <= 0) continue;
                                double pw = Math.Pow(kv.Value.Visits, 0.75);
                                pol[kv.Key] = pw;
                                sumW += pw;
                            }
                        }
                        if (sumW <= 0.0 || nActs == 0) continue;
                        var finalPol = new Dictionary<string, double>();
                        double uni = 1.0 / pol.Count;
                        foreach (var kv in pol) finalPol[kv.Key] = Math.Round(0.92 * (kv.Value / sumW) + 0.08 * uni, 4);

                        double condEv = sigSum[sr.StateSig] / Math.Max(1, sigCnt[sr.StateSig]);
                        double valTarget = Math.Max(0.0, Math.Min(1.0, condEv / 100.0));
                        var stRound = new float[sr.AzState.Length];
                        for (int k = 0; k < stRound.Length; k++) stRound[k] = (float)Math.Round(sr.AzState[k], 3);
                        if (_azModel.FeatureVersion >= 3 && sr.LegalKeys != null && sr.LegalFeats != null && sr.LegalKeys.Count == sr.LegalFeats.Count && sr.LegalKeys.Count > 0)
                        {
                            var afOut = new List<float[]>(sr.LegalKeys.Count);
                            var apOut = new List<double>(sr.LegalKeys.Count);
                            var rawW = new double[sr.LegalKeys.Count];
                            double swV3 = 0.0;
                            lock (sr.Node)
                            {
                                for (int lk = 0; lk < sr.LegalKeys.Count; lk++)
                                {
                                    ActionStat ast;
                                    double wv3 = (sr.Node.Actions.TryGetValue(sr.LegalKeys[lk], out ast) && ast.Visits > 0) ? Math.Pow(ast.Visits, 0.75) : 0.0;
                                    if (sr.LegalKeys[lk] == sr.ChosenKey && wv3 <= 0.0) wv3 = 1.0;
                                    rawW[lk] = wv3;
                                    swV3 += wv3;
                                }
                            }
                            double uniAll = 0.08 / sr.LegalKeys.Count;
                            for (int lk = 0; lk < sr.LegalKeys.Count; lk++)
                            {
                                var afr = new float[sr.LegalFeats[lk].Length];
                                for (int fi = 0; fi < afr.Length; fi++) afr[fi] = (float)Math.Round(sr.LegalFeats[lk][fi], 3);
                                afOut.Add(afr);
                                double pBlended = swV3 > 0.0
                                    ? (0.62 * (rawW[lk] / swV3) + 0.30 * (sr.LegalKeys[lk] == sr.ChosenKey ? 1.0 : 0.0) + uniAll)
                                    : ((sr.LegalKeys[lk] == sr.ChosenKey ? 0.92 : 0.0) + uniAll);
                                apOut.Add(Math.Round(pBlended, 4));
                            }
                            azSamples.Add(new Dictionary<string, object>
                            {
                                { "sid", runId + "|" + sr.StateSig },
                                { "state", stRound },
                                { "actFeats", afOut },
                                { "actProbs", apOut },
                                { "chosen", sr.ChosenKey },
                                { "value", Math.Round(valTarget, 4) },
                                { "evScore", Math.Round(condEv, 2) },
                                { "weight", wb.IsOtk ? 2.0 : (wb.BoardCleared ? 1.5 : (wb.BestScore >= 40.0 ? 1.0 : 0.6)) }
                            });
                        }
                        else
                        {
                            azSamples.Add(new Dictionary<string, object>
                            {
                                { "sid", runId + "|" + sr.StateSig },
                                { "state", stRound },
                                { "chosen", sr.ChosenKey },
                                { "policy", finalPol },
                                { "value", Math.Round(valTarget, 4) },
                                { "evScore", Math.Round(condEv, 2) },
                                { "weight", wb.IsOtk ? 1.8 : (wb.BoardCleared ? 1.4 : 1.0) }
                            });
                        }
                    }
                }
            }
        }

        double otkRate = 0.0, clearRate = 0.0, avgMp2Int = 0.0;
        var worldScores = new List<double>();
        if (top != null)
        {
            int oCnt = 0, cCnt = 0, mSum = 0;
            for (int w = 0; w < _worldCount; w++)
            {
                var wb = top.Worlds[w];
                double ws = (wb != null && wb.Visits > 0 && wb.BestScore > -1e8) ? Math.Round(wb.BestScore, 2) : 0.0;
                worldScores.Add(ws);
                if (wb != null && wb.Visits > 0) { if (wb.IsOtk) oCnt++; if (wb.BoardCleared) cCnt++; mSum += wb.Mp2Int; }
            }
            otkRate = Math.Round(oCnt / (double)_worldCount, 3);
            clearRate = Math.Round(cCnt / (double)_worldCount, 3);
            avgMp2Int = Math.Round(mSum / (double)_worldCount, 2);
        }

        string verdict = top == null ? "NO_PLAY" :
                         top.IsOtk ? "TECHNICAL_OTK" :
                         (top.BoardCleared && top.Mp2Int >= 1) ? "CLEAR_AND_REBUILD" :
                         (top.BoardCleared) ? "BOARD_CLEARED" :
                         (top.Mp2Int >= 2) ? "PARTIAL_CLEAR_REBUILD" : "BAIT_AND_PLAY";

        var openerOut = ranked.Select(b => new Dictionary<string, object>
        {
            { "firstActionKey", b.FirstActionKey },
            { "firstLabel", b.FirstLabel },
            { "evScore", b.EvScore },
            { "bestScore", Math.Round(b.BestScore, 2) },
            { "isOtk", b.IsOtk },
            { "boardCleared", b.BoardCleared },
            { "oppRemainingCards", b.OppRemainingCards },
            { "oppLP", b.OppLP },
            { "damageDealt", b.DamageDealt },
            { "mp2Int", b.Mp2Int },
            { "endboardSummary", b.EndboardSummary },
            { "steps", b.Steps },
            { "planSteps", b.PlanSteps },
            { "baitedOppCards", b.BaitedOppCards },
            { "visits", b.Visits }
        }).ToList();

        return new Dictionary<string, object>
        {
            { "type", "g2_snapshot" },
            { "done", true },
            { "runId", runId },
            { "verdict", verdict },
            { "evScore", top != null ? top.EvScore : 0.0 },
            { "bestScore", top != null ? Math.Round(top.BestScore, 2) : 0.0 },
            { "otkRate", otkRate },
            { "clearRate", clearRate },
            { "avgMp2Int", avgMp2Int },
            { "worldScores", worldScores },
            { "elapsedMs", sw.ElapsedMilliseconds },
            { "rollouts", _totalRollouts },
            { "lastErr", _lastErr },
            { "best", openerOut.FirstOrDefault() },
            { "openers", openerOut },
            { "azSamples", azSamples },
            { "diag", _diagTrace ? new List<string>(_diagLines) : new List<string>() }
        };
    }

    public static void Main(string[] args)
    {
        if (args.Length < 2) { Console.Error.WriteLine("Usage: ocg_going_second_v2.exe <rootDir> <reqJsonPath|--daemon>"); return; }
        string rootDir = args[0];
        string mode = args[1];
        SetDllDirectory(@"C:\ProjectIgnis");
        _cbCardReader = OnReadCard; _cbCardReaderDone = OnReadCardDone; _cbScriptReader = OnReadScript; _cbLogHandler = OnLog;

        if (mode == "--daemon")
        {
            // Preload full 24k card DB + 22k script index ONCE in memory for instant universal opponent simulation!
            LoadDatabase(rootDir, null, true);
            Console.WriteLine("{\"type\":\"ready\",\"cards\":" + _cards.Count + ",\"scripts\":" + _scriptPaths.Count + "}");
            Console.Out.Flush();
            string line;
            while ((line = Console.ReadLine()) != null)
            {
                if (string.IsNullOrWhiteSpace(line)) continue;
                try
                {
                    var cfg = _ser.Deserialize<Dictionary<string, object>>(line);
                    if (cfg == null) continue;
                    if (cfg.ContainsKey("cmd") && Convert.ToString(cfg["cmd"]) == "quit") break;
                    var res = SolveRequest(rootDir, cfg);
                    Console.WriteLine(_ser.Serialize(res));
                    Console.Out.Flush();
                }
                catch (Exception ex)
                {
                    Console.WriteLine(_ser.Serialize(new Dictionary<string, object> { { "type", "g2_snapshot" }, { "done", true }, { "error", ex.Message }, { "rollouts", 0 }, { "azSamples", new ArrayList() } }));
                    Console.Out.Flush();
                }
            }
            return;
        }

        var singleCfg = _ser.Deserialize<Dictionary<string, object>>(File.ReadAllText(mode));
        var singleRes = SolveRequest(rootDir, singleCfg);
        Console.WriteLine(_ser.Serialize(singleRes));
    }
}
