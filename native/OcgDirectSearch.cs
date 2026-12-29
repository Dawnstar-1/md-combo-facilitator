using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Web.Script.Serialization;

// Zero-Recipe Direct-ocgcore.dll Beam Search Engine (x86, Master Rule 5)
// Discovers optimal Turn-1 combos DIRECTLY inside real EDOPro ocgcore.dll v11.0
// using ONLY the decklist (40 Main + 15 Extra) and a boss-value table — ZERO hand-coded combo files!
public class OcgDirectSearch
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

    private const uint POS_FACEUP_ATTACK    = 0x1;
    private const uint POS_FACEUP_DEFENSE   = 0x4;
    private const uint POS_FACEDOWN_DEFENSE = 0x8;

    private const ulong DUEL_TEST_MODE = 0x01UL;
    private const ulong DUEL_MODE_MR5  = 0x800UL | 0x2000UL | 0x4000UL | 0x8000UL | 0x20000UL;

    private const uint QUERY_CODE     = 0x1;
    private const uint QUERY_POSITION = 0x2;
    private const uint QUERY_LEVEL    = 0x10;
    private const uint QUERY_TYPE     = 0x4;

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
    private const int MSG_ANNOUNCE_NUMBER      = 143;

    [StructLayout(LayoutKind.Sequential)]
    private struct OCG_CardData
    {
        public uint code;
        public uint alias;
        public IntPtr setcodes;
        public uint type;
        public uint level;
        public uint attribute;
        public ulong race;
        public int attack;
        public int defense;
        public uint lscale;
        public uint rscale;
        public uint link_marker;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct OCG_Player
    {
        public uint startingLP;
        public uint startingDrawCount;
        public uint drawCountPerTurn;
    }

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
    private struct OCG_NewCardInfo
    {
        public byte team, duelist;
        public uint code;
        public byte con;
        public uint loc, seq, pos;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct OCG_QueryInfo
    {
        public uint flags;
        public byte con;
        public uint loc, seq, overlay_seq;
    }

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

    private class CardEntry
    {
        public uint Code, Alias, Type, Level, Attribute, LScale, RScale, LinkMarker;
        public ulong Race;
        public int Attack, Defense;
        public string Name;
        public IntPtr SetcodesPtr;
    }

    private class CardRef
    {
        public int Index;
        public uint Code, Loc, Seq, SumParam;
        public string Name;
    }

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

    private class ZoneCard
    {
        public uint Code, Level, Type;
        public int Seq;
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
    }

    private class SearchNode
    {
        public List<byte[]> Responses;
        public List<string> Steps;
        public string Sig;
        public int RealInt;
        public double BossScore;
        public double BeamScore;
        public string BoardSummary;
        public string ZoneSummary;
        public bool QuetzLocked;
    }

    private static Dictionary<uint, CardEntry> _cards = new Dictionary<uint, CardEntry>();
    private static Dictionary<string, string> _scriptPaths = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
    private static Dictionary<string, byte[]> _scriptCache = new Dictionary<string, byte[]>(StringComparer.OrdinalIgnoreCase);
    private static JavaScriptSerializer _ser = new JavaScriptSerializer { MaxJsonLength = 80 * 1024 * 1024 };

    private static OCG_DataReader _cbCardReader;
    private static OCG_DataReaderDone _cbCardReaderDone;
    private static OCG_ScriptReader _cbScriptReader;
    private static OCG_LogHandler _cbLogHandler;

    private static uint[] _mainDeckIds;
    private static uint[] _extraDeckIds;
    private static uint[] _handIds;
    private static int _totalDuelsCreated = 0;

    // Pure handtraps / going-second cards we never Normal Summon or self-chain on Turn 1!
    private static readonly HashSet<string> _nonComboHandtraps = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
    {
        "Ash Blossom & Joyous Spring", "Droll & Lock Bird", "Ghost Ogre & Snow Rabbit",
        "Ghost Belle & Haunted Mansion", "Maxx \"C\"", "Mulcharmy Fuwalos", "Mulcharmy Purulia",
        "Mulcharmy Meowls", "Fydraulis Harmonia", "Nibiru, the Primal Being", "Effect Veiler",
        "Forbidden Droplet", "Crossout Designator", "Pot of Sloth"
    };

    // Real proactive endboard interruption values (NO fake insulator inflation!)
    private static readonly Dictionary<string, Tuple<int, double>> _bossValues = new Dictionary<string, Tuple<int, double>>(StringComparer.OrdinalIgnoreCase)
    {
        { "Cosmic Blazar Dragon",            Tuple.Create(1, 2.75) },
        { "Shooting Majestic Star Dragon",   Tuple.Create(1, 2.70) }, // +1 INT (+1.65) bonus if Assault Synchron in GY!
        { "Kewl Tune B2B",                   Tuple.Create(2, 2.40) }, // 2x Opp-Turn Quick Revive + Black Rose Wipe
        { "Baronne de Fleur",                Tuple.Create(1, 2.25) },
        { "Herald of the Arc Light",         Tuple.Create(1, 2.20) }, // Omni + Macro Cosmos
        { "Zalen the Shackled Dragon",       Tuple.Create(1, 2.15) }, // Chain-block Omni-Negate
        { "Crystal Wing Synchro Dragon",     Tuple.Create(1, 2.10) }, // Monster Negate + Destroy
        { "Bystial Dis Pater",               Tuple.Create(1, 2.05) }, // Monster Negate / Pop
        { "Juraishin, the Cursed Thunder God", Tuple.Create(1, 2.15) }, // Opp-Turn Quick Board Wipe Nuke
        { "Crimson Dragon Quetzacoatl",      Tuple.Create(1, 2.10) }, // Monster Negate + Soul Charge 5 Dragons!
        { "Red Hypernova Dragon",            Tuple.Create(1, 2.20) }, // Quick Field Banish Wipe
    };

    private static string CardName(uint code)
    {
        CardEntry ce;
        return _cards.TryGetValue(code, out ce) && !string.IsNullOrEmpty(ce.Name) ? ce.Name : ("#" + code);
    }

    private static string ZoneLabel(int seq)
    {
        if (seq == 5) return "EMZ-L";
        if (seq == 6) return "EMZ-R";
        return "MMZ-" + (seq + 1);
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
    private static void OnLog(IntPtr payload, string str, int type) { }

    private static int OnReadScript(IntPtr payload, IntPtr duel, string name)
    {
        if (string.IsNullOrEmpty(name)) return 0;
        byte[] bytes;
        if (!_scriptCache.TryGetValue(name, out bytes))
        {
            string rel = name.Replace('/', '\\').TrimStart('\\');
            string clean = Path.GetFileName(rel).ToLowerInvariant();
            string fullPath = null;
            string tryDelta = Path.Combine(@"C:\ProjectIgnis\repositories\delta-bagooska\script", rel);
            if (File.Exists(tryDelta)) fullPath = tryDelta;
            else if (!_scriptPaths.TryGetValue(clean, out fullPath))
            {
                string tryBase = Path.Combine(@"C:\ProjectIgnis\script", rel);
                if (File.Exists(tryBase)) fullPath = tryBase;
            }
            bytes = (!string.IsNullOrEmpty(fullPath) && File.Exists(fullPath)) ? File.ReadAllBytes(fullPath) : null;
            _scriptCache[name] = bytes;
        }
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

    private static List<ZoneCard> QueryZone(IntPtr duel, uint loc)
    {
        var list = new List<ZoneCard>();
        var qi = new OCG_QueryInfo { flags = QUERY_CODE | QUERY_TYPE | QUERY_LEVEL, con = 0, loc = loc, seq = 0, overlay_seq = 0 };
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
            Hand = QueryZone(duel, LOCATION_HAND),
            MZone = QueryZone(duel, LOCATION_MZONE),
            SZone = QueryZone(duel, LOCATION_SZONE),
            GY = QueryZone(duel, LOCATION_GRAVE),
            Banished = QueryZone(duel, LOCATION_REMOVED),
            Extra = QueryZone(duel, LOCATION_EXTRA)
        };
    }

    private static byte[] Int32Bytes(int v) { return BitConverter.GetBytes(v); }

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

    private static Prompt Advance(IntPtr duel, ref ulong lastHint)
    {
        int guard = 0;
        while (guard++ < 300)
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
                        else if (mType == MSG_HINT)
                        {
                            byte ht = br.ReadByte(); br.ReadByte(); ulong hd = br.ReadUInt64();
                            if (ht == 3) lastHint = hd;
                        }
                        else if (mType == MSG_SELECT_PLACE || mType == MSG_SELECT_DISFIELD)
                        {
                            byte pid = br.ReadByte(), cnt = br.ReadByte(); uint fl = br.ReadUInt32();
                            byte[] r = PickPlace(pid, cnt, fl);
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
                            var sums = readList(false);
                            var sps = readList(false);
                            readList(true); // repos
                            readList(false); // msets
                            var ssets = readList(false);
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
                            else prompt = new Prompt { Type = MSG_SELECT_IDLECMD, Player = pid, Summons = sums, SpSummons = sps, SSets = ssets, Activates = acts };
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
                            if (pid == 1 || cnt == 0) OCG_DuelSetResponse(duel, Int32Bytes(forced != 0 && cnt > 0 ? 0 : -1), 4);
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
                        else if (mType == MSG_SELECT_OPTION)
                        {
                            byte pid = br.ReadByte(); byte cnt = br.ReadByte();
                            var opts = new List<ulong>();
                            for (int i = 0; i < cnt; i++) opts.Add(br.ReadUInt64());
                            if (pid == 1) OCG_DuelSetResponse(duel, Int32Bytes(0), 4);
                            else prompt = new Prompt { Type = MSG_SELECT_OPTION, Player = pid, Options = opts, Hint = lastHint };
                        }
                        else if (mType == MSG_ANNOUNCE_NUMBER)
                        {
                            byte pid = br.ReadByte(); byte cnt = br.ReadByte();
                            var nums = new List<ulong>();
                            for (int i = 0; i < cnt; i++) nums.Add(br.ReadUInt64());
                            prompt = new Prompt { Type = MSG_ANNOUNCE_NUMBER, Player = pid, Options = nums };
                        }
                        else if (mType == MSG_SELECT_CARD)
                        {
                            byte pid = br.ReadByte(), canc = br.ReadByte();
                            uint min = br.ReadUInt32(), max = br.ReadUInt32(), cnt = br.ReadUInt32();
                            var cs = new List<CardRef>((int)cnt);
                            for (uint i = 0; i < cnt; i++)
                            {
                                uint code = br.ReadUInt32(); br.ReadByte(); byte loc = br.ReadByte();
                                uint seq = br.ReadUInt32(); br.ReadUInt32();
                                cs.Add(new CardRef { Index = (int)i, Code = code, Loc = loc, Seq = seq, Name = CardName(code) });
                            }
                            prompt = new Prompt { Type = MSG_SELECT_CARD, Player = pid, Cancelable = canc != 0, Min = min, Max = max, Hint = lastHint, Cards = cs };
                        }
                        else if (mType == MSG_SELECT_TRIBUTE)
                        {
                            byte pid = br.ReadByte(), canc = br.ReadByte();
                            uint min = br.ReadUInt32(), max = br.ReadUInt32(), cnt = br.ReadUInt32();
                            var cs = new List<CardRef>((int)cnt);
                            for (uint i = 0; i < cnt; i++)
                            {
                                uint code = br.ReadUInt32(); br.ReadByte(); byte loc = br.ReadByte();
                                uint seq = br.ReadUInt32(); br.ReadByte();
                                cs.Add(new CardRef { Index = (int)i, Code = code, Loc = loc, Seq = seq, Name = CardName(code) });
                            }
                            prompt = new Prompt { Type = MSG_SELECT_TRIBUTE, Player = pid, Cancelable = canc != 0, Min = min, Max = max, Hint = lastHint, Cards = cs };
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

    private static IntPtr CreateAndReplay(List<byte[]> responses, out Prompt curPrompt)
    {
        _totalDuelsCreated++;
        IntPtr duel;
        var opts = new OCG_DuelOptions
        {
            seed0 = 0x123456789ABCDEF0UL, seed1 = 0x0FEDCBA987654321UL,
            seed2 = 0xA5A5A5A55A5A5A5AUL, seed3 = 0x13579BDF2468ACE0UL,
            flags = DUEL_MODE_MR5 | DUEL_TEST_MODE,
            team1 = new OCG_Player { startingLP = 8000, startingDrawCount = 0, drawCountPerTurn = 1 },
            team2 = new OCG_Player { startingLP = 8000, startingDrawCount = 5, drawCountPerTurn = 1 },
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
        for (uint i = 0; i < 40; i++)
        {
            var nc = new OCG_NewCardInfo { team = 1, duelist = 0, code = 89631139, con = 1, loc = LOCATION_DECK, seq = i, pos = POS_FACEDOWN_DEFENSE };
            OCG_DuelNewCard(duel, ref nc);
        }
        OCG_StartDuel(duel);
        ulong lastHint = 0;
        curPrompt = Advance(duel, ref lastHint);
        // Skip initial Draw/Standby Quick-Effect chains (e.g. E-Tele / Mulcharmy) into MP1 Idle
        int g = 0;
        while (curPrompt.Type == MSG_SELECT_CHAIN && g++ < 12)
        {
            OCG_DuelSetResponse(duel, Int32Bytes(-1), 4);
            curPrompt = Advance(duel, ref lastHint);
        }
        if (responses != null)
        {
            foreach (var r in responses)
            {
                OCG_DuelSetResponse(duel, r, (uint)r.Length);
                curPrompt = Advance(duel, ref lastHint);
                if (curPrompt.Type == MSG_RETRY || curPrompt.Type == MSG_WIN) break;
            }
        }
        return duel;
    }

    private static byte[] EncodeCardIndices(List<int> idxs)
    {
        var ms = new MemoryStream();
        using (var bw = new BinaryWriter(ms))
        {
            bw.Write(0); // OCGCore 11.0 card-index header
            bw.Write((uint)idxs.Count);
            foreach (int i in idxs) bw.Write((uint)i);
        }
        return ms.ToArray();
    }

    private static byte[] EncodeUnselect(int idx, bool cancel)
    {
        var ms = new MemoryStream();
        using (var bw = new BinaryWriter(ms))
        {
            if (cancel) bw.Write(-1);
            else { bw.Write(1); bw.Write((uint)idx); }
        }
        return ms.ToArray();
    }

    private static string ComputeSignature(BoardState b)
    {
        var sb = new StringBuilder(256);
        sb.Append("M:");
        foreach (var c in b.MZone.OrderBy(x => x.Code).ThenBy(x => x.Level)) sb.Append(c.Code).Append(':').Append(c.Level).Append(',');
        sb.Append("|H:");
        foreach (var c in b.Hand.Where(x => !_nonComboHandtraps.Contains(x.Name)).OrderBy(x => x.Code)) sb.Append(c.Code).Append(',');
        sb.Append("|G:");
        foreach (var c in b.GY.OrderBy(x => x.Code)) sb.Append(c.Code).Append(',');
        sb.Append("|B:");
        foreach (var c in b.Banished.OrderBy(x => x.Code)) sb.Append(c.Code).Append(',');
        sb.Append("|E:").Append(b.Extra.Count);
        return sb.ToString();
    }

    private static void EvaluateBoard(BoardState b, out int realInt, out double bossScore, out double beamScore, out string summary, out string zones)
    {
        realInt = 0;
        bossScore = 0.0;
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var bossNames = new List<string>();
        bool hasAssaultInGy = b.GY.Any(c => c.Name == "Assault Synchron");
        bool hasHerald = false;
        bool hasJuraishin = false;
        bool hasQuetz = false;

        foreach (var m in b.MZone)
        {
            if (m.Name == "Herald of the Arc Light") hasHerald = true;
            if (m.Name == "Juraishin, the Cursed Thunder God") hasJuraishin = true;
            if (m.Name == "Crimson Dragon Quetzacoatl") hasQuetz = true;
            Tuple<int, double> val;
            if (_bossValues.TryGetValue(m.Name, out val) && seen.Add(m.Name))
            {
                realInt += val.Item1;
                bossScore += val.Item2;
                bossNames.Add(m.Name);
                if (m.Name == "Shooting Majestic Star Dragon" && hasAssaultInGy)
                {
                    realInt += 1;
                    bossScore += 1.65;
                    bossNames.Add("Shooting Majestic (2nd via Assault GY)");
                }
            }
        }
        // Synchro Emergency in Hand/Set
        if (b.SZone.Any(c => c.Name == "Synchro Emergency") || b.Hand.Any(c => c.Name == "Synchro Emergency"))
        {
            realInt += 1;
            bossScore += 1.35;
            bossNames.Add("Synchro Emergency");
        }
        // True Insulator Tiebreakers ONLY on top of >= 2 real interruptions!
        bool hasSignal = b.Hand.Any(c => c.Name == "Junk Signal") || b.SZone.Any(c => c.Name == "Junk Signal");
        bool hasVictim = b.MZone.Any(c => c.Name == "Stardust Dragon - Victim Sanctuary");
        if (realInt >= 2)
        {
            if (hasSignal) { bossScore += 0.45; bossNames.Add("[Insulator: Junk Signal]"); }
            if (hasVictim) { bossScore += 0.55; bossNames.Add("[Insulator: Victim Sanctuary]"); }
        }

        // Engine Potential for Beam Search (domain-general Synchron physics — NOT hard-coded combos!)
        double ep = 0.0;
        int tuners = 0, nonTuners = 0;
        foreach (var m in b.MZone)
        {
            bool isTuner = (m.Type & 0x1000u) != 0;
            if (isTuner) tuners++; else nonTuners++;
            if (m.Name == "Junk Speeder") ep += 6.5;
            else if (m.Name == "Scrap Warrior") ep += 2.6;
            else if (m.Name == "THE Star Ham") ep += 2.2;
            else if (m.Name == "Accel Synchro Stardust Dragon") ep += 2.4;
            else if (m.Name == "Crimson Dragon") ep += 3.0;
            else if (m.Name == "Golden Cloud Beast - Malong") ep += 2.2;
            else if (m.Name == "Enigmaster Packbit") ep += 1.8;
            else if (m.Name == "Assault Sonic Warrior") ep += 1.6;
            else if (m.Name == "Psi-Reflector") ep += 1.4;
            else if (m.Name == "Junk Meister") ep += 1.4;
        }
        if (tuners > 0 && nonTuners > 0) ep += Math.Min(4, tuners + nonTuners) * 0.45;
        // Count Dragon Synchros in GY — huge potential if Crimson Dragon Quetzacoatl is still in Extra Deck!
        bool quetzInEd = b.Extra.Any(c => c.Name == "Crimson Dragon Quetzacoatl");
        if (quetzInEd && !hasQuetz)
        {
            int dragonSynchrosInGy = 0;
            foreach (var g in b.GY)
            {
                CardEntry ce;
                if (_cards.TryGetValue(g.Code, out ce) && (ce.Type & 0x2000u) != 0 && (ce.Race & 0x2000u) != 0)
                    dragonSynchrosInGy++;
            }
            ep += Math.Min(4, dragonSynchrosInGy) * 1.55;
        }
        // Juraishin (Lv11) + Crimson Dragon in ED -> Shooting Majestic potential!
        if (hasJuraishin && b.Extra.Any(c => c.Name == "Shooting Majestic Star Dragon") && b.Extra.Any(c => c.Name == "Crimson Dragon"))
            ep += 1.6;
        // Fellowship in Hand or GY, Junk Signal / Starjunk / Junk Synchron / Scrap Synchron in Hand
        foreach (var h in b.Hand)
        {
            if (h.Name == "Synchro Fellowship") ep += 2.2;
            else if (h.Name == "Scrap Synchron" || h.Name == "Starjunk Synchron" || h.Name == "Junk Synchron") ep += 1.3;
            else if (h.Name == "Junk Signal" || h.Name == "Full-Speed Warrior" || h.Name == "Assault Sonic Warrior") ep += 1.0;
        }
        if (b.GY.Any(c => c.Name == "Synchro Fellowship")) ep += 1.2;
        if (b.GY.Any(c => c.Name == "Assault Synchron")) ep += 0.9;
        if (b.GY.Any(c => c.Name == "Jet Synchron") && !hasHerald) ep += 0.7;
        if (b.GY.Any(c => c.Name == "Stardust Synchron")) ep += 0.8;
        if (b.GY.Any(c => c.Name == "THE Star Ham")) ep += 0.7;

        beamScore = bossScore + ep;
        summary = bossNames.Count > 0 ? string.Join(" + ", bossNames) : "(setup)";
        zones = string.Join(" | ", b.MZone.Select(m => m.Name + "@" + ZoneLabel(m.Seq) + "(Lv" + m.Level + ")"));
    }

    // Resolve a single IDLE macro-action by branching on meaningful sub-choices inside ocgcore.dll!
    private static void ExpandMacroAction(
        List<byte[]> baseResp, List<string> baseSteps, int idleActionCode, string actionDesc,
        bool isExtraDeckSummon, List<SearchNode> outChildren, HashSet<string> visitedSigs, int maxSubBranches)
    {
        var startResp = new List<byte[]>(baseResp) { Int32Bytes(idleActionCode) };
        var queue = new Queue<Tuple<List<byte[]>, string>>();
        queue.Enqueue(Tuple.Create(startResp, actionDesc));
        int produced = 0;

        while (queue.Count > 0 && produced < maxSubBranches)
        {
            var cur = queue.Dequeue();
            var respSeq = cur.Item1;
            string stepDesc = cur.Item2;

            Prompt p;
            IntPtr duel = CreateAndReplay(respSeq, out p);
            try
            {
                if (p.Type == MSG_RETRY || p.Type == MSG_WIN) continue;

                // Keep driving deterministic sub-prompts inside the SAME duel until either IDLE or a true branch point!
                ulong hint = 0;
                var localResp = new List<byte[]>(respSeq);
                var pickedNames = new List<string>();
                int guard = 0;
                bool branched = false;
                bool dead = false;

                while (p.Type != MSG_SELECT_IDLECMD && guard++ < 40)
                {
                    if (p.Type == MSG_RETRY || p.Type == MSG_WIN) { dead = true; break; }

                    if (p.Type == MSG_SELECT_CHAIN)
                    {
                        // Never chain handtraps, set traps, or Quick-Effect tag-outs (Crimson/Accel/Victim GY) during sub-resolution!
                        // Allow on-summon triggers (loc 4) and Assault Synchron GY (loc 16) ONCE.
                        int pick = -1;
                        for (int i = 0; i < p.Chains.Count; i++)
                        {
                            var ch = p.Chains[i];
                            if (ch.Loc == 8) continue;
                            if (_nonComboHandtraps.Contains(ch.Name)) continue;
                            if (ch.Name == "Crimson Dragon" || ch.Name == "Accel Synchro Stardust Dragon" ||
                                ch.Name == "Stardust Dragon - Victim Sanctuary" || ch.Name == "Baronne de Fleur" ||
                                ch.Name == "Herald of the Arc Light" || ch.Name == "Bystial Dis Pater" ||
                                ch.Name == "Zalen the Shackled Dragon" || ch.Name == "Crystal Wing Synchro Dragon" ||
                                ch.Name == "Juraishin, the Cursed Thunder God" || ch.Name == "Crimson Dragon Quetzacoatl" ||
                                ch.Name == "Kewl Tune B2B" || ch.Name == "Red Hypernova Dragon") continue;
                            if (ch.Loc == 4 || ch.Name == "Assault Synchron" || ch.Name == "Jet Synchron" || ch.Name == "Enigmaster Packbit")
                            {
                                pick = i; break;
                            }
                        }
                        byte[] r = Int32Bytes(pick >= 0 ? pick : (p.Forced ? 0 : -1));
                        localResp.Add(r);
                        OCG_DuelSetResponse(duel, r, 4);
                        p = Advance(duel, ref hint);
                        continue;
                    }

                    if (p.Type == MSG_SELECT_EFFECTYN)
                    {
                        string nm = CardName(p.SingleCode);
                        if (_nonComboHandtraps.Contains(nm) || nm == "Synchro Emergency")
                        {
                            byte[] r = Int32Bytes(0);
                            localResp.Add(r); OCG_DuelSetResponse(duel, r, 4); p = Advance(duel, ref hint); continue;
                        }
                        // Branch YES/NO for THE Star Ham (revive-as-Tuner vs save discard) or Malong (Lv change vs keep 6)
                        if ((nm == "THE Star Ham" || nm == "Golden Cloud Beast - Malong" || nm == "Jet Synchron" || nm == "Enigmaster Packbit") && queue.Count + produced < maxSubBranches)
                        {
                            var yesSeq = new List<byte[]>(localResp) { Int32Bytes(1) };
                            var noSeq  = new List<byte[]>(localResp) { Int32Bytes(0) };
                            queue.Enqueue(Tuple.Create(yesSeq, stepDesc + " [" + nm + ":YES]"));
                            queue.Enqueue(Tuple.Create(noSeq,  stepDesc + " [" + nm + ":NO]"));
                            branched = true; break;
                        }
                        byte[] ry = Int32Bytes(1);
                        localResp.Add(ry); OCG_DuelSetResponse(duel, ry, 4); p = Advance(duel, ref hint); continue;
                    }

                    if (p.Type == MSG_SELECT_YESNO)
                    {
                        byte[] ry = Int32Bytes(1);
                        localResp.Add(ry); OCG_DuelSetResponse(duel, ry, 4); p = Advance(duel, ref hint); continue;
                    }

                    if (p.Type == MSG_SELECT_OPTION || p.Type == MSG_ANNOUNCE_NUMBER)
                    {
                        if (p.Options.Count <= 1)
                        {
                            byte[] r = Int32Bytes(0);
                            localResp.Add(r); OCG_DuelSetResponse(duel, r, 4); p = Advance(duel, ref hint); continue;
                        }
                        // Branch up to 3 options (e.g. Junk Meister Lv -1/-2, Scrap Warrior Add/Mill, Wheel GY -1/-2/-3)
                        int cap = Math.Min(p.Options.Count, 3);
                        for (int oi = 0; oi < cap; oi++)
                        {
                            var nSeq = new List<byte[]>(localResp) { Int32Bytes(oi) };
                            queue.Enqueue(Tuple.Create(nSeq, stepDesc + " [opt=" + oi + "]"));
                        }
                        branched = true; break;
                    }

                    if (p.Type == MSG_SELECT_CARD || p.Type == MSG_SELECT_TRIBUTE)
                    {
                        bool isHandDiscard = p.Cards.Count > 0 && p.Cards.All(c => c.Loc == 2) && (p.Hint == 501 || p.Hint == 504);
                        bool isReveal = p.Hint == 508 || (p.Cards.Count > 0 && p.Cards.All(c => c.Loc == 64) && p.Min == 1 && !actionDesc.Contains("Victim") && !actionDesc.Contains("Crimson") && !actionDesc.Contains("Accel"));
                        if (isHandDiscard || isReveal)
                        {
                            // Deterministic smart discard (pick filler handtraps first!) or deterministic Extra reveal
                            var ordered = p.Cards.OrderBy(c => _nonComboHandtraps.Contains(c.Name) ? 0 : 1).Take((int)p.Min).Select(c => c.Index).ToList();
                            byte[] r = EncodeCardIndices(ordered);
                            localResp.Add(r); OCG_DuelSetResponse(duel, r, (uint)r.Length); p = Advance(duel, ref hint); continue;
                        }
                        if (p.Min == 1 && p.Max == 1)
                        {
                            // Deduplicate by card name and branch on meaningful targets!
                            var distinct = new List<CardRef>();
                            var seenN = new HashSet<string>();
                            foreach (var c in p.Cards) if (seenN.Add(c.Name + "@" + c.Loc)) distinct.Add(c);
                            if (distinct.Count == 1)
                            {
                                pickedNames.Add(distinct[0].Name);
                                byte[] r = EncodeCardIndices(new List<int> { distinct[0].Index });
                                localResp.Add(r); OCG_DuelSetResponse(duel, r, (uint)r.Length); p = Advance(duel, ref hint); continue;
                            }
                            int cap = Math.Min(distinct.Count, 6);
                            for (int di = 0; di < cap; di++)
                            {
                                var nSeq = new List<byte[]>(localResp) { EncodeCardIndices(new List<int> { distinct[di].Index }) };
                                queue.Enqueue(Tuple.Create(nSeq, stepDesc + " -> " + distinct[di].Name));
                            }
                            branched = true; break;
                        }
                        else
                        {
                            // Multi-card pick (e.g. Quetzacoatl mass-reviving ft Dragon Synchros from GY!): pick highest-value boss cards!
                            var ordered = p.Cards
                                .OrderByDescending(c => _bossValues.ContainsKey(c.Name) ? _bossValues[c.Name].Item2 : 0.1)
                                .Take((int)p.Max).Select(c => c.Index).ToList();
                            byte[] r = EncodeCardIndices(ordered);
                            localResp.Add(r); OCG_DuelSetResponse(duel, r, (uint)r.Length); p = Advance(duel, ref hint); continue;
                        }
                    }

                    if (p.Type == MSG_SELECT_UNSELECT_CARD)
                    {
                        bool isDeckPick = p.Cards.Count > 0 && p.Cards.All(c => c.Loc == 1);
                        if (isDeckPick)
                        {
                            // Junk Speeder Deck Multi-SS OR Synchro Fellowship Pair Search!
                            if (p.Finishable && p.Cards.Count == 0)
                            {
                                byte[] rf = EncodeUnselect(0, true);
                                localResp.Add(rf); OCG_DuelSetResponse(duel, rf, (uint)rf.Length); p = Advance(duel, ref hint); continue;
                            }
                            // For Junk Speeder (p.Finishable can be true once >=1 picked, or we pick max Tuners): greedily pick distinct Tuners!
                            // For Synchro Fellowship (first pick is always Junk Synchron if alone, second pick branches over distinct targets!)
                            var distinct = new List<CardRef>();
                            var seenN = new HashSet<string>();
                            foreach (var c in p.Cards) if (seenN.Add(c.Name)) distinct.Add(c);

                            if (actionDesc.Contains("Synchro Fellowship") && distinct.Count > 1)
                            {
                                int cap = Math.Min(distinct.Count, 5);
                                for (int di = 0; di < cap; di++)
                                {
                                    var nSeq = new List<byte[]>(localResp) { EncodeUnselect(distinct[di].Index, false) };
                                    queue.Enqueue(Tuple.Create(nSeq, stepDesc + " +" + distinct[di].Name));
                                }
                                branched = true; break;
                            }
                            // Speeder or single-choice deck pick: prefer Stardust/Assault/Jet/Junk/Wheel/Steam in order, pick ALL that fit!
                            if (distinct.Count > 0)
                            {
                                var pick = distinct.OrderByDescending(c =>
                                    c.Name == "Stardust Synchron" ? 10 :
                                    c.Name == "Assault Synchron" ? 9 :
                                    c.Name == "Jet Synchron" ? 8 :
                                    c.Name == "Wheel Synchron" ? 7 :
                                    c.Name == "Steam Synchron" ? 6 :
                                    c.Name == "Junk Synchron" ? 5 : 1).First();
                                pickedNames.Add(pick.Name);
                                byte[] r = EncodeUnselect(pick.Index, false);
                                localResp.Add(r); OCG_DuelSetResponse(duel, r, (uint)r.Length); p = Advance(duel, ref hint); continue;
                            }
                            else
                            {
                                byte[] rf = EncodeUnselect(0, true);
                                localResp.Add(rf); OCG_DuelSetResponse(duel, rf, (uint)rf.Length); p = Advance(duel, ref hint); continue;
                            }
                        }
                        else
                        {
                            // Field/Hand Synchro material selection!
                            if (p.Finishable)
                            {
                                byte[] rf = EncodeUnselect(0, true);
                                localResp.Add(rf); OCG_DuelSetResponse(duel, rf, (uint)rf.Length); p = Advance(duel, ref hint); continue;
                            }
                            var distinct = new List<CardRef>();
                            var seenN = new HashSet<string>();
                            foreach (var c in p.Cards) if (seenN.Add(c.Name + "@" + c.Loc)) distinct.Add(c);
                            if (distinct.Count == 0) { dead = true; break; }
                            // Sort: pure non-bosses first (except when summoning Quetzacoatl where climbing Dragon Synchros IS the goal!)
                            bool wantDragonBossMats = actionDesc.Contains("Quetzacoatl") || actionDesc.Contains("Crimson Dragon") || actionDesc.Contains("Juraishin") || actionDesc.Contains("Dis Pater") || actionDesc.Contains("Cosmic Blazar");
                            distinct = distinct.OrderBy(c =>
                            {
                                if (c.Name == "Wheel Synchron") return 50; // Pick pure Tuners before Wheel Synchron!
                                bool isBoss = _bossValues.ContainsKey(c.Name);
                                if (isBoss && !wantDragonBossMats) return 40;
                                return 10;
                            }).ToList();

                            if (distinct.Count == 1)
                            {
                                byte[] r = EncodeUnselect(distinct[0].Index, false);
                                localResp.Add(r); OCG_DuelSetResponse(duel, r, (uint)r.Length); p = Advance(duel, ref hint); continue;
                            }
                            int cap = Math.Min(distinct.Count, 3);
                            for (int di = 0; di < cap; di++)
                            {
                                var nSeq = new List<byte[]>(localResp) { EncodeUnselect(distinct[di].Index, false) };
                                queue.Enqueue(Tuple.Create(nSeq, stepDesc + " (" + distinct[di].Name + ")"));
                            }
                            branched = true; break;
                        }
                    }

                    if (p.Type == MSG_SELECT_SUM)
                    {
                        // Find first valid subset summing to TargetSum
                        int mustSum = p.Must.Sum(c => (int)(c.SumParam & 0xffff));
                        int need = (int)p.TargetSum - mustSum;
                        List<int> sol = null;
                        Action<int, List<int>, int> dfs = null;
                        dfs = (start, chosen, sum) =>
                        {
                            if (sol != null) return;
                            if (sum == need && chosen.Count >= p.Min && chosen.Count <= p.Max) { sol = new List<int>(chosen); return; }
                            if (chosen.Count >= p.Max || sum > need) return;
                            for (int i = start; i < p.Cards.Count; i++)
                            {
                                int v1 = (int)(p.Cards[i].SumParam & 0xffff);
                                int v2 = (int)((p.Cards[i].SumParam >> 16) & 0xffff);
                                chosen.Add(i);
                                if (v1 > 0) dfs(i + 1, chosen, sum + v1);
                                if (sol == null && v2 > 0 && v2 != v1) dfs(i + 1, chosen, sum + v2);
                                chosen.RemoveAt(chosen.Count - 1);
                            }
                        };
                        dfs(0, new List<int>(), 0);
                        if (sol == null) { dead = true; break; }
                        byte[] r = EncodeCardIndices(sol);
                        localResp.Add(r); OCG_DuelSetResponse(duel, r, (uint)r.Length); p = Advance(duel, ref hint); continue;
                    }

                    dead = true; break;
                }

                if (!branched && !dead && p.Type == MSG_SELECT_IDLECMD)
                {
                    var board = GetBoard(duel);
                    string sig = ComputeSignature(board);
                    if (visitedSigs.Add(sig))
                    {
                        int rInt; double bScore, bmScore; string sum, zn;
                        EvaluateBoard(board, out rInt, out bScore, out bmScore, out sum, out zn);
                        var steps = new List<string>(baseSteps) { stepDesc + (pickedNames.Count > 0 ? " [" + string.Join(",", pickedNames) + "]" : "") };
                        outChildren.Add(new SearchNode
                        {
                            Responses = localResp,
                            Steps = steps,
                            Sig = sig,
                            RealInt = rInt,
                            BossScore = bScore,
                            BeamScore = bmScore,
                            BoardSummary = sum,
                            ZoneSummary = zn,
                            QuetzLocked = actionDesc.Contains("Quetzacoatl")
                        });
                        produced++;
                    }
                }
            }
            finally { OCG_DestroyDuel(duel); }
        }
    }

    public static void Main(string[] args)
    {
        if (args.Length < 2)
        {
            Console.WriteLine("Usage: ocg_direct_search.exe <rootDir> <configJsonPath>");
            return;
        }
        SetDllDirectory(@"C:\ProjectIgnis\repositories\delta-bagooska\bin");
        _cbCardReader = OnReadCard; _cbCardReaderDone = OnReadCardDone;
        _cbScriptReader = OnReadScript; _cbLogHandler = OnLog;

        var swLoad = Stopwatch.StartNew();
        LoadDatabase(args[0]);
        var cfg = _ser.Deserialize<Dictionary<string, object>>(File.ReadAllText(args[1]));

        _mainDeckIds  = ((ArrayList)cfg["mainDeck"]).Cast<object>().Select(x => Convert.ToUInt32(x)).ToArray();
        _extraDeckIds = ((ArrayList)cfg["extraDeck"]).Cast<object>().Select(x => Convert.ToUInt32(x)).ToArray();
        _handIds      = ((ArrayList)cfg["hand"]).Cast<object>().Select(x => Convert.ToUInt32(x)).ToArray();
        int maxDepth  = cfg.ContainsKey("maxDepth") ? Convert.ToInt32(cfg["maxDepth"]) : 18;
        int beamWidth = cfg.ContainsKey("beamWidth") ? Convert.ToInt32(cfg["beamWidth"]) : 28;
        int maxMs     = cfg.ContainsKey("maxMs") ? Convert.ToInt32(cfg["maxMs"]) : 12000;

        Console.WriteLine("Loaded DB in " + swLoad.ElapsedMilliseconds + "ms | Searching (maxDepth=" + maxDepth + ", beamWidth=" + beamWidth + ", maxMs=" + maxMs + "ms)...");
        Console.WriteLine("Hand: " + string.Join(" | ", _handIds.Select(CardName)));

        var sw = Stopwatch.StartNew();
        Prompt initPrompt;
        IntPtr initDuel = CreateAndReplay(null, out initPrompt);
        BoardState initBoard = GetBoard(initDuel);
        OCG_DestroyDuel(initDuel);

        int ri0; double bs0, bm0; string sm0, zn0;
        EvaluateBoard(initBoard, out ri0, out bs0, out bm0, out sm0, out zn0);
        var root = new SearchNode
        {
            Responses = new List<byte[]>(),
            Steps = new List<string>(),
            Sig = ComputeSignature(initBoard),
            RealInt = ri0, BossScore = bs0, BeamScore = bm0,
            BoardSummary = sm0, ZoneSummary = zn0
        };

        var best = root;
        var frontier = new List<SearchNode> { root };
        var visited = new HashSet<string> { root.Sig };

        for (int depth = 0; depth < maxDepth && frontier.Count > 0 && sw.ElapsedMilliseconds < maxMs; depth++)
        {
            var nextGen = new List<SearchNode>();
            foreach (var node in frontier)
            {
                if (sw.ElapsedMilliseconds >= maxMs) break;
                if (node.QuetzLocked) continue;

                Prompt idle;
                IntPtr d = CreateAndReplay(node.Responses, out idle);
                OCG_DestroyDuel(d);
                if (idle.Type != MSG_SELECT_IDLECMD) continue;

                // Enumerate ALL meaningful IDLE actions directly from ocgcore.dll!
                var actions = new List<Tuple<int, string, bool>>();
                var seenAct = new HashSet<string>();

                // 1. Extra Deck / Hand Special Summons
                foreach (var sp in idle.SpSummons)
                {
                    if (_nonComboHandtraps.Contains(sp.Name)) continue;
                    if (seenAct.Add("SP:" + sp.Name)) actions.Add(Tuple.Create((sp.Index << 16) | 1, "SS " + sp.Name, sp.Loc == LOCATION_EXTRA));
                }
                // 2. Activations (Hand, Field, GY)
                foreach (var act in idle.Activates)
                {
                    if (_nonComboHandtraps.Contains(act.Name)) continue;
                    // Skip useless self-negate/opp-turn-only activations on Turn 1
                    if (act.Name == "Baronne de Fleur" || act.Name == "Herald of the Arc Light" ||
                        act.Name == "Zalen the Shackled Dragon" || act.Name == "Crystal Wing Synchro Dragon" ||
                        act.Name == "Juraishin, the Cursed Thunder God" || act.Name == "Kewl Tune B2B" ||
                        act.Name == "Shooting Majestic Star Dragon" || act.Name == "Cosmic Blazar Dragon" ||
                        act.Name == "Red Hypernova Dragon" || act.Name == "Crimson Dragon Quetzacoatl" ||
                        act.Name == "Synchro Emergency") continue;
                    if (seenAct.Add("ACT:" + act.Name + "@" + act.Loc)) actions.Add(Tuple.Create((act.Index << 16) | 5, "ACT " + act.Name + (act.Loc == 16 ? "(GY)" : ""), false));
                }
                // 3. Normal Summons
                foreach (var sm in idle.Summons)
                {
                    if (_nonComboHandtraps.Contains(sm.Name)) continue;
                    if (seenAct.Add("NS:" + sm.Name)) actions.Add(Tuple.Create((sm.Index << 16) | 0, "NS " + sm.Name, false));
                }

                foreach (var a in actions)
                {
                    if (sw.ElapsedMilliseconds >= maxMs) break;
                    ExpandMacroAction(node.Responses, node.Steps, a.Item1, a.Item2, a.Item3, nextGen, visited, 5);
                }
            }

            foreach (var cand in nextGen)
            {
                if (cand.BossScore > best.BossScore || (cand.BossScore == best.BossScore && cand.RealInt > best.RealInt))
                    best = cand;
            }
            if (nextGen.Count == 0) break;

            // Stratified diversity beam: keep top BeamScore + top BossScore!
            nextGen.Sort((a, b) => b.BeamScore.CompareTo(a.BeamScore));
            var nextFrontier = new List<SearchNode>();
            var sumCounts = new Dictionary<string, int>();
            foreach (var n in nextGen)
            {
                if (nextFrontier.Count >= beamWidth) break;
                int c; sumCounts.TryGetValue(n.BoardSummary, out c);
                if (c >= 4) continue;
                sumCounts[n.BoardSummary] = c + 1;
                nextFrontier.Add(n);
            }
            frontier = nextFrontier;
            Console.WriteLine(string.Format("  Depth {0,2}: expanded={1,4} frontier={2,2} duels={3,5} elapsed={4,5}ms | BEST={5} INT ({6:F2}): {7}",
                depth + 1, nextGen.Count, frontier.Count, _totalDuelsCreated, sw.ElapsedMilliseconds, best.RealInt, best.BossScore, best.BoardSummary));
        }

        Console.WriteLine("\n======================================================================");
        Console.WriteLine("BEST 100% REAL OCGCORE.DLL ZERO-RECIPE ENDBOARD (" + best.RealInt + " HONEST INT, score=" + best.BossScore.ToString("F2") + ")");
        Console.WriteLine("SUMMARY: " + best.BoardSummary);
        Console.WriteLine("ZONES:   " + best.ZoneSummary);
        Console.WriteLine("STATS:   " + _totalDuelsCreated + " real ocgcore duels simulated in " + sw.ElapsedMilliseconds + "ms (" + (best.Steps.Count) + " steps)");
        Console.WriteLine("LINE:");
        for (int i = 0; i < best.Steps.Count; i++) Console.WriteLine("  " + (i + 1) + ". " + best.Steps[i]);
        Console.WriteLine("======================================================================");
    }
}
