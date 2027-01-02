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

// Live Streaming Transposition-Table MCTS Solver directly on real EDOPro ocgcore.dll v11.0 (x86, MR5).
// ZERO card-priority weights. Emits progressive NDJSON snapshots to stdout (e.g. 1.2s -> 2.8s -> 5.5s -> 9.5s)
// with exact ocgcore.dll step details (materials, discards, searches, Speeder deck summons, zones, & replay bytes).
public class OcgLiveSolverV4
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
    private const int MSG_CHAIN_NEGATED        = 75;
    private const int MSG_CHAIN_DISABLED       = 76;
    private const int MSG_DRAW                 = 90;
    private const int MSG_DAMAGE               = 91;
    private const int MSG_RECOVER              = 92;
    private const int MSG_LPUPDATE             = 94;
    private const int MSG_PAY_LPCOST           = 100;
    private const int MSG_ANNOUNCE_RACE        = 140;
    private const int MSG_ANNOUNCE_ATTRIB      = 141;
    private const int MSG_ANNOUNCE_CARD        = 142;
    private const int MSG_ANNOUNCE_NUMBER      = 143;

    private const ushort PHASE_DRAW  = 0x01;
    private const ushort PHASE_MAIN1 = 0x04;
    private const ushort PHASE_END   = 0x200;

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

    private class ZoneCard { public uint Code, Level, Type, Pos; public int Seq, Attack, OverlayCount; public string Name; }

    private class BossProfile
    {
        public int IntCount;
        public double Score;
        public bool ScaleByOverlay;
        public bool ScaleByAtk800;
        public bool ScaleByCoLink;
        public string Zone;
        public string Kind;
    }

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

    private class ActionStat { public int Visits; public double MaxReward; public double SumReward; public double[] WorldMax; public int[] WorldVisits; }
    private class TtNode { public int TotalVisits; public int WorldReachMask = 0; public Dictionary<string, ActionStat> Actions = new Dictionary<string, ActionStat>(); public Dictionary<string, double> Priors; public double NetValue = -1.0; }
    private class DecisionRecord { public TtNode Node; public string ActionKey; public int StepIdx; }

    private class OppHtSpec
    {
        public string Name;
        public uint Code;
        public int FireAtStep;
        public bool Fired;
    }

    private class DuelTracker
    {
        public List<OppHtSpec> Handtraps = new List<OppHtSpec>();
        public int CurMacroStep = 0;
        public bool OppChainedOnCurrentChain = false;
        public int CurrentChainLen = 0;
        public bool AnyHtFired = false;
        public bool AnyHtNegated = false;
        public bool ArenaReplayMode = false;
        public bool HasFuwalos = false;
        public bool FuwalosFired = false;
        public uint LastOppHtCode = 0;
        public int InitialOppHandCount = 5;
        public ushort CurrentPhase = PHASE_DRAW;
        public int SummonCount = 0;
        public bool NsUsed = false;
        public int DrawsDuringCombo = 0;
        public HashSet<uint> RandomlyDrawnCodes = new HashSet<uint>();
        public bool InTurn2Probe = false;
        public int TurnNum = 0;
        public int T2Negates = 0;
        public int T2OppActions = 0;
        public string LastActionType = "";
        public string LastCardName = "";
        public uint LastPickedCardCode = 0;
        public bool QuartetActivatedT1 = false;
        public bool FancyBallLockedByQuartet = false;
        public bool SeleneUsedT1 = false;
        public int P0LP = 8000;
        public int P1LP = 8000;
        public int WinPlayer = -1;
        public int MaxBurnDealt = 0;
        public bool IsFtk = false;
    }

    private class Turn2Eval
    {
        public int RealInt;
        public double Score;
        public string Summary;
    }

    private static ConcurrentDictionary<string, Turn2Eval> _t2Cache = new ConcurrentDictionary<string, Turn2Eval>();

    private class StepCardInfo
    {
        public string name;
        public uint code;
        public string zone;
    }

    private class StepRecord
    {
        public string actionKey;
        public string actionType; // DP_ACT | ACT | NS | SYNCHRO | SS | STOP
        public string cardName;
        public uint cardCode;
        public uint loc;
        public string label;
        public List<StepCardInfo> materials = new List<StepCardInfo>();
        public List<StepCardInfo> tributed = new List<StepCardInfo>();
        public List<StepCardInfo> discarded = new List<StepCardInfo>();
        public List<StepCardInfo> searched = new List<StepCardInfo>();
        public List<StepCardInfo> triggerSearches = new List<StepCardInfo>();
        public List<StepCardInfo> triggerSummons = new List<StepCardInfo>();
        public List<StepCardInfo> deckSummoned = new List<StepCardInfo>();
        public List<StepCardInfo> handSummoned = new List<StepCardInfo>();
        public List<StepCardInfo> revived = new List<StepCardInfo>();
        public List<StepCardInfo> summoned = new List<StepCardInfo>();
        public List<string> levelChanges = new List<string>();
        public List<string> optionalChoices = new List<string>();
        public List<string> details = new List<string>();
        public string negatedHt;
        public List<string> subCardNames = new List<string>();
        public List<int> subOptions = new List<int>();
        public List<string> subChains = new List<string>();
        public List<string> responsesBase64 = new List<string>();
        public int summonCountAfter;
        public bool nsUsedAfter;
        public List<string> handAfter;
        public List<string> mzoneAfter;
        public List<string> szoneAfter;
        public List<string> gyAfter;
        public List<string> banishedAfter;
        public int intAfter;
        public double scoreAfter;
        public string summaryAfter;
        public string stateSigBefore;
        public float[] azStateBefore;
        public List<string> azLegalKeys;
        public List<float[]> azLegalFeats;
    }

    private class AzModel
    {
        public int InputDim;
        public int HiddenDim;
        public int ActionDim;
        public int ActionFeatDim;
        public int ActionEmbedDim;
        public int FeatureVersion = 1;
        public bool UseResidual = false;
        public Dictionary<string, int> CardVocab = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
        public Dictionary<string, int> ActionVocab = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
        public float[] W1; // [InputDim * HiddenDim]
        public float[] B1; // [HiddenDim]
        public float[] W2; // [HiddenDim * HiddenDim]
        public float[] B2; // [HiddenDim]
        public float[] Wp; // [HiddenDim * ActionDim]
        public float[] Bp; // [ActionDim]
        public float[] Wa; // [ActionFeatDim * ActionEmbedDim]
        public float[] Ba; // [ActionEmbedDim]
        public float[] Wq; // [HiddenDim * ActionEmbedDim]
        public float[] Bq; // [ActionEmbedDim]
        public float[] Wab; // [ActionFeatDim]
        public float[] Wv; // [HiddenDim]
        public float Bv;
        public string LoadedPath;
        public DateTime LastWriteUtc;

        public float[] EncodeState(BoardState b, DuelTracker tr, int stepIdx, int curRInt = 0)
        {
            if (FeatureVersion >= 3) return EncodeStateV3(b, tr, stepIdx, curRInt);
            int C = CardVocab.Count;
            var x = new float[InputDim];
            if (FeatureVersion >= 2 && InputDim >= C * 6 + 16)
            {
                foreach (var c in b.Hand) { int idx; if (CardVocab.TryGetValue(c.Name, out idx)) x[idx * 6 + 0] += 0.34f; }
                foreach (var c in b.MZone) { int idx; if (CardVocab.TryGetValue(c.Name, out idx)) x[idx * 6 + 1] += 0.5f; }
                foreach (var c in b.SZone) { int idx; if (CardVocab.TryGetValue(c.Name, out idx)) x[idx * 6 + 2] += 0.5f; }
                foreach (var c in b.GY) { int idx; if (CardVocab.TryGetValue(c.Name, out idx)) x[idx * 6 + 3] += 0.34f; }
                foreach (var c in b.Banished) { int idx; if (CardVocab.TryGetValue(c.Name, out idx)) x[idx * 6 + 4] += 0.34f; }
                foreach (var c in b.Extra) { int idx; if (CardVocab.TryGetValue(c.Name, out idx)) x[idx * 6 + 5] += 0.5f; }
                int g = C * 6;
                x[g + 0] = Math.Min(1.5f, (tr != null ? tr.SummonCount : 0) / 10.0f);
                x[g + 1] = (tr != null && tr.NsUsed) ? 1.0f : 0.0f;
                x[g + 2] = (tr != null && tr.FuwalosFired) ? 1.0f : 0.0f;
                x[g + 3] = (tr != null && tr.AnyHtFired) ? 1.0f : 0.0f;
                x[g + 4] = Math.Min(1.5f, (tr != null ? tr.DrawsDuringCombo : 0) / 4.0f);
                x[g + 5] = Math.Min(1.5f, stepIdx / 36.0f);
                x[g + 6] = Math.Min(1.5f, b.Hand.Count / 7.0f);
                x[g + 7] = Math.Min(1.5f, b.MZone.Count / 6.0f);
                if (tr != null && tr.Handtraps != null)
                {
                    foreach (var h in tr.Handtraps)
                    {
                        if (!h.Fired) continue;
                        if (h.Name == "ash") x[g + 8] = 1.0f;
                        else if (h.Name == "imperm") x[g + 9] = 1.0f;
                        else if (h.Name == "droll") x[g + 10] = 1.0f;
                        else if (h.Name == "nibiru") x[g + 11] = 1.0f;
                        else if (h.Name == "ogre") x[g + 12] = 1.0f;
                        else if (h.Name == "maxx_c" || h.Name == "maxx_c_mp") x[g + 13] = 1.0f;
                        else if (h.Name == "purulia" || h.Name == "fydraulis") x[g + 14] = 1.0f;
                    }
                }
                int oppD = 0;
                if (tr != null && tr.FuwalosFired)
                {
                    int firedFromHand = tr.Handtraps.Count(h => h.Fired);
                    oppD = Math.Max(0, b.OppHandCount - (tr.InitialOppHandCount - firedFromHand));
                }
                x[g + 15] = Math.Min(1.5f, oppD / 5.0f);
                return x;
            }

            foreach (var c in b.Hand) { int idx; if (CardVocab.TryGetValue(c.Name, out idx)) x[idx * 4 + 0] += 0.34f; }
            foreach (var c in b.MZone) { int idx; if (CardVocab.TryGetValue(c.Name, out idx)) x[idx * 4 + 1] += 0.5f; }
            foreach (var c in b.SZone) { int idx; if (CardVocab.TryGetValue(c.Name, out idx)) x[idx * 4 + 2] += 0.5f; }
            foreach (var c in b.GY) { int idx; if (CardVocab.TryGetValue(c.Name, out idx)) x[idx * 4 + 3] += 0.34f; }
            int g1 = C * 4;
            if (g1 + 8 <= InputDim)
            {
                x[g1 + 0] = Math.Min(1.5f, (tr != null ? tr.SummonCount : 0) / 10.0f);
                x[g1 + 1] = (tr != null && tr.NsUsed) ? 1.0f : 0.0f;
                x[g1 + 2] = (tr != null && tr.FuwalosFired) ? 1.0f : 0.0f;
                x[g1 + 3] = (tr != null && tr.AnyHtFired) ? 1.0f : 0.0f;
                x[g1 + 4] = Math.Min(1.5f, (tr != null ? tr.DrawsDuringCombo : 0) / 4.0f);
                x[g1 + 5] = Math.Min(1.5f, stepIdx / 28.0f);
                x[g1 + 6] = Math.Min(1.5f, b.Hand.Count / 7.0f);
                x[g1 + 7] = Math.Min(1.5f, b.MZone.Count / 6.0f);
            }
            return x;
        }

        public void Evaluate(float[] x, List<string> legalKeys, out double[] priors, out double value)
        {
            int H = HiddenDim;
            var h1 = new float[H];
            Array.Copy(B1, h1, H);
            for (int i = 0; i < InputDim; i++)
            {
                float xi = x[i];
                if (xi == 0f) continue;
                int row = i * H;
                for (int j = 0; j < H; j++) h1[j] += xi * W1[row + j];
            }
            for (int j = 0; j < H; j++) if (h1[j] < 0f) h1[j] = 0f;

            var h2 = new float[H];
            if (UseResidual)
            {
                for (int j = 0; j < H; j++) h2[j] = B2[j] + h1[j];
            }
            else
            {
                Array.Copy(B2, h2, H);
            }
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
            value = 1.0 / (1.0 + Math.Exp(-Math.Max(-10.0, Math.Min(10.0, (double)vSum))));

            priors = new double[legalKeys.Count];
            double maxLogit = -1e9;
            var logits = new double[legalKeys.Count];
            for (int k = 0; k < legalKeys.Count; k++)
            {
                int aIdx;
                if (ActionVocab.TryGetValue(legalKeys[k], out aIdx) && aIdx >= 0 && aIdx < ActionDim)
                {
                    float ls = Bp[aIdx];
                    for (int i = 0; i < H; i++) { float hi = h2[i]; if (hi != 0f) ls += hi * Wp[i * ActionDim + aIdx]; }
                    logits[k] = ls;
                }
                else logits[k] = 0.0;
                if (logits[k] > maxLogit) maxLogit = logits[k];
            }
            double sumExp = 0.0;
            const double invTemp = 1.0 / 2.0; // Temperature smoothing (T=2.0) prevents policy collapse / PUCT tunnel vision!
            for (int k = 0; k < legalKeys.Count; k++) { priors[k] = Math.Exp(Math.Max(-20.0, (logits[k] - maxLogit) * invTemp)); sumExp += priors[k]; }
            if (sumExp > 1e-12) for (int k = 0; k < legalKeys.Count; k++) priors[k] /= sumExp;
            else for (int k = 0; k < legalKeys.Count; k++) priors[k] = 1.0 / Math.Max(1, legalKeys.Count);
        }

        public void EvaluateV3(float[] x, List<float[]> actFeats, out double[] priors, out double value)
        {
            int H = HiddenDim;
            int D = Math.Min(InputDim, x.Length);
            var h1 = new float[H];
            Array.Copy(B1, h1, H);
            for (int i = 0; i < D; i++)
            {
                float xi = x[i];
                if (xi == 0f) continue;
                int row = i * H;
                for (int j = 0; j < H; j++) h1[j] += xi * W1[row + j];
            }
            for (int j = 0; j < H; j++) if (h1[j] < 0f) h1[j] = 0f;

            var h2 = new float[H];
            if (UseResidual)
            {
                for (int j = 0; j < H; j++) h2[j] = B2[j] + h1[j];
            }
            else
            {
                Array.Copy(B2, h2, H);
            }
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
            value = 1.0 / (1.0 + Math.Exp(-Math.Max(-10.0, Math.Min(10.0, (double)vSum))));

            int n = actFeats.Count;
            priors = new double[n];
            if (n == 0) return;
            int F = ActionFeatDim;
            int E = ActionEmbedDim;
            float invSqrtE = 1.0f / (float)Math.Sqrt(Math.Max(1, E));
            var q = new float[E];
            for (int e = 0; e < E; e++)
            {
                float sum = Bq[e];
                for (int j = 0; j < H; j++) { float hj = h2[j]; if (hj != 0f) sum += hj * Wq[j * E + e]; }
                q[e] = sum;
            }
            var logits = new double[n];
            double maxLogit = -1e9;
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
                double ls = dotQE * invSqrtE + lin;
                logits[k] = ls;
                if (ls > maxLogit) maxLogit = ls;
            }
            double sumExp = 0.0;
            const double invTemp = 1.0 / 2.0; // T=2.0 smooth inference temperature
            for (int k = 0; k < n; k++) { priors[k] = Math.Exp(Math.Max(-20.0, (logits[k] - maxLogit) * invTemp)); sumExp += priors[k]; }
            if (sumExp > 1e-12) for (int k = 0; k < n; k++) priors[k] /= sumExp;
            else for (int k = 0; k < n; k++) priors[k] = 1.0 / Math.Max(1, n);
        }
    }

    private class WorldBest
    {
        public int BestInt = -1;
        public double BestScore = -1e9;
        public int OppDraws;
        public bool HtFired;
        public bool HtNegated;
        public string Summary;
        public List<string> ZoneLayout = new List<string>();
        public List<StepCardInfo> TopBosses = new List<StepCardInfo>();
        public List<StepRecord> Steps = new List<StepRecord>();
        public long FirstFoundMs;
        public int Visits;
        public int DeckSeed;
        public string WorldHtLabel = "none";
        public bool IsFtk;
        public int MaxBurn;
    }

    private class BestBranchRecord
    {
        public string ActionKey;
        public int BestInt;
        public double BestScore;
        public int OppDraws;
        public bool HtFired;
        public bool HtNegated;
        public string Summary;
        public List<string> ZoneLayout = new List<string>();
        public List<StepCardInfo> TopBosses = new List<StepCardInfo>();
        public List<StepRecord> Steps = new List<StepRecord>();
        public long FirstFoundMs;
        public int Visits;
        public WorldBest[] Worlds;
        public bool IsFtk;
        public int MaxBurn;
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
    private static int[] _deckSeeds = new int[] { 20261210 };
    private static int _worldCount = 1;
    private class ArenaPrefixCfg
    {
        public uint[] P0ExactDeck = new uint[0];
        public uint[] P1PublicHand = new uint[0];
        public ulong ArenaSeed = 0UL;
        public List<byte[]> P0Resps = new List<byte[]>();
        public List<Tuple<int, uint>> P1ChainActs = new List<Tuple<int, uint>>();
        public List<Tuple<int, uint, int>> P1EffYnActs = new List<Tuple<int, uint, int>>();
        public List<Dictionary<string, object>> P1SubActs = new List<Dictionary<string, object>>();
    }
    private static ArenaPrefixCfg _arenaPrefix = null;
    private static List<byte[]> _prefixResponses = new List<byte[]>();
    private static List<OppHtSpec> _configuredHts = new List<OppHtSpec>();
    private static List<OppHtSpec>[] _worldHts = null;
    private static int _committedMacroSteps = 0;
    private static int _maxRolloutDepth = 24;
    private static double _fuwalosDrawTax = 1.25;
    private static bool _allowTopdeckDraws = false;
    private static int _activeMaxMs = 20000;
    private static bool _exportAzSamples = false;

    private class MotifStat
    {
        public int Visits;
        public double SumReward;
        public double MaxReward = -1e9;
        public double MaxPotGain;
        public double SumPotGain;
    }

    private class MotifStepSpec
    {
        public string ActionKey;
        public List<string> SubPickKeys = new List<string>();
    }

    private class ChainMotif
    {
        public string Signature;
        public string AnchorKey;
        public List<MotifStepSpec> Steps = new List<MotifStepSpec>();
        public double BestReward;
        public double PotGain;
        public int Hits;
    }

    private class FrontierEntry
    {
        public int WorldIdx;
        public string StateSig;
        public double FrontierScore;
        public double BasePotential;
        public int Depth;
        public int Visits;
        public List<byte[]> PrefixResponses;
        public List<StepRecord> PrefixSteps;
        public List<DecisionRecord> PrefixDecisions;
        public List<double> PrefixStepScores;
        public List<double> PrefixPotGains;
        public List<List<string>> PrefixSubKeyLists;
        public HashSet<string> PrefixStateSigs;
        public double BestScore;
        public int BestInt;
        public int BestDraws;
        public int BestStepCount;
        public string BestSum;
        public List<string> BestZones;
        public List<StepCardInfo> BestBosses;
    }

    private static ConcurrentDictionary<string, MotifStat> _motifBigrams = new ConcurrentDictionary<string, MotifStat>();
    private static ConcurrentDictionary<string, MotifStat> _raveStats = new ConcurrentDictionary<string, MotifStat>();
    private static ConcurrentDictionary<string, MotifStat> _subTargetStats = new ConcurrentDictionary<string, MotifStat>();
    private static readonly object _chainMotifLock = new object();
    private static Dictionary<string, List<ChainMotif>> _chainMotifsByAnchor = new Dictionary<string, List<ChainMotif>>();
    private static readonly object _frontierLock = new object();
    private static Dictionary<int, List<FrontierEntry>> _frontiersByWorld = new Dictionary<int, List<FrontierEntry>>();
    private static string _lastMotifDeckSig = "";
    private static double _azCPuct = 1.65;
    private static AzModel _azModel = null;

    private static float[] ToFloatArray(object obj)
    {
        var arr = obj as ArrayList;
        if (arr == null) return new float[0];
        var res = new float[arr.Count];
        for (int i = 0; i < arr.Count; i++) res[i] = Convert.ToSingle(arr[i]);
        return res;
    }

    private static void LoadAzModelIfNeeded(string modelPath)
    {
        if (string.IsNullOrEmpty(modelPath) || !File.Exists(modelPath)) { _azModel = null; return; }
        DateTime wt = File.GetLastWriteTimeUtc(modelPath);
        if (_azModel != null && _azModel.LoadedPath == modelPath && _azModel.LastWriteUtc == wt) return;
        try
        {
            var raw = _ser.Deserialize<Dictionary<string, object>>(File.ReadAllText(modelPath));
            var m = new AzModel
            {
                InputDim = Convert.ToInt32(raw["inputDim"]),
                HiddenDim = Convert.ToInt32(raw["hiddenDim"]),
                ActionDim = raw.ContainsKey("actionDim") ? Convert.ToInt32(raw["actionDim"]) : 0,
                ActionFeatDim = raw.ContainsKey("actionFeatDim") ? Convert.ToInt32(raw["actionFeatDim"]) : 0,
                ActionEmbedDim = raw.ContainsKey("actionEmbedDim") ? Convert.ToInt32(raw["actionEmbedDim"]) : 0,
                W1 = ToFloatArray(raw["W1"]),
                B1 = ToFloatArray(raw["B1"]),
                W2 = ToFloatArray(raw["W2"]),
                B2 = ToFloatArray(raw["B2"]),
                Wp = raw.ContainsKey("Wp") ? ToFloatArray(raw["Wp"]) : new float[0],
                Bp = raw.ContainsKey("Bp") ? ToFloatArray(raw["Bp"]) : new float[0],
                Wa = raw.ContainsKey("Wa") ? ToFloatArray(raw["Wa"]) : new float[0],
                Ba = raw.ContainsKey("Ba") ? ToFloatArray(raw["Ba"]) : new float[0],
                Wq = raw.ContainsKey("Wq") ? ToFloatArray(raw["Wq"]) : new float[0],
                Bq = raw.ContainsKey("Bq") ? ToFloatArray(raw["Bq"]) : new float[0],
                Wab = raw.ContainsKey("Wab") ? ToFloatArray(raw["Wab"]) : new float[0],
                Wv = ToFloatArray(raw["Wv"]),
                Bv = Convert.ToSingle(raw["Bv"]),
                LoadedPath = modelPath,
                LastWriteUtc = wt
            };
            var cv = raw.ContainsKey("cardVocab") ? raw["cardVocab"] as ArrayList : null;
            if (cv != null) for (int i = 0; i < cv.Count; i++) m.CardVocab[Convert.ToString(cv[i])] = i;
            var av = raw.ContainsKey("actionVocab") ? raw["actionVocab"] as ArrayList : null;
            if (av != null) for (int i = 0; i < av.Count; i++) m.ActionVocab[Convert.ToString(av[i])] = i;
            m.UseResidual = raw.ContainsKey("useResidual") && Convert.ToBoolean(raw["useResidual"]);
            m.FeatureVersion = raw.ContainsKey("featureVersion") ? Convert.ToInt32(raw["featureVersion"]) : (m.InputDim >= m.CardVocab.Count * 6 + 16 ? 2 : 1);
            _azModel = m;
        }
        catch { _azModel = null; }
    }

    private static ConcurrentDictionary<string, TtNode> _tt = new ConcurrentDictionary<string, TtNode>();
    private static readonly object _branchLock = new object();
    private static Dictionary<string, BestBranchRecord> _bestByFirstAction = new Dictionary<string, BestBranchRecord>();
    private static int _totalRollouts = 0;
    private static int _ttHits = 0;
    private static int _ttLookups = 0;
    private static double _globalBestScore = 6.0;
    private static Stopwatch _globalSw;
    private static volatile bool _cancelCurrentSolve = false;

    private static readonly Dictionary<string, uint> _htIdMap = new Dictionary<string, uint>(StringComparer.OrdinalIgnoreCase)
    {
        { "ash",        14558127 },
        { "imperm",     10045474 },
        { "droll",      94145021 },
        { "ogre",       59438930 },
        { "nibiru",     27204311 },
        { "fuwalos",    42141493 },
        { "fuwalos_mp", 42141493 },
        { "purulia",    84192580 },
        { "maxx_c",     23434538 },
        { "maxx_c_mp",  23434538 },
        { "veiler",     97268402 },
        { "fydraulis",  70088809 },
    };

    private static readonly HashSet<string> _tributeDodgeWcs = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
    {
        "Witchcrafter Schmietta", "Witchcrafter Genni", "Witchcrafter Pittore", "Witchcrafter Potterie"
    };

    private static readonly HashSet<string> _deckEdSummonEffects = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
    {
        "Witchcrafter Schmietta", "Witchcrafter Genni", "Witchcrafter Pittore", "Witchcrafter Potterie",
        "Magicians' Souls", "Verre Magic - Lacrima of Light", "Verre, the Maid of Endymion",
        "Genni, the Maid of Endymion", "Witchcrafter Terracottan", "Witchcrafter Celebration",
        "Magicalized Fusion", "The Gaze of Timaeus", "Predaplant Verte Anaconda"
    };

    private static readonly HashSet<string> _specialSummonEffects = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
    {
        "Witchcrafter Schmietta", "Witchcrafter Genni", "Witchcrafter Pittore", "Witchcrafter Potterie",
        "Magicians' Souls", "Verre Magic - Lacrima of Light", "Verre, the Maid of Endymion",
        "Genni, the Maid of Endymion", "Witchcrafter Terracottan", "Witchcrafter Celebration",
        "Magicalized Fusion", "The Gaze of Timaeus", "Predaplant Verte Anaconda",
        "Witchcrafter Holiday", "Regulus, the Prince of Endymion", "Dark Magician, the Pharaoh's Servant",
        "Cross-Sheep", "Selene, Queen of the Master Magicians", "Charmer Quartet in Bloom", "Witchcrafter Vice-Madame"
    };

    private static readonly HashSet<string> _nonComboHandtraps = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
    {
        "Ash Blossom & Joyous Spring", "Droll & Lock Bird", "Ghost Ogre & Snow Rabbit",
        "Ghost Belle & Haunted Mansion", "Maxx \"C\"", "Mulcharmy Fuwalos", "Mulcharmy Purulia",
        "Mulcharmy Meowls", "Fydraulis Harmonia", "Nibiru, the Primal Being", "Effect Veiler",
        "Forbidden Droplet", "Crossout Designator", "Pot of Sloth"
    };

    private static bool CanNsHandtrapForCombo(BoardState b, uint cardCode)
    {
        CardEntry ce;
        if (_cards.TryGetValue(cardCode, out ce) && ce.Level > 4) return false;
        // Universal check: allow Lv1-4 handtrap NS if any Extra Deck Link/Synchro/Xyz exists or field/hand has a combo partner!
        bool hasEdPlay = b.Extra.Any(e => (e.Type & (TYPE_LINK | TYPE_SYNCHRO | TYPE_XYZ)) != 0);
        return b.MZone.Count > 0 || hasEdPlay ||
            b.Hand.Any(c => !_nonComboHandtraps.Contains(c.Name)) ||
            b.GY.Any(c => c.Name == "Stardust Synchron" || c.Name == "Jet Synchron" || c.Name == "Assault Synchron");
    }

    private class BossFuelRule
    {
        public bool NeedsDiscard;
        public bool NeedsSpellDiscard;
        public bool NeedsOverlay;
        public bool NeedsAtkCost;
        public bool QuickTagOut;
        public int MaxCharges = 1;
    }

    private class SettableReviverInfo
    {
        public bool FromGy;
        public bool FromRem;
        public HashSet<string> Targets = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
    }

    private static Dictionary<string, BossProfile> _dynamicBosses = new Dictionary<string, BossProfile>(StringComparer.OrdinalIgnoreCase);
    private static Dictionary<string, BossProfile> _settableDisruptions = new Dictionary<string, BossProfile>(StringComparer.OrdinalIgnoreCase);
    private static Dictionary<string, SettableReviverInfo> _settableReviverTargets = new Dictionary<string, SettableReviverInfo>(StringComparer.OrdinalIgnoreCase);
    private static Dictionary<string, BossProfile> _gyDisruptions = new Dictionary<string, BossProfile>(StringComparer.OrdinalIgnoreCase);
    private static Dictionary<string, BossFuelRule> _bossFuelRules = new Dictionary<string, BossFuelRule>(StringComparer.OrdinalIgnoreCase);
    private static HashSet<string> _drawPhaseQuickPlays = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { "Emergency Teleport", "Quick Launch" };
    private static HashSet<string> _gyActiveNames = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
    private static HashSet<string> _banishActiveNames = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
    private static HashSet<string> _endPhaseActiveNames = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
    private static HashSet<string> _chainDodgers = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
    private static HashSet<string> _chokepoints = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
    private static HashSet<string> _settableComboCards = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
    private static HashSet<string> _turnLockingEffects = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
    private static Dictionary<uint, int> _cardCapabilities = new Dictionary<uint, int>();
    private static Dictionary<string, double> _cardBridgeScores = new Dictionary<string, double>(StringComparer.OrdinalIgnoreCase);
    private static Dictionary<string, double> _gyTargetScores = new Dictionary<string, double>(StringComparer.OrdinalIgnoreCase);
    private static Dictionary<string, HashSet<string>> _directBridgeTargets = new Dictionary<string, HashSet<string>>(StringComparer.OrdinalIgnoreCase);
    private static ConcurrentDictionary<string, double> _actionKeyBridgeCache = new ConcurrentDictionary<string, double>();

    private const int UNIV_ZONE_DIM = 32;
    private const int UNIV_OWN_DIM = 224;
    private const int UNIV_ACT_DIM = 32;

    private static int GetCardCap(uint code, string name)
    {
        int cap;
        if (_cardCapabilities.TryGetValue(code, out cap)) return cap;
        cap = 0;
        if (!string.IsNullOrEmpty(name))
        {
            if (_specialSummonEffects.Contains(name)) cap |= (1 << 2);
            if (_deckEdSummonEffects.Contains(name)) cap |= (1 << 3);
            if (_gyActiveNames.Contains(name)) cap |= (1 << 4);
            if (_dynamicBosses.ContainsKey(name) || _settableDisruptions.ContainsKey(name) || _gyDisruptions.ContainsKey(name)) cap |= (1 << 5);
            if (_nonComboHandtraps.Contains(name)) cap |= (1 << 6);
            if (_chainDodgers.Contains(name) || _tributeDodgeWcs.Contains(name)) cap |= (1 << 8);
            if (_settableComboCards.Contains(name)) cap |= (1 << 9);
            if (_drawPhaseQuickPlays.Contains(name)) cap |= (1 << 13);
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

    private static float[] EncodeStateV3(BoardState b, DuelTracker tr, int stepIdx, int curRInt)
    {
        var x = new float[UNIV_OWN_DIM];
        FillZoneFeaturesV3(x, 0, b.Hand, false, false);
        FillZoneFeaturesV3(x, 32, b.MZone, false, true);
        FillZoneFeaturesV3(x, 64, b.SZone, false, false);
        FillZoneFeaturesV3(x, 96, b.GY, false, false);
        FillZoneFeaturesV3(x, 128, b.Banished, false, false);
        FillZoneFeaturesV3(x, 160, b.Extra, true, false);

        int g = 192;
        x[g + 0] = Math.Min(1.5f, (tr != null ? tr.SummonCount : 0) / 10.0f);
        x[g + 1] = (tr != null && tr.NsUsed) ? 1.0f : 0.0f;
        x[g + 2] = (tr != null && tr.FuwalosFired) ? 1.0f : 0.0f;
        x[g + 3] = (tr != null && tr.AnyHtFired) ? 1.0f : 0.0f;
        x[g + 4] = Math.Min(1.5f, (tr != null ? tr.DrawsDuringCombo : 0) / 4.0f);
        x[g + 5] = Math.Min(1.5f, stepIdx / 36.0f);
        x[g + 6] = Math.Min(1.5f, b.Hand.Count / 7.0f);
        x[g + 7] = Math.Min(1.5f, b.MZone.Count / 6.0f);
        if (tr != null && tr.Handtraps != null)
        {
            foreach (var h in tr.Handtraps)
            {
                if (!h.Fired) continue;
                if (h.Name == "ash") x[g + 8] = 1.0f;
                else if (h.Name == "imperm") x[g + 9] = 1.0f;
                else if (h.Name == "droll") x[g + 10] = 1.0f;
                else if (h.Name == "nibiru") x[g + 11] = 1.0f;
                else if (h.Name == "ogre") x[g + 12] = 1.0f;
                else if (h.Name == "maxx_c" || h.Name == "maxx_c_mp") x[g + 13] = 1.0f;
                else if (h.Name == "purulia" || h.Name == "fydraulis") x[g + 14] = 1.0f;
            }
        }
        int oppD = 0;
        if (tr != null && tr.FuwalosFired)
        {
            int firedFromHand = tr.Handtraps.Count(h => h.Fired);
            oppD = Math.Max(0, b.OppHandCount - (tr.InitialOppHandCount - firedFromHand));
        }
        x[g + 15] = Math.Min(1.5f, oppD / 5.0f);

        // Tactical readiness features [208..223]
        int t = 208;
        int mainM = b.MZone.Count(c => c.Seq < 5);
        int mainS = b.SZone.Count(c => c.Seq < 5);
        bool hasTuner = b.MZone.Any(c => (c.Type & TYPE_TUNER) != 0);
        bool hasNonTuner = b.MZone.Any(c => (c.Type & TYPE_TUNER) == 0 && (c.Type & TYPE_MONSTER) != 0);
        var mzLvs = new Dictionary<uint, int>();
        int totAtk = 0;
        foreach (var c in b.MZone)
        {
            if (c.Attack > 0) totAtk += c.Attack;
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
        x[t + 5] = Math.Min(1.5f, curRInt / 6f);
        x[t + 6] = Math.Min(1.5f, totAtk / 8000f);
        x[t + 7] = Math.Min(1.5f, Math.Max(0, tr != null ? tr.P0LP : 8000) / 8000f);
        x[t + 8] = Math.Min(1.5f, Math.Max(0, tr != null ? tr.P1LP : 8000) / 8000f);
        x[t + 9] = Math.Min(1.5f, Math.Max(0, tr != null ? tr.MaxBurnDealt : 0) / 8000f);
        x[t + 10] = b.Hand.Count > 0 ? Math.Min(1.5f, (float)overlap / b.Hand.Count) : 0f;
        x[t + 11] = b.Extra.Any(e => (e.Type & TYPE_LINK) != 0) ? 1f : 0f;
        x[t + 12] = b.Extra.Any(e => (e.Type & TYPE_SYNCHRO) != 0) ? 1f : 0f;
        x[t + 13] = b.Extra.Any(e => (e.Type & TYPE_XYZ) != 0) ? 1f : 0f;
        x[t + 14] = b.Extra.Any(e => (e.Type & TYPE_FUSION) != 0) ? 1f : 0f;
        x[t + 15] = stepIdx == 0 ? 1f : 0f;
        return x;
    }

    private static float[] EncodeActionV3(string key, string actType, uint code, uint loc, string cardName, BoardState b, DuelTracker tr, int curRInt)
    {
        var a = new float[UNIV_ACT_DIM];
        bool isStopOrPass = (key == "STOP" || key == "SB:PASS");
        bool isCl2OrSb = !isStopOrPass && (key.StartsWith("DEF:") || key.StartsWith("CL2:") || key.StartsWith("SB:"));
        if (actType == "NS") a[0] = 1f;
        else if (actType == "SS" || actType == "SP") a[1] = 1f;
        else if (actType == "LINK") a[2] = 1f;
        else if (actType == "SYNCHRO") a[3] = 1f;
        else if (actType == "XYZ") a[4] = 1f;
        else if (actType == "FUSION") a[5] = 1f;
        else if (actType == "PENDULUM" || actType == "SCALE") a[6] = 1f;
        else if (actType == "ACT" || actType == "SB_ACT" || actType == "SB_DEF") a[7] = 1f;
        else a[8] = 1f;

        if (loc == LOCATION_HAND) a[9] = 1f;
        else if (loc == LOCATION_MZONE) a[10] = 1f;
        else if (loc == LOCATION_SZONE) a[11] = 1f;
        else if (loc == LOCATION_GRAVE || loc == LOCATION_REMOVED) a[12] = 1f;
        if (isCl2OrSb) a[13] = 1f;
        a[14] = 0f; // ENTER_BP (G2 only)
        if (isStopOrPass) a[15] = 1f;

        if (isStopOrPass)
        {
            a[31] = Math.Min(1.5f, curRInt / 4f);
            return a;
        }

        CardEntry ce;
        _cards.TryGetValue(code, out ce);
        uint tp = ce != null ? ce.Type : 0u;
        bool isEx = (tp & (TYPE_FUSION | TYPE_SYNCHRO | TYPE_XYZ | TYPE_LINK)) != 0;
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

    private static float[] RoundVec3(float[] v)
    {
        if (v == null) return null;
        var r = new float[v.Length];
        for (int i = 0; i < v.Length; i++) r[i] = (float)Math.Round(v[i], 3);
        return r;
    }

    private static CardEntry FindCardByName(string name)
    {
        if (string.IsNullOrEmpty(name)) return null;
        foreach (var kv in _cards)
            if (string.Equals(kv.Value.Name, name, StringComparison.OrdinalIgnoreCase)) return kv.Value;
        return null;
    }

    private static void LoadDeckProfile(Dictionary<string, object> cfg)
    {
        _dynamicBosses.Clear();
        _settableDisruptions.Clear();
        _settableReviverTargets.Clear();
        _gyDisruptions.Clear();
        _bossFuelRules.Clear();
        _drawPhaseQuickPlays = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { "Emergency Teleport", "Quick Launch" };
        _gyActiveNames.Clear();
        _banishActiveNames.Clear();
        _endPhaseActiveNames.Clear();
        _chainDodgers.Clear();
        _chokepoints.Clear();
        _settableComboCards.Clear();
        _turnLockingEffects.Clear();
        _cardCapabilities.Clear();
        _cardBridgeScores.Clear();
        _gyTargetScores.Clear();
        _directBridgeTargets.Clear();
        _actionKeyBridgeCache.Clear();

        // Reset mutable sets cleanly on deck switch so one YDK deck's profile never leaks into another!
        _oppTurnOnlyBossActs.Clear();
        foreach (var s in new[] { "Baronne de Fleur", "Herald of the Arc Light", "Zalen the Shackled Dragon", "Crystal Wing Synchro Dragon", "Juraishin, the Cursed Thunder God", "Kewl Tune B2B", "Shooting Majestic Star Dragon", "Cosmic Blazar Dragon", "Red Hypernova Dragon", "Red Supernova Dragon", "Crimson Dragon Quetzacoatl", "Synchro Emergency", "Stardust Dragon", "Steam Synchron" })
            _oppTurnOnlyBossActs.Add(s);
        _defensiveChainNegates.Clear();
        foreach (var s in new[] { "Herald of the Arc Light", "Crystal Wing Synchro Dragon", "Shooting Majestic Star Dragon", "Baronne de Fleur", "Cosmic Blazar Dragon", "Zalen the Shackled Dragon", "Crimson Dragon Quetzacoatl", "Stardust Dragon", "Ash Blossom & Joyous Spring", "Crossout Designator", "PSY-Framegear Gamma" })
            _defensiveChainNegates.Add(s);
        _nonComboHandtraps.Clear();
        foreach (var s in new[] { "Ash Blossom & Joyous Spring", "Droll & Lock Bird", "Ghost Ogre & Snow Rabbit", "Ghost Belle & Haunted Mansion", "Maxx \"C\"", "Mulcharmy Fuwalos", "Mulcharmy Purulia", "Mulcharmy Meowls", "Fydraulis Harmonia", "Nibiru, the Primal Being", "Effect Veiler", "Forbidden Droplet", "Crossout Designator", "Pot of Sloth" })
            _nonComboHandtraps.Add(s);

        // Seed default Synchron boss values as baseline (overridden/extended by universal Lua deckProfile!)
        foreach (var kv in _bossValues)
        {
            _dynamicBosses[kv.Key] = new BossProfile { IntCount = kv.Value.Item1, Score = kv.Value.Item2, Zone = "MZONE", Kind = "boss" };
        }

        if (cfg == null || !cfg.ContainsKey("deckProfile")) return;
        var prof = cfg["deckProfile"] as Dictionary<string, object>;
        if (prof == null) return;

        Func<Dictionary<string, object>, BossProfile> parseBp = (m) => new BossProfile
        {
            IntCount = m.ContainsKey("intCount") ? Convert.ToInt32(m["intCount"]) : 1,
            Score = m.ContainsKey("score") ? Convert.ToDouble(m["score"]) : 1.85,
            ScaleByOverlay = m.ContainsKey("scaleByOverlay") && Convert.ToBoolean(m["scaleByOverlay"]),
            ScaleByAtk800 = m.ContainsKey("scaleByAtk800") && Convert.ToBoolean(m["scaleByAtk800"]),
            ScaleByCoLink = m.ContainsKey("scaleByCoLink") && Convert.ToBoolean(m["scaleByCoLink"]),
            Zone = m.ContainsKey("zone") ? Convert.ToString(m["zone"]) : "MZONE",
            Kind = m.ContainsKey("kind") ? Convert.ToString(m["kind"]) : "disrupt"
        };

        if (prof.ContainsKey("bossProfiles") && prof["bossProfiles"] is Dictionary<string, object>)
        {
            foreach (var kv in (Dictionary<string, object>)prof["bossProfiles"])
            {
                var m = kv.Value as Dictionary<string, object>;
                if (m != null && !_bossValues.ContainsKey(kv.Key)) _dynamicBosses[kv.Key] = parseBp(m);
            }
        }
        if (prof.ContainsKey("settableDisruptions") && prof["settableDisruptions"] is Dictionary<string, object>)
        {
            foreach (var kv in (Dictionary<string, object>)prof["settableDisruptions"])
            {
                var m = kv.Value as Dictionary<string, object>;
                if (m != null) _settableDisruptions[kv.Key] = parseBp(m);
            }
        }
        if (prof.ContainsKey("gyDisruptions") && prof["gyDisruptions"] is Dictionary<string, object>)
        {
            foreach (var kv in (Dictionary<string, object>)prof["gyDisruptions"])
            {
                var m = kv.Value as Dictionary<string, object>;
                if (m != null) _gyDisruptions[kv.Key] = parseBp(m);
            }
        }
        if (prof.ContainsKey("oppTurnOnlyActs") && prof["oppTurnOnlyActs"] is ArrayList)
        {
            foreach (object item in (ArrayList)prof["oppTurnOnlyActs"]) _oppTurnOnlyBossActs.Add(Convert.ToString(item));
        }
        if (prof.ContainsKey("defensiveChainNegates") && prof["defensiveChainNegates"] is ArrayList)
        {
            foreach (object item in (ArrayList)prof["defensiveChainNegates"]) _defensiveChainNegates.Add(Convert.ToString(item));
        }
        if (prof.ContainsKey("handtraps") && prof["handtraps"] is ArrayList)
        {
            foreach (object item in (ArrayList)prof["handtraps"]) _nonComboHandtraps.Add(Convert.ToString(item));
        }
        if (prof.ContainsKey("drawPhaseQuickPlays") && prof["drawPhaseQuickPlays"] is ArrayList)
        {
            foreach (object item in (ArrayList)prof["drawPhaseQuickPlays"]) _drawPhaseQuickPlays.Add(Convert.ToString(item));
        }
        if (prof.ContainsKey("gyActiveNames") && prof["gyActiveNames"] is ArrayList)
        {
            foreach (object item in (ArrayList)prof["gyActiveNames"]) _gyActiveNames.Add(Convert.ToString(item));
        }
        if (prof.ContainsKey("banishActiveNames") && prof["banishActiveNames"] is ArrayList)
        {
            foreach (object item in (ArrayList)prof["banishActiveNames"]) _banishActiveNames.Add(Convert.ToString(item));
        }
        if (prof.ContainsKey("endPhaseActiveNames") && prof["endPhaseActiveNames"] is ArrayList)
        {
            foreach (object item in (ArrayList)prof["endPhaseActiveNames"]) _endPhaseActiveNames.Add(Convert.ToString(item));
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
        addNames("tributeDodgers", _tributeDodgeWcs);
        addNames("chokepoints", _chokepoints);
        addNames("deckEdSummoners", _deckEdSummonEffects);
        addNames("specialSummonEffects", _specialSummonEffects);
        addNames("chainDodgers", _chainDodgers);
        addNames("settableComboCards", _settableComboCards);
        addNames("turnLockingEffects", _turnLockingEffects);
        if (prof.ContainsKey("settableReviverTargets") && prof["settableReviverTargets"] is Dictionary<string, object>)
        {
            foreach (var kv in (Dictionary<string, object>)prof["settableReviverTargets"])
            {
                var d = kv.Value as Dictionary<string, object>;
                if (d == null) continue;
                var info = new SettableReviverInfo
                {
                    FromGy = d.ContainsKey("fromGy") && Convert.ToBoolean(d["fromGy"]),
                    FromRem = d.ContainsKey("fromRem") && Convert.ToBoolean(d["fromRem"])
                };
                if (d.ContainsKey("targets") && d["targets"] is ArrayList)
                {
                    foreach (object item in (ArrayList)d["targets"])
                    {
                        string tName = Convert.ToString(item);
                        if (!string.IsNullOrEmpty(tName)) info.Targets.Add(tName);
                    }
                }
                if (info.Targets.Count > 0) _settableReviverTargets[kv.Key] = info;
            }
        }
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
        if (prof.ContainsKey("cardBridgeScores") && prof["cardBridgeScores"] is Dictionary<string, object>)
        {
            foreach (var kv in (Dictionary<string, object>)prof["cardBridgeScores"])
            {
                try { _cardBridgeScores[kv.Key] = Convert.ToDouble(kv.Value); } catch { }
            }
        }
        if (prof.ContainsKey("gyTargetScores") && prof["gyTargetScores"] is Dictionary<string, object>)
        {
            foreach (var kv in (Dictionary<string, object>)prof["gyTargetScores"])
            {
                try { _gyTargetScores[kv.Key] = Convert.ToDouble(kv.Value); } catch { }
            }
        }
        if (prof.ContainsKey("directBridgeTargets") && prof["directBridgeTargets"] is Dictionary<string, object>)
        {
            foreach (var kv in (Dictionary<string, object>)prof["directBridgeTargets"])
            {
                var arr = kv.Value as ArrayList;
                if (arr == null) continue;
                var hs = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                foreach (object item in arr)
                {
                    string nm = Convert.ToString(item);
                    if (!string.IsNullOrEmpty(nm)) hs.Add(nm);
                }
                if (hs.Count > 0) _directBridgeTargets[kv.Key] = hs;
            }
        }
    }

    private static readonly HashSet<string> _oppTurnOnlyBossActs = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
    {
        "Baronne de Fleur", "Herald of the Arc Light", "Zalen the Shackled Dragon",
        "Crystal Wing Synchro Dragon", "Juraishin, the Cursed Thunder God", "Kewl Tune B2B",
        "Shooting Majestic Star Dragon", "Cosmic Blazar Dragon", "Red Hypernova Dragon",
        "Red Supernova Dragon", "Crimson Dragon Quetzacoatl", "Synchro Emergency",
        "Stardust Dragon", "Steam Synchron"
    };

    private static readonly HashSet<string> _defensiveChainNegates = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
    {
        "Herald of the Arc Light", "Crystal Wing Synchro Dragon", "Shooting Majestic Star Dragon",
        "Baronne de Fleur", "Cosmic Blazar Dragon", "Zalen the Shackled Dragon",
        "Crimson Dragon Quetzacoatl", "Stardust Dragon",
        "Ash Blossom & Joyous Spring", "Crossout Designator", "PSY-Framegear Gamma"
    };

    private static bool CanChainDefensiveCard(IntPtr duel, DuelTracker tr, CardRef ch)
    {
        if (!_defensiveChainNegates.Contains(ch.Name)) return false;
        if (ch.Name == "Crossout Designator")
        {
            if (tr == null || tr.LastOppHtCode == 0) return false;
            var deckNow = QueryZone(duel, 0, LOCATION_DECK);
            return deckNow.Any(d => d.Code == tr.LastOppHtCode);
        }
        return true;
    }

    private static bool IsDrawTaxNegator(string cardName)
    {
        if (string.IsNullOrEmpty(cardName)) return false;
        return _defensiveChainNegates.Contains(cardName)
            || cardName == "Dominus Purge"
            || cardName == "Dominus Impulse"
            || cardName == "Ghost Belle & Haunted Mansion"
            || cardName == "Called by the Grave";
    }

    private static List<CardRef> GetOpenCl2Responses(IntPtr duel, DuelTracker tr, List<CardRef> chains)
    {
        var result = new List<CardRef>();
        if (chains == null || chains.Count == 0) return result;
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        // Pass 1: defensive negates first for stable ordering
        foreach (var ch in chains)
        {
            if (!_defensiveChainNegates.Contains(ch.Name)) continue;
            if (!CanChainDefensiveCard(duel, tr, ch)) continue;
            if (seen.Add(ch.Name)) result.Add(ch);
        }
        // Pass 2: EVERY other legal ocgcore CL2 response (skip ONLY provably dead Turn-1 plays)
        foreach (var ch in chains)
        {
            if (seen.Contains(ch.Name)) continue;
            if (ch.Name == "Maxx \"C\"" || ch.Name == "Mulcharmy Fuwalos" || ch.Name == "Mulcharmy Purulia" || ch.Name == "Mulcharmy Meowls") continue;
            if (ch.Name == "Black Rose Dragon") continue;
            if (ch.Name == "Crossout Designator")
            {
                if (tr == null || tr.LastOppHtCode == 0) continue;
                var deckNow = QueryZone(duel, 0, LOCATION_DECK);
                if (!deckNow.Any(d => d.Code == tr.LastOppHtCode)) continue;
            }
            if (seen.Add(ch.Name)) result.Add(ch);
        }
        return result;
    }

    private static void MarkDefensiveNegateResolved(DuelTracker tr, string cardName, StepRecord sr)
    {
        tr.AnyHtNegated = true;
        if (tr.LastOppHtCode == 42141493u || tr.LastOppHtCode == 23434538u || tr.LastOppHtCode == 84192580u)
            tr.FuwalosFired = false;
        if (sr != null)
        {
            sr.negatedHt = cardName;
            sr.details.Add("NEGATE(" + cardName + ")");
        }
    }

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
    private static bool IsSynchroMonster(uint code) { CardEntry ce; return _cards.TryGetValue(code, out ce) && (ce.Type & TYPE_SYNCHRO) != 0; }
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

    private static void LoadCardsMap(Dictionary<string, object> map)
    {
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

    private static void LoadDatabase(string root, Dictionary<string, object> cfg)
    {
        var subset = cfg != null && cfg.ContainsKey("cardsSubset") ? cfg["cardsSubset"] as Dictionary<string, object> : null;
        if (subset != null && subset.Count > 0)
        {
            LoadCardsMap(subset);
        }
        else
        {
            var rawCards = _ser.Deserialize<Dictionary<string, object>>(File.ReadAllText(Path.Combine(root, "data", "ocg-cards.json")));
            var map = rawCards["cards"] as Dictionary<string, object>;
            LoadCardsMap(map);
        }
        var scriptsSub = cfg != null && cfg.ContainsKey("scriptsSubset") ? cfg["scriptsSubset"] as Dictionary<string, object> : null;
        if (scriptsSub != null && scriptsSub.Count > 0)
        {
            foreach (var kv in scriptsSub) _scriptPaths[kv.Key.ToLowerInvariant()] = Convert.ToString(kv.Value);
        }
        else
        {
            var rawScripts = _ser.Deserialize<Dictionary<string, object>>(File.ReadAllText(Path.Combine(root, "data", "ocg-scripts.json")));
            foreach (var kv in rawScripts) _scriptPaths[kv.Key.ToLowerInvariant()] = Convert.ToString(kv.Value);
        }
    }

    private static List<ZoneCard> QueryZone(IntPtr duel, byte con, uint loc)
    {
        var list = new List<ZoneCard>();
        uint qFlags = loc == LOCATION_MZONE
            ? (QUERY_CODE | QUERY_POSITION | QUERY_TYPE | QUERY_LEVEL | QUERY_ATTACK | QUERY_OVERLAY_CARD)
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
            int attack = 0, overlayCnt = 0;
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
                else if (flag == QUERY_ATTACK && fLen >= 8) attack = BitConverter.ToInt32(buf, pos + 4);
                else if (flag == QUERY_OVERLAY_CARD && fLen >= 8) overlayCnt = (int)BitConverter.ToUInt32(buf, pos + 4);
                pos += fLen;
            }
            if (code != 0)
            {
                CardEntry ce;
                if (_cards.TryGetValue(code, out ce) && ce.Type != 0) type = ce.Type;
                list.Add(new ZoneCard { Code = code, Type = type, Level = level, Pos = cpos, Seq = seq, Attack = attack, OverlayCount = overlayCnt, Name = CardName(code) });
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
            OppHandCount = (int)OCG_DuelQueryCount(duel, 1, LOCATION_HAND)
        };
    }

    private static int GetFiredHtMask(DuelTracker tr)
    {
        if (tr == null || tr.Handtraps == null) return 0;
        int mask = 0;
        foreach (var h in tr.Handtraps)
        {
            if (!h.Fired) continue;
            if (h.Name == "ash") mask |= 1 << 0;
            else if (h.Name == "imperm") mask |= 1 << 1;
            else if (h.Name == "droll") mask |= 1 << 2;
            else if (h.Name == "nibiru") mask |= 1 << 3;
            else if (h.Name == "ogre") mask |= 1 << 4;
            else if (h.Name == "maxx_c" || h.Name == "maxx_c_mp") mask |= 1 << 5;
            else if (h.Name == "purulia") mask |= 1 << 6;
            else if (h.Name == "fuwalos" || h.Name == "fuwalos_mp") mask |= 1 << 7;
            else if (h.Name == "veiler") mask |= 1 << 8;
            else if (h.Name == "fydraulis") mask |= 1 << 9;
        }
        return mask;
    }

    private static string ComputeStateSig(BoardState b, DuelTracker tr, bool nsAvail)
    {
        var sb = new StringBuilder(192);
        var mz = b.MZone.OrderBy(x => x.Code).ThenBy(x => x.Level).ToList();
        for (int i = 0; i < mz.Count; i++) { if (i > 0) sb.Append(','); sb.Append(mz[i].Code).Append(':').Append(mz[i].Level); }
        sb.Append('|');
        var hd = b.Hand.Where(x => !_nonComboHandtraps.Contains(x.Name)).OrderBy(x => x.Code).ToList();
        for (int i = 0; i < hd.Count; i++) { if (i > 0) sb.Append(','); sb.Append(hd[i].Code); }
        sb.Append('|');
        var sz = b.SZone.OrderBy(x => x.Code).ToList();
        for (int i = 0; i < sz.Count; i++) { if (i > 0) sb.Append(','); sb.Append(sz[i].Code); }
        sb.Append('|');
        var gy = b.GY.OrderBy(x => x.Code).ToList();
        for (int i = 0; i < gy.Count; i++) { if (i > 0) sb.Append(','); sb.Append(gy[i].Code); }
        sb.Append('|');
        var rm = b.Banished.OrderBy(x => x.Code).ToList();
        for (int i = 0; i < rm.Count; i++) { if (i > 0) sb.Append(','); sb.Append(rm[i].Code); }
        sb.Append('|');
        var ex = b.Extra.OrderBy(x => x.Code).ToList();
        for (int i = 0; i < ex.Count; i++) { if (i > 0) sb.Append(','); sb.Append(ex[i].Code); }
        sb.Append('|').Append(nsAvail ? '1' : '0');
        int firedMask = GetFiredHtMask(tr);
        sb.Append('|').Append(tr.AnyHtFired ? '1' : '0');
        if (firedMask != 0) sb.Append(':').Append(firedMask);
        if (tr.FuwalosFired) sb.Append(':').Append(b.OppHandCount);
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

    private static bool AreZonesCoLinked(int seqA, uint lmA, int seqB, uint lmB)
    {
        if (seqA == seqB || lmA == 0 || lmB == 0) return false;
        if (seqB >= 5 && seqA < 5) { int ts = seqA; seqA = seqB; seqB = ts; uint tl = lmA; lmA = lmB; lmB = tl; }
        if (seqA == 5)
        {
            if (seqB == 0) return (lmA & 0x1u) != 0 && (lmB & 0x100u) != 0;   // BL <-> TR
            if (seqB == 1) return (lmA & 0x2u) != 0 && (lmB & 0x80u) != 0;    // B  <-> T
            if (seqB == 2) return (lmA & 0x4u) != 0 && (lmB & 0x40u) != 0;    // BR <-> TL
            return false;
        }
        if (seqA == 6)
        {
            if (seqB == 2) return (lmA & 0x1u) != 0 && (lmB & 0x100u) != 0;   // BL <-> TR
            if (seqB == 3) return (lmA & 0x2u) != 0 && (lmB & 0x80u) != 0;    // B  <-> T
            if (seqB == 4) return (lmA & 0x4u) != 0 && (lmB & 0x40u) != 0;    // BR <-> TL
            return false;
        }
        if (seqA >= 0 && seqA <= 4 && seqB >= 0 && seqB <= 4)
        {
            if (seqB == seqA - 1) return (lmA & 0x8u) != 0 && (lmB & 0x20u) != 0;  // L <-> R
            if (seqB == seqA + 1) return (lmA & 0x20u) != 0 && (lmB & 0x8u) != 0;  // R <-> L
        }
        return false;
    }

    private static int CountCoLinksAt(List<ZoneCard> mzone, int seq, uint lm, int ignoreSeq = -1)
    {
        if (lm == 0 || mzone == null) return 0;
        int cnt = 0;
        foreach (var o in mzone)
        {
            if (o.Seq == ignoreSeq || (o.Type & TYPE_LINK) == 0) continue;
            CardEntry oce;
            if (_cards.TryGetValue(o.Code, out oce) && oce.LinkMarker != 0)
                if (AreZonesCoLinked(seq, lm, o.Seq, oce.LinkMarker)) cnt++;
        }
        return cnt;
    }

    private static byte[] PickPlace(IntPtr duel, DuelTracker tr, byte pid, byte count, uint flag)
    {
        var resp = new List<byte>();
        uint avail = ~flag;
        int crossSheepSeq = -1, seleneSeq = -1;
        bool hasEmzLinkL = false, hasEmzLinkR = false, hasFaceupExtraPend = false;
        var linkedMmz = new List<int>();
        List<ZoneCard> mzCache = null;
        string lAct = tr != null ? (tr.LastActionType ?? "") : "";
        string lCard = tr != null ? (tr.LastCardName ?? "") : "";
        CardEntry placingCe = null;
        if (tr != null && tr.LastPickedCardCode != 0) _cards.TryGetValue(tr.LastPickedCardCode, out placingCe);
        if (placingCe == null && !string.IsNullOrEmpty(lCard)) placingCe = FindCardByName(lCard);
        uint placingLm = (placingCe != null && (placingCe.Type & TYPE_LINK) != 0) ? placingCe.LinkMarker : 0u;
        if (pid == 0 && (tr == null || !tr.InTurn2Probe) && duel != IntPtr.Zero)
        {
            mzCache = QueryZone(duel, 0, LOCATION_MZONE);
            var sideLinkedMmz = new List<int>();
            foreach (var m in mzCache)
            {
                if (m.Name == "Cross-Sheep") crossSheepSeq = m.Seq;
                else if (m.Name == "Selene, Queen of the Master Magicians") seleneSeq = m.Seq;
                if (m.Seq == 5 && (m.Type & TYPE_LINK) != 0) hasEmzLinkL = true;
                if (m.Seq == 6 && (m.Type & TYPE_LINK) != 0) hasEmzLinkR = true;
                if ((m.Type & TYPE_LINK) != 0)
                {
                    CardEntry mce;
                    if (_cards.TryGetValue(m.Code, out mce) && mce.LinkMarker != 0)
                    {
                        uint lm = mce.LinkMarker;
                        if (m.Seq == 5)
                        {
                            if ((lm & 0x1u) != 0 && !linkedMmz.Contains(0)) linkedMmz.Add(0);
                            if ((lm & 0x2u) != 0 && !linkedMmz.Contains(1)) linkedMmz.Add(1);
                            if ((lm & 0x4u) != 0 && !linkedMmz.Contains(2)) linkedMmz.Add(2);
                        }
                        else if (m.Seq == 6)
                        {
                            if ((lm & 0x1u) != 0 && !linkedMmz.Contains(2)) linkedMmz.Add(2);
                            if ((lm & 0x2u) != 0 && !linkedMmz.Contains(3)) linkedMmz.Add(3);
                            if ((lm & 0x4u) != 0 && !linkedMmz.Contains(4)) linkedMmz.Add(4);
                        }
                        else if (m.Seq >= 0 && m.Seq <= 4)
                        {
                            if ((lm & 0x8u) != 0 && m.Seq > 0 && !sideLinkedMmz.Contains(m.Seq - 1)) sideLinkedMmz.Add(m.Seq - 1);
                            if ((lm & 0x20u) != 0 && m.Seq < 4 && !sideLinkedMmz.Contains(m.Seq + 1)) sideLinkedMmz.Add(m.Seq + 1);
                        }
                    }
                }
            }
            foreach (int z in sideLinkedMmz) if (!linkedMmz.Contains(z)) linkedMmz.Add(z);
            if (hasEmzLinkL || hasEmzLinkR)
            {
                var ex = QueryZone(duel, 0, LOCATION_EXTRA);
                hasFaceupExtraPend = ex.Any(e => (e.Pos & POS_FACEUP) != 0 && (e.Type & TYPE_PENDULUM) != 0);
            }
        }
        bool mmzAvail = (avail & 0x1Fu) != 0;
        bool emzAvail = (avail & ((1u << 5) | (1u << 6))) != 0;
        bool isFusion = lAct == "FUSION"
            || lCard.IndexOf("Fusion", StringComparison.OrdinalIgnoreCase) >= 0
            || lCard.IndexOf("Lacrima", StringComparison.OrdinalIgnoreCase) >= 0
            || lCard.IndexOf("Gaze of Timaeus", StringComparison.OrdinalIgnoreCase) >= 0
            || lCard.IndexOf("Celebration", StringComparison.OrdinalIgnoreCase) >= 0
            || lCard.IndexOf("Vice-Madame", StringComparison.OrdinalIgnoreCase) >= 0
            || lCard.IndexOf("Pupils", StringComparison.OrdinalIgnoreCase) >= 0
            || lCard.IndexOf("Dragoon", StringComparison.OrdinalIgnoreCase) >= 0
            || lCard.IndexOf("Dark Magician of Destruction", StringComparison.OrdinalIgnoreCase) >= 0
            || lCard.IndexOf("Verte", StringComparison.OrdinalIgnoreCase) >= 0;

        for (int c = 0; c < count; c++)
        {
            bool found = false;
            if (pid == 0 && (tr == null || !tr.InTurn2Probe))
            {
                bool preferEmz = (!mmzAvail && emzAvail);
                if (!preferEmz && lAct == "LINK" && emzAvail && seleneSeq < 0 && crossSheepSeq < 0)
                {
                    preferEmz = true;
                    uint lmCheck = placingLm;
                    if (lmCheck == 0) { CardEntry lceCheck = FindCardByName(lCard); if (lceCheck != null) lmCheck = lceCheck.LinkMarker; }
                    if (mmzAvail && mzCache != null && lmCheck != 0)
                    {
                        int co5c = (avail & (1u << 5)) != 0 ? CountCoLinksAt(mzCache, 5, lmCheck) : -1;
                        int co6c = (avail & (1u << 6)) != 0 ? CountCoLinksAt(mzCache, 6, lmCheck) : -1;
                        int maxEmzCo = Math.Max(0, Math.Max(co5c, co6c));
                        int maxMmzCo = 0;
                        for (int z = 0; z < 5; z++)
                        {
                            if ((avail & (1u << z)) == 0) continue;
                            int cm = CountCoLinksAt(mzCache, z, lmCheck);
                            if (cm > maxMmzCo) maxMmzCo = cm;
                        }
                        if (maxMmzCo > maxEmzCo) preferEmz = false;
                    }
                }
                if (preferEmz)
                {
                    int[] emzOrder = new[] { 5, 6 };
                    if (duel != IntPtr.Zero && lAct == "LINK")
                    {
                        var occ = new HashSet<int>();
                        List<ZoneCard> mzNow = mzCache != null ? mzCache : QueryZone(duel, 0, LOCATION_MZONE);
                        foreach (var m in mzNow) occ.Add(m.Seq);
                        int openL = 0, openR = 0;
                        uint lmUse = placingLm;
                        if (lmUse == 0) { CardEntry lce = FindCardByName(lCard); if (lce != null) lmUse = lce.LinkMarker; }
                        if (lCard == "Selene, Queen of the Master Magicians" || lCard == "Cross-Sheep")
                        {
                            int[] lZones = lCard == "Selene, Queen of the Master Magicians" ? new[] { 0, 1, 2 } : new[] { 0, 2 };
                            int[] rZones = lCard == "Selene, Queen of the Master Magicians" ? new[] { 2, 3, 4 } : new[] { 2, 4 };
                            openL = lZones.Count(z => !occ.Contains(z));
                            openR = rZones.Count(z => !occ.Contains(z));
                        }
                        else if (lmUse != 0)
                        {
                            if ((lmUse & 0x1u) != 0) { if (!occ.Contains(0)) openL++; if (!occ.Contains(2)) openR++; }
                            if ((lmUse & 0x2u) != 0) { if (!occ.Contains(1)) openL++; if (!occ.Contains(3)) openR++; }
                            if ((lmUse & 0x4u) != 0) { if (!occ.Contains(2)) openL++; if (!occ.Contains(4)) openR++; }
                        }
                        int co5 = ((avail & (1u << 5)) != 0 && lmUse != 0) ? CountCoLinksAt(mzNow, 5, lmUse) : -1;
                        int co6 = ((avail & (1u << 6)) != 0 && lmUse != 0) ? CountCoLinksAt(mzNow, 6, lmUse) : -1;
                        int score5 = (co5 >= 0 ? co5 * 10 : -100) + openL;
                        int score6 = (co6 >= 0 ? co6 * 10 : -100) + openR;
                        if (score6 > score5) emzOrder = new[] { 6, 5 };
                    }
                    foreach (int seq in emzOrder)
                    {
                        uint bit = 1u << seq;
                        if ((avail & bit) != 0) { resp.Add(pid); resp.Add((byte)LOCATION_MZONE); resp.Add((byte)seq); avail &= ~bit; found = true; break; }
                    }
                }
            }
            if (found) continue;

            int[] order;
            if (pid == 0 && (tr == null || !tr.InTurn2Probe) && crossSheepSeq == 5)
                order = isFusion ? new[] { 0, 2, 1, 3, 4, 5, 6 } : new[] { 1, 3, 4, 0, 2, 5, 6 };
            else if (pid == 0 && (tr == null || !tr.InTurn2Probe) && crossSheepSeq == 6)
                order = isFusion ? new[] { 2, 4, 1, 3, 0, 5, 6 } : new[] { 0, 1, 3, 2, 4, 5, 6 };
            else if (pid == 0 && (tr == null || !tr.InTurn2Probe) && seleneSeq == 5)
                order = new[] { 3, 4, 0, 2, 1, 5, 6 };
            else if (pid == 0 && (tr == null || !tr.InTurn2Probe) && seleneSeq == 6)
                order = new[] { 0, 1, 4, 2, 3, 5, 6 };
            else if (pid == 0 && (tr == null || !tr.InTurn2Probe) && hasEmzLinkL && hasFaceupExtraPend && lAct != "PENDULUM")
                order = new[] { 3, 4, 1, 0, 2, 5, 6 };
            else if (pid == 0 && (tr == null || !tr.InTurn2Probe) && hasEmzLinkR && hasFaceupExtraPend && lAct != "PENDULUM")
                order = new[] { 0, 1, 3, 2, 4, 5, 6 };
            else if (pid == 0 && (tr == null || !tr.InTurn2Probe) && (linkedMmz.Count > 0 || placingLm != 0))
            {
                var ranked = new[] { 1, 2, 0, 3, 4 }
                    .OrderByDescending(z => (mzCache != null && placingLm != 0 ? CountCoLinksAt(mzCache, z, placingLm) * 10 : 0) + (linkedMmz.Contains(z) ? 3 : 0))
                    .ToList();
                ranked.Add(5);
                ranked.Add(6);
                order = ranked.ToArray();
            }
            else
                order = new[] { 0, 2, 1, 3, 4, 5, 6 };

            foreach (int seq in order)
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

    private static byte[] PickPlaceEmzFirst(byte pid, byte count, uint flag)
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
        foreach (var a in avail)
        {
            if (a.Item1 == pid && a.Item2 == LOCATION_MZONE && a.Item3 >= 5) { pick = a; break; }
        }
        byte[] r = new byte[Math.Max(1, (int)count) * 3];
        for (int k = 0; k < Math.Max(1, (int)count); k++) { r[k * 3] = pick.Item1; r[k * 3 + 1] = pick.Item2; r[k * 3 + 2] = pick.Item3; }
        return r;
    }

    private static bool EvalAnnounceFilterV4(CardEntry ce, ulong[] ops)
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
            else if (op == 0x4000010000000000UL) { if (st.Count < 1) return false; uint c = (uint)st.Pop(); st.Push((ce.Code == c || (allowAliases && ce.Alias == c)) ? 1UL : 0UL); }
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

    private static uint PickAnnouncedCardV4(ulong[] ops, DuelTracker tr)
    {
        CardEntry ce;
        if (ops != null && ops.Length > 0)
        {
            if (tr != null && tr.LastOppHtCode != 0 && _cards.TryGetValue(tr.LastOppHtCode, out ce) && EvalAnnounceFilterV4(ce, ops))
                return tr.LastOppHtCode;
            if (_mainDeckIds != null)
                for (int i = 0; i < _mainDeckIds.Length; i++)
                    if (_cards.TryGetValue(_mainDeckIds[i], out ce) && EvalAnnounceFilterV4(ce, ops)) return _mainDeckIds[i];
            foreach (var v in _cards.Values)
                if (EvalAnnounceFilterV4(v, ops)) return v.Code;
        }
        return (_mainDeckIds != null && _mainDeckIds.Length > 0) ? _mainDeckIds[0] : 89631139u;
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
                        else if (mType == MSG_WIN)
                        {
                            byte wp = br.BaseStream.Position < br.BaseStream.Length ? br.ReadByte() : (byte)255;
                            tr.WinPlayer = wp;
                            if (wp == 0 && !tr.InTurn2Probe) tr.IsFtk = true;
                            prompt = new Prompt { Type = MSG_WIN };
                        }
                        else if (mType == MSG_DAMAGE)
                        {
                            byte pl = br.ReadByte(); int v = br.ReadInt32();
                            if (pl == 0) tr.P0LP -= v;
                            else
                            {
                                tr.P1LP -= v;
                                if (!tr.InTurn2Probe)
                                {
                                    int burned = Math.Max(0, 8000 - Math.Max(0, tr.P1LP));
                                    if (burned > tr.MaxBurnDealt) tr.MaxBurnDealt = burned;
                                    if (tr.P1LP <= 0) { tr.WinPlayer = 0; tr.IsFtk = true; }
                                }
                            }
                        }
                        else if (mType == MSG_RECOVER)
                        {
                            byte pl = br.ReadByte(); int v = br.ReadInt32();
                            if (pl == 0) tr.P0LP += v; else tr.P1LP += v;
                        }
                        else if (mType == MSG_LPUPDATE)
                        {
                            byte pl = br.ReadByte(); int v = br.ReadInt32();
                            if (pl == 0) tr.P0LP = v;
                            else
                            {
                                tr.P1LP = v;
                                if (!tr.InTurn2Probe)
                                {
                                    int burned = Math.Max(0, 8000 - Math.Max(0, tr.P1LP));
                                    if (burned > tr.MaxBurnDealt) tr.MaxBurnDealt = burned;
                                    if (tr.P1LP <= 0) { tr.WinPlayer = 0; tr.IsFtk = true; }
                                }
                            }
                        }
                        else if (mType == MSG_PAY_LPCOST)
                        {
                            byte pl = br.ReadByte(); int v = br.ReadInt32();
                            if (pl == 0) tr.P0LP -= v; else tr.P1LP -= v;
                        }
                        else if (mType == MSG_NEW_TURN) tr.TurnNum++;
                        else if (mType == MSG_DRAW)
                        {
                            byte dp = br.ReadByte(); uint dcnt = br.ReadUInt32();
                            if (dp == 0 && !tr.InTurn2Probe && tr.CurrentPhase == PHASE_MAIN1) tr.DrawsDuringCombo += (int)dcnt;
                            long remBytes = br.BaseStream.Length - br.BaseStream.Position;
                            int stride = (dcnt > 0 && remBytes >= dcnt * 8) ? 8 : 4;
                            for (uint di = 0; di < dcnt && br.BaseStream.Position + stride <= br.BaseStream.Length; di++)
                            {
                                uint dcode = br.ReadUInt32() & 0x7fffffff;
                                if (stride == 8) br.ReadUInt32();
                                if (dp == 0 && !tr.InTurn2Probe) tr.RandomlyDrawnCodes.Add(dcode);
                            }
                        }
                        else if (mType == MSG_CHAINING) tr.CurrentChainLen++;
                        else if (mType == MSG_CHAIN_END) { tr.CurrentChainLen = 0; tr.OppChainedOnCurrentChain = false; }
                        else if (mType == MSG_CHAIN_NEGATED || mType == MSG_CHAIN_DISABLED) { if (tr.InTurn2Probe) tr.T2Negates++; }
                        else if (mType == MSG_NEW_PHASE) tr.CurrentPhase = br.ReadUInt16();
                        else if (mType == MSG_SUMMONING)
                        {
                            br.ReadUInt32(); byte con = br.ReadByte();
                            if (con == 0) { tr.SummonCount++; tr.NsUsed = true; }
                        }
                        else if (mType == MSG_SPSUMMONING)
                        {
                            br.ReadUInt32(); byte con = br.ReadByte();
                            if (con == 0) tr.SummonCount++;
                        }
                        else if (mType == MSG_HINT) { byte ht = br.ReadByte(); br.ReadByte(); ulong hd = br.ReadUInt64(); if (ht == 3) lastHint = hd; }
                        else if (mType == MSG_SELECT_PLACE || mType == MSG_SELECT_DISFIELD)
                        {
                            byte pid = br.ReadByte(), cnt = br.ReadByte(); uint fl = br.ReadUInt32();
                            byte[] r = (tr != null && tr.ArenaReplayMode) ? PickPlaceEmzFirst(pid, cnt, fl) : PickPlace(duel, tr, pid, cnt, fl);
                            OCG_DuelSetResponse(duel, r, (uint)r.Length);
                        }
                        else if (mType == MSG_SELECT_POSITION)
                        {
                            br.ReadByte(); br.ReadUInt32(); byte posb = br.ReadByte();
                            int pick = (posb & POS_FACEUP_ATTACK) != 0 ? (int)POS_FACEUP_ATTACK :
                                       (posb & POS_FACEUP_DEFENSE) != 0 ? (int)POS_FACEUP_DEFENSE : (int)POS_FACEDOWN_DEFENSE;
                            OCG_DuelSetResponse(duel, Int32Bytes(pick), 4);
                        }
                        else if (mType == MSG_SELECT_BATTLECMD) OCG_DuelSetResponse(duel, Int32Bytes(3), 4);
                        else if (mType == MSG_SORT_CARD) OCG_DuelSetResponse(duel, new byte[] { 0xff }, 1);
                        else if (mType == MSG_ANNOUNCE_RACE)
                        {
                            br.ReadByte(); byte cnt = br.ReadByte(); ulong avail = br.ReadUInt64();
                            ulong picked = 0; int n = 0;
                            for (int bit = 0; bit < 64 && n < cnt; bit++) if ((avail & (1UL << bit)) != 0) { picked |= (1UL << bit); n++; }
                            OCG_DuelSetResponse(duel, BitConverter.GetBytes(picked), 8);
                        }
                        else if (mType == MSG_ANNOUNCE_ATTRIB)
                        {
                            br.ReadByte(); byte cnt = br.ReadByte(); uint avail = br.ReadUInt32();
                            uint picked = 0; int n = 0;
                            for (int bit = 0; bit < 32 && n < cnt; bit++) if ((avail & (1u << bit)) != 0) { picked |= (1u << bit); n++; }
                            OCG_DuelSetResponse(duel, BitConverter.GetBytes(picked), 4);
                        }
                        else if (mType == MSG_ANNOUNCE_CARD)
                        {
                            uint pickCode;
                            if (tr != null && tr.ArenaReplayMode)
                            {
                                if (ms.Position < ms.Length) br.ReadByte();
                                long rem = ms.Length - ms.Position;
                                uint cnt = 0;
                                if (rem >= 4 && ((rem - 4) % 8 == 0)) cnt = br.ReadUInt32();
                                else if (rem >= 1 && ((rem - 1) % 8 == 0)) cnt = br.ReadByte();
                                uint maxOps = (uint)Math.Max(0L, (ms.Length - ms.Position) / 8);
                                if (cnt > maxOps) cnt = maxOps;
                                var ops = new ulong[cnt];
                                for (uint oi = 0; oi < cnt; oi++) ops[oi] = br.ReadUInt64();
                                pickCode = PickAnnouncedCardV4(ops, tr);
                            }
                            else
                            {
                                pickCode = (tr != null && tr.LastOppHtCode != 0 && _mainDeckIds != null && Array.IndexOf(_mainDeckIds, tr.LastOppHtCode) >= 0)
                                    ? tr.LastOppHtCode
                                    : (_mainDeckIds != null && _mainDeckIds.Length > 0 ? _mainDeckIds[0] : 89631139u);
                            }
                            OCG_DuelSetResponse(duel, BitConverter.GetBytes(pickCode), 4);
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
                            OCG_DuelSetResponse(duel, r, (uint)r.Length);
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
                                uint seq = br.ReadUInt32(); ulong desc = br.ReadUInt64(); br.ReadByte();
                                acts.Add(new CardRef { Index = (int)i, Code = code, Loc = loc, Seq = seq, Desc = desc, Name = CardName(code) });
                            }
                            br.ReadByte(); br.ReadByte(); br.ReadByte();
                            if (pid == 1)
                            {
                                if (tr.InTurn2Probe && tr.T2OppActions < 8)
                                {
                                    int oppCode = 7;
                                    if (sps.Count > 0) oppCode = (sps[0].Index << 16) | 1;
                                    else if (sums.Count > 0) oppCode = (sums[0].Index << 16) | 0;
                                    else if (acts.Count > 0) oppCode = (acts[0].Index << 16) | 5;
                                    if (oppCode != 7) tr.T2OppActions++;
                                    OCG_DuelSetResponse(duel, Int32Bytes(oppCode), 4);
                                }
                                else OCG_DuelSetResponse(duel, Int32Bytes(7), 4);
                            }
                            else
                            {
                                tr.OppChainedOnCurrentChain = false;
                                tr.CurrentChainLen = 0;
                                tr.LastOppHtCode = 0;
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
                                uint seq = br.ReadUInt32(); br.ReadUInt32(); ulong desc = br.ReadUInt64(); br.ReadByte();
                                ch.Add(new CardRef { Index = (int)i, Code = code, Loc = loc, Seq = seq, Desc = desc, Name = CardName(code) });
                            }
                            if (pid == 1 && (tr == null || !tr.ArenaReplayMode))
                            {
                                int oppPick = -1;
                                if (tr.InTurn2Probe)
                                {
                                    // During Turn 2 probe, trigger Stratos on-summon effect to test Monster Negates!
                                    for (int i = 0; i < ch.Count; i++) if (ch[i].Code == 40044918) { oppPick = i; break; }
                                }
                                else if (cnt > 0)
                                {
                                    // Always trigger Golden Cloud Beast - Malong (93125329) GY bounce sent by Fydraulis Harmonia!
                                    for (int i = 0; i < ch.Count; i++) if (ch[i].Code == 93125329u) { oppPick = i; break; }
                                }
                                if (oppPick < 0 && !tr.InTurn2Probe && cnt > 0 && tr.Handtraps.Count > 0 && !tr.OppChainedOnCurrentChain)
                                {
                                    List<ZoneCard> p0MzCache = null;
                                    foreach (var ht in tr.Handtraps)
                                    {
                                        if (ht.Fired) continue;
                                        bool isStandbyHt = (ht.Name == "fuwalos" || ht.Name == "maxx_c" || ht.Name == "purulia");
                                        if (tr.CurrentPhase < PHASE_MAIN1 && !isStandbyHt) continue;
                                        if (ht.FireAtStep >= 0 && tr.CurMacroStep < ht.FireAtStep) continue;
                                        if (ht.Name == "fuwalos_mp")
                                        {
                                            if (p0MzCache == null) p0MzCache = QueryZone(duel, 0, LOCATION_MZONE);
                                            bool deckEdAct = (tr.LastActionType == "ACT" && _deckEdSummonEffects.Contains(tr.LastCardName ?? ""));
                                            bool hasLinkOrDmdMat = p0MzCache.Count >= 2
                                                || (p0MzCache.Count >= 1 && p0MzCache.Any(m => m.Level > 0 && m.Level <= 4))
                                                || (p0MzCache.Any(m => m.Name.IndexOf("Dark Magician", StringComparison.OrdinalIgnoreCase) >= 0) && tr.CurMacroStep >= 1);
                                            if (!deckEdAct && !hasLinkOrDmdMat) continue;
                                        }
                                        else if (ht.Name == "maxx_c_mp")
                                        {
                                            if (p0MzCache == null) p0MzCache = QueryZone(duel, 0, LOCATION_MZONE);
                                            bool ssAct = (tr.LastActionType == "ACT" && _specialSummonEffects.Contains(tr.LastCardName ?? ""));
                                            if (!ssAct && !(tr.SummonCount >= 1 && p0MzCache.Count >= 1)) continue;
                                        }
                                        else if (ht.Code == 10045474)
                                        {
                                            if (p0MzCache == null) p0MzCache = QueryZone(duel, 0, LOCATION_MZONE);
                                            // Do not waste Imperm on tribute-dodging Witchcrafters (especially with Walpurgis active!)
                                            if (!p0MzCache.Any(m => !_tributeDodgeWcs.Contains(m.Name))) continue;
                                        }
                                        else if (ht.Code == 70088809)
                                        {
                                            if (p0MzCache == null) p0MzCache = QueryZone(duel, 0, LOCATION_MZONE);
                                            if (p0MzCache.Count == 0) continue;
                                            if (p0MzCache.All(m => _tributeDodgeWcs.Contains(m.Name)) && tr.CurMacroStep < 2) continue;
                                        }
                                        for (int i = 0; i < ch.Count; i++)
                                        {
                                            if (ch[i].Code == ht.Code)
                                            {
                                                oppPick = i;
                                                ht.Fired = true;
                                                tr.AnyHtFired = true;
                                                tr.OppChainedOnCurrentChain = true;
                                                tr.LastOppHtCode = ht.Code;
                                                if (ht.Code == 42141493 || ht.Code == 23434538 || ht.Code == 84192580) tr.FuwalosFired = true;
                                                break;
                                            }
                                        }
                                        if (oppPick >= 0) break;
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
                            if (pid == 1 && (tr == null || !tr.ArenaReplayMode)) OCG_DuelSetResponse(duel, Int32Bytes(code == 93125329u ? 1 : 0), 4);
                            else prompt = new Prompt { Type = MSG_SELECT_EFFECTYN, Player = pid, SingleCode = code, SingleLoc = loc };
                        }
                        else if (mType == MSG_SELECT_YESNO)
                        {
                            byte pid = br.ReadByte(); br.ReadUInt64();
                            if (pid == 1 && (tr == null || !tr.ArenaReplayMode)) OCG_DuelSetResponse(duel, Int32Bytes(0), 4);
                            else prompt = new Prompt { Type = MSG_SELECT_YESNO, Player = pid, Hint = lastHint };
                        }
                        else if (mType == MSG_SELECT_OPTION || mType == MSG_ANNOUNCE_NUMBER)
                        {
                            byte pid = br.ReadByte(); byte cnt = br.ReadByte();
                            var opts = new List<ulong>();
                            for (int i = 0; i < cnt; i++) opts.Add(br.ReadUInt64());
                            if (pid == 1 && (tr == null || !tr.ArenaReplayMode)) OCG_DuelSetResponse(duel, Int32Bytes(0), 4);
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
                            if (pid == 1 && (tr == null || !tr.ArenaReplayMode))
                            {
                                var bestT = cs.OrderByDescending(c =>
                                    c.Code == 93125329u ? 100 :
                                    _tributeDodgeWcs.Contains(c.Name) ? -10 :
                                    c.Name == "Witchcrafter Vice-Madame" ? 15 :
                                    c.Name == "Dark Magician of Destruction" ? 14 :
                                    c.Name == "Predaplant Verte Anaconda" ? 13 :
                                    c.Name == "Selene, Queen of the Master Magicians" ? 13 :
                                    c.Name == "Verre, the Maid of Endymion" ? 12 :
                                    c.Name == "Genni, the Maid of Endymion" ? 11 :
                                    c.Name == "Cyberse Contract Witch" ? 11 :
                                    c.Name == "Cross-Sheep" ? 11 :
                                    c.Name == "Witchcrafter Terracottan" ? 10 :
                                    c.Name == "Witchcrafter Madame Verre" ? 10 :
                                    c.Name == "Witchcrafter Haine" ? 10 :
                                    c.Name == "Magicians' Souls" ? 9 :
                                    c.Name == "Witchcrafter Walpurgis" ? 9 :
                                    c.Name == "Empire of Endymion" ? 8 :
                                    c.Name == "Dark Magician, the Pharaoh's Servant" ? 8 :
                                    c.Name == "Witchcrafter Pupils" ? 8 :
                                    c.Name == "Junk Speeder" ? 10 : c.Name == "Scrap Warrior" ? 8 :
                                    c.Name == "Psi-Reflector" ? 7 : c.Name == "Junk Meister" ? 6 :
                                    _chokepoints.Contains(c.Name) ? 10 : 1)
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
                                uint code = br.ReadUInt32(); byte con = br.ReadByte(); byte loc = br.ReadByte();
                                uint seq = br.ReadUInt32(); br.ReadUInt32();
                                sel.Add(new CardRef { Index = (int)i, Con = con, Code = code, Loc = loc, Seq = seq, Name = CardName(code) });
                            }
                            uint unselCnt = br.ReadUInt32();
                            for (uint i = 0; i < unselCnt; i++) { br.ReadUInt32(); br.ReadByte(); br.ReadByte(); br.ReadUInt32(); br.ReadUInt32(); }
                            if (pid == 1 && (tr == null || !tr.ArenaReplayMode)) OCG_DuelSetResponse(duel, EncodeUnselect(sel.Count > 0 ? sel[0].Index : 0, sel.Count == 0), sel.Count > 0 ? 8u : 4u);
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

    private static List<OppHtSpec> ParseHtSpecList(ArrayList hArr)
    {
        var list = new List<OppHtSpec>();
        if (hArr == null) return list;
        foreach (object item in hArr)
        {
            var hm = item as Dictionary<string, object>;
            if (hm == null) continue;
            string hn = hm.ContainsKey("ht") ? Convert.ToString(hm["ht"]) : "";
            int step = hm.ContainsKey("step") ? Convert.ToInt32(hm["step"]) : 0;
            uint code;
            if (_htIdMap.TryGetValue(hn, out code))
                list.Add(new OppHtSpec { Name = hn, Code = code, FireAtStep = step });
        }
        return list;
    }

    private static string FormatHtList(List<OppHtSpec> list)
    {
        if (list == null || list.Count == 0) return "none";
        return string.Join("+", list.Select(h => h.Name).ToArray());
    }

    private static DuelTracker NewTracker(int worldIdx = 0)
    {
        var tr = new DuelTracker();
        List<OppHtSpec> src = (_worldHts != null && _worldHts.Length > 0)
            ? _worldHts[worldIdx % _worldHts.Length]
            : _configuredHts;
        if (src != null)
        {
            foreach (var h in src)
            {
                tr.Handtraps.Add(new OppHtSpec { Name = h.Name, Code = h.Code, FireAtStep = h.FireAtStep, Fired = false });
                if (h.Code == 42141493 || h.Code == 23434538 || h.Code == 84192580) tr.HasFuwalos = true;
            }
        }
        tr.FuwalosFired = false;
        return tr;
    }

    private static ulong MixSeed64(ulong z)
    {
        z = (z ^ (z >> 30)) * 0xBF58476D1CE4E5B9UL;
        z = (z ^ (z >> 27)) * 0x94D049BB133111EBUL;
        return z ^ (z >> 31);
    }

    private static IntPtr CreateDuelAtPrefix(out DuelTracker tr, out Prompt curPrompt)
    {
        return CreateDuelAtPrefix(0, out tr, out curPrompt);
    }

    private static IntPtr CreateDuelAtPrefix(int worldIdx, out DuelTracker tr, out Prompt curPrompt)
    {
        return CreateDuelAtPrefix(worldIdx, out tr, out curPrompt, null, 0);
    }

    private static IntPtr CreateDuelAtPrefix(int worldIdx, out DuelTracker tr, out Prompt curPrompt, List<byte[]> extraPrefix, int extraCommittedSteps)
    {
        tr = NewTracker(worldIdx);
        IntPtr duel;
        ulong hint = 0;
        int stepIdx = 0;
        if (_arenaPrefix != null)
        {
            ulong s = _arenaPrefix.ArenaSeed;
            var aOpts = new OCG_DuelOptions
            {
                seed0 = s,
                seed1 = s ^ 0x9E3779B97F4A7C15UL,
                seed2 = s ^ 0xBF58476D1CE4E5B9UL,
                seed3 = s ^ 0x94D049BB133111EBUL,
                flags = DUEL_MODE_MR5 | DUEL_TEST_MODE,
                team1 = new OCG_Player { startingLP = 8000, startingDrawCount = 0, drawCountPerTurn = 1 },
                team2 = new OCG_Player { startingLP = 8000, startingDrawCount = 0, drawCountPerTurn = 1 },
                cardReader = Marshal.GetFunctionPointerForDelegate(_cbCardReader),
                scriptReader = Marshal.GetFunctionPointerForDelegate(_cbScriptReader),
                logHandler = Marshal.GetFunctionPointerForDelegate(_cbLogHandler),
                cardReaderDone = Marshal.GetFunctionPointerForDelegate(_cbCardReaderDone),
                enableUnsafeLibraries = 0
            };
            OCG_CreateDuel(out duel, ref aOpts);
            OnReadScript(IntPtr.Zero, duel, "constant.lua");
            byte[] aCompat = Encoding.UTF8.GetBytes("if Duel and not Duel.GetReasonEffect then Duel.GetReasonEffect=function() return nil end end\nif Duel and not Duel.GetReasonPlayer then Duel.GetReasonPlayer=function() return 0 end end\n");
            OCG_LoadScript(duel, aCompat, (uint)aCompat.Length, "v4_compat_shim.lua");
            OnReadScript(IntPtr.Zero, duel, "utility.lua");

            uint ahSeq = 0;
            foreach (uint cid in _handIds)
            {
                var nc = new OCG_NewCardInfo { team = 0, duelist = 0, code = cid, con = 0, loc = LOCATION_HAND, seq = ahSeq++, pos = POS_FACEDOWN_DEFENSE };
                OCG_DuelNewCard(duel, ref nc);
            }
            uint adSeq = 0;
            foreach (uint cid in _arenaPrefix.P0ExactDeck)
            {
                var nc = new OCG_NewCardInfo { team = 0, duelist = 0, code = cid, con = 0, loc = LOCATION_DECK, seq = adSeq++, pos = POS_FACEDOWN_DEFENSE };
                OCG_DuelNewCard(duel, ref nc);
            }
            uint aeSeq = 0;
            foreach (uint cid in _extraDeckIds)
            {
                var nc = new OCG_NewCardInfo { team = 0, duelist = 0, code = cid, con = 0, loc = LOCATION_EXTRA, seq = aeSeq++, pos = POS_FACEDOWN_DEFENSE };
                OCG_DuelNewCard(duel, ref nc);
            }
            uint opHSeq = 0;
            foreach (uint cid in _arenaPrefix.P1PublicHand)
            {
                var nc = new OCG_NewCardInfo { team = 1, duelist = 0, code = cid, con = 1, loc = LOCATION_HAND, seq = opHSeq++, pos = POS_FACEDOWN_DEFENSE };
                OCG_DuelNewCard(duel, ref nc);
            }
            tr.InitialOppHandCount = (int)opHSeq;
            for (uint i = 0; i < 35; i++)
            {
                var nc = new OCG_NewCardInfo { team = 1, duelist = 0, code = 70368879u, con = 1, loc = LOCATION_DECK, seq = i, pos = POS_FACEDOWN_DEFENSE };
                OCG_DuelNewCard(duel, ref nc);
            }
            OCG_StartDuel(duel);
            tr.ArenaReplayMode = true;
            curPrompt = Advance(duel, ref hint, tr);
            int p0Idx = 0, cIdx = 0, yIdx = 0, sIdx = 0, rg = 0;
            while (rg++ < 400 && curPrompt.Type != MSG_WIN && curPrompt.Type != MSG_RETRY)
            {
                if (curPrompt.Player == 0)
                {
                    if (p0Idx >= _arenaPrefix.P0Resps.Count) break;
                    byte[] r0 = _arenaPrefix.P0Resps[p0Idx++];
                    if (curPrompt.Type == MSG_SELECT_IDLECMD && r0.Length >= 4)
                    {
                        int cmd0 = BitConverter.ToInt32(r0, 0);
                        if ((cmd0 & 0xffff) == 0) tr.NsUsed = true;
                        tr.CurMacroStep = stepIdx++;
                    }
                    OCG_DuelSetResponse(duel, r0, (uint)r0.Length);
                }
                else
                {
                    if (curPrompt.Type == MSG_SELECT_CHAIN)
                    {
                        int pick = curPrompt.Forced ? 0 : -1;
                        if (cIdx < _arenaPrefix.P1ChainActs.Count && _arenaPrefix.P1ChainActs[cIdx].Item1 == p0Idx)
                        {
                            uint wantCode = _arenaPrefix.P1ChainActs[cIdx].Item2;
                            var hit = curPrompt.Chains.FirstOrDefault(c => c.Code == wantCode);
                            if (hit != null)
                            {
                                pick = hit.Index;
                                cIdx++;
                                tr.AnyHtFired = true;
                                tr.LastOppHtCode = wantCode;
                                if (wantCode == 42141493u || wantCode == 23434538u || wantCode == 84192580u) tr.FuwalosFired = true;
                            }
                        }
                        OCG_DuelSetResponse(duel, Int32Bytes(pick), 4);
                    }
                    else if (curPrompt.Type == MSG_SELECT_EFFECTYN)
                    {
                        int yn = 0;
                        if (yIdx < _arenaPrefix.P1EffYnActs.Count && _arenaPrefix.P1EffYnActs[yIdx].Item1 == p0Idx && _arenaPrefix.P1EffYnActs[yIdx].Item2 == curPrompt.SingleCode)
                        {
                            yIdx++;
                            yn = 1;
                            tr.AnyHtFired = true;
                        }
                        OCG_DuelSetResponse(duel, Int32Bytes(yn), 4);
                    }
                    else if (curPrompt.Type == MSG_SELECT_CARD || curPrompt.Type == MSG_SELECT_TRIBUTE)
                    {
                        var picked = new List<int>();
                        if (sIdx < _arenaPrefix.P1SubActs.Count)
                        {
                            var sa = _arenaPrefix.P1SubActs[sIdx++];
                            var sCodes = sa.ContainsKey("codes") ? sa["codes"] as ArrayList : null;
                            var sCons = sa.ContainsKey("cons") ? sa["cons"] as ArrayList : null;
                            var sLocs = sa.ContainsKey("locs") ? sa["locs"] as ArrayList : null;
                            var used = new HashSet<int>();
                            if (sCodes != null)
                            {
                                for (int k = 0; k < sCodes.Count; k++)
                                {
                                    uint wc = Convert.ToUInt32(sCodes[k]);
                                    int wCon = (sCons != null && k < sCons.Count) ? Convert.ToInt32(sCons[k]) : -1;
                                    uint wLoc = (sLocs != null && k < sLocs.Count) ? Convert.ToUInt32(sLocs[k]) : 0u;
                                    var h = curPrompt.Cards.FirstOrDefault(c => !used.Contains(c.Index) && c.Code == wc && (wCon < 0 || c.Con == wCon) && (wLoc == 0u || c.Loc == wLoc));
                                    if (h == null) h = curPrompt.Cards.FirstOrDefault(c => !used.Contains(c.Index) && c.Code == wc);
                                    if (h != null) { used.Add(h.Index); picked.Add(h.Index); }
                                }
                            }
                        }
                        int needMin = Math.Max(1, Math.Min((int)curPrompt.Min, curPrompt.Cards.Count));
                        for (int ci = 0; ci < curPrompt.Cards.Count && picked.Count < needMin; ci++)
                            if (!picked.Contains(curPrompt.Cards[ci].Index)) picked.Add(curPrompt.Cards[ci].Index);
                        byte[] rs = EncodeCardIndices(picked);
                        OCG_DuelSetResponse(duel, rs, (uint)rs.Length);
                    }
                    else if (curPrompt.Type == MSG_SELECT_UNSELECT_CARD)
                    {
                        byte[] ru;
                        if (sIdx < _arenaPrefix.P1SubActs.Count)
                        {
                            var sa = _arenaPrefix.P1SubActs[sIdx++];
                            bool fin = sa.ContainsKey("finish") && Convert.ToBoolean(sa["finish"]);
                            uint wc = sa.ContainsKey("code") ? Convert.ToUInt32(sa["code"]) : 0u;
                            if (fin) ru = EncodeUnselect(0, true);
                            else
                            {
                                var h = curPrompt.Cards.FirstOrDefault(c => c.Code == wc);
                                if (h != null) ru = EncodeUnselect(h.Index, false);
                                else if (curPrompt.Cards.Count > 0) ru = EncodeUnselect(curPrompt.Cards[0].Index, false);
                                else ru = EncodeUnselect(0, true);
                            }
                        }
                        else ru = EncodeUnselect(curPrompt.Cards.Count > 0 ? curPrompt.Cards[0].Index : 0, curPrompt.Cards.Count == 0);
                        OCG_DuelSetResponse(duel, ru, (uint)ru.Length);
                    }
                    else
                    {
                        byte[] rSub = Int32Bytes(0);
                        if (sIdx < _arenaPrefix.P1SubActs.Count)
                        {
                            var sa = _arenaPrefix.P1SubActs[sIdx++];
                            if (sa.ContainsKey("r")) rSub = Convert.FromBase64String(Convert.ToString(sa["r"]));
                        }
                        OCG_DuelSetResponse(duel, rSub, (uint)rSub.Length);
                    }
                }
                curPrompt = Advance(duel, ref hint, tr);
            }
            tr.ArenaReplayMode = false;
            tr.CurMacroStep = Math.Max(stepIdx, _committedMacroSteps);
        }
        else
        {
        int wCount = Math.Max(1, _deckSeeds.Length);
        int worldSeed = _deckSeeds[worldIdx % wCount];
        ulong wBase = MixSeed64((ulong)(uint)worldSeed + 0x9E3779B97F4A7C15UL);
        var opts = new OCG_DuelOptions
        {
            seed0 = MixSeed64(wBase ^ 0x123456789ABCDEF0UL),
            seed1 = MixSeed64(wBase ^ 0x0FEDCBA987654321UL),
            seed2 = MixSeed64(wBase ^ 0xA5A5A5A55A5A5A5AUL),
            seed3 = MixSeed64(wBase ^ 0x13579BDF2468ACE0UL),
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
        byte[] compatShim = Encoding.UTF8.GetBytes("if Duel and not Duel.GetReasonEffect then Duel.GetReasonEffect=function() return nil end end\n");
        OCG_LoadScript(duel, compatShim, (uint)compatShim.Length, "v4_compat_shim.lua");
        OnReadScript(IntPtr.Zero, duel, "utility.lua");

        var handRemaining = new List<uint>(_handIds);
        var remDeck = new List<uint>(_mainDeckIds.Length);
        foreach (uint cid in _mainDeckIds)
        {
            int hi = handRemaining.IndexOf(cid);
            if (hi >= 0) { handRemaining.RemoveAt(hi); continue; }
            remDeck.Add(cid);
        }
        var deckRng = new Random(worldSeed);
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
        foreach (var ht in tr.Handtraps)
        {
            var hnc = new OCG_NewCardInfo { team = 1, duelist = 0, code = ht.Code, con = 1, loc = LOCATION_HAND, seq = oppHSeq++, pos = POS_FACEDOWN_DEFENSE };
            OCG_DuelNewCard(duel, ref hnc);
        }
        uint[] oppProbeHand = new uint[] { 32909498, 70095154, 40044918, 55144522, 12580477 };
        int probeIdx = 0;
        while (oppHSeq < 5)
        {
            uint pCode = _cards.ContainsKey(oppProbeHand[probeIdx]) ? oppProbeHand[probeIdx] : 89631139u;
            probeIdx++;
            var hnc = new OCG_NewCardInfo { team = 1, duelist = 0, code = pCode, con = 1, loc = LOCATION_HAND, seq = oppHSeq++, pos = POS_FACEDOWN_DEFENSE };
            OCG_DuelNewCard(duel, ref hnc);
        }
        tr.InitialOppHandCount = (int)oppHSeq;
        // Player 1 Deck: put MST on top (drawn Turn 2!) + 2nd Fenrir + 3x Avian (Stratos search targets) + fillers
        uint[] oppDeckTop = new uint[] { 5318639, 32909498, 21844576, 21844576, 21844576 };
        for (uint i = 0; i < 35; i++)
        {
            uint dCode = (i < oppDeckTop.Length && _cards.ContainsKey(oppDeckTop[i])) ? oppDeckTop[i] : 89631139u;
            var nc = new OCG_NewCardInfo { team = 1, duelist = 0, code = dCode, con = 1, loc = LOCATION_DECK, seq = i, pos = POS_FACEDOWN_DEFENSE };
            OCG_DuelNewCard(duel, ref nc);
        }
        if (tr.Handtraps.Any(h => h.Code == 70088809))
        {
            uint malongCode = _cards.ContainsKey(93125329u) ? 93125329u : 97204936u;
            uint synCode = _cards.ContainsKey(97204936u) ? 97204936u : 44508094u;
            for (uint i = 0; i < 5; i++)
            {
                var enc = new OCG_NewCardInfo { team = 1, duelist = 0, code = (i == 0 ? malongCode : synCode), con = 1, loc = LOCATION_EXTRA, seq = i, pos = POS_FACEDOWN_DEFENSE };
                OCG_DuelNewCard(duel, ref enc);
            }
        }

        OCG_StartDuel(duel);
        curPrompt = Advance(duel, ref hint, tr);
        int cg = 0;
        while (curPrompt.Type == MSG_SELECT_CHAIN && cg++ < 12)
        {
            if (tr.CurrentPhase == PHASE_DRAW && curPrompt.Chains.Any(c => _drawPhaseQuickPlays.Contains(c.Name)))
                break;
            if (tr.CurrentPhase < PHASE_MAIN1 && tr.OppChainedOnCurrentChain && GetOpenCl2Responses(duel, tr, curPrompt.Chains).Count > 0)
                break;
            OCG_DuelSetResponse(duel, Int32Bytes(-1), 4);
            curPrompt = Advance(duel, ref hint, tr);
        }

        if (_prefixResponses.Count > 0)
        {
            foreach (var r in _prefixResponses)
            {
                if (curPrompt.Type == MSG_SELECT_IDLECMD) { tr.CurMacroStep = stepIdx++; }
                OCG_DuelSetResponse(duel, r, (uint)r.Length);
                curPrompt = Advance(duel, ref hint, tr);
                if (curPrompt.Type == MSG_RETRY || curPrompt.Type == MSG_WIN) break;
            }
            // If prefix ended in Draw/Standby chain after DP E-Tele, advance to Main Phase 1
            int cg2 = 0;
            while (curPrompt.Type == MSG_SELECT_CHAIN && cg2++ < 10)
            {
                OCG_DuelSetResponse(duel, Int32Bytes(-1), 4);
                curPrompt = Advance(duel, ref hint, tr);
            }
        }
        tr.CurMacroStep = Math.Max(stepIdx, _committedMacroSteps);
        }
        if (extraPrefix != null && extraPrefix.Count > 0 && curPrompt.Type != MSG_RETRY && curPrompt.Type != MSG_WIN)
        {
            foreach (var r in extraPrefix)
            {
                if (curPrompt.Type == MSG_SELECT_IDLECMD) { tr.CurMacroStep = stepIdx++; }
                OCG_DuelSetResponse(duel, r, (uint)r.Length);
                curPrompt = Advance(duel, ref hint, tr);
                if (curPrompt.Type == MSG_RETRY || curPrompt.Type == MSG_WIN) break;
            }
            int cg3 = 0;
            while (curPrompt.Type == MSG_SELECT_CHAIN && cg3++ < 10)
            {
                OCG_DuelSetResponse(duel, Int32Bytes(-1), 4);
                curPrompt = Advance(duel, ref hint, tr);
            }
            tr.CurMacroStep = Math.Max(stepIdx, _committedMacroSteps + extraCommittedSteps);
        }
        return duel;
    }

    private static bool CanQuickSynchroMultiTuner(List<ZoneCard> mzone, ZoneCard requiredTuner, int reqTuners)
    {
        var tuners = mzone.Where(m => (m.Type & TYPE_TUNER) != 0).ToList();
        var ntSynchros = mzone.Where(m => (m.Type & TYPE_TUNER) == 0 && (m.Type & TYPE_SYNCHRO) != 0).ToList();
        if (tuners.Count < reqTuners || ntSynchros.Count < 1) return false;
        int tn = tuners.Count;
        if (reqTuners == 4)
        {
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
                for (int i = 0; i < ntSynchros.Count; i++)
                {
                    if (ntSynchros[i].Level == need) return true;
                    for (int j = i + 1; j < ntSynchros.Count; j++)
                        if (ntSynchros[i].Level + ntSynchros[j].Level == need) return true;
                }
            }
        }
        else if (reqTuners == 3)
        {
            for (int a = 0; a < tn; a++)
            for (int b = a + 1; b < tn; b++)
            for (int c = b + 1; c < tn; c++)
            {
                if (requiredTuner != null && tuners[a] != requiredTuner && tuners[b] != requiredTuner && tuners[c] != requiredTuner) continue;
                uint tSum = tuners[a].Level + tuners[b].Level + tuners[c].Level;
                if (tSum >= 12) continue;
                uint need = 12 - tSum;
                for (int i = 0; i < ntSynchros.Count; i++)
                    if (ntSynchros[i].Level == need) return true;
            }
        }
        return false;
    }

    private static void EvaluateBoard(BoardState b, DuelTracker tr, out int realInt, out double score, out string summary, out List<string> zoneLayout, out List<StepCardInfo> topBosses, out int oppDraws)
    {
        realInt = 0; score = 0.0;
        if (tr != null && (tr.IsFtk || tr.WinPlayer == 0 || tr.P1LP <= 0))
        {
            realInt = 12;
            score = 22.0;
            oppDraws = 0;
            summary = "[FTK WIN! Burn=" + Math.Max(8000, tr.MaxBurnDealt) + "]";
            zoneLayout = b.MZone.Select(m => m.Name + "@" + ZoneLabel(m.Seq) + "(Lv" + m.Level + ")").ToList();
            topBosses = new List<StepCardInfo>();
            return;
        }
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var bossNames = new List<string>();
        var bossList = new List<Tuple<double, StepCardInfo>>();
        bool hasAssaultInGy = b.GY.Any(c => c.Name == "Assault Synchron");
        bool assaultGyCounted = false;

        bool hasWcSpellInHand = b.Hand.Any(h => (h.Type & TYPE_SPELL) != 0 && (h.Name.IndexOf("Witchcrafter", StringComparison.OrdinalIgnoreCase) >= 0 || h.Name.IndexOf("Verre Magic", StringComparison.OrdinalIgnoreCase) >= 0));
        int spellFuel = b.Hand.Count(h => (h.Type & TYPE_SPELL) != 0);
        int discardFuel = b.Hand.Count(h => !_nonComboHandtraps.Contains(h.Name) && !_settableDisruptions.ContainsKey(h.Name));
        bool hasDmTarget = b.MZone.Any(m => m.Name.IndexOf("Dark Magician", StringComparison.OrdinalIgnoreCase) >= 0)
            || b.GY.Any(g => g.Name.IndexOf("Dark Magician", StringComparison.OrdinalIgnoreCase) >= 0);
        bool hasDragoonInEd = b.Extra.Any(e => e.Name == "Red-Eyes Dark Dragoon");

        // Exact Extra Deck Quick-Link target pool (prevents I:P Masquerena + W:P Fancy Ball double-counting the same single S:P Little Knight!)
        int edQuickLinkBudget = b.Extra.Count(e =>
            e.Name == "S:P Little Knight" || e.Name == "Charmer Quartet in Bloom" ||
            e.Name == "Underworld Goddess of the Closed World" || e.Name == "Knightmare Unicorn" ||
            e.Name == "Apollousa, Bow of the Goddess");

        // Exact non-Fusion Spellcaster / Spell trigger count for Witchcrafter Vice-Madame
        // (Pupils, Dragoon, and Vice-Madame are Fusions and DO NOT trigger Vice-Madame!)
        int nonFusionScTriggers = b.MZone.Count(m =>
            (m.Type & TYPE_FUSION) == 0 &&
            (m.Name == "Witchcrafter Madame Verre" || m.Name == "Witchcrafter Haine" ||
             m.Name == "Dark Magician, the Pharaoh's Servant" || m.Name == "Selene, Queen of the Master Magicians" ||
             m.Name == "Witchcrafter Genni" || m.Name == "Witchcrafter Pittore" ||
             m.Name == "Witchcrafter Schmietta" || m.Name == "Witchcrafter Potterie" ||
             m.Name == "Witchcrafter Seed"));
        int quickSpellTriggers = b.SZone.Count(s => (s.Type & TYPE_SPELL) != 0 && _settableDisruptions.ContainsKey(s.Name));
        int viceTriggers = nonFusionScTriggers + quickSpellTriggers;
        bool hasViceMadame = b.MZone.Any(m => m.Name == "Witchcrafter Vice-Madame");
        bool hasDisruptiveWcSpellInGy = b.GY.Any(g => g.Name == "Witchcrafter Celebration" || g.Name == "Verre Magic - Lacrima of Light");
        bool unlockPupilsViaVice = hasViceMadame && !hasWcSpellInHand && hasDisruptiveWcSpellInGy && (viceTriggers >= 2 || (viceTriggers >= 1 && spellFuel >= 1));

        bool hasSelene = b.MZone.Any(m => m.Name == "Selene, Queen of the Master Magicians");
        bool hasFancyBall = b.MZone.Any(m => m.Name == "W:P Fancy Ball");
        bool hasDragoonSetup = b.MZone.Any(m => m.Name == "Red-Eyes Dark Dragoon")
            || (b.MZone.Any(m => m.Name == "Dark Magician, the Pharaoh's Servant") && b.SZone.Any(s => s.Name == "The Gaze of Timaeus"));
        int totalSpellsFieldGy = b.SZone.Count(s => (s.Type & TYPE_SPELL) != 0) + b.GY.Count(g => (g.Type & TYPE_SPELL) != 0);
        int seleneReqSpells = (tr != null && tr.SeleneUsedT1) ? 6 : 3;
        bool hasOpenMmzForSelene = b.MZone.Count(m => m.Seq < 5) < 5;
        Func<ZoneCard, bool> isSeleneTarget = (ZoneCard g) =>
            g.Name == "Red-Eyes Dark Dragoon" || g.Name == "Witchcrafter Haine" || g.Name == "Witchcrafter Madame Verre" ||
            g.Name == "Dark Magician, the Pharaoh's Servant" || g.Name == "Witchcrafter Vice-Madame" || g.Name == "Witchcrafter Seed";
        Func<ZoneCard, bool> isSeleneViceTriggerSc = (ZoneCard g) =>
            (g.Type & TYPE_MONSTER) != 0 && (g.Type & TYPE_FUSION) == 0 &&
            (g.Name.IndexOf("Witchcrafter", StringComparison.OrdinalIgnoreCase) >= 0 ||
             g.Name.IndexOf("Endymion", StringComparison.OrdinalIgnoreCase) >= 0 ||
             g.Name.IndexOf("Dark Magician", StringComparison.OrdinalIgnoreCase) >= 0);
        bool hasSeleneLiveTarget = b.GY.Any(isSeleneTarget) || b.Hand.Any(isSeleneTarget)
            || (hasFancyBall && hasDragoonSetup)
            || (hasViceMadame && (b.GY.Any(isSeleneViceTriggerSc) || b.Hand.Any(isSeleneViceTriggerSc)));
        int initialDragoonCost = (b.MZone.Any(m => m.Name == "Red-Eyes Dark Dragoon") ? 1 : 0) + (b.SZone.Any(s => s.Name == "The Gaze of Timaeus") ? 1 : 0);
        bool seleneDragoonActive = hasSelene && hasFancyBall && hasDragoonSetup && hasOpenMmzForSelene && totalSpellsFieldGy >= seleneReqSpells && (discardFuel - initialDragoonCost) > 0;

        int unlockedLinkBodies = (tr != null && tr.QuartetActivatedT1) ? Math.Max(0, b.MZone.Count - 3) : b.MZone.Count;

        foreach (var m in b.MZone)
        {
            // Conditional hand-cost / reveal / trigger / Extra Deck disruptions MUST have real fuel & targets!
            if (m.Name == "Witchcrafter Pupils" && !hasWcSpellInHand && !unlockPupilsViaVice) continue;
            if (m.Name == "Witchcrafter Vice-Madame" && viceTriggers == 0) continue;
            if (m.Name == "Selene, Queen of the Master Magicians" && (seleneDragoonActive || totalSpellsFieldGy < seleneReqSpells || !hasOpenMmzForSelene || !hasSeleneLiveTarget)) continue;
            if (m.Name == "Witchcrafter Madame Verre" || m.Name == "Witchcrafter Haine" || m.Name == "Dark Magician, the Pharaoh's Servant")
            {
                if (spellFuel <= 0) continue;
                spellFuel--;
            }
            if (m.Name == "Red-Eyes Dark Dragoon")
            {
                if (discardFuel <= 0) continue;
                discardFuel--;
            }
            if (m.Name == "I:P Masquerena")
            {
                if (unlockedLinkBodies < 2 || edQuickLinkBudget <= 0) continue;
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
                if (bp.ScaleByAtk800)
                {
                    int n = Math.Max(1, Math.Min(4, m.Attack / 800));
                    double sc = n * 1.45;
                    realInt += n;
                    score += sc;
                    bossNames.Add(m.Name + " (" + n + " neg)");
                    bossList.Add(Tuple.Create(sc, new StepCardInfo { name = m.Name, code = m.Code, zone = ZoneLabel(m.Seq) }));
                }
                else if (bp.ScaleByOverlay)
                {
                    int n = Math.Max(0, Math.Min(3, m.OverlayCount));
                    if (n > 0)
                    {
                        double sc = bp.Score + (n - 1) * 1.15;
                        realInt += n;
                        score += sc;
                        bossNames.Add(m.Name + " (" + n + " mat)");
                        bossList.Add(Tuple.Create(sc, new StepCardInfo { name = m.Name, code = m.Code, zone = ZoneLabel(m.Seq) }));
                    }
                }
                else if (bp.ScaleByCoLink)
                {
                    CardEntry mce;
                    uint mLm = _cards.TryGetValue(m.Code, out mce) ? mce.LinkMarker : 0u;
                    int co = CountCoLinksAt(b.MZone, m.Seq, mLm, m.Seq);
                    int n = Math.Max(0, Math.Min(3, co));
                    if (n > 0)
                    {
                        double sc = bp.Score + (n - 1) * 1.15;
                        realInt += n;
                        score += sc;
                        bossNames.Add(m.Name + " (" + n + " co-link)");
                        bossList.Add(Tuple.Create(sc, new StepCardInfo { name = m.Name, code = m.Code, zone = ZoneLabel(m.Seq) }));
                    }
                }
                else
                {
                    realInt += bp.IntCount;
                    score += bp.Score;
                    bossNames.Add(m.Name);
                    bossList.Add(Tuple.Create(bp.Score, new StepCardInfo { name = m.Name, code = m.Code, zone = ZoneLabel(m.Seq) }));
                    if (!assaultGyCounted && (m.Name == "Shooting Majestic Star Dragon" || m.Name == "Red Hypernova Dragon" || m.Name == "Red Supernova Dragon") && hasAssaultInGy)
                    {
                        assaultGyCounted = true;
                        realInt += 1;
                        score += 1.65;
                        bossNames.Add(m.Name + " (2nd via Assault GY)");
                    }
                }
            }
        }

        // Universal SZone & Set Trap/Quick-Play disruptions (e.g. Ryzeal Cross, Maliss Traps, Primite Drillbeam, True Light, Imperm, Droplet)
        // PLUS indirect S/T-Zone Monster setups (e.g. Snake-Eyes Flamberge placing I:P Masquerena in SZone, Centur-Ion monsters in SZone!)
        bool hasFlambergeOnBoard = b.MZone.Any(m => m.Name.IndexOf("Flamberge", StringComparison.OrdinalIgnoreCase) >= 0);
        bool hasCenturionField = b.SZone.Any(s => s.Name.IndexOf("Stand Up Centur-Ion", StringComparison.OrdinalIgnoreCase) >= 0);
        bool hasAnyWcOnBoard = b.MZone.Any(m => m.Name.IndexOf("Witchcrafter", StringComparison.OrdinalIgnoreCase) >= 0);
        bool hasOpenMmz = b.MZone.Count(m => m.Seq < 5) < 5;
        bool seedInDeckOrHand = !b.MZone.Any(m => m.Name == "Witchcrafter Seed") && !b.GY.Any(g => g.Name == "Witchcrafter Seed") && !b.Banished.Any(r => r.Name == "Witchcrafter Seed");
        bool verreOrHaineInDeckOrHand =
            (!b.MZone.Any(m => m.Name == "Witchcrafter Madame Verre") && !b.GY.Any(g => g.Name == "Witchcrafter Madame Verre") && !b.Banished.Any(r => r.Name == "Witchcrafter Madame Verre"))
            || (!b.MZone.Any(m => m.Name == "Witchcrafter Haine") && !b.GY.Any(g => g.Name == "Witchcrafter Haine") && !b.Banished.Any(r => r.Name == "Witchcrafter Haine"));
        foreach (var sz in b.SZone)
        {
            if (sz.Name == "Synchro Emergency") continue; // scored below with hand+szone dedupe
            BossProfile sbp;
            if (_dynamicBosses.TryGetValue(sz.Name, out sbp) && sbp.Zone == "SZONE" && seen.Add("SZ:" + sz.Name))
            {
                realInt += sbp.IntCount;
                score += sbp.Score;
                bossNames.Add(sz.Name);
                bossList.Add(Tuple.Create(sbp.Score, new StepCardInfo { name = sz.Name, code = sz.Code, zone = "SZ" }));
            }
            else if (_settableDisruptions.TryGetValue(sz.Name, out sbp) && seen.Add("SET:" + sz.Name))
            {
                // The Gaze of Timaeus (Set) is ONLY a live disruption if you have a Dark Magician in Field/GY, Dragoon in Extra, and a non-disruption discard!
                if (sz.Name == "The Gaze of Timaeus")
                {
                    if (!hasDmTarget || !hasDragoonInEd || discardFuel <= 0) continue;
                    discardFuel--;
                }
                // Witchcrafter Distortion (Set) requires a Level 5+ Witchcrafter monster on field!
                if (sz.Name == "Witchcrafter Distortion" && !b.MZone.Any(m => m.Level >= 5 && m.Name.IndexOf("Witchcrafter", StringComparison.OrdinalIgnoreCase) >= 0)) continue;
                // Witchcrafter Celebration (Set) requires a face-up Witchcrafter monster on field!
                if (sz.Name == "Witchcrafter Celebration" && !hasAnyWcOnBoard) continue;
                // Verre Magic - Lacrima of Light (Set) needs an open MMZ + either (WC on field -> Seed) OR (Spell fuel -> Verre/Haine)!
                if (sz.Name == "Verre Magic - Lacrima of Light")
                {
                    bool viaSeed = hasOpenMmz && hasAnyWcOnBoard && seedInDeckOrHand;
                    bool viaBigWc = hasOpenMmz && spellFuel > 0 && verreOrHaineInDeckOrHand;
                    if (!viaSeed && !viaBigWc) continue;
                    if (!viaSeed) spellFuel--;
                }
                double setScore = sbp.Score;
                string setLabel = sz.Name + " (Set)";
                SettableReviverInfo revInfo;
                if (hasOpenMmz && _settableReviverTargets.TryGetValue(sz.Name, out revInfo))
                {
                    string bestRevName = null;
                    string bestRevZone = "";
                    double bestRevScore = 0.0;
                    if (revInfo.FromGy)
                    {
                        foreach (var g in b.GY)
                        {
                            BossProfile rbp;
                            if (revInfo.Targets.Contains(g.Name) && _dynamicBosses.TryGetValue(g.Name, out rbp) && rbp.Zone == "MZONE" && !seen.Contains(g.Name) && !seen.Contains("REV:" + g.Name))
                            {
                                if (rbp.Score > bestRevScore) { bestRevScore = rbp.Score; bestRevName = g.Name; bestRevZone = "GY"; }
                            }
                        }
                    }
                    if (revInfo.FromRem)
                    {
                        foreach (var r in b.Banished)
                        {
                            BossProfile rbp;
                            if (revInfo.Targets.Contains(r.Name) && _dynamicBosses.TryGetValue(r.Name, out rbp) && rbp.Zone == "MZONE" && !seen.Contains(r.Name) && !seen.Contains("REV:" + r.Name))
                            {
                                if (rbp.Score > bestRevScore) { bestRevScore = rbp.Score; bestRevName = r.Name; bestRevZone = "BAN"; }
                            }
                        }
                    }
                    if (bestRevName != null)
                    {
                        setScore = Math.Max(setScore, bestRevScore + 0.15);
                        seen.Add("REV:" + bestRevName);
                        setLabel = sz.Name + " (Set -> " + bestRevName + " " + bestRevZone + ")";
                    }
                }
                realInt += sbp.IntCount;
                score += setScore;
                bossNames.Add(setLabel);
                bossList.Add(Tuple.Create(setScore, new StepCardInfo { name = sz.Name, code = sz.Code, zone = "SET" }));
            }
            else if (hasFlambergeOnBoard && _dynamicBosses.TryGetValue(sz.Name, out sbp) && sbp.Zone == "MZONE" && seen.Add("STMON:" + sz.Name))
            {
                realInt += sbp.IntCount;
                score += sbp.Score * 0.92;
                bossNames.Add(sz.Name + " (S/T via Flamberge)");
                bossList.Add(Tuple.Create(sbp.Score * 0.92, new StepCardInfo { name = sz.Name, code = sz.Code, zone = "S/T" }));
            }
            else if (hasCenturionField && (sz.Type & TYPE_MONSTER) != 0 && sz.Name.IndexOf("Centur-Ion", StringComparison.OrdinalIgnoreCase) >= 0 && seen.Add("CENT:" + sz.Name))
            {
                realInt += 1;
                score += 1.75;
                bossNames.Add(sz.Name + " (S/T Opp-Turn Synchro)");
                bossList.Add(Tuple.Create(1.75, new StepCardInfo { name = sz.Name, code = sz.Code, zone = "S/T" }));
            }
        }

        // Universal GY disruptions (e.g. Promethean Princess, Bestower of Flames)
        foreach (var g in b.GY)
        {
            if (g.Name == "Assault Synchron" || g.Name == "Synchro Emergency") continue;
            BossProfile gbp;
            if (_gyDisruptions.TryGetValue(g.Name, out gbp) && seen.Add("GY:" + g.Name))
            {
                realInt += gbp.IntCount;
                score += gbp.Score;
                bossNames.Add(g.Name + " (GY)");
                bossList.Add(Tuple.Create(gbp.Score, new StepCardInfo { name = g.Name, code = g.Code, zone = "GY" }));
            }
        }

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

        // 0. Live Opp-Turn Crimson Dragon Quick-Tag-Out (e.g. targeting Quetzacoatl Lv12 -> cheats out Red Supernova Dragon!)
        if (crimsonOnBoard != null)
        {
            var otherSynchros = b.MZone.Where(m => m != crimsonOnBoard && (m.Type & TYPE_SYNCHRO) != 0).ToList();
            if (!seen.Contains("Red Supernova Dragon") && hasSupernovaInEd && otherSynchros.Any(m => m.Level == 12))
            {
                realInt += 2; score += 4.25; seen.Add("Red Supernova Dragon");
                bossNames.Add("Opp-Turn Red Supernova (via Crimson->Lv12)");
                bossList.Add(Tuple.Create(4.25, new StepCardInfo { name = "Red Supernova Dragon", code = 99585850, zone = "OPP-TURN" }));
                if (hasAssaultInGy)
                {
                    realInt += 1; score += 1.65;
                    bossNames.Add("Red Supernova (2nd wipe via Assault GY)");
                }
            }
            else if (!seen.Contains("Shooting Majestic Star Dragon") && hasMajesticInEd && otherSynchros.Any(m => m.Level == 11))
            {
                realInt += 1; score += 2.65; seen.Add("Shooting Majestic Star Dragon");
                bossNames.Add("Opp-Turn Shooting Majestic (via Crimson->Lv11)");
                bossList.Add(Tuple.Create(2.65, new StepCardInfo { name = "Shooting Majestic Star Dragon", code = 40939228, zone = "OPP-TURN" }));
                if (hasAssaultInGy) { realInt += 1; score += 1.65; bossNames.Add("Shooting Majestic (2nd via Assault GY)"); }
            }
            else if (!seen.Contains("Crystal Wing Synchro Dragon") && hasCrystalWingInEd && otherSynchros.Any(m => m.Level == 8))
            {
                realInt += 1; score += 2.05; seen.Add("Crystal Wing Synchro Dragon");
                bossNames.Add("Opp-Turn Crystal Wing (via Crimson->Lv8)");
                bossList.Add(Tuple.Create(2.05, new StepCardInfo { name = "Crystal Wing Synchro Dragon", code = 50954680, zone = "OPP-TURN" }));
            }
        }

        bool countedOppHypernova = seen.Contains("Red Supernova Dragon");
        if (!seen.Contains("Red Hypernova Dragon") && hasHypernovaInEd)
        {
            if (steamOnBoard != null && CanQuickSynchroMultiTuner(b.MZone, steamOnBoard, 4))
            {
                realInt += 2; score += 4.30; seen.Add("Red Hypernova Dragon");
                bossNames.Add("Opp-Turn Red Hypernova (via Steam)");
                bossList.Add(Tuple.Create(4.30, new StepCardInfo { name = "Red Hypernova Dragon", code = 30698243, zone = "OPP-TURN" }));
                countedOppHypernova = true;
            }
            else if (hasEmergencyGy && CanQuickSynchroMultiTuner(b.MZone, null, 4))
            {
                realInt += 2; score += 4.25; seen.Add("Red Hypernova Dragon");
                bossNames.Add("Opp-Turn Red Hypernova (via Emergency GY)");
                bossList.Add(Tuple.Create(4.25, new StepCardInfo { name = "Red Hypernova Dragon", code = 30698243, zone = "OPP-TURN" }));
                countedOppHypernova = true;
            }
        }
        if (!countedOppHypernova && !seen.Contains("Red Supernova Dragon") && hasSupernovaInEd)
        {
            if (steamOnBoard != null && CanQuickSynchroMultiTuner(b.MZone, steamOnBoard, 3))
            {
                realInt += 2; score += 4.10; seen.Add("Red Supernova Dragon");
                bossNames.Add("Opp-Turn Red Supernova (via Steam)");
                bossList.Add(Tuple.Create(4.10, new StepCardInfo { name = "Red Supernova Dragon", code = 99585850, zone = "OPP-TURN" }));
                if (hasAssaultInGy || b.MZone.Any(m => m.Name == "Assault Synchron")) { realInt += 1; score += 1.65; bossNames.Add("Red Supernova (2nd wipe via Assault)"); }
                countedOppHypernova = true;
            }
            else if (hasEmergencyGy && CanQuickSynchroMultiTuner(b.MZone, null, 3))
            {
                realInt += 2; score += 4.05; seen.Add("Red Supernova Dragon");
                bossNames.Add("Opp-Turn Red Supernova (via Emergency GY)");
                bossList.Add(Tuple.Create(4.05, new StepCardInfo { name = "Red Supernova Dragon", code = 99585850, zone = "OPP-TURN" }));
                if (hasAssaultInGy || b.MZone.Any(m => m.Name == "Assault Synchron")) { realInt += 1; score += 1.65; bossNames.Add("Red Supernova (2nd wipe via Assault)"); }
                countedOppHypernova = true;
            }
        }

        if (!countedOppHypernova && accelOnBoard != null && hasStardustInEd)
        {
            var tuners = b.MZone.Where(m => (m.Type & TYPE_TUNER) != 0).ToList();
            bool can3TunerLv4 = tuners.Count(t => t.Level == 1) >= 2 && tuners.Any(t => t.Level == 2);
            if (!seen.Contains("Red Supernova Dragon") && hasSupernovaInEd && can3TunerLv4)
            {
                realInt += 2; score += 4.35; seen.Add("Red Supernova Dragon");
                bossNames.Add("Opp-Turn Unaffected Red Supernova (Accel->Stardust)");
                bossList.Add(Tuple.Create(4.35, new StepCardInfo { name = "Red Supernova Dragon", code = 99585850, zone = "OPP-TURN" }));
                if (hasAssaultInGy || tuners.Any(t => t.Name == "Assault Synchron")) { realInt += 1; score += 1.65; bossNames.Add("Red Supernova (2nd wipe via Assault)"); }
            }
            else if (!seen.Contains("Shooting Majestic Star Dragon") && hasMajesticInEd && tuners.Any(t => t.Level == 2) && tuners.Any(t => t.Level == 1))
            {
                realInt += 1; score += 2.75; seen.Add("Shooting Majestic Star Dragon");
                bossNames.Add("Opp-Turn Unaffected Shooting Majestic (Accel->Stardust)");
                bossList.Add(Tuple.Create(2.75, new StepCardInfo { name = "Shooting Majestic Star Dragon", code = 40939228, zone = "OPP-TURN" }));
            }
            else if (!seen.Contains("Juraishin, the Cursed Thunder God") && hasJuraishinInEd && tuners.Any(t => t.Level == 3))
            {
                realInt += 1; score += 2.30; seen.Add("Juraishin, the Cursed Thunder God");
                bossNames.Add("Opp-Turn Unaffected Juraishin (Accel->Stardust)");
                bossList.Add(Tuple.Create(2.30, new StepCardInfo { name = "Juraishin, the Cursed Thunder God", code = 78693036, zone = "OPP-TURN" }));
            }
            else if (!seen.Contains("Bystial Dis Pater") && hasDisPaterInEd && tuners.Any(t => t.Level == 2))
            {
                realInt += 1; score += 2.15; seen.Add("Bystial Dis Pater");
                bossNames.Add("Opp-Turn Unaffected Dis Pater (Accel->Stardust)");
                bossList.Add(Tuple.Create(2.15, new StepCardInfo { name = "Bystial Dis Pater", code = 27572350, zone = "OPP-TURN" }));
            }
        }
        else if (!countedOppHypernova && steamOnBoard != null)
        {
            var nonBossNtSynchros = b.MZone.Where(m => (m.Type & TYPE_TUNER) == 0 && (m.Type & TYPE_SYNCHRO) != 0 && !_bossValues.ContainsKey(m.Name)).ToList();
            if (!seen.Contains("Crystal Wing Synchro Dragon") && hasCrystalWingInEd && nonBossNtSynchros.Any(m => m.Level == 5))
            {
                realInt += 1; score += 2.05; seen.Add("Crystal Wing Synchro Dragon");
                bossNames.Add("Opp-Turn Crystal Wing (via Steam)");
                bossList.Add(Tuple.Create(2.05, new StepCardInfo { name = "Crystal Wing Synchro Dragon", code = 50954680, zone = "OPP-TURN" }));
            }
            else if (!seen.Contains("Juraishin, the Cursed Thunder God") && hasJuraishinInEd && nonBossNtSynchros.Any(m => m.Level == 8))
            {
                realInt += 1; score += 2.10; seen.Add("Juraishin, the Cursed Thunder God");
                bossNames.Add("Opp-Turn Juraishin (via Steam)");
                bossList.Add(Tuple.Create(2.10, new StepCardInfo { name = "Juraishin, the Cursed Thunder God", code = 78693036, zone = "OPP-TURN" }));
            }
        }

        if (b.SZone.Any(c => c.Name == "Synchro Emergency") || b.Hand.Any(c => c.Name == "Synchro Emergency"))
        {
            realInt += 1; score += 1.35; bossNames.Add("Synchro Emergency");
            bossList.Add(Tuple.Create(1.35, new StepCardInfo { name = "Synchro Emergency", code = 49415281, zone = "SET" }));
        }
        if (realInt >= 2)
        {
            if (b.Hand.Any(c => c.Name == "Junk Signal") || b.SZone.Any(c => c.Name == "Junk Signal")) { score += 0.45; bossNames.Add("[Insulator: Junk Signal]"); }
        }
        // Soft card-advantage & unique live handtrap bonus (draws earn EV via actual cards drawn across Multi-World rollouts)
        if (hasFancyBall && (tr == null || !tr.FancyBallLockedByQuartet) && unlockedLinkBodies >= 2 && edQuickLinkBudget > 0 && seen.Add("SYN:FancyBallLink"))
        {
            edQuickLinkBudget--;
            realInt += 1; score += 1.85;
            bossNames.Add("Fancy Ball -> Opp-Turn Link");
        }
        if (hasSelene && hasFancyBall && hasDragoonSetup && hasOpenMmzForSelene && totalSpellsFieldGy >= seleneReqSpells && discardFuel > 0 && seen.Add("SYN:SeleneDragoon"))
        {
            discardFuel--;
            realInt += 1; score += 2.35;
            bossNames.Add("Selene -> 2nd Dragoon Negate");
        }
        if (hasViceMadame && seen.Contains("Witchcrafter Vice-Madame") &&
            ((!unlockPupilsViaVice && (viceTriggers >= 2 || (viceTriggers >= 1 && spellFuel >= 1))) || viceTriggers >= 3) &&
            seen.Add("SYN:ViceMadame2nd"))
        {
            realInt += 1; score += 1.75;
            bossNames.Add("Vice-Madame (2nd eff via chain)");
        }

        bool filterTopdeckHts = !_allowTopdeckDraws && tr != null && tr.RandomlyDrawnCodes.Count > 0;
        if (tr != null && tr.DrawsDuringCombo > 0)
        {
            bossNames.Add("[+" + tr.DrawsDuringCombo + " Draw" + (tr.DrawsDuringCombo > 1 ? "s" : "") + "]");
            if (!_allowTopdeckDraws) score += Math.Min(3, tr.DrawsDuringCombo) * 0.25;
        }
        int uniqueKeptHts = CountUniqueLiveHandtraps(b.Hand, filterTopdeckHts ? tr.RandomlyDrawnCodes : null);
        if (uniqueKeptHts > 0)
        {
            realInt += uniqueKeptHts;
            score += uniqueKeptHts * 1.25;
            bossNames.Add("[+" + uniqueKeptHts + " Hand HT]");
        }
        bool keptMaxxC = b.Hand != null && b.Hand.Any(c => c.Code == 23434538 && (!filterTopdeckHts || !tr.RandomlyDrawnCodes.Contains(c.Code) || (_handIds != null && Array.IndexOf(_handIds, c.Code) >= 0)));
        if (keptMaxxC)
        {
            realInt += 1;
            score += (realInt >= 2 ? 2.00 : 1.65);
            bossNames.Add("[+Maxx \"C\"]");
        }
        if (realInt > 0)
        {
            score += Math.Min(0.35, b.Hand.Count * 0.05) + Math.Min(0.25, b.MZone.Count * 0.04);
        }

        // Dense non-terminal Burn Shaping (encourages MCTS to explore Catapult Warrior / Dark Strike Fighter / Gustav Max / Scarlight FTK lines!)
        if (tr != null && tr.MaxBurnDealt >= 800)
        {
            double burnFrac = Math.Min(1.0, tr.MaxBurnDealt / 8000.0);
            score += 1.60 * burnFrac + 4.20 * burnFrac * burnFrac;
            bossNames.Add("[Burn " + tr.MaxBurnDealt + "]");
        }

        // Universal Multi-Axis Layering & Turn-3 Follow-Up Reserve Credit
        if (realInt >= 2)
        {
            bool hasMzAxis = bossList.Any(x => x.Item2.zone != "SET" && x.Item2.zone != "HAND");
            bool hasSzAxis = bossList.Any(x => x.Item2.zone == "SET");
            bool hasHandAxis = uniqueKeptHts > 0 || keptMaxxC;
            int axes = (hasMzAxis ? 1 : 0) + (hasSzAxis ? 1 : 0) + (hasHandAxis ? 1 : 0);
            if (axes >= 2) score += 0.35;

            var edCodes = new HashSet<uint>(b.Extra.Select(e => e.Code));
            bool hasEdReserve = b.MZone.Any(m => edCodes.Contains(m.Code)) || b.GY.Any(g => edCodes.Contains(g.Code));
            if (hasEdReserve || discardFuel >= 2) score += 0.25;
        }

        oppDraws = 0;
        if (tr != null && tr.FuwalosFired && tr.AnyHtFired)
        {
            int firedFromHand = tr.Handtraps.Count(h => h.Fired);
            oppDraws = Math.Max(0, b.OppHandCount - (tr.InitialOppHandCount - firedFromHand));
            score -= ComputeOppDrawTax(tr, oppDraws);
            if (oppDraws > 0) bossNames.Add("[Opp drew " + oppDraws + "]");
        }

        summary = bossNames.Count > 0 ? string.Join(" + ", bossNames) : "(none)";
        zoneLayout = b.MZone.Select(m => m.Name + "@" + ZoneLabel(m.Seq) + "(Lv" + m.Level + ")").ToList();
        topBosses = bossList.OrderByDescending(x => x.Item1).Take(3).Select(x => x.Item2).ToList();
    }

    private static double ComputeOppDrawTax(DuelTracker tr, int oppDraws)
    {
        if (oppDraws <= 0) return 0.0;
        bool isMaxxC = tr != null && tr.Handtraps != null && tr.Handtraps.Any(h => h.Fired && h.Code == 23434538);
        double baseTax = isMaxxC ? 1.15 : _fuwalosDrawTax;
        double extraTax = isMaxxC ? 1.55 : (_fuwalosDrawTax + 0.40);
        int firstTwo = Math.Min(2, oppDraws);
        int beyondTwo = Math.Max(0, oppDraws - 2);
        return firstTwo * baseTax + beyondTwo * extraTax;
    }

    private static readonly HashSet<string> _liveHandtrapNames = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
    {
        "Ash Blossom & Joyous Spring", "Maxx \"C\"",
        "Droll & Lock Bird", "Ghost Ogre & Snow Rabbit", "Nibiru, the Primal Being", "Effect Veiler",
        "Ghost Belle & Haunted Mansion", "Ghost Mourner & Moonlit Chill", "Fydraulis Harmonia",
        "Bystial Druiswurm", "Bystial Magnamhut", "Bystial Saronir", "Bystial Baldrake",
        "D.D. Crow", "Artifact Lancea", "Dimension Shifter",
        "Dominus Impulse", "Dominus Purge", "PSY-Framegear Gamma"
    };

    private static int CountUniqueLiveHandtraps(List<ZoneCard> hand, HashSet<uint> excludeRandom = null)
    {
        if (hand == null || hand.Count == 0) return 0;
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var c in hand)
        {
            if (excludeRandom != null && excludeRandom.Contains(c.Code) && (_handIds == null || Array.IndexOf(_handIds, c.Code) < 0))
                continue;
            if (_liveHandtrapNames.Contains(c.Name)) seen.Add(c.Name);
        }
        return Math.Min(3, seen.Count);
    }

    private static double ComputeComboPotential(BoardState b, DuelTracker tr)
    {
        if (b == null) return 0.0;
        double fieldMat = 0.0;
        foreach (var m in b.MZone)
        {
            CardEntry ce;
            uint lm = (_cards.TryGetValue(m.Code, out ce) && (m.Type & TYPE_LINK) != 0) ? ce.LinkMarker : 0u;
            fieldMat += (lm != 0 ? Math.Max(1, CountSetBits(lm)) : 1);
        }
        int engHand = b.Hand.Count(h => !_nonComboHandtraps.Contains(h.Name) && !_settableDisruptions.ContainsKey(h.Name));
        int fuPend = b.Extra.Count(e => (e.Pos & POS_FACEUP) != 0 && (e.Type & TYPE_PENDULUM) != 0);
        int scales = Math.Min(2, b.SZone.Count(s => (s.Type & TYPE_PENDULUM) != 0));
        int actGyRm = Math.Min(6,
            b.GY.Count(g => _gyActiveNames.Contains(g.Name) || _banishActiveNames.Contains(g.Name)) +
            b.Banished.Count(r => _banishActiveNames.Contains(r.Name)));
        return fieldMat * 1.0 + Math.Min(5, engHand) * 1.35 + Math.Min(5, fuPend) * 0.90 + scales * 0.65 + actGyRm * 0.35;
    }

    private static int CountLegalExtenders(Prompt p, BoardState b, DuelTracker tr)
    {
        if (p == null || p.Type != MSG_SELECT_IDLECMD) return 0;
        var seen = new HashSet<string>();
        foreach (var sp in p.SpSummons)
        {
            if (_nonComboHandtraps.Contains(sp.Name)) continue;
            if (!_allowTopdeckDraws && sp.Loc == LOCATION_HAND && tr != null && tr.RandomlyDrawnCodes.Contains(sp.Code) && (_handIds == null || Array.IndexOf(_handIds, sp.Code) < 0)) continue;
            seen.Add("SP:" + sp.Name);
        }
        foreach (var act in p.Activates)
        {
            if (_nonComboHandtraps.Contains(act.Name) || _oppTurnOnlyBossActs.Contains(act.Name)) continue;
            if (!_allowTopdeckDraws && act.Loc == LOCATION_HAND && tr != null && tr.RandomlyDrawnCodes.Contains(act.Code) && (_handIds == null || Array.IndexOf(_handIds, act.Code) < 0)) continue;
            if (act.Name == "Starjunk Synchron" && act.Loc == LOCATION_GRAVE) continue;
            bool isPendScale = act.Desc == 1160 && act.Loc == LOCATION_HAND;
            seen.Add(isPendScale ? ("SCALE:" + act.Name) : ("ACT:" + act.Name + "@" + act.Loc + (act.Desc != 0 ? ("#" + act.Desc) : "")));
        }
        foreach (var sm in p.Summons)
        {
            if (_nonComboHandtraps.Contains(sm.Name) && !CanNsHandtrapForCombo(b, sm.Code)) continue;
            if (!_allowTopdeckDraws && sm.Loc == LOCATION_HAND && tr != null && tr.RandomlyDrawnCodes.Contains(sm.Code) && (_handIds == null || Array.IndexOf(_handIds, sm.Code) < 0)) continue;
            seen.Add("NS:" + sm.Name);
        }
        return seen.Count;
    }

    private static string ExtractCardNameFromActionKey(string actionKey)
    {
        if (string.IsNullOrEmpty(actionKey)) return "";
        int colon = actionKey.IndexOf(':');
        string rest = colon >= 0 ? actionKey.Substring(colon + 1) : actionKey;
        int at = rest.IndexOf('@');
        if (at >= 0) rest = rest.Substring(0, at);
        int hash = rest.IndexOf('#');
        if (hash >= 0) rest = rest.Substring(0, hash);
        return rest;
    }

    private static double GetStaticMacroPrior(string actionKey)
    {
        if (string.IsNullOrEmpty(actionKey) || actionKey == "STOP") return 0.10;
        return _actionKeyBridgeCache.GetOrAdd(actionKey, (ak) =>
        {
            string nm = ExtractCardNameFromActionKey(ak);
            double bs;
            if (!_cardBridgeScores.TryGetValue(nm, out bs)) bs = 0.35;
            if (_turnLockingEffects.Contains(nm)) return Math.Min(bs, 0.25);
            if (_dynamicBosses.ContainsKey(nm)) return Math.Max(bs, 0.55);
            return bs;
        });
    }

    private static double GetStaticTargetPrior(string sourceCard, string promptKind, string targetName)
    {
        if (string.IsNullOrEmpty(targetName)) return 0.35;
        if (targetName == "FINISH") return 0.45;
        double baseS;
        if (!_cardBridgeScores.TryGetValue(targetName, out baseS)) baseS = 0.40;
        if (promptKind == "DIS")
        {
            bool isPureHt = _nonComboHandtraps.Contains(targetName);
            double ds = (isPureHt ? 0.55 : 0.0)
                + ((!isPureHt && baseS < 0.50 && _gyActiveNames.Contains(targetName)) ? 0.22 : 0.0)
                + ((!isPureHt && baseS < 0.50 && _banishActiveNames.Contains(targetName)) ? 0.22 : 0.0)
                + 0.50 * (1.0 - baseS);
            return Math.Max(0.05, Math.Min(1.15, ds));
        }
        if (promptKind == "MILL")
        {
            double gs;
            if (!_gyTargetScores.TryGetValue(targetName, out gs))
                gs = (_gyActiveNames.Contains(targetName) ? 0.55 : 0.0)
                    + (_banishActiveNames.Contains(targetName) ? 0.45 : 0.0)
                    + 0.35 * baseS;
            HashSet<string> directMillSet;
            if (!string.IsNullOrEmpty(sourceCard) && _directBridgeTargets.TryGetValue(sourceCard, out directMillSet) && directMillSet.Contains(targetName))
                gs += 0.25;
            return Math.Max(0.04, Math.Min(1.25, gs));
        }
        double s = baseS;
        HashSet<string> directSet;
        if (!string.IsNullOrEmpty(sourceCard) && _directBridgeTargets.TryGetValue(sourceCard, out directSet) && directSet.Contains(targetName))
            s += 0.30;
        if (promptKind == "MAT")
        {
            if (_dynamicBosses.ContainsKey(targetName)) s -= 0.40;
            if (_gyActiveNames.Contains(targetName) || _banishActiveNames.Contains(targetName)) s += 0.15;
        }
        return Math.Max(0.02, Math.Min(1.25, s));
    }

    private static double GetSubTargetBonus(string sourceCard, string promptKind, string targetName, double rScale)
    {
        double statP = GetStaticTargetPrior(sourceCard, promptKind, targetName);
        string src = string.IsNullOrEmpty(sourceCard) ? "*" : sourceCard;
        MotifStat ms;
        if (_subTargetStats.TryGetValue(src + "|" + promptKind + "|" + targetName, out ms) && ms.Visits >= 1)
        {
            double avgPg = ms.SumPotGain / ms.Visits;
            double pgTerm = Math.Max(-0.20, Math.Min(0.35, (0.55 * ms.MaxPotGain + 0.45 * avgPg) * 0.08));
            double learned = ((0.65 * ms.MaxReward + 0.35 * (ms.SumReward / ms.Visits)) / rScale) + pgTerm;
            double wL = ms.Visits / (ms.Visits + 3.0);
            return wL * learned + (1.0 - wL) * (0.60 * statP);
        }
        return 0.60 * statP;
    }

    private static void UpdateMotifStat(ConcurrentDictionary<string, MotifStat> dict, string key, double reward, double potGain)
    {
        if (string.IsNullOrEmpty(key)) return;
        var ms = dict.GetOrAdd(key, _ => new MotifStat());
        lock (ms)
        {
            ms.Visits++;
            ms.SumReward += reward;
            ms.SumPotGain += potGain;
            if (reward > ms.MaxReward) ms.MaxReward = reward;
            if (potGain > ms.MaxPotGain) ms.MaxPotGain = potGain;
        }
    }

    private static double GetMotifBonus(string prevKey, string actKey, double rScale)
    {
        double sum = 0.0;
        double wSum = 0.0;
        MotifStat ms;
        if (!string.IsNullOrEmpty(prevKey) && _motifBigrams.TryGetValue(prevKey + "->" + actKey, out ms) && ms.Visits >= 1)
        {
            double avgPg = ms.SumPotGain / ms.Visits;
            double pgTerm = Math.Max(-0.25, Math.Min(0.35, (0.55 * ms.MaxPotGain + 0.45 * avgPg) * 0.08));
            double s = ((0.65 * ms.MaxReward + 0.35 * (ms.SumReward / ms.Visits)) / rScale) + pgTerm;
            sum += 0.65 * s;
            wSum += 0.65;
        }
        if (_raveStats.TryGetValue(actKey, out ms) && ms.Visits >= 1)
        {
            double avgPg = ms.SumPotGain / ms.Visits;
            double pgTerm = Math.Max(-0.25, Math.Min(0.35, (0.55 * ms.MaxPotGain + 0.45 * avgPg) * 0.08));
            double s = ((0.65 * ms.MaxReward + 0.35 * (ms.SumReward / ms.Visits)) / rScale) + pgTerm;
            sum += 0.35 * s;
            wSum += 0.35;
        }
        return wSum > 0.0 ? (sum / wSum) : 0.0;
    }

    private static void MineChainMotifs(List<StepRecord> steps, List<List<string>> subKeyLists, List<double> stepPotGains, int usableCount, double reward, int bestInt)
    {
        if (steps == null || subKeyLists == null || usableCount < 2) return;
        double gBest = Volatile.Read(ref _globalBestScore);
        if (reward < Math.Max(5.0, gBest * 0.85) && !(bestInt >= 3 && Volatile.Read(ref _totalRollouts) < 120)) return;
        int limit = Math.Min(usableCount, Math.Min(steps.Count, subKeyLists.Count));
        if (limit < 2) return;
        bool highReward = reward >= Math.Max(4.0, gBest * 0.72);
        var candidates = new List<ChainMotif>();
        for (int start = 0; start < limit - 1; start++)
        {
            for (int len = 2; len <= 4 && start + len <= limit; len++)
            {
                double winPot = 0.0;
                for (int k = start; k < start + len; k++)
                    if (k < stepPotGains.Count) winPot += stepPotGains[k];
                bool goodWindow = highReward || (winPot >= 2.2 && bestInt >= 2);
                if (!goodWindow) continue;
                var msSteps = new List<MotifStepSpec>(len);
                var sigSb = new StringBuilder(128);
                bool valid = true;
                for (int k = start; k < start + len; k++)
                {
                    string ak = steps[k].actionKey;
                    if (string.IsNullOrEmpty(ak) || ak == "STOP" || ak == "EP:RESOLVE") { valid = false; break; }
                    var spec = new MotifStepSpec { ActionKey = ak };
                    if (subKeyLists[k] != null && subKeyLists[k].Count > 0)
                        spec.SubPickKeys.AddRange(subKeyLists[k]);
                    msSteps.Add(spec);
                    if (k > start) sigSb.Append("=>");
                    sigSb.Append(ak);
                    if (spec.SubPickKeys.Count > 0) sigSb.Append('[').Append(string.Join(",", spec.SubPickKeys.ToArray())).Append(']');
                }
                if (!valid) continue;
                candidates.Add(new ChainMotif
                {
                    Signature = sigSb.ToString(),
                    AnchorKey = msSteps[0].ActionKey,
                    Steps = msSteps,
                    BestReward = reward,
                    PotGain = winPot,
                    Hits = 1
                });
            }
        }
        if (candidates.Count == 0) return;
        lock (_chainMotifLock)
        {
            foreach (var cand in candidates)
            {
                List<ChainMotif> list;
                if (!_chainMotifsByAnchor.TryGetValue(cand.AnchorKey, out list))
                {
                    if (_chainMotifsByAnchor.Count >= 120) continue;
                    list = new List<ChainMotif>(4);
                    _chainMotifsByAnchor[cand.AnchorKey] = list;
                }
                int idx = list.FindIndex(x => x.Signature == cand.Signature);
                if (idx >= 0)
                {
                    var ex = list[idx];
                    ex.Hits++;
                    if (cand.BestReward > ex.BestReward) ex.BestReward = cand.BestReward;
                    if (cand.PotGain > ex.PotGain) ex.PotGain = cand.PotGain;
                }
                else
                {
                    list.Add(cand);
                }
                list.Sort((a, b) => (b.BestReward + 0.35 * b.PotGain).CompareTo(a.BestReward + 0.35 * a.PotGain));
                if (list.Count > 3) list.RemoveRange(3, list.Count - 3);
            }
        }
    }

    private static ChainMotif PickGuidedMotif(string anchorKey, List<string> nextLegalKeys, Random rng)
    {
        if (string.IsNullOrEmpty(anchorKey) || nextLegalKeys == null || nextLegalKeys.Count == 0) return null;
        lock (_chainMotifLock)
        {
            List<ChainMotif> list;
            if (!_chainMotifsByAnchor.TryGetValue(anchorKey, out list) || list.Count == 0) return null;
            var eligible = new List<ChainMotif>();
            foreach (var m in list)
            {
                if (m.Steps.Count >= 2 && nextLegalKeys.Contains(m.Steps[1].ActionKey))
                    eligible.Add(m);
            }
            if (eligible.Count == 0) return null;
            double totalW = 0.0;
            var weights = new double[eligible.Count];
            for (int i = 0; i < eligible.Count; i++)
            {
                weights[i] = Math.Max(0.25, eligible[i].BestReward + 0.30 * Math.Max(0.0, eligible[i].PotGain));
                totalW += weights[i];
            }
            double r = rng.NextDouble() * totalW;
            double acc = 0.0;
            for (int i = 0; i < eligible.Count; i++)
            {
                acc += weights[i];
                if (r <= acc) return eligible[i];
            }
            return eligible[eligible.Count - 1];
        }
    }

    private static void RecordForcedTtDecision(string stateKey, string chosenKey, List<DecisionRecord> decisions, int stepIdx)
    {
        Interlocked.Increment(ref _ttLookups);
        TtNode node;
        if (_tt.TryGetValue(stateKey, out node)) Interlocked.Increment(ref _ttHits);
        else node = _tt.GetOrAdd(stateKey, _ => new TtNode());
        lock (node)
        {
            if (!node.Actions.ContainsKey(chosenKey)) node.Actions[chosenKey] = new ActionStat();
        }
        decisions.Add(new DecisionRecord { Node = node, ActionKey = chosenKey, StepIdx = stepIdx });
    }

    private static void ConsiderFrontier(
        int wSlot, string stateSig, double potAfter, int legalExt, double aScore,
        List<StepRecord> steps, List<DecisionRecord> decisions, List<double> stepScores, List<double> stepPotGains, List<List<string>> subKeyLists, HashSet<string> visitedMacroStates,
        double bestScore, int bestInt, int bestDraws, int bestStepCount, string bestSum, List<string> bestZones, List<StepCardInfo> bestBosses)
    {
        if (legalExt < 2 || potAfter < 4.0 || steps.Count < 2 || steps.Count > 10) return;
        double fScore = potAfter + 0.45 * Math.Min(8, legalExt) + 0.18 * aScore;
        lock (_frontierLock)
        {
            List<FrontierEntry> list;
            if (!_frontiersByWorld.TryGetValue(wSlot, out list))
            {
                list = new List<FrontierEntry>(8);
                _frontiersByWorld[wSlot] = list;
            }
            int existingIdx = list.FindIndex(f => f.StateSig == stateSig);
            if (existingIdx >= 0)
            {
                if (fScore <= list[existingIdx].FrontierScore + 0.05) return;
            }
            else if (list.Count >= 6 && fScore <= list[list.Count - 1].FrontierScore)
            {
                return;
            }
            var prefBytes = new List<byte[]>();
            foreach (var st in steps)
            {
                if (st.responsesBase64 == null) continue;
                foreach (var b64 in st.responsesBase64) prefBytes.Add(Convert.FromBase64String(b64));
            }
            var copiedSubLists = new List<List<string>>(subKeyLists.Count);
            foreach (var sl in subKeyLists) copiedSubLists.Add(sl != null ? new List<string>(sl) : new List<string>());
            var entry = new FrontierEntry
            {
                WorldIdx = wSlot,
                StateSig = stateSig,
                FrontierScore = fScore,
                BasePotential = potAfter,
                Depth = steps.Count,
                Visits = existingIdx >= 0 ? list[existingIdx].Visits : 0,
                PrefixResponses = prefBytes,
                PrefixSteps = new List<StepRecord>(steps),
                PrefixDecisions = new List<DecisionRecord>(decisions),
                PrefixStepScores = new List<double>(stepScores),
                PrefixPotGains = new List<double>(stepPotGains),
                PrefixSubKeyLists = copiedSubLists,
                PrefixStateSigs = new HashSet<string>(visitedMacroStates),
                BestScore = bestScore,
                BestInt = bestInt,
                BestDraws = bestDraws,
                BestStepCount = bestStepCount,
                BestSum = bestSum,
                BestZones = bestZones != null ? new List<string>(bestZones) : new List<string>(),
                BestBosses = bestBosses != null ? new List<StepCardInfo>(bestBosses) : new List<StepCardInfo>()
            };
            if (existingIdx >= 0) list[existingIdx] = entry;
            else list.Add(entry);
            list.Sort((a, b) => b.FrontierScore.CompareTo(a.FrontierScore));
            if (list.Count > 6) list.RemoveRange(6, list.Count - 6);
        }
    }

    private static FrontierEntry PickFrontier(int wSlot, Random rng)
    {
        lock (_frontierLock)
        {
            List<FrontierEntry> list;
            if (!_frontiersByWorld.TryGetValue(wSlot, out list) || list.Count == 0) return null;
            int totalV = 0;
            foreach (var f in list) totalV += f.Visits;
            double logN = Math.Log(totalV + 2.0);
            FrontierEntry best = list[0];
            double bestVal = -1e9;
            foreach (var f in list)
            {
                double val = f.FrontierScore / 12.0 + 1.1 * Math.Sqrt(logN / (f.Visits + 1.0)) + rng.NextDouble() * 0.05;
                if (val > bestVal) { bestVal = val; best = f; }
            }
            best.Visits++;
            return best;
        }
    }

    private static int PickTtChoice(string stateKey, List<string> keys, List<DecisionRecord> decisions, int stepIdx, Random rng, double exploreC, bool isRoot = false, float[] azState = null, int worldIdx = 0, List<float[]> azActFeats = null, string prevActionKey = null, bool isMacroNode = false, string subSourceCard = null, string subPromptKind = null, List<string> subTargetNames = null)
    {
        Interlocked.Increment(ref _ttLookups);
        TtNode node;
        if (_tt.TryGetValue(stateKey, out node)) Interlocked.Increment(ref _ttHits);
        else node = _tt.GetOrAdd(stateKey, _ => new TtNode());

        // Compute AlphaZero neural policy priors once per TtNode when model is loaded
        AzModel az = _azModel;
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

        // Pure-math Normalized UCB1 (or AlphaZero Multi-World EV PUCT when AzModel is active)
        double rScale = Math.Max(6.0, Volatile.Read(ref _globalBestScore));
        double normC = isRoot ? 1.55 : (exploreC / 2.2);
        int wc = Math.Max(1, _worldCount);
        int wSlot = worldIdx % wc;
        bool isSubPrompt = subTargetNames != null && subTargetNames.Count == keys.Count && !string.IsNullOrEmpty(subPromptKind);
        double[] subBonuses = null;
        int[] subRankOrder = null;
        double[] macroMotifs = null;
        double[] macroStatics = null;
        if (isSubPrompt)
        {
            subBonuses = new double[keys.Count];
            for (int i = 0; i < keys.Count; i++)
                subBonuses[i] = GetSubTargetBonus(subSourceCard, subPromptKind, subTargetNames[i], rScale);
            if (keys.Count > 5 && !isRoot)
            {
                subRankOrder = new int[keys.Count];
                for (int i = 0; i < keys.Count; i++) subRankOrder[i] = i;
                for (int i = 1; i < keys.Count; i++)
                {
                    int keyIdx = subRankOrder[i];
                    double keyVal = subBonuses[keyIdx];
                    int j = i - 1;
                    while (j >= 0 && subBonuses[subRankOrder[j]] < keyVal)
                    {
                        subRankOrder[j + 1] = subRankOrder[j];
                        j--;
                    }
                    subRankOrder[j + 1] = keyIdx;
                }
            }
        }
        else if (isMacroNode)
        {
            macroMotifs = new double[keys.Count];
            macroStatics = new double[keys.Count];
            for (int i = 0; i < keys.Count; i++)
            {
                macroMotifs[i] = GetMotifBonus(prevActionKey, keys[i], rScale);
                macroStatics[i] = GetStaticMacroPrior(keys[i]);
            }
        }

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
            int minRootVisits = usePuct ? (isRoot ? 2 : 0) : (isRoot ? 4 : 1);
            double priorValFallback = (node.NetValue >= 0 ? node.NetValue : 0.45);

            // Soft Progressive Widening ONLY on high-branching sub-prompts (zero LINQ / zero HashSet inside lock!)
            bool[] allowed = null;
            if (subRankOrder != null)
            {
                int kOpen = Math.Min(keys.Count, 4 + (int)Math.Floor(2.5 * Math.Sqrt(parentV)));
                if (kOpen < keys.Count)
                {
                    allowed = new bool[keys.Count];
                    for (int r = 0; r < kOpen; r++) allowed[subRankOrder[r]] = true;
                    for (int idx = 0; idx < keys.Count; idx++)
                    {
                        if (allowed[idx]) continue;
                        ActionStat ast;
                        if (node.Actions.TryGetValue(keys[idx], out ast) && ast.Visits > 0) allowed[idx] = true;
                    }
                }
            }

            for (int i = 0; i < keys.Count; i++)
            {
                if (allowed != null && !allowed[i]) continue;
                ActionStat st;
                node.Actions.TryGetValue(keys[i], out st);
                double val;
                double motifM = macroMotifs != null ? macroMotifs[i] : 0.0;
                double staticMac = macroStatics != null ? macroStatics[i] : 0.0;
                double subB = subBonuses != null ? subBonuses[i] : 0.0;
                if (usePuct)
                {
                    double prior;
                    if (!node.Priors.TryGetValue(keys[i], out prior)) prior = 1.0 / Math.Max(1, keys.Count);
                    if (_exportAzSamples && (keys[i] == "SP:Cross-Sheep" || keys[i] == "SP:Selene, Queen of the Master Magicians" || keys[i] == "ACT:Selene, Queen of the Master Magicians@4"))
                        prior = Math.Max(prior, 0.06);
                    if (isRoot) prior = 0.65 * prior + 0.35 * (0.5 + rng.NextDouble()) / Math.Max(1, keys.Count);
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
                        q = (0.75 * evMax + 0.25 * (st.SumReward / v)) / rScale;
                        if (st.WorldVisits[wSlot] == 0) wBonus = 0.12 * _azCPuct * prior;
                    }
                    else
                    {
                        q = (v > 0) ? ((0.72 * st.MaxReward + 0.28 * (st.SumReward / v)) / rScale) : priorValFallback;
                    }
                    double mBoost = isMacroNode ? (0.30 * (10.0 / (10.0 + v)) * motifM) : (isSubPrompt ? (0.28 * (6.0 / (6.0 + v)) * subB) : 0.0);
                    val = q + _azCPuct * prior * sqrtN / (1.0 + v) + wBonus + mBoost + rng.NextDouble() * 0.02;
                }
                else if (st == null || st.Visits < minRootVisits)
                {
                    int v = st == null ? 0 : st.Visits;
                    if (isSubPrompt)
                        val = 100.0 - v * 10.0 + subB * 14.0 + rng.NextDouble() * 1.2;
                    else if (isMacroNode)
                        val = 100.0 - v * 10.0 + (motifM * 10.0 + staticMac * 3.0) + rng.NextDouble() * 1.5;
                    else
                        val = 100.0 - v * 10.0 + rng.NextDouble() * 1.5;
                }
                else
                {
                    double q = (0.72 * st.MaxReward + 0.28 * (st.SumReward / st.Visits)) / rScale;
                    double mBoost = isMacroNode ? (0.30 * (10.0 / (10.0 + st.Visits)) * motifM) : (isSubPrompt ? (0.28 * (6.0 / (6.0 + st.Visits)) * subB) : 0.0);
                    val = q + normC * Math.Sqrt(logN / st.Visits) + mBoost + rng.NextDouble() * 0.04;
                }
                if (val > bestVal) { bestVal = val; bestIdx = i; }
            }
            chosenKey = keys[bestIdx];
            if (!node.Actions.ContainsKey(chosenKey)) node.Actions[chosenKey] = new ActionStat();
        }
        decisions.Add(new DecisionRecord { Node = node, ActionKey = chosenKey, StepIdx = stepIdx });
        return bestIdx;
    }

    private static List<StepCardInfo> DiffAdded(List<ZoneCard> before, List<ZoneCard> after, bool includeZone)
    {
        var rem = before.Select(c => c.Code).ToList();
        var added = new List<StepCardInfo>();
        foreach (var c in after)
        {
            int idx = rem.IndexOf(c.Code);
            if (idx >= 0) rem.RemoveAt(idx);
            else added.Add(new StepCardInfo { name = c.Name, code = c.Code, zone = includeZone ? ZoneLabel(c.Seq) : "" });
        }
        return added;
    }

    private static string BuildTurn2CacheKey(BoardState b)
    {
        var sb = new StringBuilder(192);
        foreach (var m in b.MZone.OrderBy(x => x.Code).ThenBy(x => x.OverlayCount))
            sb.Append(m.Code).Append(':').Append(m.Level).Append(':').Append(m.OverlayCount).Append(':').Append(m.Attack / 800).Append(',');
        sb.Append('|');
        foreach (var s in b.SZone.OrderBy(x => x.Code)) sb.Append(s.Code).Append(',');
        sb.Append('|');
        foreach (var g in b.GY.OrderBy(x => x.Code)) sb.Append(g.Code).Append(',');
        sb.Append('|');
        foreach (var h in b.Hand.Where(x => !_nonComboHandtraps.Contains(x.Name)).OrderBy(x => x.Code)) sb.Append(h.Code).Append(',');
        return sb.ToString();
    }

    private static Turn2Eval SimulateTurn2(IntPtr duel, DuelTracker tr, Prompt curP, ref ulong hint, BoardState startBoard)
    {
        string key = BuildTurn2CacheKey(startBoard);
        Turn2Eval cached;
        if (_t2Cache.TryGetValue(key, out cached)) return cached;

        tr.InTurn2Probe = true;
        tr.T2Negates = 0;
        tr.T2OppActions = 0;

        int removals = 0;
        int reactiveSummons = 0;
        var impactLog = new List<string>();
        var firedCounts = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
        var optCursor = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
        string activeP0Card = "";
        // ONLY track Opponent MZone for removals (NEVER SZone, because Opp's own Pot of Greed/Raigeki naturally leave SZone after resolving!)
        int prevOppMon = (int)OCG_DuelQueryCount(duel, 1, LOCATION_MZONE);
        int prevP0MZone = (int)OCG_DuelQueryCount(duel, 0, LOCATION_MZONE);
        int prevNegs = 0;

        Prompt p = curP;
        if (p.Type == MSG_SELECT_IDLECMD && p.Player == 0)
        {
            OCG_DuelSetResponse(duel, Int32Bytes(7), 4);
            p = Advance(duel, ref hint, tr);
        }

        int guard = 0;
        while (guard++ < 96 && tr.TurnNum <= 2 && p.Type != MSG_WIN && p.Type != MSG_RETRY)
        {
            if (p.Type == MSG_SELECT_IDLECMD && p.Player == 0) break;

            // Measure impact of last Player 0 action once chain/sub-prompt returns to chain or next opp action
            if (!string.IsNullOrEmpty(activeP0Card) && (p.Type == MSG_SELECT_CHAIN || p.Type == MSG_SELECT_EFFECTYN))
            {
                int curOppMon = (int)OCG_DuelQueryCount(duel, 1, LOCATION_MZONE);
                int curP0MZone = (int)OCG_DuelQueryCount(duel, 0, LOCATION_MZONE);
                if (tr.T2Negates > prevNegs)
                {
                    impactLog.Add(activeP0Card + "(neg)");
                    prevNegs = tr.T2Negates;
                }
                if (curOppMon < prevOppMon)
                {
                    int diff = prevOppMon - curOppMon;
                    removals += diff;
                    impactLog.Add(activeP0Card + "(rem)");
                }
                if (curP0MZone > prevP0MZone)
                {
                    // Reactive summons (e.g. Pupils copying Holiday, Marka reviving itself) are NOT interruptions by themselves!
                    // If the summoned monster actually negates or removes an opp card, THAT negate/removal is counted directly.
                    reactiveSummons++;
                }
                prevOppMon = curOppMon;
                prevP0MZone = curP0MZone;
                activeP0Card = "";
            }

            if (p.Type == MSG_SELECT_CHAIN)
            {
                // During Turn 2, allow ALL Player 0 MZone/SZone/GY/Banished/Engine-Hand disruptions (skip ONLY generic handtraps in hand!)
                int pick = -1;
                int bestRank = int.MaxValue;
                for (int i = 0; i < p.Chains.Count; i++)
                {
                    var ch = p.Chains[i];
                    if (ch.Loc == LOCATION_HAND && _nonComboHandtraps.Contains(ch.Name)) continue;
                    int cnt;
                    firedCounts.TryGetValue(ch.Name, out cnt);
                    if (cnt >= 2) continue; // cap at 2 uses per card name to prevent fake loops (e.g. Vice-Madame = max 2: pop + SS!)
                    if (cnt < bestRank) { bestRank = cnt; pick = i; }
                }
                if (pick >= 0)
                {
                    string nm = p.Chains[pick].Name;
                    int cnt; firedCounts.TryGetValue(nm, out cnt); firedCounts[nm] = cnt + 1;
                    activeP0Card = nm;
                    prevOppMon = (int)OCG_DuelQueryCount(duel, 1, LOCATION_MZONE);
                    prevP0MZone = (int)OCG_DuelQueryCount(duel, 0, LOCATION_MZONE);
                    prevNegs = tr.T2Negates;
                    OCG_DuelSetResponse(duel, Int32Bytes(pick), 4);
                }
                else
                {
                    OCG_DuelSetResponse(duel, Int32Bytes(p.Forced ? 0 : -1), 4);
                }
                p = Advance(duel, ref hint, tr); continue;
            }

            if (p.Type == MSG_SELECT_EFFECTYN)
            {
                string nm = CardName(p.SingleCode);
                int cnt; firedCounts.TryGetValue(nm, out cnt);
                bool skip = (p.SingleLoc == LOCATION_HAND && _nonComboHandtraps.Contains(nm)) || cnt >= 2;
                if (!skip)
                {
                    firedCounts[nm] = cnt + 1;
                    activeP0Card = nm;
                    prevOppMon = (int)OCG_DuelQueryCount(duel, 1, LOCATION_MZONE);
                    prevP0MZone = (int)OCG_DuelQueryCount(duel, 0, LOCATION_MZONE);
                    prevNegs = tr.T2Negates;
                    OCG_DuelSetResponse(duel, Int32Bytes(1), 4);
                }
                else OCG_DuelSetResponse(duel, Int32Bytes(0), 4);
                p = Advance(duel, ref hint, tr); continue;
            }

            if (p.Type == MSG_SELECT_YESNO)
            {
                OCG_DuelSetResponse(duel, Int32Bytes(1), 4);
                p = Advance(duel, ref hint, tr); continue;
            }

            if (p.Type == MSG_SELECT_OPTION || p.Type == MSG_ANNOUNCE_NUMBER)
            {
                int oi = 0;
                if (p.Options.Count > 1)
                {
                    int cur; optCursor.TryGetValue(activeP0Card, out cur);
                    // For copy/reveal HOPT effects (e.g. Witchcrafter Pupils: opt 0 = search, opt 1 = reveal & apply Celebration!),
                    // prefer option 1 first on Turn 2 so conditional copy-disruptions fire immediately!
                    int startOffset = activeP0Card == "Witchcrafter Pupils" ? 1 : 0;
                    oi = (cur + startOffset) % p.Options.Count;
                    optCursor[activeP0Card] = cur + 1;
                }
                OCG_DuelSetResponse(duel, Int32Bytes(oi), 4);
                p = Advance(duel, ref hint, tr); continue;
            }

            if (p.Type == MSG_SELECT_CARD || p.Type == MSG_SELECT_TRIBUTE)
            {
                if (p.Cards.Count == 0) break;
                // ALWAYS prefer targeting OPPONENT cards (Con == 1) for pops/banishes/negates!
                var oppCards = p.Cards.Where(c => c.Con == 1).ToList();
                List<CardRef> chosen;
                if (oppCards.Count >= (int)p.Min)
                    chosen = oppCards.Take(Math.Max(1, (int)p.Min)).ToList();
                else if (p.Cards.All(c => c.Loc == LOCATION_EXTRA))
                {
                    // On Turn-2 Extra Deck summons (e.g. W:P Fancy Ball linking into Charmer Quartet in Bloom Link-4!),
                    // prefer higher Link-rating / Level bosses so multi-revive Link-4s win over generic Link-2s!
                    chosen = p.Cards.OrderByDescending(c =>
                    {
                        CardEntry ce;
                        int lv = _cards.TryGetValue(c.Code, out ce) ? (int)ce.Level : 0;
                        return lv * 2 + (_dynamicBosses.ContainsKey(c.Name) ? 5 : 0);
                    }).Take(Math.Max(1, (int)p.Min)).ToList();
                }
                else
                    chosen = p.Cards.OrderByDescending(c => c.Con == 1 ? 10 : (_dynamicBosses.ContainsKey(c.Name) ? 5 : (_settableDisruptions.ContainsKey(c.Name) ? 4 : 1)))
                        .Take(Math.Max(1, (int)p.Min)).ToList();
                byte[] r = EncodeCardIndices(chosen.Select(c => c.Index).ToList());
                OCG_DuelSetResponse(duel, r, (uint)r.Length);
                p = Advance(duel, ref hint, tr); continue;
            }

            if (p.Type == MSG_SELECT_UNSELECT_CARD)
            {
                if (p.Finishable || p.Cards.Count == 0)
                {
                    byte[] rf = EncodeUnselect(0, true); OCG_DuelSetResponse(duel, rf, (uint)rf.Length);
                    p = Advance(duel, ref hint, tr); continue;
                }
                var oppC = p.Cards.FirstOrDefault(c => c.Con == 1);
                int pickIdx = oppC != null ? oppC.Index : p.Cards[0].Index;
                byte[] r = EncodeUnselect(pickIdx, false); OCG_DuelSetResponse(duel, r, (uint)r.Length);
                p = Advance(duel, ref hint, tr); continue;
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
                byte[] r = EncodeCardIndices(sol); OCG_DuelSetResponse(duel, r, (uint)r.Length);
                p = Advance(duel, ref hint, tr); continue;
            }
            break;
        }

        // Flush final impact if Turn 2 ended right after Player 0's last action
        if (!string.IsNullOrEmpty(activeP0Card))
        {
            int curOppMon = (int)OCG_DuelQueryCount(duel, 1, LOCATION_MZONE);
            int curP0MZone = (int)OCG_DuelQueryCount(duel, 0, LOCATION_MZONE);
            if (tr.T2Negates > prevNegs) impactLog.Add(activeP0Card + "(neg)");
            if (curOppMon < prevOppMon) { removals += (prevOppMon - curOppMon); impactLog.Add(activeP0Card + "(rem)"); }
            if (curP0MZone > prevP0MZone) { reactiveSummons++; }
        }

        int cappedRem = Math.Min(10, removals);
        int cappedNeg = Math.Min(10, tr.T2Negates);
        // ONLY real negates and real opponent-monster removals count as Turn-2 interruptions!
        // Reactive summons give only a tiny follow-up tie-breaker (never fake INT).
        int totalInt = Math.Min(15, cappedNeg + cappedRem);
        double totalScore = cappedNeg * 2.15 + cappedRem * 1.85 + Math.Min(2, reactiveSummons) * 0.15;
        string t2Sum = impactLog.Count > 0 ? ("[T2 Live: " + string.Join(" + ", impactLog.Distinct().Take(7)) + "]") : "";

        var res = new Turn2Eval { RealInt = totalInt, Score = totalScore, Summary = t2Sum };
        _t2Cache[key] = res;
        return res;
    }

    private static readonly HashSet<string> _recoverableWcSpells = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
    {
        "Witchcrafter Celebration", "Witchcrafter Creation", "Witchcrafter Holiday",
        "Witchcrafter Bystreet", "Witchcrafter Draping", "Witchcrafter Unveiling",
        "Witchcrafter Collaboration", "Witchcrafter Scroll"
    };

    private static void RunRealEndPhase(
        IntPtr duel, DuelTracker tr, ref ulong hint, Random rng,
        out List<string> epDetails, out BoardState epBoard,
        out int epInt, out double epScore, out string epSum, out List<string> epZones, out List<StepCardInfo> epBosses, out int epDraws,
        out Prompt epEndPrompt)
    {
        epDetails = new List<string>();
        int startTurn = tr.TurnNum;
        OCG_DuelSetResponse(duel, Int32Bytes(7), 4); // Enter End Phase
        Prompt ep = Advance(duel, ref hint, tr);
        int epGuard = 0;
        while (epGuard++ < 24 && tr.TurnNum == startTurn && tr.CurrentPhase == PHASE_END && ep.Type != MSG_WIN && ep.Type != MSG_RETRY && ep.Type != MSG_SELECT_IDLECMD)
        {
            if (ep.Type == MSG_SELECT_CHAIN)
            {
                int pick = -1;
                int pupilsIdx = -1;
                for (int i = 0; i < ep.Chains.Count; i++)
                {
                    var ch = ep.Chains[i];
                    if (_nonComboHandtraps.Contains(ch.Name) || _oppTurnOnlyBossActs.Contains(ch.Name)) continue;
                    if (ch.Name == "Witchcrafter Pupils") { pupilsIdx = i; break; }
                    if (pick < 0) pick = i;
                }
                if (pupilsIdx >= 0) pick = pupilsIdx;
                if (pick >= 0) epDetails.Add(ep.Chains[pick].Name);
                OCG_DuelSetResponse(duel, Int32Bytes(pick >= 0 ? pick : (ep.Forced ? 0 : -1)), 4);
                ep = Advance(duel, ref hint, tr); continue;
            }
            if (ep.Type == MSG_SELECT_EFFECTYN)
            {
                string nm = CardName(ep.SingleCode);
                int yn = (_nonComboHandtraps.Contains(nm) || _oppTurnOnlyBossActs.Contains(nm)) ? 0 : 1;
                if (yn == 1) epDetails.Add(nm);
                OCG_DuelSetResponse(duel, Int32Bytes(yn), 4);
                ep = Advance(duel, ref hint, tr); continue;
            }
            if (ep.Type == MSG_SELECT_YESNO)
            {
                OCG_DuelSetResponse(duel, Int32Bytes(1), 4);
                ep = Advance(duel, ref hint, tr); continue;
            }
            if (ep.Type == MSG_SELECT_OPTION || ep.Type == MSG_ANNOUNCE_NUMBER)
            {
                int oi = (ep.Options.Count == 2 && ep.Options[0] == 1190) ? 1 : (ep.Options.Count > 1 ? rng.Next(ep.Options.Count) : 0);
                OCG_DuelSetResponse(duel, Int32Bytes(oi), 4);
                ep = Advance(duel, ref hint, tr); continue;
            }
            if (ep.Type == MSG_SELECT_CARD || ep.Type == MSG_SELECT_TRIBUTE)
            {
                var distinct = new List<CardRef>(); var sn = new HashSet<string>();
                foreach (var c in ep.Cards) if (sn.Add(c.Name + "@" + c.Loc)) distinct.Add(c);
                if (distinct.Count == 0) break;
                var chosen = distinct.OrderByDescending(c =>
                    _recoverableWcSpells.Contains(c.Name) ? 3 :
                    (_settableDisruptions.ContainsKey(c.Name) ? 2 : (_dynamicBosses.ContainsKey(c.Name) ? 1 : 0)))
                    .Take(Math.Max(1, (int)ep.Min)).ToList();
                foreach (var cc in chosen) epDetails.Add(cc.Name);
                byte[] r = EncodeCardIndices(chosen.Select(c => c.Index).ToList());
                OCG_DuelSetResponse(duel, r, (uint)r.Length);
                ep = Advance(duel, ref hint, tr); continue;
            }
            if (ep.Type == MSG_SELECT_UNSELECT_CARD)
            {
                if (ep.Finishable || ep.Cards.Count == 0)
                {
                    byte[] rf = EncodeUnselect(0, true); OCG_DuelSetResponse(duel, rf, (uint)rf.Length);
                    ep = Advance(duel, ref hint, tr); continue;
                }
                byte[] r = EncodeUnselect(ep.Cards[0].Index, false); OCG_DuelSetResponse(duel, r, (uint)r.Length);
                ep = Advance(duel, ref hint, tr); continue;
            }
            break;
        }
        epBoard = GetBoard(duel);
        EvaluateBoard(epBoard, tr, out epInt, out epScore, out epSum, out epZones, out epBosses, out epDraws);
        epEndPrompt = ep;
    }

    private static StepRecord BuildEpStepRecord(List<string> epDetails, BoardState beforeBoard, BoardState epBoard, DuelTracker tr, int epInt, double epScore, string epSum, List<string> epZones)
    {
        return new StepRecord
        {
            actionKey = "EP:RESOLVE",
            actionType = "ACT",
            cardName = epDetails[0],
            cardCode = 0,
            loc = LOCATION_GRAVE,
            label = "[End Phase] Resolve " + string.Join(" -> ", epDetails.Distinct().Take(3)),
            details = epDetails,
            searched = DiffAdded(beforeBoard.Hand, epBoard.Hand, false),
            summoned = DiffAdded(beforeBoard.MZone, epBoard.MZone, true),
            summonCountAfter = tr.SummonCount,
            nsUsedAfter = tr.NsUsed,
            handAfter = epBoard.Hand.Select(c => c.Name).ToList(),
            mzoneAfter = epZones,
            szoneAfter = epBoard.SZone.Select(c => c.Name).ToList(),
            gyAfter = epBoard.GY.Select(c => c.Name).ToList(),
            banishedAfter = epBoard.Banished.Select(c => c.Name).ToList(),
            intAfter = epInt,
            scoreAfter = epScore,
            summaryAfter = epSum
        };
    }

    private static bool CanPeakBenefitFromEndPhase(StepRecord peakSt)
    {
        if (peakSt == null) return false;
        if (peakSt.mzoneAfter != null && peakSt.mzoneAfter.Any(z => z.IndexOf("Witchcrafter", StringComparison.OrdinalIgnoreCase) >= 0))
        {
            if (peakSt.gyAfter != null && peakSt.gyAfter.Any(g => _recoverableWcSpells.Contains(g)))
                return true;
            bool hasPupils = peakSt.mzoneAfter.Any(z => z.IndexOf("Witchcrafter Pupils", StringComparison.OrdinalIgnoreCase) >= 0);
            if (hasPupils && peakSt.banishedAfter != null && peakSt.banishedAfter.Any(b => b.IndexOf("Witchcrafter", StringComparison.OrdinalIgnoreCase) >= 0))
                return true;
        }
        if (_endPhaseActiveNames.Count > 0)
        {
            if (peakSt.gyAfter != null && peakSt.gyAfter.Any(g => _endPhaseActiveNames.Contains(g)))
                return true;
            if (peakSt.mzoneAfter != null && peakSt.mzoneAfter.Any(z => { int at = z.IndexOf('@'); string nm = at > 0 ? z.Substring(0, at) : z; return _endPhaseActiveNames.Contains(nm); }))
                return true;
        }
        return false;
    }

    private static void RunOneRollout(Random rng, int worldIdx = 0, FrontierEntry frontier = null)
    {
        DuelTracker tr;
        Prompt p;
        IntPtr duel = (frontier != null)
            ? CreateDuelAtPrefix(worldIdx, out tr, out p, frontier.PrefixResponses, frontier.PrefixSteps.Count)
            : CreateDuelAtPrefix(worldIdx, out tr, out p);
        try
        {
            if (frontier != null && p.Type != MSG_SELECT_IDLECMD) return;
            ulong hint = 0;
            var decisions = frontier != null ? new List<DecisionRecord>(frontier.PrefixDecisions) : new List<DecisionRecord>();
            var stepScores = frontier != null ? new List<double>(frontier.PrefixStepScores) : new List<double>();
            var steps = frontier != null ? new List<StepRecord>(frontier.PrefixSteps) : new List<StepRecord>();
            var stepPotGains = frontier != null ? new List<double>(frontier.PrefixPotGains) : new List<double>();
            var stepSubKeyLists = new List<List<string>>();
            if (frontier != null && frontier.PrefixSubKeyLists != null)
            {
                foreach (var sl in frontier.PrefixSubKeyLists) stepSubKeyLists.Add(sl != null ? new List<string>(sl) : new List<string>());
            }
            var rolloutSubPicks = new List<KeyValuePair<string, int>>();
            ChainMotif activeMotif = null;
            int motifStepIdx = 0;
            int motifSubIdx = 0;
            var visitedMacroStates = frontier != null ? new HashSet<string>(frontier.PrefixStateSigs) : new HashSet<string>();

            double bestInRolloutScore = frontier != null ? frontier.BestScore : -1e9;
            int bestInRolloutInt = frontier != null ? frontier.BestInt : 0;
            int bestInRolloutDraws = frontier != null ? frontier.BestDraws : 0;
            int bestInRolloutStepCount = frontier != null ? frontier.BestStepCount : 0;
            bool bestInRolloutFtk = false;
            int bestInRolloutBurn = 0;
            string bestInRolloutSum = frontier != null ? (frontier.BestSum ?? "") : "";
            List<string> bestInRolloutZones = frontier != null ? new List<string>(frontier.BestZones) : new List<string>();
            List<StepCardInfo> bestInRolloutBosses = frontier != null ? new List<StepCardInfo>(frontier.BestBosses) : new List<StepCardInfo>();

            // Optional Draw-Phase Quick-Play (e.g. Emergency Teleport, Quick Launch — dodges Droll!)
            if (frontier == null && p.Type == MSG_SELECT_CHAIN && tr.CurrentPhase == PHASE_DRAW)
            {
                int etIdx = p.Chains.FindIndex(c => _drawPhaseQuickPlays.Contains(c.Name));
                if (etIdx >= 0)
                {
                    var dpCard = p.Chains[etIdx];
                    var dpChoices = new List<string> { "DP:" + dpCard.Name, "DP:PASS" };
                    int dpPick = PickTtChoice("DP_ROOT", dpChoices, decisions, 0, rng, 2.6);
                    if (dpPick == 0)
                    {
                        BoardState beforeDp = GetBoard(duel);
                        var sr = new StepRecord
                        {
                            actionKey = "DP:" + dpCard.Name,
                            actionType = "DP_ACT",
                            cardName = dpCard.Name,
                            cardCode = dpCard.Code,
                            loc = LOCATION_HAND,
                            label = "[Draw Phase] Activate " + dpCard.Name + " (Dodges Droll)"
                        };
                        byte[] r = Int32Bytes(etIdx);
                        sr.responsesBase64.Add(Convert.ToBase64String(r));
                        OCG_DuelSetResponse(duel, r, 4);
                        p = Advance(duel, ref hint, tr);
                        int dg = 0, subIdx = 0;
                        while (p.Type != MSG_SELECT_IDLECMD && dg++ < 35)
                        {
                            if (p.Type == MSG_RETRY || p.Type == MSG_WIN) break;
                            if (p.Type == MSG_SELECT_CHAIN)
                            {
                                int chPick = -1;
                                if (tr.OppChainedOnCurrentChain)
                                {
                                    var def = GetOpenCl2Responses(duel, tr, p.Chains);
                                    if (def.Count > 0)
                                    {
                                        var dk = def.Select(c => (_defensiveChainNegates.Contains(c.Name) ? "DEF:" : "CL2:") + c.Name).ToList(); dk.Add("DEF:PASS");
                                        int di = PickTtChoice("DP_ROOT|S" + (subIdx++), dk, decisions, 0, rng, 2.2);
                                        if (di < def.Count)
                                        {
                                            chPick = def[di].Index;
                                            tr.OppChainedOnCurrentChain = false;
                                            if (IsDrawTaxNegator(def[di].Name)) MarkDefensiveNegateResolved(tr, def[di].Name, sr);
                                            else sr.details.Add("CL2(" + def[di].Name + ")");
                                        }
                                    }
                                }
                                byte[] rc = Int32Bytes(chPick >= 0 ? chPick : (p.Forced ? 0 : -1));
                                sr.responsesBase64.Add(Convert.ToBase64String(rc)); OCG_DuelSetResponse(duel, rc, 4); p = Advance(duel, ref hint, tr); continue;
                            }
                            if (p.Type == MSG_SELECT_EFFECTYN)
                            {
                                string nm = CardName(p.SingleCode);
                                int yn = _nonComboHandtraps.Contains(nm) ? 0 : 1;
                                byte[] ry = Int32Bytes(yn); sr.responsesBase64.Add(Convert.ToBase64String(ry)); OCG_DuelSetResponse(duel, ry, 4); p = Advance(duel, ref hint, tr); continue;
                            }
                            if (p.Type == MSG_SELECT_YESNO)
                            {
                                byte[] ry = Int32Bytes(1); sr.responsesBase64.Add(Convert.ToBase64String(ry)); OCG_DuelSetResponse(duel, ry, 4); p = Advance(duel, ref hint, tr); continue;
                            }
                            if (p.Type == MSG_SELECT_OPTION || p.Type == MSG_ANNOUNCE_NUMBER)
                            {
                                int oi = 0;
                                if (p.Options.Count > 1)
                                {
                                    var ok = new List<string>();
                                    for (int k = 0; k < p.Options.Count; k++) ok.Add("OPT:" + k);
                                    oi = PickTtChoice("DP_ROOT|OPT" + (subIdx++), ok, decisions, 0, rng, 2.2);
                                }
                                byte[] ro = Int32Bytes(oi); sr.responsesBase64.Add(Convert.ToBase64String(ro)); OCG_DuelSetResponse(duel, ro, 4); p = Advance(duel, ref hint, tr); continue;
                            }
                            if (p.Type == MSG_SELECT_UNSELECT_CARD)
                            {
                                byte[] ru = p.Finishable || p.Cards.Count == 0 ? EncodeUnselect(0, true) : EncodeUnselect(p.Cards[0].Index, false);
                                sr.responsesBase64.Add(Convert.ToBase64String(ru)); OCG_DuelSetResponse(duel, ru, (uint)ru.Length); p = Advance(duel, ref hint, tr); continue;
                            }
                            if (p.Type == MSG_SELECT_CARD || p.Type == MSG_SELECT_TRIBUTE)
                            {
                                if (p.Cards.Count == 0) break;
                                var dist = new List<CardRef>(); var sn = new HashSet<string>();
                                foreach (var c in p.Cards) if (sn.Add(c.Name + "@" + c.Loc)) dist.Add(c);
                                List<CardRef> pickedList;
                                if (p.Min == 1 && p.Max == 1)
                                {
                                    CardRef picked = dist[0];
                                    if (dist.Count > 1)
                                    {
                                        var ck = dist.Select(c => "C:" + c.Name).ToList();
                                        picked = dist[PickTtChoice("DP_ROOT|C" + (subIdx++), ck, decisions, 0, rng, 2.2)];
                                    }
                                    pickedList = new List<CardRef> { picked };
                                }
                                else
                                {
                                    pickedList = p.Cards.Take(Math.Max(1, (int)p.Min)).ToList();
                                }
                                foreach (var pk in pickedList) sr.details.Add(pk.Name);
                                byte[] rc = EncodeCardIndices(pickedList.Select(x => x.Index).ToList());
                                sr.responsesBase64.Add(Convert.ToBase64String(rc)); OCG_DuelSetResponse(duel, rc, (uint)rc.Length); p = Advance(duel, ref hint, tr); continue;
                            }
                            break;
                        }
                        BoardState afterDp = GetBoard(duel);
                        sr.searched = DiffAdded(beforeDp.Hand, afterDp.Hand, false);
                        sr.summoned = DiffAdded(beforeDp.MZone, afterDp.MZone, true);
                        sr.deckSummoned = sr.summoned.ToList();
                        int ri, od; double bs; string sm; List<string> zl; List<StepCardInfo> tb;
                        EvaluateBoard(afterDp, tr, out ri, out bs, out sm, out zl, out tb, out od);
                        sr.summonCountAfter = tr.SummonCount; sr.nsUsedAfter = tr.NsUsed;
                        sr.handAfter = afterDp.Hand.Select(c => c.Name).ToList();
                        sr.mzoneAfter = zl;
                        sr.szoneAfter = afterDp.SZone.Select(c => c.Name).ToList();
                        sr.gyAfter = afterDp.GY.Select(c => c.Name).ToList();
                        sr.banishedAfter = afterDp.Banished.Select(c => c.Name).ToList();
                        sr.intAfter = ri; sr.scoreAfter = bs; sr.summaryAfter = sm;
                        steps.Add(sr);
                        stepPotGains.Add(0.0);
                        stepSubKeyLists.Add(new List<string>());
                    }
                    else
                    {
                        byte[] r = Int32Bytes(-1);
                        OCG_DuelSetResponse(duel, r, 4);
                        p = Advance(duel, ref hint, tr);
                        int cg = 0;
                        while (p.Type == MSG_SELECT_CHAIN && cg++ < 10)
                        {
                            OCG_DuelSetResponse(duel, Int32Bytes(-1), 4);
                            p = Advance(duel, ref hint, tr);
                        }
                    }
                }
            }

            // CL2 Standby/Draw Universal Open-CL2 (every legal ocgcore response vs opponent preemptive HT!)
            bool skippedStandbyLacrima = false;
            if (frontier == null && p.Type == MSG_SELECT_CHAIN && tr.CurrentPhase < PHASE_MAIN1 && tr.OppChainedOnCurrentChain)
            {
                var sbOpts = GetOpenCl2Responses(duel, tr, p.Chains);
                if (sbOpts.Count > 0)
                {
                    BoardState beforeSb = GetBoard(duel);
                    string sbSig = "SB_CL2|" + ComputeStateSig(beforeSb, tr, true);
                    float[] sbAzVec = _azModel != null ? _azModel.EncodeState(beforeSb, tr, 0, 0) : null;
                    var sbChoices = sbOpts.Select(c => (_defensiveChainNegates.Contains(c.Name) ? "DEF:" : (c.Name == "Verre Magic - Lacrima of Light" ? "SB:" : "CL2:")) + c.Name).ToList();
                    sbChoices.Add("SB:PASS");
                    List<float[]> sbActFeats = null;
                    if (_azModel != null && _azModel.FeatureVersion >= 3)
                    {
                        sbActFeats = new List<float[]>(sbChoices.Count);
                        for (int si = 0; si < sbOpts.Count; si++)
                        {
                            var co = sbOpts[si];
                            bool isDefN = IsDrawTaxNegator(co.Name);
                            sbActFeats.Add(EncodeActionV3(sbChoices[si], isDefN ? "SB_DEF" : "SB_ACT", co.Code, co.Loc, co.Name, beforeSb, tr, 0));
                        }
                        sbActFeats.Add(EncodeActionV3("SB:PASS", "STOP", 0, 0, "PASS", beforeSb, tr, 0));
                    }
                    int sbPick = PickTtChoice(sbSig, sbChoices, decisions, 0, rng, 2.6, true, sbAzVec, worldIdx, sbActFeats);
                    if (sbPick < sbOpts.Count)
                    {
                        var chosenSb = sbOpts[sbPick];
                        bool isDefNeg = IsDrawTaxNegator(chosenSb.Name);
                        bool isLacrima = chosenSb.Name == "Verre Magic - Lacrima of Light";
                        var sr = new StepRecord
                        {
                            actionKey = (_defensiveChainNegates.Contains(chosenSb.Name) ? "DEF:" : (isLacrima ? "SB:" : "CL2:")) + chosenSb.Name,
                            actionType = isDefNeg ? "SB_DEF" : "SB_ACT",
                            cardName = chosenSb.Name,
                            cardCode = chosenSb.Code,
                            loc = chosenSb.Loc,
                            label = isDefNeg
                                ? "[Standby CL2] Negate w/ " + chosenSb.Name
                                : (isLacrima ? "[Standby CL2] Activate " + chosenSb.Name + " (0-Draw SS)" : "[Standby CL2] Chain " + chosenSb.Name),
                            stateSigBefore = _exportAzSamples ? sbSig : null,
                            azStateBefore = _exportAzSamples ? sbAzVec : null,
                            azLegalKeys = _exportAzSamples ? new List<string>(sbChoices) : null,
                            azLegalFeats = _exportAzSamples ? sbActFeats : null
                        };
                        if (isDefNeg)
                        {
                            tr.OppChainedOnCurrentChain = false;
                            MarkDefensiveNegateResolved(tr, chosenSb.Name, sr);
                        }
                        else
                        {
                            tr.OppChainedOnCurrentChain = false;
                            sr.details.Add("CL2(" + chosenSb.Name + ")");
                        }
                        byte[] r = Int32Bytes(chosenSb.Index);
                        sr.responsesBase64.Add(Convert.ToBase64String(r));
                        OCG_DuelSetResponse(duel, r, 4);
                        p = Advance(duel, ref hint, tr);
                        int sg = 0, sSub = 0;
                        while (p.Type != MSG_SELECT_IDLECMD && sg++ < 35)
                        {
                            if (p.Type == MSG_RETRY || p.Type == MSG_WIN) break;
                            if (p.Type == MSG_SELECT_CHAIN)
                            {
                                byte[] rc = Int32Bytes(p.Forced ? 0 : -1);
                                sr.responsesBase64.Add(Convert.ToBase64String(rc)); OCG_DuelSetResponse(duel, rc, 4); p = Advance(duel, ref hint, tr); continue;
                            }
                            if (p.Type == MSG_SELECT_EFFECTYN)
                            {
                                string nm = CardName(p.SingleCode);
                                int yn = _nonComboHandtraps.Contains(nm) ? 0 : 1;
                                byte[] ry = Int32Bytes(yn); sr.responsesBase64.Add(Convert.ToBase64String(ry)); OCG_DuelSetResponse(duel, ry, 4); p = Advance(duel, ref hint, tr); continue;
                            }
                            if (p.Type == MSG_SELECT_YESNO)
                            {
                                byte[] ry = Int32Bytes(1); sr.responsesBase64.Add(Convert.ToBase64String(ry)); OCG_DuelSetResponse(duel, ry, 4); p = Advance(duel, ref hint, tr); continue;
                            }
                            if (p.Type == MSG_SELECT_OPTION || p.Type == MSG_ANNOUNCE_NUMBER)
                            {
                                int oi = p.Options.Count > 1 ? (p.Options.Count - 1) : 0;
                                byte[] ro = Int32Bytes(oi); sr.responsesBase64.Add(Convert.ToBase64String(ro)); OCG_DuelSetResponse(duel, ro, 4); p = Advance(duel, ref hint, tr); continue;
                            }
                            if (p.Type == MSG_SELECT_CARD || p.Type == MSG_SELECT_TRIBUTE)
                            {
                                if (p.Min == 1 && p.Max == 1)
                                {
                                    var dist = new List<CardRef>(); var sn = new HashSet<string>();
                                    foreach (var c in p.Cards) if (sn.Add(c.Name + "@" + c.Loc)) dist.Add(c);
                                    if (dist.Count > 8)
                                    {
                                        var eng = dist.Where(c => !_nonComboHandtraps.Contains(c.Name)).ToList();
                                        if (eng.Count > 0) dist = eng;
                                    }
                                    CardRef picked = dist[0];
                                    if (dist.Count > 1)
                                    {
                                        var ck = dist.Select(c => "C:" + c.Name).ToList();
                                        picked = dist[PickTtChoice(sbSig + "|C" + (sSub++), ck, decisions, 0, rng, 2.2, false, null, worldIdx)];
                                    }
                                    sr.details.Add(picked.Name);
                                    byte[] rc = EncodeCardIndices(new List<int> { picked.Index }); sr.responsesBase64.Add(Convert.ToBase64String(rc)); OCG_DuelSetResponse(duel, rc, (uint)rc.Length); p = Advance(duel, ref hint, tr); continue;
                                }
                            }
                            break;
                        }
                        BoardState afterSb = GetBoard(duel);
                        sr.searched = DiffAdded(beforeSb.Hand, afterSb.Hand, false);
                        sr.summoned = DiffAdded(beforeSb.MZone, afterSb.MZone, true);
                        sr.deckSummoned = sr.summoned.ToList();
                        int ri, od; double bs; string sm; List<string> zl; List<StepCardInfo> tb;
                        EvaluateBoard(afterSb, tr, out ri, out bs, out sm, out zl, out tb, out od);
                        sr.summonCountAfter = tr.SummonCount; sr.nsUsedAfter = tr.NsUsed;
                        sr.handAfter = afterSb.Hand.Select(c => c.Name).ToList();
                        sr.mzoneAfter = zl;
                        sr.szoneAfter = afterSb.SZone.Select(c => c.Name).ToList();
                        sr.gyAfter = afterSb.GY.Select(c => c.Name).ToList();
                        sr.banishedAfter = afterSb.Banished.Select(c => c.Name).ToList();
                        sr.intAfter = ri; sr.scoreAfter = bs; sr.summaryAfter = sm;
                        stepScores.Add(bs);
                        if (bs > bestInRolloutScore || (bs == bestInRolloutScore && ri > bestInRolloutInt))
                        {
                            bestInRolloutScore = bs; bestInRolloutInt = ri; bestInRolloutSum = sm;
                            bestInRolloutZones = zl; bestInRolloutBosses = tb; bestInRolloutDraws = od; bestInRolloutStepCount = 1;
                        }
                        steps.Add(sr);
                        stepPotGains.Add(0.0);
                        stepSubKeyLists.Add(new List<string>());
                    }
                    else
                    {
                        skippedStandbyLacrima = true;
                        byte[] r = Int32Bytes(-1);
                        OCG_DuelSetResponse(duel, r, 4);
                        p = Advance(duel, ref hint, tr);
                        int cg = 0;
                        while (p.Type == MSG_SELECT_CHAIN && cg++ < 10)
                        {
                            OCG_DuelSetResponse(duel, Int32Bytes(-1), 4);
                            p = Advance(duel, ref hint, tr);
                        }
                    }
                }
            }

            int startStep = steps.Count;
            for (int step = startStep; step < _maxRolloutDepth; step++)
            {
                tr.CurMacroStep = _committedMacroSteps + steps.Count;
                if (p.Type != MSG_SELECT_IDLECMD) break;

                BoardState board = GetBoard(duel);
                int rInt, oDraws; double bScore; string sum; List<string> zl; List<StepCardInfo> tb;
                EvaluateBoard(board, tr, out rInt, out bScore, out sum, out zl, out tb, out oDraws);
                // Pure-math step parsimony (-0.025/step): eliminates pointless extra clicks (e.g. reducing Junk Armor's level before tributing it!)
                double adjScore = bScore - steps.Count * 0.025;
                stepScores.Add(adjScore);

                if (steps.Count > 0 && (adjScore > bestInRolloutScore || (adjScore == bestInRolloutScore && rInt > bestInRolloutInt)))
                {
                    bestInRolloutScore = adjScore; bestInRolloutInt = rInt; bestInRolloutSum = sum;
                    bestInRolloutZones = zl; bestInRolloutBosses = tb; bestInRolloutDraws = oDraws; bestInRolloutStepCount = steps.Count;
                }

                string stateSig = ComputeStateSig(board, tr, p.Summons.Count > 0);
                if (!visitedMacroStates.Add(stateSig)) break;

                var keys = new List<string>();
                var codes = new List<int>();
                var types = new List<string>();
                var cNames = new List<string>();
                var cCodes = new List<uint>();
                var cLocs = new List<uint>();
                var seenAct = new HashSet<string>();

                foreach (var sp in p.SpSummons)
                {
                    if (_nonComboHandtraps.Contains(sp.Name)) continue;
                    if (!_allowTopdeckDraws && sp.Loc == LOCATION_HAND && tr.RandomlyDrawnCodes.Contains(sp.Code) && !_handIds.Contains(sp.Code)) continue;
                    string k = "SP:" + sp.Name;
                    if (!seenAct.Add(k)) continue;
                    keys.Add(k); codes.Add((sp.Index << 16) | 1);
                    CardEntry spCe;
                    uint spType = _cards.TryGetValue(sp.Code, out spCe) ? spCe.Type : 0;
                    string spCat = (sp.Loc == LOCATION_SZONE && (spType & TYPE_PENDULUM) != 0) ? "PENDULUM" :
                                   (spType & TYPE_SYNCHRO) != 0 ? "SYNCHRO" :
                                   (spType & TYPE_XYZ) != 0 ? "XYZ" :
                                   (spType & TYPE_LINK) != 0 ? "LINK" :
                                   (spType & TYPE_FUSION) != 0 ? "FUSION" : "SS";
                    types.Add(spCat);
                    cNames.Add(sp.Name); cCodes.Add(sp.Code); cLocs.Add(sp.Loc);
                }
                foreach (var act in p.Activates)
                {
                    if (_nonComboHandtraps.Contains(act.Name) || _oppTurnOnlyBossActs.Contains(act.Name)) continue;
                    if (!_allowTopdeckDraws && act.Loc == LOCATION_HAND && tr.RandomlyDrawnCodes.Contains(act.Code) && !_handIds.Contains(act.Code)) continue;
                    if (act.Name == "Starjunk Synchron" && act.Loc == LOCATION_GRAVE) continue;
                    bool isPendScale = act.Desc == 1160 && act.Loc == LOCATION_HAND;
                    string k = isPendScale
                        ? ("SCALE:" + act.Name)
                        : ("ACT:" + act.Name + "@" + act.Loc + (act.Desc != 0 ? ("#" + act.Desc) : ""));
                    if (!seenAct.Add(k)) continue;
                    keys.Add(k); codes.Add((act.Index << 16) | 5);
                    types.Add(isPendScale ? "SCALE" : "ACT");
                    cNames.Add(act.Name); cCodes.Add(act.Code); cLocs.Add(act.Loc);
                }
                foreach (var sm in p.Summons)
                {
                    if (_nonComboHandtraps.Contains(sm.Name) && !CanNsHandtrapForCombo(board, sm.Code)) continue;
                    if (!_allowTopdeckDraws && sm.Loc == LOCATION_HAND && tr.RandomlyDrawnCodes.Contains(sm.Code) && !_handIds.Contains(sm.Code)) continue;
                    string k = "NS:" + sm.Name;
                    if (!seenAct.Add(k)) continue;
                    keys.Add(k); codes.Add((sm.Index << 16) | 0);
                    types.Add("NS");
                    cNames.Add(sm.Name); cCodes.Add(sm.Code); cLocs.Add(sm.Loc);
                }
                foreach (var ss in p.SSets)
                {
                    // Allow setting disruption Traps/Quick-Plays (e.g. Maliss traps, Primite Drillbeam, Ryzeal Plasma Hole, True Light, Imperm, Droplet)
                    if (!_settableDisruptions.ContainsKey(ss.Name) && !_settableComboCards.Contains(ss.Name) && !ss.Name.StartsWith("Maliss", StringComparison.OrdinalIgnoreCase)) continue;
                    if (!_allowTopdeckDraws && ss.Loc == LOCATION_HAND && tr.RandomlyDrawnCodes.Contains(ss.Code) && !_handIds.Contains(ss.Code)) continue;
                    string k = "SET:" + ss.Name;
                    if (!seenAct.Add(k)) continue;
                    keys.Add(k); codes.Add((ss.Index << 16) | 4);
                    types.Add("SET");
                    cNames.Add(ss.Name); cCodes.Add(ss.Code); cLocs.Add(ss.Loc);
                }
                if (tr.FuwalosFired && rInt >= 1)
                {
                    keys.Add("STOP"); codes.Add(-999); types.Add("STOP"); cNames.Add("End Turn"); cCodes.Add(0); cLocs.Add(0);
                }

                if (keys.Count == 0) break;

                int curStepIdx = stepScores.Count - 1;
                float[] azStateVec = _azModel != null ? _azModel.EncodeState(board, tr, curStepIdx, rInt) : null;
                List<float[]> azActFeats = null;
                if (_azModel != null && _azModel.FeatureVersion >= 3)
                {
                    azActFeats = new List<float[]>(keys.Count);
                    for (int ai = 0; ai < keys.Count; ai++)
                        azActFeats.Add(EncodeActionV3(keys[ai], types[ai], cCodes[ai], cLocs[ai], cNames[ai], board, tr, rInt));
                }
                double potBefore = ComputeComboPotential(board, tr);
                string prevActKey = steps.Count > 0 ? steps[steps.Count - 1].actionKey : null;
                List<string> guidedSubKeys = null;
                int pickA = -1;
                if (activeMotif == null && steps.Count > 0 && !tr.OppChainedOnCurrentChain && rng.NextDouble() < 0.28)
                {
                    var candMotif = PickGuidedMotif(prevActKey, keys, rng);
                    if (candMotif != null) { activeMotif = candMotif; motifStepIdx = 1; motifSubIdx = 0; }
                }
                if (activeMotif != null && motifStepIdx < activeMotif.Steps.Count)
                {
                    int gIdx = keys.IndexOf(activeMotif.Steps[motifStepIdx].ActionKey);
                    if (gIdx >= 0 && !tr.OppChainedOnCurrentChain && rng.NextDouble() < 0.80)
                    {
                        pickA = gIdx;
                        guidedSubKeys = activeMotif.Steps[motifStepIdx].SubPickKeys;
                        motifStepIdx++;
                        motifSubIdx = 0;
                        RecordForcedTtDecision(stateSig, keys[pickA], decisions, curStepIdx);
                    }
                    else
                    {
                        activeMotif = null;
                    }
                }
                if (pickA < 0)
                {
                    pickA = PickTtChoice(stateSig, keys, decisions, curStepIdx, rng, 2.8, step == 0, azStateVec, worldIdx, azActFeats, prevActKey, true);
                }
                var curStepSubKeys = new List<string>();
                if (codes[pickA] == -999)
                {
                    steps.Add(new StepRecord
                    {
                        actionKey = "STOP",
                        actionType = "STOP",
                        cardName = "End Turn",
                        cardCode = 0,
                        loc = 0,
                        label = "End Turn (Stop under Fuwalos/Maxx C)",
                        stateSigBefore = _exportAzSamples ? stateSig : null,
                        azStateBefore = _exportAzSamples ? azStateVec : null,
                        azLegalKeys = _exportAzSamples ? new List<string>(keys) : null,
                        azLegalFeats = _exportAzSamples ? azActFeats : null,
                        summonCountAfter = tr.SummonCount,
                        nsUsedAfter = tr.NsUsed,
                        handAfter = board.Hand.Select(c => c.Name).ToList(),
                        mzoneAfter = zl,
                        szoneAfter = board.SZone.Select(c => c.Name).ToList(),
                        gyAfter = board.GY.Select(c => c.Name).ToList(),
                        banishedAfter = board.Banished.Select(c => c.Name).ToList(),
                        intAfter = rInt,
                        scoreAfter = bScore,
                        summaryAfter = sum
                    });
                    break;
                }

                string chosenActKey = keys[pickA];
                tr.LastActionType = types[pickA];
                tr.LastCardName = cNames[pickA];
                tr.LastPickedCardCode = cCodes[pickA];
                if (types[pickA] == "ACT" && cNames[pickA] == "Charmer Quartet in Bloom") tr.QuartetActivatedT1 = true;
                if (types[pickA] == "ACT" && cNames[pickA] == "Selene, Queen of the Master Magicians") tr.SeleneUsedT1 = true;
                string actPrefix = types[pickA] == "PENDULUM" ? "Pendulum Summon " :
                                   types[pickA] == "SCALE" ? "Place Scale " :
                                   types[pickA] == "SYNCHRO" ? "Synchro Summon " :
                                   types[pickA] == "XYZ" ? "Xyz Summon " :
                                   types[pickA] == "LINK" ? "Link Summon " :
                                   types[pickA] == "FUSION" ? "Fusion Summon " :
                                   types[pickA] == "SET" ? "Set " :
                                   types[pickA] == "NS" ? "Normal Summon " :
                                   types[pickA] == "SS" ? "Special Summon " : "Activate ";
                var sr = new StepRecord
                {
                    actionKey = chosenActKey,
                    actionType = types[pickA],
                    cardName = cNames[pickA],
                    cardCode = cCodes[pickA],
                    loc = cLocs[pickA],
                    label = actPrefix + cNames[pickA] + (cLocs[pickA] == LOCATION_GRAVE ? " (GY)" : (cLocs[pickA] == LOCATION_REMOVED ? " (Banished)" : "")),
                    stateSigBefore = _exportAzSamples ? stateSig : null,
                    azStateBefore = _exportAzSamples ? azStateVec : null,
                    azLegalKeys = _exportAzSamples ? new List<string>(keys) : null,
                    azLegalFeats = _exportAzSamples ? azActFeats : null
                };
                // If a Draw-Phase Quick-Play or Standby Lacrima was skipped, prepend the pass byte for exact prefix replay!
                if (steps.Count == 0 && _prefixResponses.Count == 0 && tr.CurrentPhase == PHASE_MAIN1 && (skippedStandbyLacrima || _handIds.Any(id => _drawPhaseQuickPlays.Contains(CardName(id)))))
                {
                    sr.responsesBase64.Add(Convert.ToBase64String(Int32Bytes(-1)));
                }

                var deckPicksSoFar = new List<string>();
                var subHistory = new StringBuilder();
                string lastTriggerSource = "";

                int summonsBeforeStep = tr.SummonCount;
                byte[] actResp = Int32Bytes(codes[pickA]);
                sr.responsesBase64.Add(Convert.ToBase64String(actResp));
                OCG_DuelSetResponse(duel, actResp, (uint)actResp.Length);
                p = Advance(duel, ref hint, tr);

                int subGuard = 0;
                while (p.Type != MSG_SELECT_IDLECMD && subGuard++ < 45)
                {
                    if (p.Type == MSG_RETRY || p.Type == MSG_WIN) break;

                    if (p.Type == MSG_SELECT_CHAIN)
                    {
                        int chPick = -1;
                        if (tr.OppChainedOnCurrentChain)
                        {
                            var def = GetOpenCl2Responses(duel, tr, p.Chains);
                            if (def.Count > 0)
                            {
                                var dk = def.Select(c => (_defensiveChainNegates.Contains(c.Name) ? "DEF:" : "CL2:") + c.Name).ToList(); dk.Add("DEF:PASS");
                                int di = PickTtChoice(stateSig + "|" + chosenActKey + "|DEF|" + subHistory.ToString(), dk, decisions, curStepIdx, rng, 2.2);
                                subHistory.Append(dk[di]).Append(',');
                                if (di < def.Count)
                                {
                                    chPick = def[di].Index;
                                    tr.OppChainedOnCurrentChain = false;
                                    if (IsDrawTaxNegator(def[di].Name))
                                    {
                                        MarkDefensiveNegateResolved(tr, def[di].Name, sr);
                                    }
                                    else
                                    {
                                        sr.details.Add("CL2(" + def[di].Name + ")");
                                    }
                                    byte[] rd = Int32Bytes(chPick);
                                    sr.responsesBase64.Add(Convert.ToBase64String(rd)); OCG_DuelSetResponse(duel, rd, 4); p = Advance(duel, ref hint, tr); continue;
                                }
                                else
                                {
                                    byte[] rp = Int32Bytes(p.Forced ? 0 : -1);
                                    sr.responsesBase64.Add(Convert.ToBase64String(rp)); OCG_DuelSetResponse(duel, rp, 4); p = Advance(duel, ref hint, tr); continue;
                                }
                            }
                        }

                        var comboTriggers = new List<int>();
                        var optionalSetTraps = new List<int>();
                        for (int i = 0; i < p.Chains.Count; i++)
                        {
                            var ch = p.Chains[i];
                            bool isSelfDroll = tr.FuwalosFired && string.Equals(ch.Name, "Droll & Lock Bird", StringComparison.OrdinalIgnoreCase);
                            if (isSelfDroll)
                            {
                                optionalSetTraps.Add(i);
                                continue;
                            }
                            if (_nonComboHandtraps.Contains(ch.Name) || _oppTurnOnlyBossActs.Contains(ch.Name)) continue;
                            if (tr.CurrentChainLen > 0 && !tr.OppChainedOnCurrentChain && _defensiveChainNegates.Contains(ch.Name)) continue;
                            if (ch.Name == "Black Rose Dragon" || ch.Name == "Crimson Dragon" || ch.Name == "Accel Synchro Stardust Dragon" || ch.Name == "Selene, Queen of the Master Magicians") continue;
                            // Allow combo triggers across ALL zones (MZONE, HAND, SZONE, GRAVE, REMOVED) for Maliss/Branded/Yubel/Blue-Eyes/Ryzeal/Synchron!
                            if (ch.Loc == LOCATION_MZONE || ch.Loc == LOCATION_HAND || ch.Loc == LOCATION_SZONE || ch.Loc == LOCATION_GRAVE || ch.Loc == LOCATION_REMOVED)
                            {
                                if (_settableDisruptions.ContainsKey(ch.Name) || _turnLockingEffects.Contains(ch.Name)) optionalSetTraps.Add(i);
                                else comboTriggers.Add(i);
                            }
                        }
                        if (comboTriggers.Count > 0)
                        {
                            chPick = comboTriggers[0];
                        }
                        else if (optionalSetTraps.Count > 0)
                        {
                            var ck = optionalSetTraps.Select(idx => "CH:" + p.Chains[idx].Name + (p.Chains[idx].Desc != 0 ? ("#" + p.Chains[idx].Desc) : "")).ToList();
                            if (!p.Forced) ck.Add("CH:PASS");
                            int ci = PickTtChoice(stateSig + "|" + chosenActKey + "|CH|" + subHistory.ToString(), ck, decisions, curStepIdx, rng, 2.2, false, null, worldIdx);
                            subHistory.Append(ck[ci]).Append(',');
                            chPick = ci < optionalSetTraps.Count ? optionalSetTraps[ci] : -1;
                        }
                        if (chPick >= 0)
                        {
                            var ch = p.Chains[chPick];
                            lastTriggerSource = ch.Name;
                            if (!string.IsNullOrEmpty(ch.Name)) sr.subChains.Add(ch.Name);
                            if (!string.IsNullOrEmpty(ch.Name) && ch.Name != sr.cardName) sr.details.Add("TRIG:" + ch.Name);
                            if (ch.Name == "Charmer Quartet in Bloom") tr.QuartetActivatedT1 = true;
                        }
                        byte[] r = Int32Bytes(chPick >= 0 ? chPick : (p.Forced ? 0 : -1));
                        sr.responsesBase64.Add(Convert.ToBase64String(r)); OCG_DuelSetResponse(duel, r, 4); p = Advance(duel, ref hint, tr); continue;
                    }

                    if (p.Type == MSG_SELECT_EFFECTYN)
                    {
                        string nm = CardName(p.SingleCode);
                        int yn = 1;
                        if (nm == "Black Rose Dragon" || _nonComboHandtraps.Contains(nm) || nm == "Synchro Emergency") yn = 0;
                        else if (nm == "THE Star Ham" || nm == "Jet Synchron" || nm == "Golden Cloud Beast - Malong" || _turnLockingEffects.Contains(nm))
                        {
                            var yk = new List<string> { "YN:" + nm + ":1", "YN:" + nm + ":0" };
                            int yPick = PickTtChoice(stateSig + "|" + chosenActKey + "|YN:" + nm + "|" + subHistory.ToString(), yk, decisions, curStepIdx, rng, 2.2);
                            yn = yPick == 0 ? 1 : 0;
                            subHistory.Append(yk[yPick]).Append(',');
                            sr.details.Add(nm + "=" + (yn == 1 ? "Use" : "Skip"));
                            sr.optionalChoices.Add((yn == 1 ? "Use " : "Skip ") + nm + " trigger");
                        }
                        if (yn == 1 && !string.IsNullOrEmpty(nm) && nm != sr.cardName) lastTriggerSource = nm;
                        byte[] r = Int32Bytes(yn);
                        sr.responsesBase64.Add(Convert.ToBase64String(r)); OCG_DuelSetResponse(duel, r, 4); p = Advance(duel, ref hint, tr); continue;
                    }

                    if (p.Type == MSG_SELECT_YESNO)
                    {
                        var yk = new List<string> { "YESNO:1", "YESNO:0" };
                        int yPick = PickTtChoice(stateSig + "|" + chosenActKey + "|YESNO|" + subHistory.ToString(), yk, decisions, curStepIdx, rng, 2.2, false, null, worldIdx);
                        subHistory.Append(yk[yPick]).Append(',');
                        int yn = yPick == 0 ? 1 : 0;
                        byte[] r = Int32Bytes(yn); sr.responsesBase64.Add(Convert.ToBase64String(r)); OCG_DuelSetResponse(duel, r, 4); p = Advance(duel, ref hint, tr); continue;
                    }

                    if (p.Type == MSG_SELECT_OPTION || p.Type == MSG_ANNOUNCE_NUMBER)
                    {
                        int optPick = 0;
                        if (p.Options.Count > 1)
                        {
                            var ok = new List<string>();
                            for (int i = 0; i < p.Options.Count; i++) ok.Add("OPT:" + i);
                            optPick = PickTtChoice(stateSig + "|" + chosenActKey + "|OPT|" + subHistory.ToString(), ok, decisions, curStepIdx, rng, 2.2);
                            subHistory.Append(ok[optPick]).Append(',');
                            if (sr.cardName == "Junk Meister")
                                sr.details.Add(optPick == 0 ? "Reduce Lv by 1 (-1)" : "Reduce Lv by 2 (-2)");
                            else if (sr.cardName == "Golden Cloud Beast - Malong")
                                sr.details.Add(optPick == 0 ? "Increase Lv by 1 (+1)" : "Decrease Lv by 1 (-1)");
                            else if (sr.cardName == "Wheel Synchron")
                                sr.details.Add("Reduce Lv by " + p.Options[optPick] + " (-" + p.Options[optPick] + ")");
                            else
                                sr.details.Add("Option " + (optPick + 1));
                        }
                        sr.subOptions.Add(optPick);
                        byte[] r = Int32Bytes(optPick); sr.responsesBase64.Add(Convert.ToBase64String(r)); OCG_DuelSetResponse(duel, r, 4); p = Advance(duel, ref hint, tr); continue;
                    }

                    if (p.Type == MSG_SELECT_CARD || p.Type == MSG_SELECT_TRIBUTE)
                    {
                        bool isHandDiscard = p.Cards.Count > 0 && p.Cards.All(c => c.Loc == LOCATION_HAND) && (p.Hint == 501 || p.Hint == 504);
                        bool isReveal = p.Hint == 508;
                        if (isReveal)
                        {
                            var ordered = p.Cards.OrderBy(c => _nonComboHandtraps.Contains(c.Name) ? 0 : 1).Take((int)p.Min).ToList();
                            foreach (var dc in ordered) sr.details.Add("Reveal " + dc.Name);
                            byte[] r = EncodeCardIndices(ordered.Select(c => c.Index).ToList());
                            sr.responsesBase64.Add(Convert.ToBase64String(r)); OCG_DuelSetResponse(duel, r, (uint)r.Length); p = Advance(duel, ref hint, tr); continue;
                        }
                        if (p.Min == 1 && p.Max == 1)
                        {
                            var distinct = new List<CardRef>(); var sn = new HashSet<string>();
                            foreach (var c in p.Cards) if (sn.Add(c.Name + "@" + c.Loc)) distinct.Add(c);
                            // On huge Deck search/mill prompts (>8 targets), prune only dead non-combo handtraps.
                            // Never hard-filter Hint 504 to _gyActiveNames: GY-mediated mills (e.g. Zenna -> Selene)
                            // are softly prioritized via subKind="MILL" + _gyTargetScores + progressive widening!
                            bool isDeckMill = !isHandDiscard && p.Hint == 504 && distinct.Count > 0 && distinct.All(c => c.Loc == LOCATION_DECK);
                            if (distinct.Count > 8 && distinct.All(c => c.Loc == LOCATION_DECK))
                            {
                                var eng = distinct.Where(c => !_nonComboHandtraps.Contains(c.Name) || _gyActiveNames.Contains(c.Name) || _banishActiveNames.Contains(c.Name)).ToList();
                                if (eng.Count > 0) distinct = eng;
                            }
                            CardRef picked = distinct[0];
                            if (distinct.Count > 1)
                            {
                                var ck = distinct.Select(c => (isHandDiscard ? "DIS:" : "C:") + c.Name).ToList();
                                string subSrc = !string.IsNullOrEmpty(lastTriggerSource) ? lastTriggerSource : sr.cardName;
                                string subKind = isHandDiscard ? "DIS" : (isDeckMill ? "MILL" : "CARD");
                                string subStateKey = stateSig + "|" + chosenActKey + (isHandDiscard ? "|DIS|" : "|CARD|") + subHistory.ToString();
                                int cPick = -1;
                                if (guidedSubKeys != null && motifSubIdx < guidedSubKeys.Count)
                                {
                                    int gSub = ck.IndexOf(guidedSubKeys[motifSubIdx]);
                                    if (gSub >= 0) { cPick = gSub; motifSubIdx++; RecordForcedTtDecision(subStateKey, ck[cPick], decisions, curStepIdx); }
                                    else { guidedSubKeys = null; activeMotif = null; }
                                }
                                if (cPick < 0)
                                {
                                    var tNames = distinct.Select(c => c.Name).ToList();
                                    cPick = PickTtChoice(subStateKey, ck, decisions, curStepIdx, rng, 2.4, false, null, worldIdx, null, null, false, subSrc, subKind, tNames);
                                }
                                picked = distinct[cPick];
                                subHistory.Append(ck[cPick]).Append(',');
                                curStepSubKeys.Add(ck[cPick]);
                                rolloutSubPicks.Add(new KeyValuePair<string, int>(subSrc + "|" + subKind + "|" + picked.Name, steps.Count));
                            }
                            if (isHandDiscard)
                            {
                                sr.discarded.Add(new StepCardInfo { name = picked.Name, code = picked.Code, zone = "HAND" });
                                sr.details.Add("Discard " + picked.Name);
                            }
                            else
                            {
                                tr.LastPickedCardCode = picked.Code;
                                if (picked.Loc == LOCATION_MZONE || picked.Loc == LOCATION_REMOVED || mTypeIsTribute(p.Type))
                                    sr.materials.Add(new StepCardInfo { name = picked.Name, code = picked.Code, zone = picked.Loc == LOCATION_MZONE ? ZoneLabel((int)picked.Seq) : (picked.Loc == LOCATION_REMOVED ? "BANISHED" : "") });
                                sr.details.Add(picked.Name);
                            }
                            sr.subCardNames.Add(picked.Name);
                            byte[] r = EncodeCardIndices(new List<int> { picked.Index });
                            sr.responsesBase64.Add(Convert.ToBase64String(r)); OCG_DuelSetResponse(duel, r, (uint)r.Length); p = Advance(duel, ref hint, tr); continue;
                        }
                        else
                        {
                            bool hasSupernovaEdNow = board.Extra.Any(x => x.Name == "Red Supernova Dragon");
                            bool isQuetzAttach = sr.cardName == "Crimson Dragon Quetzacoatl";
                            bool isMaterialPick = (sr.actionType == "LINK" || sr.actionType == "XYZ" || sr.actionType == "FUSION" || sr.actionType == "SYNCHRO") && !isQuetzAttach && tr.SummonCount == summonsBeforeStep;
                            List<CardRef> ordered;
                            if (isMaterialPick)
                            {
                                // Prioritize used ED Link/Fusion climbers -> GY/banish-trigger fodder -> non-boss monsters -> endboard bosses
                                ordered = p.Cards.OrderBy(c =>
                                    (c.Name == "Artemis, the Magistus Moon Maiden" || c.Name == "Cross-Sheep" || c.Name == "Cyberse Contract Witch" || c.Name == "Dark Magician of Destruction") ? 0 :
                                    (_dynamicBosses.ContainsKey(c.Name) ? 3 :
                                     ((_gyActiveNames.Contains(c.Name) || _banishActiveNames.Contains(c.Name)) ? 1 : 2))
                                ).ThenBy(_ => rng.Next()).Take((int)p.Min).ToList();
                                foreach (var mc in ordered)
                                    sr.materials.Add(new StepCardInfo { name = mc.Name, code = mc.Code, zone = mc.Loc == LOCATION_MZONE ? ZoneLabel((int)mc.Seq) : "" });
                            }
                            else if (isHandDiscard)
                            {
                                // Multi-card hand discard/send (e.g. Magicians' Souls sending 1-2 Spells): let TT pick count and pitch non-disruption Spells first!
                                int takeCnt = (int)p.Min;
                                if (p.Max > p.Min)
                                {
                                    var cntKeys = new List<string> { "CNT:" + p.Min, "CNT:" + p.Max };
                                    int cPick = PickTtChoice(stateSig + "|" + chosenActKey + "|CNT|" + subHistory.ToString(), cntKeys, decisions, curStepIdx, rng, 2.2, false, null, worldIdx);
                                    takeCnt = cPick == 0 ? (int)p.Min : (int)p.Max;
                                    subHistory.Append(cntKeys[cPick]).Append(',');
                                }
                                ordered = p.Cards.OrderBy(c => _nonComboHandtraps.Contains(c.Name) ? 0 : (_settableDisruptions.ContainsKey(c.Name) ? 2 : 1))
                                    .ThenBy(_ => rng.Next()).Take(Math.Min(takeCnt, p.Cards.Count)).ToList();
                                foreach (var dc in ordered) sr.discarded.Add(new StepCardInfo { name = dc.Name, code = dc.Code, zone = "HAND" });
                            }
                            else
                            {
                                bool isBanishPick = p.Hint == 503;
                                bool isGySendPick = p.Hint == 504;
                                if (isBanishPick)
                                {
                                    var scored = p.Cards.Select(c => new
                                    {
                                        c,
                                        s = (c.Con == 0 && c.Loc == LOCATION_MZONE && _dynamicBosses.ContainsKey(c.Name)) ? -5.00 :
                                            (c.Con == 0 && c.Loc == LOCATION_MZONE && !_banishActiveNames.Contains(c.Name)) ? -1.00 :
                                            (_banishActiveNames.Contains(c.Name) ? 5.00 :
                                             (c.Con == 1 ? 4.00 : (c.Loc == LOCATION_GRAVE ? 1.00 : 0.10)))
                                    }).OrderByDescending(x => x.s).ThenBy(_ => rng.Next()).ToList();
                                    int posCnt = scored.Count(x => x.s > 0.0);
                                    int takeN = p.Min < p.Max ? Math.Max((int)p.Min, Math.Min((int)p.Max, posCnt)) : (int)p.Max;
                                    ordered = scored.Take(takeN).Select(x => x.c).ToList();
                                }
                                else
                                {
                                    ordered = p.Cards.OrderByDescending(c =>
                                    {
                                        if (c.Name == "Crimson Dragon" && hasSupernovaEdNow && isQuetzAttach) return 4.20;
                                        if (isGySendPick)
                                        {
                                            double gs;
                                            if (_gyTargetScores.TryGetValue(c.Name, out gs)) return gs * 4.50;
                                            if (_gyActiveNames.Contains(c.Name)) return 4.00;
                                            if (_banishActiveNames.Contains(c.Name)) return 3.50;
                                        }
                                        return _dynamicBosses.ContainsKey(c.Name) ? _dynamicBosses[c.Name].Score :
                                            (c.Loc == LOCATION_GRAVE && _banishActiveNames.Contains(c.Name) ? 3.50 : 0.10);
                                    }).ThenBy(_ => rng.Next()).Take((int)p.Max).ToList();
                                }
                            }
                            foreach (var oc in ordered) sr.subCardNames.Add(oc.Name);
                            sr.details.Add("[" + string.Join(" + ", ordered.Select(x => x.Name)) + "]");
                            byte[] r = EncodeCardIndices(ordered.Select(x => x.Index).ToList());
                            sr.responsesBase64.Add(Convert.ToBase64String(r)); OCG_DuelSetResponse(duel, r, (uint)r.Length); p = Advance(duel, ref hint, tr); continue;
                        }
                    }

                    if (p.Type == MSG_SELECT_UNSELECT_CARD)
                    {
                        bool isDeckPick = p.Cards.Count > 0 && p.Cards.All(c => c.Loc == LOCATION_DECK);
                        if (isDeckPick)
                        {
                            var distinct = new List<CardRef>(); var sn = new HashSet<string>();
                            foreach (var c in p.Cards) if (sn.Add(c.Name)) distinct.Add(c);
                            if (distinct.Count == 0)
                            {
                                byte[] rf = EncodeUnselect(0, true); sr.responsesBase64.Add(Convert.ToBase64String(rf)); OCG_DuelSetResponse(duel, rf, (uint)rf.Length); p = Advance(duel, ref hint, tr); continue;
                            }
                            if (distinct.Count > 1)
                            {
                                var uk = distinct.Select(c => "D:" + c.Name).ToList();
                                var uTargets = distinct.Select(c => c.Name).ToList();
                                if (p.Finishable && tr.FuwalosFired) { uk.Add("D:FINISH"); uTargets.Add("FINISH"); }
                                string sortedDeckKey = string.Join(",", deckPicksSoFar.OrderBy(x => x));
                                string subSrc = !string.IsNullOrEmpty(lastTriggerSource) ? lastTriggerSource : sr.cardName;
                                string subStateKey = stateSig + "|" + chosenActKey + "|DECK:" + sortedDeckKey;
                                int dpi = -1;
                                if (guidedSubKeys != null && motifSubIdx < guidedSubKeys.Count)
                                {
                                    int gSub = uk.IndexOf(guidedSubKeys[motifSubIdx]);
                                    if (gSub >= 0) { dpi = gSub; motifSubIdx++; RecordForcedTtDecision(subStateKey, uk[dpi], decisions, curStepIdx); }
                                    else { guidedSubKeys = null; activeMotif = null; }
                                }
                                if (dpi < 0)
                                {
                                    dpi = PickTtChoice(subStateKey, uk, decisions, curStepIdx, rng, 2.2, false, null, worldIdx, null, null, false, subSrc, "DECK", uTargets);
                                }
                                curStepSubKeys.Add(uk[dpi]);
                                if (dpi >= distinct.Count)
                                {
                                    rolloutSubPicks.Add(new KeyValuePair<string, int>(subSrc + "|DECK|FINISH", steps.Count));
                                    byte[] rf = EncodeUnselect(0, true); sr.responsesBase64.Add(Convert.ToBase64String(rf)); OCG_DuelSetResponse(duel, rf, (uint)rf.Length); p = Advance(duel, ref hint, tr); continue;
                                }
                                var picked = distinct[dpi];
                                rolloutSubPicks.Add(new KeyValuePair<string, int>(subSrc + "|DECK|" + picked.Name, steps.Count));
                                deckPicksSoFar.Add(picked.Name);
                                sr.subCardNames.Add(picked.Name);
                                sr.details.Add("+" + picked.Name);
                                byte[] r = EncodeUnselect(picked.Index, false); sr.responsesBase64.Add(Convert.ToBase64String(r)); OCG_DuelSetResponse(duel, r, (uint)r.Length); p = Advance(duel, ref hint, tr); continue;
                            }
                            deckPicksSoFar.Add(distinct[0].Name);
                            sr.subCardNames.Add(distinct[0].Name);
                            sr.details.Add("+" + distinct[0].Name);
                            byte[] rs = EncodeUnselect(distinct[0].Index, false); sr.responsesBase64.Add(Convert.ToBase64String(rs)); OCG_DuelSetResponse(duel, rs, (uint)rs.Length); p = Advance(duel, ref hint, tr); continue;
                        }
                        else
                        {
                            if (p.Finishable && sr.actionType != "PENDULUM")
                            {
                                byte[] rf = EncodeUnselect(0, true); sr.responsesBase64.Add(Convert.ToBase64String(rf)); OCG_DuelSetResponse(duel, rf, (uint)rf.Length); p = Advance(duel, ref hint, tr); continue;
                            }
                            var distinct = new List<CardRef>(); var sn = new HashSet<string>();
                            foreach (var c in p.Cards) if (sn.Add(c.Name + "@" + c.Loc)) distinct.Add(c);
                            // On huge Deck search/mill prompts (>8 targets), prune only dead non-combo handtraps.
                            if (distinct.Count > 8 && distinct.All(c => c.Loc == LOCATION_DECK))
                            {
                                var eng = distinct.Where(c => !_nonComboHandtraps.Contains(c.Name) || _gyActiveNames.Contains(c.Name) || _banishActiveNames.Contains(c.Name)).ToList();
                                if (eng.Count > 0) distinct = eng;
                            }
                            if (distinct.Count == 0)
                            {
                                if (p.Finishable) { byte[] rf = EncodeUnselect(0, true); sr.responsesBase64.Add(Convert.ToBase64String(rf)); OCG_DuelSetResponse(duel, rf, (uint)rf.Length); p = Advance(duel, ref hint, tr); continue; }
                                break;
                            }
                            CardRef picked = distinct[0];
                            bool canFinishPend = sr.actionType == "PENDULUM" && p.Finishable;
                            if (distinct.Count > 1 || canFinishPend)
                            {
                                var mk = distinct.Select(c => "M:" + c.Name).ToList();
                                var mTargets = distinct.Select(c => c.Name).ToList();
                                if (canFinishPend) { mk.Add("M:FINISH"); mTargets.Add("FINISH"); }
                                string subStateKey = stateSig + "|" + chosenActKey + "|MAT|" + subHistory.ToString();
                                int mPick = -1;
                                if (guidedSubKeys != null && motifSubIdx < guidedSubKeys.Count)
                                {
                                    int gSub = mk.IndexOf(guidedSubKeys[motifSubIdx]);
                                    if (gSub >= 0) { mPick = gSub; motifSubIdx++; RecordForcedTtDecision(subStateKey, mk[mPick], decisions, curStepIdx); }
                                    else { guidedSubKeys = null; activeMotif = null; }
                                }
                                if (mPick < 0)
                                {
                                    mPick = PickTtChoice(subStateKey, mk, decisions, curStepIdx, rng, 2.2, false, null, worldIdx, null, null, false, sr.cardName, "MAT", mTargets);
                                }
                                subHistory.Append(mk[mPick]).Append(',');
                                curStepSubKeys.Add(mk[mPick]);
                                if (canFinishPend && mPick >= distinct.Count)
                                {
                                    rolloutSubPicks.Add(new KeyValuePair<string, int>(sr.cardName + "|MAT|FINISH", steps.Count));
                                    byte[] rf = EncodeUnselect(0, true); sr.responsesBase64.Add(Convert.ToBase64String(rf)); OCG_DuelSetResponse(duel, rf, (uint)rf.Length); p = Advance(duel, ref hint, tr); continue;
                                }
                                picked = distinct[mPick];
                                rolloutSubPicks.Add(new KeyValuePair<string, int>(sr.cardName + "|MAT|" + picked.Name, steps.Count));
                            }
                            tr.LastPickedCardCode = picked.Code;
                            var mzMatch = board.MZone.FirstOrDefault(m => m.Code == picked.Code && m.Seq == (int)picked.Seq);
                            string lvTag = mzMatch != null && mzMatch.Level > 0 ? ("Lv" + mzMatch.Level) : (picked.Loc == LOCATION_MZONE ? ZoneLabel((int)picked.Seq) : "");
                            sr.materials.Add(new StepCardInfo { name = picked.Name, code = picked.Code, zone = lvTag });
                            sr.subCardNames.Add(picked.Name);
                            sr.details.Add(picked.Name);
                            byte[] r = EncodeUnselect(picked.Index, false); sr.responsesBase64.Add(Convert.ToBase64String(r)); OCG_DuelSetResponse(duel, r, (uint)r.Length); p = Advance(duel, ref hint, tr); continue;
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
                        foreach (var mc in p.Must)
                        {
                            var mzM = board.MZone.FirstOrDefault(m => m.Code == mc.Code && m.Seq == (int)mc.Seq);
                            sr.materials.Add(new StepCardInfo { name = mc.Name, code = mc.Code, zone = mzM != null && mzM.Level > 0 ? ("Lv" + mzM.Level) : ZoneLabel((int)mc.Seq) });
                        }
                        foreach (int idx in sol)
                        {
                            var sc2 = p.Cards[idx];
                            var mzS = board.MZone.FirstOrDefault(m => m.Code == sc2.Code && m.Seq == (int)sc2.Seq);
                            sr.materials.Add(new StepCardInfo { name = sc2.Name, code = sc2.Code, zone = mzS != null && mzS.Level > 0 ? ("Lv" + mzS.Level) : ZoneLabel((int)sc2.Seq) });
                        }
                        byte[] r = EncodeCardIndices(sol); sr.responsesBase64.Add(Convert.ToBase64String(r)); OCG_DuelSetResponse(duel, r, (uint)r.Length); p = Advance(duel, ref hint, tr); continue;
                    }
                    break;
                }

                // Compute exact before -> after diffs for crystal-clear UI display!
                BoardState afterBoard = GetBoard(duel);
                var rawSearched = DiffAdded(board.Hand, afterBoard.Hand, false);
                // If a newly summoned monster (e.g. Stardust Synchron off Junk Speeder!) triggered a follow-up search,
                // attribute that search explicitly to the trigger source instead of misattributing it to Speeder!
                if (sr.cardName == "Junk Speeder" && rawSearched.Count > 0)
                {
                    string srcName = !string.IsNullOrEmpty(lastTriggerSource) ? lastTriggerSource : "Stardust Synchron";
                    foreach (var rs in rawSearched)
                        sr.triggerSearches.Add(new StepCardInfo { name = rs.name, code = rs.code, zone = srcName });
                }
                else
                {
                    sr.searched = rawSearched;
                }
                sr.summoned = DiffAdded(board.MZone, afterBoard.MZone, true);
                if ((sr.cardName == "Charmer Quartet in Bloom" || lastTriggerSource == "Charmer Quartet in Bloom") && sr.summoned.Any(s => s.name == "W:P Fancy Ball"))
                    tr.FancyBallLockedByQuartet = true;
                // Exact before -> after MZone level-change diff (catches Synchro Fellowship GY, Junk Meister, Malong automatically!)
                foreach (var afterM in afterBoard.MZone)
                {
                    var beforeM = board.MZone.FirstOrDefault(m => m.Code == afterM.Code && m.Seq == afterM.Seq);
                    if (beforeM != null && beforeM.Level != afterM.Level)
                    {
                        sr.levelChanges.Add(afterM.Name + " (Lv" + beforeM.Level + " -> Lv" + afterM.Level + ")");
                    }
                }
                // Exact before -> after MZone tribute/removal diff on ACT steps (catches Stardust Synchron GY, Junk Signal, etc.!)
                if (sr.actionType == "ACT")
                {
                    var afterRem = afterBoard.MZone.Select(c => c.Code).ToList();
                    foreach (var bm in board.MZone)
                    {
                        int ai = afterRem.IndexOf(bm.Code);
                        if (ai >= 0) afterRem.RemoveAt(ai);
                        else if (bm.Code != sr.cardCode) sr.tributed.Add(new StepCardInfo { name = bm.Name, code = bm.Code, zone = ZoneLabel(bm.Seq) });
                    }
                }

                // Separate GY revives vs Hand SS vs true Deck summons cleanly!
                var gyBeforeCodes = board.GY.Select(c => c.Code).ToList();
                var gyAfterCodes = afterBoard.GY.Select(c => c.Code).ToList();
                var handBeforeCodes = board.Hand.Select(c => c.Code).ToList();
                var handAfterCodes = afterBoard.Hand.Select(c => c.Code).ToList();
                foreach (var sc in sr.summoned)
                {
                    if (sc.code == sr.cardCode && (sr.actionType == "SYNCHRO" || sr.actionType == "NS" || sr.actionType == "SS")) continue;
                    int gi = gyBeforeCodes.IndexOf(sc.code);
                    if (gi >= 0 && !gyAfterCodes.Contains(sc.code)) { sr.revived.Add(sc); gyBeforeCodes.RemoveAt(gi); continue; }
                    int hi = handBeforeCodes.IndexOf(sc.code);
                    if (hi >= 0 && handAfterCodes.Count(x => x == sc.code) < handBeforeCodes.Count(x => x == sc.code))
                    {
                        handBeforeCodes.RemoveAt(hi);
                        sr.handSummoned.Add(sc);
                        continue;
                    }
                    // If Junk Armor (91215724) was searched and IMMEDIATELY Special Summoned itself from hand via its own trigger!
                    if (sc.code == 91215724 && sr.cardCode != 91215724)
                    {
                        sr.triggerSummons.Add(sc);
                        continue;
                    }
                    sr.deckSummoned.Add(sc);
                }

                int aInt, aDraws; double aScore; string aSum; List<string> aZones; List<StepCardInfo> aBosses;
                EvaluateBoard(afterBoard, tr, out aInt, out aScore, out aSum, out aZones, out aBosses, out aDraws);
                sr.summonCountAfter = tr.SummonCount;
                sr.nsUsedAfter = tr.NsUsed;
                sr.handAfter = afterBoard.Hand.Select(c => c.Name).ToList();
                sr.mzoneAfter = aZones;
                sr.szoneAfter = afterBoard.SZone.Select(c => c.Name).ToList();
                sr.gyAfter = afterBoard.GY.Select(c => c.Name).ToList();
                sr.banishedAfter = afterBoard.Banished.Select(c => c.Name).ToList();
                sr.intAfter = aInt; sr.scoreAfter = aScore; sr.summaryAfter = aSum;

                steps.Add(sr);
                stepSubKeyLists.Add(curStepSubKeys);
                double potAfter = ComputeComboPotential(afterBoard, tr);
                stepPotGains.Add(potAfter - potBefore);
                if (tr.MaxBurnDealt > bestInRolloutBurn) bestInRolloutBurn = tr.MaxBurnDealt;
                if (tr.IsFtk || tr.WinPlayer == 0 || tr.P1LP <= 0)
                {
                    bestInRolloutScore = aScore;
                    bestInRolloutInt = aInt;
                    bestInRolloutSum = aSum;
                    bestInRolloutZones = aZones;
                    bestInRolloutBosses = aBosses;
                    bestInRolloutDraws = aDraws;
                    bestInRolloutStepCount = steps.Count;
                    bestInRolloutFtk = true;
                    bestInRolloutBurn = Math.Max(8000, tr.MaxBurnDealt);
                    break;
                }
                if (frontier == null && steps.Count >= 2 && steps.Count <= 10 && potAfter >= 4.0 && !tr.IsFtk && p.Type == MSG_SELECT_IDLECMD)
                {
                    int legalExt = CountLegalExtenders(p, afterBoard, tr);
                    if (legalExt >= 2 && (p.SpSummons.Count > 0 || p.Activates.Count >= 2))
                    {
                        string nextSig = ComputeStateSig(afterBoard, tr, p.Summons.Count > 0);
                        if (!visitedMacroStates.Contains(nextSig))
                        {
                            double tmpBestSc = bestInRolloutScore;
                            int tmpBestInt = bestInRolloutInt, tmpBestDraws = bestInRolloutDraws, tmpBestCnt = bestInRolloutStepCount;
                            string tmpBestSum = bestInRolloutSum;
                            List<string> tmpBestZones = bestInRolloutZones;
                            List<StepCardInfo> tmpBestBosses = bestInRolloutBosses;
                            double adjAfter = aScore - steps.Count * 0.025;
                            if (adjAfter > tmpBestSc || (adjAfter == tmpBestSc && aInt > tmpBestInt))
                            {
                                tmpBestSc = adjAfter; tmpBestInt = aInt; tmpBestDraws = aDraws; tmpBestCnt = steps.Count;
                                tmpBestSum = aSum; tmpBestZones = aZones; tmpBestBosses = aBosses;
                            }
                            int fwSlot = worldIdx % Math.Max(1, _worldCount);
                            ConsiderFrontier(fwSlot, nextSig, potAfter, legalExt, aScore, steps, decisions, stepScores, stepPotGains, stepSubKeyLists, visitedMacroStates,
                                tmpBestSc, tmpBestInt, tmpBestDraws, tmpBestCnt, tmpBestSum, tmpBestZones, tmpBestBosses);
                        }
                    }
                }
                if (sr.cardName.Contains("Quetzacoatl")) break;
            }

            if (!bestInRolloutFtk && p.Type == MSG_SELECT_IDLECMD)
            {
                BoardState fb = GetBoard(duel);
                int rInt, oDraws; double bScore; string sum; List<string> zl; List<StepCardInfo> tb;
                EvaluateBoard(fb, tr, out rInt, out bScore, out sum, out zl, out tb, out oDraws);
                stepScores.Add(bScore);
                if (steps.Count > 0 && (bScore > bestInRolloutScore || (bScore == bestInRolloutScore && rInt > bestInRolloutInt)))
                {
                    bestInRolloutScore = bScore; bestInRolloutInt = rInt; bestInRolloutSum = sum;
                    bestInRolloutZones = zl; bestInRolloutBosses = tb; bestInRolloutDraws = oDraws; bestInRolloutStepCount = steps.Count;
                }

                // Universal End-Phase Resolution on terminal Main Phase board!
                if (steps.Count > 0)
                {
                    List<string> epDetails; BoardState epBoard; int epInt, epDraws; double epScore; string epSum;
                    List<string> epZones; List<StepCardInfo> epBosses; Prompt ep;
                    RunRealEndPhase(duel, tr, ref hint, rng, out epDetails, out epBoard, out epInt, out epScore, out epSum, out epZones, out epBosses, out epDraws, out ep);
                    double epAdjScore = epScore - steps.Count * 0.025;
                    if (epDetails.Count > 0 && (epScore > bScore + 0.01 || epInt > rInt))
                    {
                        var epStep = BuildEpStepRecord(epDetails, fb, epBoard, tr, epInt, epScore, epSum, epZones);
                        steps.Add(epStep);
                        stepScores[stepScores.Count - 1] = epScore;
                        if (epAdjScore > bestInRolloutScore || (epAdjScore == bestInRolloutScore && epInt > bestInRolloutInt))
                        {
                            bestInRolloutScore = epAdjScore; bestInRolloutInt = epInt; bestInRolloutSum = epSum;
                            bestInRolloutZones = epZones; bestInRolloutBosses = epBosses; bestInRolloutDraws = epDraws; bestInRolloutStepCount = steps.Count;
                        }
                    }
                    // Live Turn-2 Opponent Probe: ALWAYS apply Fuwalos draw tax, kept-HT bonus, and update Zones/Draws accurately!
                    BoardState t2BaseBoard = epDetails.Count > 0 ? epBoard : fb;
                    int baseInt2, baseDraws2; double baseScore2; string baseSum2; List<string> baseZones2; List<StepCardInfo> baseBosses2;
                    EvaluateBoard(t2BaseBoard, tr, out baseInt2, out baseScore2, out baseSum2, out baseZones2, out baseBosses2, out baseDraws2);
                    Turn2Eval t2 = SimulateTurn2(duel, tr, ep, ref hint, t2BaseBoard);
                    int uniqueKeptHts2 = CountUniqueLiveHandtraps(t2BaseBoard.Hand, (!_allowTopdeckDraws && tr != null && tr.RandomlyDrawnCodes.Count > 0) ? tr.RandomlyDrawnCodes : null);
                    double t2NetScore = t2.Score - ComputeOppDrawTax(tr, baseDraws2) + uniqueKeptHts2 * 1.25 - steps.Count * 0.025;
                    int t2TotalInt = t2.RealInt + uniqueKeptHts2;
                    if (t2NetScore > bestInRolloutScore + 0.10 || (t2TotalInt > bestInRolloutInt && t2NetScore >= bestInRolloutScore - 0.15))
                    {
                        double finalSc = Math.Max(baseScore2 - steps.Count * 0.025, t2NetScore);
                        int finalInt = Math.Max(baseInt2, t2TotalInt);
                        string finalSum = !string.IsNullOrEmpty(t2.Summary)
                            ? (string.IsNullOrEmpty(baseSum2) || baseSum2 == "(none)" ? t2.Summary : (baseSum2 + " " + t2.Summary))
                            : baseSum2;
                        bestInRolloutScore = finalSc;
                        bestInRolloutInt = finalInt;
                        bestInRolloutSum = finalSum;
                        bestInRolloutZones = baseZones2;
                        bestInRolloutBosses = baseBosses2;
                        bestInRolloutDraws = baseDraws2;
                        bestInRolloutStepCount = steps.Count;
                        if (stepScores.Count > 0) stepScores[stepScores.Count - 1] = Math.Max(stepScores[stepScores.Count - 1], finalSc);
                    }
                }
            }

            if (steps.Count > 0 && bestInRolloutStepCount == 0)
            {
                var lastSr = steps[steps.Count - 1];
                bestInRolloutStepCount = steps.Count;
                bestInRolloutScore = lastSr.scoreAfter;
                bestInRolloutInt = lastSr.intAfter;
                bestInRolloutSum = lastSr.summaryAfter;
                bestInRolloutZones = lastSr.mzoneAfter ?? new List<string>();
            }

            // Case B: If peak board occurred BEFORE Main Phase ended, replay to exact peak step & run real ocgcore End Phase!
            if (bestInRolloutStepCount > 0 && bestInRolloutStepCount < steps.Count && bestInRolloutInt >= 1 &&
                bestInRolloutScore >= Volatile.Read(ref _globalBestScore) - 4.5 &&
                CanPeakBenefitFromEndPhase(steps[bestInRolloutStepCount - 1]))
            {
                DuelTracker tr2; Prompt p2;
                IntPtr duel2 = CreateDuelAtPrefix(worldIdx, out tr2, out p2);
                try
                {
                    ulong hint2 = 0;
                    for (int si = 0; si < bestInRolloutStepCount; si++)
                    {
                        if (steps[si].actionType == "ACT" && steps[si].cardName == "Charmer Quartet in Bloom")
                        {
                            tr2.QuartetActivatedT1 = true;
                            if (steps[si].summoned != null && steps[si].summoned.Any(s => s.name == "W:P Fancy Ball"))
                                tr2.FancyBallLockedByQuartet = true;
                        }
                        var rList = steps[si].responsesBase64;
                        if (rList == null) continue;
                        foreach (string b64 in rList)
                        {
                            if (p2.Type == MSG_SELECT_IDLECMD) tr2.CurMacroStep++;
                            byte[] resp = Convert.FromBase64String(b64);
                            OCG_DuelSetResponse(duel2, resp, (uint)resp.Length);
                            p2 = Advance(duel2, ref hint2, tr2);
                            if (p2.Type == MSG_RETRY || p2.Type == MSG_WIN) break;
                        }
                        if (p2.Type == MSG_RETRY || p2.Type == MSG_WIN) break;
                    }
                    if (p2.Type == MSG_SELECT_IDLECMD)
                    {
                        BoardState peakBeforeEp = GetBoard(duel2);
                        List<string> epDetails2; BoardState epBoard2; int epInt2, epDraws2; double epScore2; string epSum2;
                        List<string> epZones2; List<StepCardInfo> epBosses2; Prompt ep2;
                        RunRealEndPhase(duel2, tr2, ref hint2, rng, out epDetails2, out epBoard2, out epInt2, out epScore2, out epSum2, out epZones2, out epBosses2, out epDraws2, out ep2);
                        double epAdjScore2 = epScore2 - bestInRolloutStepCount * 0.025;
                        if (epDetails2.Count > 0 && (epAdjScore2 > bestInRolloutScore + 0.01 || epInt2 > bestInRolloutInt))
                        {
                            steps = steps.Take(bestInRolloutStepCount).ToList();
                            steps.Add(BuildEpStepRecord(epDetails2, peakBeforeEp, epBoard2, tr2, epInt2, epScore2, epSum2, epZones2));
                            bestInRolloutScore = epAdjScore2;
                            bestInRolloutInt = epInt2;
                            bestInRolloutSum = epSum2;
                            bestInRolloutZones = epZones2;
                            bestInRolloutBosses = epBosses2;
                            bestInRolloutDraws = epDraws2;
                            int scoreIdx = Math.Min(stepScores.Count - 1, bestInRolloutStepCount);
                            if (scoreIdx >= 0) stepScores[scoreIdx] = Math.Max(stepScores[scoreIdx], epAdjScore2);
                            bestInRolloutStepCount = steps.Count;
                        }
                    }
                }
                finally { OCG_DestroyDuel(duel2); }
            }

            // Suffix-Max Backpropagation (100% pure math, zero card-priority weights!)
            int nScores = stepScores.Count;
            double[] suffixMax = new double[Math.Max(1, nScores)];
            if (nScores > 0)
            {
                suffixMax[nScores - 1] = Math.Max(-5.0, stepScores[nScores - 1]);
                for (int i = nScores - 2; i >= 0; i--)
                    suffixMax[i] = Math.Max(Math.Max(-5.0, stepScores[i]), suffixMax[i + 1]);
            }
            else suffixMax[0] = Math.Max(-5.0, bestInRolloutScore);

            var updatedEdges = new HashSet<Tuple<TtNode, string>>();
            int wc = Math.Max(1, _worldCount);
            int wSlot = worldIdx % wc;
            int wDeckSeed = _deckSeeds[wSlot % _deckSeeds.Length];
            foreach (var dec in decisions)
            {
                if (!updatedEdges.Add(Tuple.Create(dec.Node, dec.ActionKey))) continue;
                int si = Math.Min(dec.StepIdx, suffixMax.Length - 1);
                double reward = suffixMax[si];
                lock (dec.Node)
                {
                    dec.Node.TotalVisits++;
                    ActionStat st;
                    if (!dec.Node.Actions.TryGetValue(dec.ActionKey, out st)) { st = new ActionStat(); dec.Node.Actions[dec.ActionKey] = st; }
                    st.Visits++;
                    st.SumReward += reward;
                    if (reward > st.MaxReward) st.MaxReward = reward;
                    if (st.WorldMax == null || st.WorldMax.Length != wc)
                    {
                        st.WorldMax = new double[wc];
                        st.WorldVisits = new int[wc];
                        for (int wi = 0; wi < wc; wi++) st.WorldMax[wi] = -1e9;
                    }
                    st.WorldVisits[wSlot]++;
                    if (reward > st.WorldMax[wSlot]) st.WorldMax[wSlot] = reward;
                }
            }

            Interlocked.Increment(ref _totalRollouts);

            // In-search Motif Bigram, RAVE, Sub-Target RAVE & Multi-Step Chain Motif Mining (zero card hardcoding!)
            double mReward = Math.Max(-5.0, bestInRolloutScore);
            string mPrev = null;
            for (int si = 0; si < steps.Count; si++)
            {
                string mk = steps[si].actionKey;
                double pg = si < stepPotGains.Count ? stepPotGains[si] : 0.0;
                UpdateMotifStat(_raveStats, mk, mReward, pg);
                if (!string.IsNullOrEmpty(mPrev)) UpdateMotifStat(_motifBigrams, mPrev + "->" + mk, mReward, pg);
                mPrev = mk;
            }
            for (int pi = 0; pi < rolloutSubPicks.Count; pi++)
            {
                var sp = rolloutSubPicks[pi];
                double pg = (sp.Value >= 0 && sp.Value < stepPotGains.Count) ? stepPotGains[sp.Value] : 0.0;
                UpdateMotifStat(_subTargetStats, sp.Key, mReward, pg);
            }
            if (steps.Count >= 2 && bestInRolloutStepCount >= 2)
            {
                MineChainMotifs(steps, stepSubKeyLists, stepPotGains, bestInRolloutStepCount, mReward, bestInRolloutInt);
            }

            if (steps.Count > 0 && bestInRolloutStepCount > 0)
            {
                string firstKey = steps[0].actionKey;
                lock (_branchLock)
                {
                    BestBranchRecord br;
                    if (!_bestByFirstAction.TryGetValue(firstKey, out br))
                    {
                        br = new BestBranchRecord { ActionKey = firstKey, BestInt = -1, BestScore = -1e9, Worlds = new WorldBest[wc] };
                        _bestByFirstAction[firstKey] = br;
                    }
                    if (br.Worlds == null || br.Worlds.Length != wc) br.Worlds = new WorldBest[wc];
                    string wHtLabel = FormatHtList((_worldHts != null && _worldHts.Length > 0) ? _worldHts[wSlot % _worldHts.Length] : _configuredHts);
                    WorldBest wb = br.Worlds[wSlot];
                    if (wb == null) { wb = new WorldBest { DeckSeed = wDeckSeed, WorldHtLabel = wHtLabel }; br.Worlds[wSlot] = wb; }
                    else if (string.IsNullOrEmpty(wb.WorldHtLabel)) wb.WorldHtLabel = wHtLabel;
                    br.Visits++;
                    wb.Visits++;
                    if (bestInRolloutScore > wb.BestScore || (bestInRolloutScore == wb.BestScore && bestInRolloutInt > wb.BestInt))
                    {
                        wb.BestScore = bestInRolloutScore;
                        wb.BestInt = bestInRolloutInt;
                        wb.OppDraws = bestInRolloutDraws;
                        wb.HtFired = tr.AnyHtFired;
                        wb.HtNegated = tr.AnyHtNegated;
                        wb.Summary = bestInRolloutSum;
                        wb.ZoneLayout = bestInRolloutZones;
                        wb.TopBosses = bestInRolloutBosses;
                        wb.Steps = steps.Take(bestInRolloutStepCount).ToList();
                        wb.FirstFoundMs = _globalSw.ElapsedMilliseconds;
                        wb.DeckSeed = wDeckSeed;
                        wb.IsFtk = bestInRolloutFtk;
                        wb.MaxBurn = Math.Max(bestInRolloutBurn, tr.MaxBurnDealt);
                    }
                    else if (tr.MaxBurnDealt > wb.MaxBurn)
                    {
                        wb.MaxBurn = tr.MaxBurnDealt;
                    }
                    if (bestInRolloutScore > br.BestScore || (bestInRolloutScore == br.BestScore && bestInRolloutInt > br.BestInt))
                    {
                        if (bestInRolloutScore > _globalBestScore) Volatile.Write(ref _globalBestScore, bestInRolloutScore);
                        br.BestScore = bestInRolloutScore;
                        br.BestInt = bestInRolloutInt;
                        br.OppDraws = bestInRolloutDraws;
                        br.HtFired = tr.AnyHtFired;
                        br.HtNegated = tr.AnyHtNegated;
                        br.Summary = bestInRolloutSum;
                        br.ZoneLayout = bestInRolloutZones;
                        br.TopBosses = bestInRolloutBosses;
                        br.Steps = wb.Steps;
                        br.FirstFoundMs = wb.FirstFoundMs;
                        br.IsFtk = br.IsFtk || bestInRolloutFtk;
                        br.MaxBurn = Math.Max(br.MaxBurn, Math.Max(bestInRolloutBurn, tr.MaxBurnDealt));
                    }
                }
            }
        }
        finally { OCG_DestroyDuel(duel); }
    }

    private static bool mTypeIsTribute(int promptType) { return promptType == MSG_SELECT_TRIBUTE; }

    private static int _currentRunToken = 0;

    private class BranchEvSummary
    {
        public BestBranchRecord Br;
        public double EvScore;
        public double EvInt;
        public WorldBest Rep;
        public List<double> WorldScores = new List<double>();
        public List<int> WorldInts = new List<int>();
        public List<string> WorldHtLabels = new List<string>();
        public double FtkRate;
        public int MaxBurn;
    }

    private static BranchEvSummary ComputeBranchEv(BestBranchRecord br)
    {
        int wc = Math.Max(1, _worldCount);
        var res = new BranchEvSummary { Br = br };
        if (wc > 1 && br.Worlds != null && br.Worlds.Length == wc)
        {
            double sumSc = 0.0, sumInt = 0.0;
            int ftkCount = 0, maxBurn = 0;
            WorldBest rep = null;
            for (int w = 0; w < wc; w++)
            {
                string fallbackHt = FormatHtList((_worldHts != null && _worldHts.Length > 0) ? _worldHts[w % _worldHts.Length] : _configuredHts);
                var wb = br.Worlds[w];
                if (wb != null && wb.Visits > 0 && wb.BestScore > -1e8 && wb.Steps != null && wb.Steps.Count > 0)
                {
                    sumSc += wb.BestScore;
                    sumInt += wb.BestInt;
                    if (wb.IsFtk) ftkCount++;
                    if (wb.MaxBurn > maxBurn) maxBurn = wb.MaxBurn;
                    res.WorldScores.Add(Math.Round(wb.BestScore, 2));
                    res.WorldInts.Add(wb.BestInt);
                    res.WorldHtLabels.Add(!string.IsNullOrEmpty(wb.WorldHtLabel) ? wb.WorldHtLabel : fallbackHt);
                    if (rep == null || wb.BestScore > rep.BestScore || (wb.BestScore == rep.BestScore && wb.BestInt > rep.BestInt))
                        rep = wb;
                }
                else
                {
                    res.WorldScores.Add(0.0);
                    res.WorldInts.Add(0);
                    res.WorldHtLabels.Add((wb != null && !string.IsNullOrEmpty(wb.WorldHtLabel)) ? wb.WorldHtLabel : fallbackHt);
                }
            }
            res.EvScore = sumSc / wc;
            res.EvInt = sumInt / wc;
            res.FtkRate = (double)ftkCount / wc;
            res.MaxBurn = Math.Max(maxBurn, br.MaxBurn);
            res.Rep = rep;
        }
        else
        {
            WorldBest wb0 = (br.Worlds != null && br.Worlds.Length > 0 && br.Worlds[0] != null && br.Worlds[0].Steps != null && br.Worlds[0].Steps.Count > 0) ? br.Worlds[0] : null;
            string fallbackHt0 = FormatHtList((_worldHts != null && _worldHts.Length > 0) ? _worldHts[0] : _configuredHts);
            res.EvScore = br.BestScore;
            res.EvInt = br.BestInt;
            res.FtkRate = (wb0 != null ? wb0.IsFtk : br.IsFtk) ? 1.0 : 0.0;
            res.MaxBurn = Math.Max(wb0 != null ? wb0.MaxBurn : 0, br.MaxBurn);
            res.Rep = wb0;
            res.WorldScores.Add(Math.Round(br.BestScore, 2));
            res.WorldInts.Add(br.BestInt);
            res.WorldHtLabels.Add((wb0 != null && !string.IsNullOrEmpty(wb0.WorldHtLabel)) ? wb0.WorldHtLabel : fallbackHt0);
        }
        return res;
    }

    private static void EmitAzSampleForStep(List<object> azSamples, StepRecord st, double valTarget, double sampleWeight = 1.0)
    {
        if (st.azStateBefore == null || st.azLegalKeys == null || st.azLegalKeys.Count == 0) return;
        var probs = new Dictionary<string, double>();
        const double eps = 0.08;
        double unif = eps / Math.Max(1, st.azLegalKeys.Count);
        bool isV3 = (_azModel != null && _azModel.FeatureVersion >= 3 && st.azLegalFeats != null && st.azLegalFeats.Count == st.azLegalKeys.Count);
        TtNode tn;
        if (!string.IsNullOrEmpty(st.stateSigBefore) && _tt.TryGetValue(st.stateSigBefore, out tn))
        {
            double sumW = 0.0;
            lock (tn)
            {
                foreach (var lk in st.azLegalKeys)
                {
                    ActionStat ast;
                    double w = (tn.Actions.TryGetValue(lk, out ast) && ast.Visits > 0) ? Math.Pow(ast.Visits, 0.75) : 0.0;
                    if (lk == st.actionKey && w <= 0.0) w = 1.0;
                    probs[lk] = w;
                    sumW += w;
                }
            }
            if (sumW > 0)
            {
                if (isV3)
                {
                    foreach (var lk in st.azLegalKeys)
                        probs[lk] = Math.Round(0.62 * (probs[lk] / sumW) + 0.30 * (lk == st.actionKey ? 1.0 : 0.0) + unif, 4);
                }
                else
                {
                    foreach (var lk in st.azLegalKeys) probs[lk] = Math.Round((1.0 - eps) * (probs[lk] / sumW) + unif, 4);
                }
            }
            else
            {
                foreach (var lk in st.azLegalKeys) probs[lk] = Math.Round((lk == st.actionKey ? (1.0 - eps) : 0.0) + unif, 4);
            }
        }
        else
        {
            foreach (var lk in st.azLegalKeys) probs[lk] = Math.Round((lk == st.actionKey ? (1.0 - eps) : 0.0) + unif, 4);
        }
        if (isV3)
        {
            var actFeatsOut = new List<float[]>(st.azLegalKeys.Count);
            var actProbsOut = new List<double>(st.azLegalKeys.Count);
            for (int i = 0; i < st.azLegalKeys.Count; i++)
            {
                actFeatsOut.Add(RoundVec3(st.azLegalFeats[i]));
                double pr; probs.TryGetValue(st.azLegalKeys[i], out pr);
                actProbsOut.Add(pr);
            }
            azSamples.Add(new Dictionary<string, object>
            {
                { "state", RoundVec3(st.azStateBefore) },
                { "actFeats", actFeatsOut },
                { "actProbs", actProbsOut },
                { "chosen", st.actionKey },
                { "value", Math.Round(Math.Max(0.0, Math.Min(1.0, valTarget)), 4) },
                { "weight", Math.Round(Math.Max(0.25, Math.Min(3.0, sampleWeight)), 3) }
            });
            return;
        }
        azSamples.Add(new Dictionary<string, object>
        {
            { "state", st.azStateBefore },
            { "chosen", st.actionKey },
            { "policy", probs },
            { "value", Math.Round(Math.Max(0.0, Math.Min(1.0, valTarget)), 4) }
        });
    }

    private static void EmitSnapshot(bool done, Dictionary<string, object> rootBoardObj, int runToken)
    {
        List<object> topOpts = new List<object>();
        List<BranchEvSummary> rankedEv = new List<BranchEvSummary>();
        lock (_branchLock)
        {
            rankedEv = _bestByFirstAction.Values
                .Where(b => b.Steps != null && b.Steps.Count > 0)
                .Select(b => ComputeBranchEv(b))
                .OrderByDescending(e => e.EvScore)
                .ThenByDescending(e => e.EvInt)
                .ToList();
            foreach (var ev in rankedEv.Take(4))
            {
                var br = ev.Br;
                var rep = ev.Rep;
                var planSrcSteps = (br.Worlds != null && br.Worlds.Length > 0 && br.Worlds[0] != null && br.Worlds[0].Steps != null && br.Worlds[0].Steps.Count > 0)
                    ? br.Worlds[0].Steps
                    : ((rep != null && rep.Steps != null) ? rep.Steps : br.Steps);
                var t1PlanOut = new List<Dictionary<string, object>>();
                if (planSrcSteps != null)
                {
                    foreach (var ps in planSrcSteps)
                    {
                        t1PlanOut.Add(new Dictionary<string, object>
                        {
                            { "actionKey", ps.actionKey },
                            { "actionType", ps.actionType },
                            { "cardName", ps.cardName },
                            { "cardCode", ps.cardCode },
                            { "loc", ps.loc },
                            { "subCardNames", ps.subCardNames ?? new List<string>() },
                            { "subOptions", ps.subOptions ?? new List<int>() },
                            { "subChains", ps.subChains ?? new List<string>() }
                        });
                    }
                }
                topOpts.Add(new Dictionary<string, object>
                {
                    { "actionKey", br.ActionKey },
                    { "bestInt", rep != null ? rep.BestInt : br.BestInt },
                    { "evInt", Math.Round(ev.EvInt, 2) },
                    { "bestScore", Math.Round(ev.EvScore, 2) },
                    { "peakScore", Math.Round(rep != null ? rep.BestScore : br.BestScore, 2) },
                    { "ftkRate", Math.Round(ev.FtkRate, 3) },
                    { "isFtk", rep != null ? rep.IsFtk : br.IsFtk },
                    { "maxBurn", ev.MaxBurn },
                    { "deckSeed", rep != null ? rep.DeckSeed : _deckSeeds[0] },
                    { "worldHt", rep != null && !string.IsNullOrEmpty(rep.WorldHtLabel) ? rep.WorldHtLabel : FormatHtList(_configuredHts) },
                    { "worldHts", ev.WorldHtLabels },
                    { "worldScores", ev.WorldScores },
                    { "worldInts", ev.WorldInts },
                    { "oppDraws", rep != null ? rep.OppDraws : br.OppDraws },
                    { "htFired", rep != null ? rep.HtFired : br.HtFired },
                    { "htNegated", rep != null ? rep.HtNegated : br.HtNegated },
                    { "summary", (rep != null && !string.IsNullOrEmpty(rep.Summary)) ? rep.Summary : br.Summary },
                    { "zoneLayout", rep != null ? rep.ZoneLayout : br.ZoneLayout },
                    { "topBosses", rep != null ? rep.TopBosses : br.TopBosses },
                    { "firstFoundMs", rep != null ? rep.FirstFoundMs : br.FirstFoundMs },
                    { "visits", br.Visits },
                    { "t1Plan", t1PlanOut },
                    { "steps", (rep != null && rep.Steps != null) ? rep.Steps : br.Steps }
                });
            }
        }

        List<object> azSamples = null;
        if (done && _exportAzSamples && _azModel != null)
        {
            azSamples = new List<object>();
            var exportEvs = new List<BranchEvSummary>();
            if (rankedEv.Count > 0)
            {
                exportEvs.Add(rankedEv[0]);
                if (rankedEv.Count > 1 && (rankedEv[1].EvInt >= 5.0 || (rankedEv[1].Rep != null && rankedEv[1].Rep.BestInt >= 6)) && rankedEv[1].EvScore >= rankedEv[0].EvScore - 2.5)
                    exportEvs.Add(rankedEv[1]);
            }
            foreach (var ev in exportEvs)
            {
                var br = ev.Br;
                if (_worldCount > 1 && br.Worlds != null && br.Worlds.Length == _worldCount)
                {
                    var sigWorldHits = new Dictionary<string, int>();
                    var sigWorldSum = new Dictionary<string, double>();
                    foreach (var wb in br.Worlds)
                    {
                        if (wb == null || wb.Steps == null || wb.Steps.Count == 0) continue;
                        var seenInW = new HashSet<string>();
                        foreach (var st in wb.Steps)
                        {
                            if (!string.IsNullOrEmpty(st.stateSigBefore) && seenInW.Add(st.stateSigBefore))
                            {
                                int cnt; sigWorldHits.TryGetValue(st.stateSigBefore, out cnt);
                                sigWorldHits[st.stateSigBefore] = cnt + 1;
                                double ws; sigWorldSum.TryGetValue(st.stateSigBefore, out ws);
                                sigWorldSum[st.stateSigBefore] = ws + wb.BestScore;
                            }
                        }
                    }
                    var exportedShared = new HashSet<string>();
                    foreach (var wb in br.Worlds)
                    {
                        if (wb == null || wb.Steps == null || wb.Steps.Count == 0) continue;
                        foreach (var st in wb.Steps)
                        {
                            if (st.azStateBefore == null || st.azLegalKeys == null || st.azLegalKeys.Count == 0) continue;
                            int hits = 1;
                            if (!string.IsNullOrEmpty(st.stateSigBefore)) sigWorldHits.TryGetValue(st.stateSigBefore, out hits);
                            if (hits >= 2)
                            {
                                if (!exportedShared.Add(st.stateSigBefore)) continue;
                                double condEv = sigWorldSum.ContainsKey(st.stateSigBefore) ? (sigWorldSum[st.stateSigBefore] / hits) : ev.EvScore;
                                if (_azModel.FeatureVersion >= 3)
                                {
                                    double swV3 = (wb.IsFtk || condEv >= 16.0) ? 2.0 : (condEv >= 7.0 ? 1.5 : (condEv >= 2.0 ? 1.0 : 0.6));
                                    EmitAzSampleForStep(azSamples, st, condEv / 16.0, swV3);
                                }
                                else
                                {
                                    EmitAzSampleForStep(azSamples, st, condEv / 32.0);
                                }
                            }
                            else
                            {
                                if (_azModel.FeatureVersion >= 3)
                                {
                                    double swV3 = (wb.IsFtk || wb.BestScore >= 16.0) ? 2.0 : (wb.BestScore >= 7.0 ? 1.5 : (wb.BestScore >= 2.0 ? 1.0 : 0.6));
                                    EmitAzSampleForStep(azSamples, st, wb.BestScore / 16.0, swV3);
                                }
                                else
                                {
                                    EmitAzSampleForStep(azSamples, st, wb.BestScore / 32.0);
                                }
                            }
                        }
                    }
                }
                else
                {
                    foreach (var st in br.Steps)
                    {
                        if (_azModel.FeatureVersion >= 3)
                        {
                            double swV3 = (br.IsFtk || br.BestScore >= 16.0) ? 2.0 : (br.BestScore >= 7.0 ? 1.5 : (br.BestScore >= 2.0 ? 1.0 : 0.6));
                            EmitAzSampleForStep(azSamples, st, br.BestScore / 16.0, swV3);
                        }
                        else
                        {
                            EmitAzSampleForStep(azSamples, st, br.BestScore / 32.0);
                        }
                    }
                }
            }
        }

        double hitRate = _ttLookups > 0 ? Math.Round(_ttHits * 100.0 / _ttLookups, 1) : 0.0;
        var payload = new Dictionary<string, object>
        {
            { "type", "snapshot" },
            { "runId", runToken },
            { "done", done },
            { "elapsedMs", _globalSw != null ? _globalSw.ElapsedMilliseconds : 0 },
            { "rollouts", _totalRollouts },
            { "ttEntries", _tt.Count },
            { "ttHitRate", hitRate },
            { "rootBoard", rootBoardObj },
            { "options", topOpts }
        };
        if (azSamples != null) payload["azSamples"] = azSamples;
        lock (_branchLock)
        {
            Console.WriteLine(_ser.Serialize(payload));
            Console.Out.Flush();
        }
    }

    private static void ExecuteSolveRequest(string rootDir, Dictionary<string, object> cfg)
    {
        int runToken = cfg.ContainsKey("runId") ? Convert.ToInt32(cfg["runId"]) : 1;
        bool resetTT = !cfg.ContainsKey("resetTT") || Convert.ToBoolean(cfg["resetTT"]);
        if (_cards.Count == 0 || (cfg.ContainsKey("cardsSubset") && resetTT)) LoadDatabase(rootDir, cfg);
        if (resetTT || _dynamicBosses.Count == 0) LoadDeckProfile(cfg);

        _mainDeckIds  = ((ArrayList)cfg["mainDeck"]).Cast<object>().Select(x => Convert.ToUInt32(x)).ToArray();
        _extraDeckIds = ((ArrayList)cfg["extraDeck"]).Cast<object>().Select(x => Convert.ToUInt32(x)).ToArray();
        _handIds      = ((ArrayList)cfg["hand"]).Cast<object>().Select(x => Convert.ToUInt32(x)).ToArray();

        _maxRolloutDepth = cfg.ContainsKey("maxDepth") ? Convert.ToInt32(cfg["maxDepth"]) : 24;
        int threads = cfg.ContainsKey("threads") ? Convert.ToInt32(cfg["threads"]) : Environment.ProcessorCount;
        int maxMs   = cfg.ContainsKey("maxMs") ? Convert.ToInt32(cfg["maxMs"]) : 45000;
        int baseSeed = cfg.ContainsKey("seed") ? Convert.ToInt32(cfg["seed"]) : (int)(DateTime.UtcNow.Ticks & 0x7fffffff);
        if (cfg.ContainsKey("deckSeeds") && cfg["deckSeeds"] is ArrayList && ((ArrayList)cfg["deckSeeds"]).Count > 0)
        {
            var ds = ((ArrayList)cfg["deckSeeds"]).Cast<object>().Select(x => Convert.ToInt32(x)).ToArray();
            _deckSeeds = ds;
            _worldCount = ds.Length;
        }
        else if (cfg.ContainsKey("deckSeed"))
        {
            _deckSeeds = new int[] { Convert.ToInt32(cfg["deckSeed"]) };
            _worldCount = 1;
        }
        else
        {
            _deckSeeds = new int[] { baseSeed };
            _worldCount = 1;
        }
        _committedMacroSteps = cfg.ContainsKey("committedMacroSteps") ? Convert.ToInt32(cfg["committedMacroSteps"]) : 0;
        if (cfg.ContainsKey("fuwalosDrawTax")) _fuwalosDrawTax = Convert.ToDouble(cfg["fuwalosDrawTax"]);
        _allowTopdeckDraws = cfg.ContainsKey("allowTopdeckDraws") && Convert.ToBoolean(cfg["allowTopdeckDraws"]);
        _exportAzSamples = cfg.ContainsKey("exportAzSamples") && Convert.ToBoolean(cfg["exportAzSamples"]);
        _azCPuct = cfg.ContainsKey("azCPuct") ? Convert.ToDouble(cfg["azCPuct"]) : 1.65;
        LoadAzModelIfNeeded(cfg.ContainsKey("azModelPath") ? Convert.ToString(cfg["azModelPath"]) : null);

        _prefixResponses = new List<byte[]>();
        if (cfg.ContainsKey("prefixResponsesBase64"))
        {
            var pArr = cfg["prefixResponsesBase64"] as ArrayList;
            if (pArr != null) foreach (object s in pArr) _prefixResponses.Add(Convert.FromBase64String(Convert.ToString(s)));
        }
        _arenaPrefix = null;
        if (cfg.ContainsKey("arenaPrefixReplay") && cfg["arenaPrefixReplay"] is Dictionary<string, object>)
        {
            var apd = (Dictionary<string, object>)cfg["arenaPrefixReplay"];
            var ap = new ArenaPrefixCfg();
            if (apd.ContainsKey("p0ExactDeck") && apd["p0ExactDeck"] is ArrayList)
                ap.P0ExactDeck = ((ArrayList)apd["p0ExactDeck"]).Cast<object>().Select(x => Convert.ToUInt32(x)).ToArray();
            if (apd.ContainsKey("p1PublicHand") && apd["p1PublicHand"] is ArrayList)
                ap.P1PublicHand = ((ArrayList)apd["p1PublicHand"]).Cast<object>().Select(x => Convert.ToUInt32(x)).ToArray();
            if (apd.ContainsKey("arenaSeed")) ap.ArenaSeed = Convert.ToUInt64(apd["arenaSeed"]);
            if (apd.ContainsKey("p0PrefixResps") && apd["p0PrefixResps"] is ArrayList)
                foreach (object s in (ArrayList)apd["p0PrefixResps"]) ap.P0Resps.Add(Convert.FromBase64String(Convert.ToString(s)));
            if (apd.ContainsKey("p1ChainActs") && apd["p1ChainActs"] is ArrayList)
                foreach (object o in (ArrayList)apd["p1ChainActs"])
                {
                    var d = o as Dictionary<string, object>;
                    if (d != null) ap.P1ChainActs.Add(Tuple.Create(Convert.ToInt32(d["p0Idx"]), Convert.ToUInt32(d["code"])));
                }
            if (apd.ContainsKey("p1EffYnActs") && apd["p1EffYnActs"] is ArrayList)
                foreach (object o in (ArrayList)apd["p1EffYnActs"])
                {
                    var d = o as Dictionary<string, object>;
                    if (d != null) ap.P1EffYnActs.Add(Tuple.Create(Convert.ToInt32(d["p0Idx"]), Convert.ToUInt32(d["code"]), Convert.ToInt32(d["yn"])));
                }
            if (apd.ContainsKey("p1SubActs") && apd["p1SubActs"] is ArrayList)
                foreach (object o in (ArrayList)apd["p1SubActs"])
                {
                    var d = o as Dictionary<string, object>;
                    if (d != null) ap.P1SubActs.Add(d);
                }
            _arenaPrefix = ap;
        }
        _configuredHts = cfg.ContainsKey("oppHandtraps") ? ParseHtSpecList(cfg["oppHandtraps"] as ArrayList) : new List<OppHtSpec>();
        _worldHts = null;
        if (cfg.ContainsKey("worldHandtraps") && cfg["worldHandtraps"] is ArrayList)
        {
            var whArr = (ArrayList)cfg["worldHandtraps"];
            if (whArr.Count > 0)
            {
                _worldHts = new List<OppHtSpec>[whArr.Count];
                for (int i = 0; i < whArr.Count; i++)
                {
                    _worldHts[i] = ParseHtSpecList(whArr[i] as ArrayList);
                }
                _worldCount = Math.Max(_worldCount, _worldHts.Length);
            }
        }

        bool preserveMotifs = cfg.ContainsKey("preserveMotifs") && Convert.ToBoolean(cfg["preserveMotifs"]);
        var sigIds = new List<uint>(_mainDeckIds.Length + _extraDeckIds.Length);
        sigIds.AddRange(_mainDeckIds);
        sigIds.AddRange(_extraDeckIds);
        sigIds.Sort();
        string deckSig = string.Join(",", sigIds.Select(x => x.ToString()).ToArray());

        if (resetTT)
        {
            _tt.Clear();
            _t2Cache.Clear();
            lock (_frontierLock) { _frontiersByWorld.Clear(); }
            if (!preserveMotifs || deckSig != _lastMotifDeckSig)
            {
                _motifBigrams.Clear();
                _raveStats.Clear();
                _subTargetStats.Clear();
                lock (_chainMotifLock) { _chainMotifsByAnchor.Clear(); }
            }
            _lastMotifDeckSig = deckSig;
            _ttHits = 0;
            _ttLookups = 0;
        }
        _activeMaxMs = maxMs;
        lock (_branchLock) { _bestByFirstAction.Clear(); }
        _totalRollouts = 0;
        Volatile.Write(ref _globalBestScore, 6.0);
        _currentRunToken = runToken;
        _cancelCurrentSolve = false;

        int[] checkpoints = new[] { 1000, 2200, 4500, 8000, 13000, 20000, 30000, 45000 };
        if (cfg.ContainsKey("streamCheckpointsMs"))
        {
            var cArr = cfg["streamCheckpointsMs"] as ArrayList;
            if (cArr != null && cArr.Count > 0) checkpoints = cArr.Cast<object>().Select(x => Convert.ToInt32(x)).ToArray();
        }

        _globalSw = Stopwatch.StartNew();

        DuelTracker rootTr;
        Prompt rootPrompt;
        IntPtr rootDuel = CreateDuelAtPrefix(out rootTr, out rootPrompt);
        BoardState rootBoard = GetBoard(rootDuel);
        OCG_DestroyDuel(rootDuel);

        int rInt, rDraws; double rScore; string rSum; List<string> rZones; List<StepCardInfo> rBosses;
        EvaluateBoard(rootBoard, rootTr, out rInt, out rScore, out rSum, out rZones, out rBosses, out rDraws);

        var rootBoardObj = new Dictionary<string, object>
        {
            { "hand", rootBoard.Hand.Select(c => c.Name).ToList() },
            { "mzone", rZones },
            { "szone", rootBoard.SZone.Select(c => c.Name).ToList() },
            { "gy", rootBoard.GY.Select(c => c.Name).ToList() },
            { "banished", rootBoard.Banished.Select(c => c.Name).ToList() },
            { "extraCount", rootBoard.Extra.Count },
            { "nsUsed", rootTr.NsUsed },
            { "summonCount", rootTr.SummonCount },
            { "currentPhase", rootTr.CurrentPhase == PHASE_DRAW ? "DRAW" : "MAIN1" },
            { "realInt", rInt },
            { "score", Math.Round(rScore, 2) },
            { "summary", rSum },
            { "topBosses", rBosses },
            { "oppDraws", rDraws },
            { "htFired", rootTr.AnyHtFired },
            { "htNegated", rootTr.AnyHtNegated }
        };

        bool hasRootActions =
            (rootPrompt.Type == MSG_SELECT_CHAIN && rootTr.CurrentPhase == PHASE_DRAW && rootPrompt.Chains.Any(c => _drawPhaseQuickPlays.Contains(c.Name))) ||
            (rootPrompt.Type == MSG_SELECT_CHAIN && rootTr.CurrentPhase < PHASE_MAIN1 && rootTr.OppChainedOnCurrentChain && rootPrompt.Chains.Count > 0) ||
            (rootPrompt.Type == MSG_SELECT_CHAIN && rootTr.CurrentPhase < PHASE_MAIN1 && rootPrompt.Chains.Any(c => c.Name == "Verre Magic - Lacrima of Light" || _drawPhaseQuickPlays.Contains(c.Name) || _chainDodgers.Contains(c.Name))) ||
            (rootPrompt.Type == MSG_SELECT_IDLECMD && (
                rootPrompt.SpSummons.Any(c => !_nonComboHandtraps.Contains(c.Name)) ||
                rootPrompt.Activates.Any(c => !_nonComboHandtraps.Contains(c.Name) && !_oppTurnOnlyBossActs.Contains(c.Name) && !(c.Name == "Starjunk Synchron" && c.Loc == LOCATION_GRAVE)) ||
                rootPrompt.Summons.Any(c => !_nonComboHandtraps.Contains(c.Name) || CanNsHandtrapForCombo(rootBoard, c.Code)) ||
                rootPrompt.SSets.Any(c => _settableDisruptions.ContainsKey(c.Name) || _settableComboCards.Contains(c.Name) || c.Name.StartsWith("Maliss", StringComparison.OrdinalIgnoreCase))
            ));

        if (!hasRootActions)
        {
            EmitSnapshot(true, rootBoardObj, runToken);
            return;
        }

        int wcTotal = Math.Max(1, _worldCount);
        var tasks = new Task[threads];
        for (int t = 0; t < threads; t++)
        {
            int tIdx = t;
            int seed = baseSeed + t * 7919;
            tasks[t] = Task.Run(() =>
            {
                var rng = new Random(seed);
                int iter = 0;
                while (!_cancelCurrentSolve && _globalSw.ElapsedMilliseconds < maxMs)
                {
                    int wIdx = (tIdx + iter++) % wcTotal;
                    FrontierEntry fEntry = null;
                    if (_activeMaxMs >= 4000 && _globalSw.ElapsedMilliseconds >= (long)(_activeMaxMs * 0.45) && (iter % 2 == 1))
                        fEntry = PickFrontier(wIdx, rng);
                    try { RunOneRollout(rng, wIdx, fEntry); } catch { }
                }
            });
        }

        int cpIdx = 0;
        while (!_cancelCurrentSolve && _globalSw.ElapsedMilliseconds < maxMs && cpIdx < checkpoints.Length)
        {
            Thread.Sleep(80);
            if (!_cancelCurrentSolve && _globalSw.ElapsedMilliseconds >= checkpoints[cpIdx] && checkpoints[cpIdx] < maxMs)
            {
                EmitSnapshot(false, rootBoardObj, runToken);
                cpIdx++;
            }
        }
        Task.WaitAll(tasks);
        if (!_cancelCurrentSolve) EmitSnapshot(true, rootBoardObj, runToken);
    }

    public static void Main(string[] args)
    {
        if (args.Length < 2) { Console.WriteLine("{\"error\":\"Usage: ocg_live_solver.exe <rootDir> <configJsonPath|--daemon>\"}"); return; }
        SetDllDirectory(@"C:\ProjectIgnis\repositories\delta-bagooska\bin");
        _cbCardReader = OnReadCard; _cbCardReaderDone = OnReadCardDone;
        _cbScriptReader = OnReadScript; _cbLogHandler = OnLog;

        string rootDir = args[0];
        if (args[1] == "--daemon")
        {
            // Persistent Daemon Mode: Transposition Table stays ALIVE in RAM across EVERY step of the duel (0ms spawn overhead!)
            Task activeSolve = null;
            string line;
            while ((line = Console.ReadLine()) != null)
            {
                line = line.Trim();
                if (string.IsNullOrEmpty(line)) continue;
                try
                {
                    var cmd = _ser.Deserialize<Dictionary<string, object>>(line);
                    string action = cmd.ContainsKey("cmd") ? Convert.ToString(cmd["cmd"]) : "solve";
                    if (action == "stop")
                    {
                        _cancelCurrentSolve = true;
                        continue;
                    }
                    if (action == "quit")
                    {
                        _cancelCurrentSolve = true;
                        break;
                    }
                    // Cancel previous solve immediately (<15ms), wait cleanly, and start next search preserving _tt!
                    _cancelCurrentSolve = true;
                    if (activeSolve != null) { try { activeSolve.Wait(2000); } catch { } }
                    var reqCfg = cmd;
                    activeSolve = Task.Run(() => { try { ExecuteSolveRequest(rootDir, reqCfg); } catch { } });
                }
                catch { }
            }
            _cancelCurrentSolve = true;
            if (activeSolve != null) { try { activeSolve.Wait(1500); } catch { } }
            return;
        }

        var cfg = _ser.Deserialize<Dictionary<string, object>>(File.ReadAllText(args[1]));
        ExecuteSolveRequest(rootDir, cfg);
    }
}
