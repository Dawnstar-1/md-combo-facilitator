using System;
using System.Collections;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Web.Script.Serialization;

public class OcgSandbox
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

    private const int MSG_RETRY                = 1;
    private const int MSG_HINT                 = 2;
    private const int MSG_START                = 4;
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
    private const int MSG_NEW_TURN             = 40;
    private const int MSG_NEW_PHASE            = 41;
    private const int MSG_MOVE                 = 50;
    private const int MSG_SUMMONING            = 60;
    private const int MSG_SPSUMMONING          = 62;
    private const int MSG_CHAINING             = 70;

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
        public ulong seed0;
        public ulong seed1;
        public ulong seed2;
        public ulong seed3;
        public ulong flags;
        public OCG_Player team1;
        public OCG_Player team2;
        public IntPtr cardReader;
        public IntPtr payload1;
        public IntPtr scriptReader;
        public IntPtr payload2;
        public IntPtr logHandler;
        public IntPtr payload3;
        public IntPtr cardReaderDone;
        public IntPtr payload4;
        public byte enableUnsafeLibraries;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct OCG_NewCardInfo
    {
        public byte team;
        public byte duelist;
        public uint code;
        public byte con;
        public uint loc;
        public uint seq;
        public uint pos;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct OCG_QueryInfo
    {
        public uint flags;
        public byte con;
        public uint loc;
        public uint seq;
        public uint overlay_seq;
    }

    [DllImport("ocgcore.dll", CallingConvention = CallingConvention.Cdecl)]
    private static extern void OCG_GetVersion(out int major, out int minor);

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
        public uint Code;
        public uint Alias;
        public ushort[] Setcodes;
        public uint Type;
        public uint Level;
        public uint Attribute;
        public ulong Race;
        public int Attack;
        public int Defense;
        public uint LScale;
        public uint RScale;
        public uint LinkMarker;
        public string Name;
        public IntPtr SetcodesPtr;
    }

    private static Dictionary<uint, CardEntry> _cards = new Dictionary<uint, CardEntry>();
    private static Dictionary<string, string> _scripts = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
    private static List<string> _logs = new List<string>();
    private static JavaScriptSerializer _ser = new JavaScriptSerializer { MaxJsonLength = 80 * 1024 * 1024 };

    // Keep delegates pinned for the lifetime of the process!
    private static OCG_DataReader _cbCardReader;
    private static OCG_DataReaderDone _cbCardReaderDone;
    private static OCG_ScriptReader _cbScriptReader;
    private static OCG_LogHandler _cbLogHandler;

    private static IntPtr _duel = IntPtr.Zero;
    private static ulong _lastHint = 0;

    private static string CardName(uint code)
    {
        CardEntry ce;
        return _cards.TryGetValue(code, out ce) && !string.IsNullOrEmpty(ce.Name) ? ce.Name : ("#" + code);
    }

    private static void OnReadCard(IntPtr payload, uint code, ref OCG_CardData data)
    {
        CardEntry ce;
        if (_cards.TryGetValue(code, out ce))
        {
            data.code = ce.Code;
            data.alias = ce.Alias;
            data.setcodes = ce.SetcodesPtr;
            data.type = ce.Type;
            data.level = ce.Level;
            data.attribute = ce.Attribute;
            data.race = ce.Race;
            data.attack = ce.Attack;
            data.defense = ce.Defense;
            data.lscale = ce.LScale;
            data.rscale = ce.RScale;
            data.link_marker = ce.LinkMarker;
        }
        else
        {
            data.code = 0;
            data.setcodes = IntPtr.Zero;
        }
    }

    private static void OnReadCardDone(IntPtr payload, ref OCG_CardData data) { }

    private static int OnReadScript(IntPtr payload, IntPtr duel, string name)
    {
        if (string.IsNullOrEmpty(name)) return 0;
        string rel = name.Replace('/', '\\').TrimStart('\\');
        string clean = Path.GetFileName(rel).ToLowerInvariant();
        string fullPath = null;
        // Prefer delta-bagooska\script (matches delta-bagooska\bin\ocgcore.dll!), then _scripts index, then base script!
        string tryDelta = Path.Combine(@"C:\ProjectIgnis\repositories\delta-bagooska\script", rel);
        if (File.Exists(tryDelta)) fullPath = tryDelta;
        else if (!_scripts.TryGetValue(clean, out fullPath))
        {
            string tryBase = Path.Combine(@"C:\ProjectIgnis\script", rel);
            if (File.Exists(tryBase)) fullPath = tryBase;
        }
        if (string.IsNullOrEmpty(fullPath) || !File.Exists(fullPath)) return 0;
        byte[] bytes = File.ReadAllBytes(fullPath);
        return OCG_LoadScript(duel, bytes, (uint)bytes.Length, name);
    }

    private static void OnLog(IntPtr payload, string str, int type)
    {
        if (!string.IsNullOrEmpty(str)) _logs.Add("[LOG:" + type + "] " + str);
    }

    private static void LoadDatabase(string cardsJsonPath, string scriptsJsonPath)
    {
        var rawCards = _ser.Deserialize<Dictionary<string, object>>(File.ReadAllText(cardsJsonPath));
        var map = rawCards["cards"] as Dictionary<string, object>;
        foreach (var kv in map)
        {
            uint id = uint.Parse(kv.Key);
            var o = kv.Value as Dictionary<string, object>;
            var scArr = o["sc"] as ArrayList;
            ushort[] scs = new ushort[(scArr != null ? scArr.Count : 0) + 1];
            if (scArr != null)
            {
                for (int i = 0; i < scArr.Count; i++) scs[i] = Convert.ToUInt16(scArr[i]);
            }
            scs[scs.Length - 1] = 0; // null-terminated uint16_t* array!
            IntPtr ptr = Marshal.AllocHGlobal(scs.Length * 2);
            for (int i = 0; i < scs.Length; i++) Marshal.WriteInt16(ptr, i * 2, (short)scs[i]);

            _cards[id] = new CardEntry
            {
                Code = id,
                Alias = Convert.ToUInt32(o["al"]),
                Setcodes = scs,
                SetcodesPtr = ptr,
                Type = Convert.ToUInt32(o["t"]),
                Level = Convert.ToUInt32(o["lv"]),
                Attribute = Convert.ToUInt32(o["at"]),
                Race = ulong.Parse(Convert.ToString(o["ra"])),
                Attack = Convert.ToInt32(o["ak"]),
                Defense = Convert.ToInt32(o["df"]),
                LScale = Convert.ToUInt32(o["ls"]),
                RScale = Convert.ToUInt32(o["rs"]),
                LinkMarker = Convert.ToUInt32(o["lm"]),
                Name = Convert.ToString(o["n"])
            };
        }

        var rawScripts = _ser.Deserialize<Dictionary<string, object>>(File.ReadAllText(scriptsJsonPath));
        foreach (var kv in rawScripts) _scripts[kv.Key.ToLowerInvariant()] = Convert.ToString(kv.Value);
    }

    private static string ZoneLabel(uint loc, int seq)
    {
        if (loc == LOCATION_MZONE)
        {
            if (seq == 5) return "EMZ-L";
            if (seq == 6) return "EMZ-R";
            if (seq >= 0 && seq <= 4) return "MMZ-" + (seq + 1);
        }
        else if (loc == LOCATION_SZONE)
        {
            if (seq == 5) return "FIELD";
            if (seq >= 0 && seq <= 4) return "STZ-" + (seq + 1);
        }
        return "";
    }

    private static List<Dictionary<string, object>> QueryZone(byte player, uint loc)
    {
        var list = new List<Dictionary<string, object>>();
        if (_duel == IntPtr.Zero) return list;
        var qi = new OCG_QueryInfo { flags = QUERY_CODE | QUERY_POSITION | QUERY_LEVEL, con = player, loc = loc, seq = 0, overlay_seq = 0 };
        uint len;
        IntPtr ptr = OCG_DuelQueryLocation(_duel, out len, ref qi);
        if (ptr == IntPtr.Zero || len == 0) return list;
        byte[] buf = new byte[len];
        Marshal.Copy(ptr, buf, 0, (int)len);

        int pos = 4; // Skip leading uint32_t total buffer byte length!
        int seq = 0;
        while (pos + 2 <= buf.Length)
        {
            ushort firstLen = BitConverter.ToUInt16(buf, pos);
            if (firstLen == 0)
            {
                pos += 2;
                seq++;
                continue;
            }
            uint code = 0, cardPos = 0, level = 0;
            while (pos + 2 <= buf.Length)
            {
                ushort fLen = BitConverter.ToUInt16(buf, pos);
                pos += 2;
                if (fLen == 0) break;
                if (pos + fLen > buf.Length) { pos = buf.Length; break; }
                uint flag = fLen >= 4 ? BitConverter.ToUInt32(buf, pos) : 0;
                if (flag == 0x80000000u) { pos += fLen; break; }
                if (flag == QUERY_CODE && fLen >= 8) code = BitConverter.ToUInt32(buf, pos + 4);
                else if (flag == QUERY_POSITION && fLen >= 8) cardPos = BitConverter.ToUInt32(buf, pos + 4);
                else if (flag == QUERY_LEVEL && fLen >= 8) level = BitConverter.ToUInt32(buf, pos + 4);
                pos += fLen;
            }
            if (code != 0)
            {
                list.Add(new Dictionary<string, object>
                {
                    { "code", code },
                    { "name", CardName(code) },
                    { "seq", seq },
                    { "zoneLabel", ZoneLabel(loc, seq) },
                    { "pos", cardPos },
                    { "level", level }
                });
            }
            seq++;
        }
        return list;
    }

    private static Dictionary<string, object> GetBoardSnapshot()
    {
        return new Dictionary<string, object>
        {
            { "hand", QueryZone(0, LOCATION_HAND) },
            { "mzone", QueryZone(0, LOCATION_MZONE) },
            { "szone", QueryZone(0, LOCATION_SZONE) },
            { "gy", QueryZone(0, LOCATION_GRAVE) },
            { "banished", QueryZone(0, LOCATION_REMOVED) },
            { "extra", QueryZone(0, LOCATION_EXTRA) },
            { "deckCount", OCG_DuelQueryCount(_duel, 0, LOCATION_DECK) }
        };
    }

    private static byte[] Int32Bytes(int v) { return BitConverter.GetBytes(v); }

    private static uint GetActiveLinkArrowMmzMask()
    {
        uint mask = 0;
        var mz = QueryZone(0, LOCATION_MZONE);
        foreach (var card in mz)
        {
            uint code = Convert.ToUInt32(card["code"]);
            int seq = Convert.ToInt32(card["seq"]);
            CardEntry ce;
            if (!_cards.TryGetValue(code, out ce) || ce.LinkMarker == 0) continue;
            uint lm = ce.LinkMarker;
            // OCGCore link marker bits: BL=0x1, B=0x2, BR=0x4, L=0x8, R=0x20, TL=0x40, T=0x80, TR=0x100
            if (seq == 5)
            {
                if ((lm & 0x1u) != 0) mask |= (1u << 0);
                if ((lm & 0x2u) != 0) mask |= (1u << 1);
                if ((lm & 0x4u) != 0) mask |= (1u << 2);
            }
            else if (seq == 6)
            {
                if ((lm & 0x1u) != 0) mask |= (1u << 2);
                if ((lm & 0x2u) != 0) mask |= (1u << 3);
                if ((lm & 0x4u) != 0) mask |= (1u << 4);
            }
            else if (seq >= 0 && seq <= 4)
            {
                if ((lm & 0x8u) != 0 && seq > 0) mask |= (1u << (seq - 1));
                if ((lm & 0x20u) != 0 && seq < 4) mask |= (1u << (seq + 1));
            }
        }
        return mask;
    }

    private static byte[] PickFirstOpenPlace(byte playerid, byte count, uint flag, List<string> events)
    {
        var resp = new List<byte>();
        uint avail = ~flag;
        uint linkPointedMmz = GetActiveLinkArrowMmzMask();
        bool emzLegal = (avail & ((1u << 5) | (1u << 6))) != 0;

        for (int c = 0; c < count; c++)
        {
            bool found = false;
            // Zone-aware priority:
            // 1. If EMZ (5 or 6) is legal (Extra Deck summon!), claim EMZ-L (5) then EMZ-R (6) FIRST
            //    so all 5 Main Monster Zones (MMZ-1..5) remain completely open for Junk Speeder / multi-summons!
            if (emzLegal)
            {
                foreach (int seq in new[] { 5, 6 })
                {
                    uint bit = 1u << seq;
                    if ((avail & bit) != 0)
                    {
                        resp.Add(playerid); resp.Add((byte)LOCATION_MZONE); resp.Add((byte)seq);
                        avail &= ~bit;
                        if (events != null) events.Add("PLACE: " + ZoneLabel(LOCATION_MZONE, seq));
                        found = true; break;
                    }
                }
            }
            if (found) continue;

            // 2. If active Link arrows point to open MMZs (e.g. Cross-Sheep / Selene), prefer pointed MMZs first!
            if (linkPointedMmz != 0)
            {
                foreach (int seq in new[] { 2, 0, 1, 3, 4 })
                {
                    uint bit = 1u << seq;
                    if ((avail & bit) != 0 && (linkPointedMmz & bit) != 0)
                    {
                        resp.Add(playerid); resp.Add((byte)LOCATION_MZONE); resp.Add((byte)seq);
                        avail &= ~bit;
                        if (events != null) events.Add("PLACE: " + ZoneLabel(LOCATION_MZONE, seq) + " (LINK-ARROW)");
                        found = true; break;
                    }
                }
            }
            if (found) continue;

            // 3. Main Monster Zones center-out (MMZ-3, MMZ-2, MMZ-4, MMZ-1, MMZ-5)
            foreach (int seq in new[] { 2, 1, 3, 0, 4, 5, 6 })
            {
                uint bit = 1u << seq;
                if ((avail & bit) != 0)
                {
                    resp.Add(playerid); resp.Add((byte)LOCATION_MZONE); resp.Add((byte)seq);
                    avail &= ~bit;
                    if (events != null) events.Add("PLACE: " + ZoneLabel(LOCATION_MZONE, seq));
                    found = true; break;
                }
            }
            if (found) continue;

            // 4. Spell/Trap Zones (STZ-3, STZ-2, STZ-4, STZ-1, STZ-5, FIELD)
            foreach (int seq in new[] { 2, 1, 3, 0, 4, 5 })
            {
                uint bit = 1u << (8 + seq);
                if ((avail & bit) != 0)
                {
                    resp.Add(playerid); resp.Add((byte)LOCATION_SZONE); resp.Add((byte)seq);
                    avail &= ~bit;
                    if (events != null) events.Add("PLACE: " + ZoneLabel(LOCATION_SZONE, seq));
                    found = true; break;
                }
            }
        }
        return resp.ToArray();
    }

    private static Dictionary<string, object> AdvanceUntilPrompt()
    {
        var events = new List<string>();
        Dictionary<string, object> activePrompt = null;
        int guard = 0;

        while (guard++ < 400 && activePrompt == null)
        {
            int status = OCG_DuelProcess(_duel);
            uint len;
            IntPtr msgPtr = OCG_DuelGetMessage(_duel, out len);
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
                        if (mType == MSG_RETRY)
                        {
                            events.Add("RETRY (invalid response)");
                            activePrompt = new Dictionary<string, object> { { "type", "retry" } };
                        }
                        else if (mType == MSG_WIN)
                        {
                            byte wp = br.ReadByte();
                            byte wr = br.ReadByte();
                            events.Add("WIN player=" + wp + " reason=" + wr);
                            activePrompt = new Dictionary<string, object> { { "type", "end" } };
                        }
                        else if (mType == MSG_HINT)
                        {
                            byte hType = br.ReadByte();
                            byte hp = br.ReadByte();
                            ulong hData = br.ReadUInt64();
                            if (hType == 3) _lastHint = hData; // HINT_SELECTMSG
                        }
                        else if (mType == MSG_NEW_TURN)
                        {
                            events.Add("NEW_TURN player=" + br.ReadByte());
                        }
                        else if (mType == MSG_NEW_PHASE)
                        {
                            events.Add("NEW_PHASE 0x" + br.ReadUInt16().ToString("X"));
                        }
                        else if (mType == MSG_SUMMONING)
                        {
                            uint code = br.ReadUInt32();
                            events.Add("SUMMON: " + CardName(code));
                        }
                        else if (mType == MSG_SPSUMMONING)
                        {
                            uint code = br.ReadUInt32();
                            events.Add("SPSUMMON: " + CardName(code));
                        }
                        else if (mType == MSG_CHAINING)
                        {
                            uint code = br.ReadUInt32();
                            events.Add("ACTIVATE: " + CardName(code));
                        }
                        else if (mType == MSG_SELECT_IDLECMD)
                        {
                            byte pid = br.ReadByte();
                            Func<bool, List<Dictionary<string, object>>> readList = (isPos) =>
                            {
                                uint cnt = br.ReadUInt32();
                                var arr = new List<Dictionary<string, object>>();
                                for (uint i = 0; i < cnt; i++)
                                {
                                    uint code = br.ReadUInt32();
                                    byte con = br.ReadByte();
                                    byte loc = br.ReadByte();
                                    uint seq = isPos ? br.ReadByte() : br.ReadUInt32();
                                    arr.Add(new Dictionary<string, object> { { "index", i }, { "code", code }, { "name", CardName(code) }, { "con", con }, { "loc", loc }, { "seq", seq } });
                                }
                                return arr;
                            };
                            var summons = readList(false);
                            var spsummons = readList(false);
                            var repos = readList(true);
                            var msets = readList(false);
                            var ssets = readList(false);
                            uint actCnt = br.ReadUInt32();
                            var acts = new List<Dictionary<string, object>>();
                            for (uint i = 0; i < actCnt; i++)
                            {
                                uint code = br.ReadUInt32();
                                byte con = br.ReadByte();
                                byte loc = br.ReadByte();
                                uint seq = br.ReadUInt32();
                                ulong desc = br.ReadUInt64();
                                byte mode = br.ReadByte();
                                acts.Add(new Dictionary<string, object> { { "index", i }, { "code", code }, { "name", CardName(code) }, { "con", con }, { "loc", loc }, { "seq", seq }, { "desc", desc.ToString() } });
                            }
                            byte toBp = br.ReadByte();
                            byte toEp = br.ReadByte();
                            byte canShuf = br.ReadByte();

                            if (pid == 1)
                            {
                                OCG_DuelSetResponse(_duel, Int32Bytes(7), 4); // Opp ends turn immediately
                            }
                            else
                            {
                                activePrompt = new Dictionary<string, object>
                                {
                                    { "type", "idle" },
                                    { "player", pid },
                                    { "summons", summons },
                                    { "spsummons", spsummons },
                                    { "msets", msets },
                                    { "ssets", ssets },
                                    { "activates", acts },
                                    { "toEp", toEp != 0 }
                                };
                            }
                        }
                        else if (mType == MSG_SELECT_CHAIN)
                        {
                            byte pid = br.ReadByte();
                            byte spe = br.ReadByte();
                            byte forced = br.ReadByte();
                            br.ReadUInt32(); br.ReadUInt32();
                            uint cnt = br.ReadUInt32();
                            var chains = new List<Dictionary<string, object>>();
                            for (uint i = 0; i < cnt; i++)
                            {
                                uint code = br.ReadUInt32();
                                byte con = br.ReadByte(); byte loc = br.ReadByte(); uint seq = br.ReadUInt32(); uint pos2 = br.ReadUInt32();
                                ulong desc = br.ReadUInt64();
                                byte mode = br.ReadByte();
                                chains.Add(new Dictionary<string, object> { { "index", i }, { "code", code }, { "name", CardName(code) }, { "loc", loc }, { "seq", seq }, { "desc", desc.ToString() } });
                            }
                            if (pid == 1 || cnt == 0)
                            {
                                OCG_DuelSetResponse(_duel, Int32Bytes(forced != 0 && cnt > 0 ? 0 : -1), 4);
                            }
                            else
                            {
                                activePrompt = new Dictionary<string, object>
                                {
                                    { "type", "chain" },
                                    { "player", pid },
                                    { "forced", forced != 0 },
                                    { "chains", chains }
                                };
                            }
                        }
                        else if (mType == MSG_SELECT_EFFECTYN)
                        {
                            byte pid = br.ReadByte();
                            uint code = br.ReadUInt32();
                            byte con = br.ReadByte(); byte loc = br.ReadByte(); uint seq = br.ReadUInt32(); uint pos2 = br.ReadUInt32();
                            ulong desc = br.ReadUInt64();
                            if (pid == 1) OCG_DuelSetResponse(_duel, Int32Bytes(0), 4);
                            else activePrompt = new Dictionary<string, object>
                            {
                                { "type", "effectyn" },
                                { "player", pid },
                                { "code", code },
                                { "name", CardName(code) },
                                { "loc", loc },
                                { "desc", desc.ToString() }
                            };
                        }
                        else if (mType == MSG_SELECT_YESNO)
                        {
                            byte pid = br.ReadByte();
                            ulong desc = br.ReadUInt64();
                            if (pid == 1) OCG_DuelSetResponse(_duel, Int32Bytes(0), 4);
                            else activePrompt = new Dictionary<string, object> { { "type", "yesno" }, { "player", pid }, { "desc", desc.ToString() }, { "hint", _lastHint.ToString() } };
                        }
                        else if (mType == MSG_SELECT_OPTION)
                        {
                            byte pid = br.ReadByte();
                            byte cnt = br.ReadByte();
                            var opts = new List<string>();
                            for (int i = 0; i < cnt; i++) opts.Add(br.ReadUInt64().ToString());
                            if (pid == 1) OCG_DuelSetResponse(_duel, Int32Bytes(0), 4);
                            else activePrompt = new Dictionary<string, object> { { "type", "option" }, { "player", pid }, { "options", opts }, { "hint", _lastHint.ToString() } };
                        }
                        else if (mType == MSG_SELECT_CARD)
                        {
                            byte pid = br.ReadByte();
                            byte cancelable = br.ReadByte();
                            uint min = br.ReadUInt32();
                            uint max = br.ReadUInt32();
                            uint cnt = br.ReadUInt32();
                            var cards = new List<Dictionary<string, object>>();
                            for (uint i = 0; i < cnt; i++)
                            {
                                uint code = br.ReadUInt32();
                                byte con = br.ReadByte(); byte loc = br.ReadByte(); uint seq = br.ReadUInt32(); uint pos2 = br.ReadUInt32();
                                cards.Add(new Dictionary<string, object> { { "index", i }, { "code", code }, { "name", CardName(code) }, { "loc", loc }, { "seq", seq } });
                            }
                            activePrompt = new Dictionary<string, object>
                            {
                                { "type", "select_card" },
                                { "player", pid },
                                { "cancelable", cancelable != 0 },
                                { "min", min },
                                { "max", max },
                                { "hint", _lastHint.ToString() },
                                { "cards", cards }
                            };
                        }
                        else if (mType == MSG_SELECT_TRIBUTE)
                        {
                            byte pid = br.ReadByte();
                            byte cancelable = br.ReadByte();
                            uint min = br.ReadUInt32();
                            uint max = br.ReadUInt32();
                            uint cnt = br.ReadUInt32();
                            var cards = new List<Dictionary<string, object>>();
                            for (uint i = 0; i < cnt; i++)
                            {
                                uint code = br.ReadUInt32();
                                byte con = br.ReadByte(); byte loc = br.ReadByte(); uint seq = br.ReadUInt32(); byte rel = br.ReadByte();
                                cards.Add(new Dictionary<string, object> { { "index", i }, { "code", code }, { "name", CardName(code) }, { "loc", loc }, { "seq", seq }, { "releaseParam", rel } });
                            }
                            activePrompt = new Dictionary<string, object>
                            {
                                { "type", "select_tribute" },
                                { "player", pid },
                                { "cancelable", cancelable != 0 },
                                { "min", min },
                                { "max", max },
                                { "hint", _lastHint.ToString() },
                                { "cards", cards }
                            };
                        }
                        else if (mType == MSG_SELECT_UNSELECT_CARD)
                        {
                            byte pid = br.ReadByte();
                            byte finishable = br.ReadByte();
                            byte cancelable = br.ReadByte();
                            uint min = br.ReadUInt32();
                            uint max = br.ReadUInt32();
                            uint selCnt = br.ReadUInt32();
                            var sel = new List<Dictionary<string, object>>();
                            for (uint i = 0; i < selCnt; i++)
                            {
                                uint code = br.ReadUInt32();
                                byte con = br.ReadByte(); byte loc = br.ReadByte(); uint seq = br.ReadUInt32(); uint pos2 = br.ReadUInt32();
                                sel.Add(new Dictionary<string, object> { { "index", i }, { "code", code }, { "name", CardName(code) }, { "loc", loc }, { "seq", seq } });
                            }
                            uint unselCnt = br.ReadUInt32();
                            var unsel = new List<Dictionary<string, object>>();
                            for (uint i = 0; i < unselCnt; i++)
                            {
                                uint code = br.ReadUInt32();
                                byte con = br.ReadByte(); byte loc = br.ReadByte(); uint seq = br.ReadUInt32(); uint pos2 = br.ReadUInt32();
                                unsel.Add(new Dictionary<string, object> { { "index", selCnt + i }, { "code", code }, { "name", CardName(code) }, { "loc", loc }, { "seq", seq } });
                            }
                            activePrompt = new Dictionary<string, object>
                            {
                                { "type", "select_unselect" },
                                { "player", pid },
                                { "finishable", finishable != 0 },
                                { "cancelable", cancelable != 0 },
                                { "min", min },
                                { "max", max },
                                { "hint", _lastHint.ToString() },
                                { "selectable", sel },
                                { "unselectable", unsel }
                            };
                        }
                        else if (mType == MSG_SELECT_SUM)
                        {
                            byte pid = br.ReadByte();
                            byte mode = br.ReadByte();
                            uint acc = br.ReadUInt32();
                            uint min = br.ReadUInt32();
                            uint max = br.ReadUInt32();
                            uint mustCnt = br.ReadUInt32();
                            var must = new List<Dictionary<string, object>>();
                            for (uint i = 0; i < mustCnt; i++)
                            {
                                uint code = br.ReadUInt32();
                                byte con = br.ReadByte(); byte loc = br.ReadByte(); uint seq = br.ReadUInt32(); uint pos2 = br.ReadUInt32();
                                uint sumP = br.ReadUInt32();
                                must.Add(new Dictionary<string, object> { { "code", code }, { "name", CardName(code) }, { "loc", loc }, { "seq", seq }, { "sumParam", sumP } });
                            }
                            uint selCnt = br.ReadUInt32();
                            var sel = new List<Dictionary<string, object>>();
                            for (uint i = 0; i < selCnt; i++)
                            {
                                uint code = br.ReadUInt32();
                                byte con = br.ReadByte(); byte loc = br.ReadByte(); uint seq = br.ReadUInt32(); uint pos2 = br.ReadUInt32();
                                uint sumP = br.ReadUInt32();
                                sel.Add(new Dictionary<string, object> { { "index", i }, { "code", code }, { "name", CardName(code) }, { "loc", loc }, { "seq", seq }, { "sumParam", sumP } });
                            }
                            activePrompt = new Dictionary<string, object>
                            {
                                { "type", "select_sum" },
                                { "player", pid },
                                { "mode", mode },
                                { "targetSum", acc },
                                { "min", min },
                                { "max", max },
                                { "must", must },
                                { "cards", sel }
                            };
                        }
                        else if (mType == MSG_SELECT_PLACE || mType == MSG_SELECT_DISFIELD)
                        {
                            byte pid = br.ReadByte();
                            byte count = br.ReadByte();
                            uint flag = br.ReadUInt32();
                            // Zone-aware legal placement (EMZ first for ED summons, Link-arrow priority, center-out MMZ)
                            byte[] autoResp = PickFirstOpenPlace(pid, count, flag, events);
                            OCG_DuelSetResponse(_duel, autoResp, (uint)autoResp.Length);
                        }
                        else if (mType == MSG_SELECT_POSITION)
                        {
                            byte pid = br.ReadByte();
                            uint code = br.ReadUInt32();
                            byte positions = br.ReadByte();
                            // Auto-pick Attack if available, else Defense (always face-up for combo monsters!)
                            int pick = (positions & POS_FACEUP_ATTACK) != 0 ? (int)POS_FACEUP_ATTACK :
                                       (positions & POS_FACEUP_DEFENSE) != 0 ? (int)POS_FACEUP_DEFENSE :
                                       (positions & POS_FACEDOWN_DEFENSE) != 0 ? (int)POS_FACEDOWN_DEFENSE : 1;
                            OCG_DuelSetResponse(_duel, Int32Bytes(pick), 4);
                        }
                        else if (mType == MSG_ANNOUNCE_NUMBER)
                        {
                            byte pid = br.ReadByte();
                            byte cnt = br.ReadByte();
                            var nums = new List<ulong>();
                            for (int i = 0; i < cnt; i++) nums.Add(br.ReadUInt64());
                            activePrompt = new Dictionary<string, object> { { "type", "announce_number" }, { "player", pid }, { "numbers", nums.Select(x => x.ToString()).ToList() } };
                        }
                        else if (mType == MSG_SELECT_BATTLECMD)
                        {
                            OCG_DuelSetResponse(_duel, Int32Bytes(3), 4); // To End Phase
                        }
                    }
                    off = mEnd;
                }
            }
            if (status == 0 && activePrompt == null)
            {
                activePrompt = new Dictionary<string, object> { { "type", "end" } };
            }
        }

        var logsCopy = new List<string>(_logs);
        _logs.Clear();
        return new Dictionary<string, object>
        {
            { "ok", true },
            { "prompt", activePrompt },
            { "board", GetBoardSnapshot() },
            { "events", events },
            { "logs", logsCopy }
        };
    }

    private static Dictionary<string, object> HandleStart(Dictionary<string, object> req)
    {
        if (_duel != IntPtr.Zero) { OCG_DestroyDuel(_duel); _duel = IntPtr.Zero; }
        _lastHint = 0;

        var opts = new OCG_DuelOptions
        {
            seed0 = 0x123456789ABCDEF0UL,
            seed1 = 0x0FEDCBA987654321UL,
            seed2 = 0xA5A5A5A55A5A5A5AUL,
            seed3 = 0x13579BDF2468ACE0UL,
            flags = DUEL_MODE_MR5 | DUEL_TEST_MODE,
            team1 = new OCG_Player { startingLP = 8000, startingDrawCount = 0, drawCountPerTurn = 1 },
            team2 = new OCG_Player { startingLP = 8000, startingDrawCount = 5, drawCountPerTurn = 1 },
            cardReader = Marshal.GetFunctionPointerForDelegate(_cbCardReader),
            scriptReader = Marshal.GetFunctionPointerForDelegate(_cbScriptReader),
            logHandler = Marshal.GetFunctionPointerForDelegate(_cbLogHandler),
            cardReaderDone = Marshal.GetFunctionPointerForDelegate(_cbCardReaderDone),
            enableUnsafeLibraries = 0
        };

        int st = OCG_CreateDuel(out _duel, ref opts);
        if (st != 0 || _duel == IntPtr.Zero)
            return new Dictionary<string, object> { { "ok", false }, { "error", "OCG_CreateDuel failed status=" + st } };

        // Load core utility scripts
        OnReadScript(IntPtr.Zero, _duel, "constant.lua");
        OnReadScript(IntPtr.Zero, _duel, "utility.lua");

        var handList = (req["hand"] as ArrayList) ?? new ArrayList();
        var mainList = (req["mainDeck"] as ArrayList) ?? new ArrayList();
        var extraList = (req["extraDeck"] as ArrayList) ?? new ArrayList();

        // Build remaining deck = mainDeck minus the exact chosen opening hand cards
        var remDeck = new List<uint>();
        foreach (object o in mainList) remDeck.Add(Convert.ToUInt32(o));
        var chosenHand = new List<uint>();
        foreach (object o in handList)
        {
            uint cid = Convert.ToUInt32(o);
            chosenHand.Add(cid);
            int idx = remDeck.IndexOf(cid);
            if (idx >= 0) remDeck.RemoveAt(idx);
        }

        // Player 0: exact chosen opening hand + remaining Main Deck + Extra Deck
        for (int i = 0; i < chosenHand.Count; i++)
        {
            var nc = new OCG_NewCardInfo { team = 0, duelist = 0, code = chosenHand[i], con = 0, loc = LOCATION_HAND, seq = (uint)i, pos = POS_FACEUP_ATTACK };
            OCG_DuelNewCard(_duel, ref nc);
        }
        for (int i = 0; i < remDeck.Count; i++)
        {
            var nc = new OCG_NewCardInfo { team = 0, duelist = 0, code = remDeck[i], con = 0, loc = LOCATION_DECK, seq = (uint)i, pos = POS_FACEDOWN_DEFENSE };
            OCG_DuelNewCard(_duel, ref nc);
        }
        for (int i = 0; i < extraList.Count; i++)
        {
            var nc = new OCG_NewCardInfo { team = 0, duelist = 0, code = Convert.ToUInt32(extraList[i]), con = 0, loc = LOCATION_EXTRA, seq = (uint)i, pos = POS_FACEDOWN_DEFENSE };
            OCG_DuelNewCard(_duel, ref nc);
        }

        // Player 1: 40x Blue-Eyes White Dragon (89631139) dummy opponent with no handtraps so Turn 1 runs cleanly
        for (int i = 0; i < 40; i++)
        {
            var nc = new OCG_NewCardInfo { team = 1, duelist = 0, code = 89631139u, con = 1, loc = LOCATION_DECK, seq = (uint)i, pos = POS_FACEDOWN_DEFENSE };
            OCG_DuelNewCard(_duel, ref nc);
        }

        OCG_StartDuel(_duel);
        return AdvanceUntilPrompt();
    }

    private static Dictionary<string, object> HandleRespond(Dictionary<string, object> req)
    {
        string type = Convert.ToString(req["type"]);
        if (type == "idle")
        {
            string act = Convert.ToString(req["action"]);
            int idx = req.ContainsKey("index") ? Convert.ToInt32(req["index"]) : 0;
            int t = act == "summon" ? 0 : act == "spsummon" ? 1 : act == "mset" ? 3 : act == "sset" ? 4 : act == "activate" ? 5 : 7;
            int val = (idx << 16) | t;
            OCG_DuelSetResponse(_duel, Int32Bytes(val), 4);
        }
        else if (type == "cards")
        {
            bool cancel = req.ContainsKey("cancel") && Convert.ToBoolean(req["cancel"]);
            if (cancel)
            {
                OCG_DuelSetResponse(_duel, Int32Bytes(-1), 4);
            }
            else
            {
                var idxs = (req["indices"] as ArrayList) ?? new ArrayList();
                using (var ms = new MemoryStream())
                using (var bw = new BinaryWriter(ms))
                {
                    bw.Write((int)0); // type=0 (uint32 indices)
                    bw.Write((uint)idxs.Count);
                    foreach (object o in idxs) bw.Write(Convert.ToUInt32(o));
                    byte[] arr = ms.ToArray();
                    OCG_DuelSetResponse(_duel, arr, (uint)arr.Length);
                }
            }
        }
        else if (type == "unselect")
        {
            bool cancel = req.ContainsKey("cancel") && Convert.ToBoolean(req["cancel"]);
            if (cancel)
            {
                OCG_DuelSetResponse(_duel, Int32Bytes(-1), 4);
            }
            else
            {
                int idx = Convert.ToInt32(req["index"]);
                using (var ms = new MemoryStream())
                using (var bw = new BinaryWriter(ms))
                {
                    bw.Write((int)1);
                    bw.Write(idx);
                    byte[] arr = ms.ToArray();
                    OCG_DuelSetResponse(_duel, arr, (uint)arr.Length);
                }
            }
        }
        else if (type == "int")
        {
            int val = Convert.ToInt32(req["value"]);
            OCG_DuelSetResponse(_duel, Int32Bytes(val), 4);
        }
        return AdvanceUntilPrompt();
    }

    public static int Main(string[] args)
    {
        try
        {
            SetDllDirectory(@"C:\ProjectIgnis\repositories\delta-bagooska\bin");
            int maj, min;
            OCG_GetVersion(out maj, out min);

            string root = args.Length > 0 ? args[0] : Path.GetFullPath(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, ".."));
            LoadDatabase(Path.Combine(root, "data", "ocg-cards.json"), Path.Combine(root, "data", "ocg-scripts.json"));

            _cbCardReader = OnReadCard;
            _cbCardReaderDone = OnReadCardDone;
            _cbScriptReader = OnReadScript;
            _cbLogHandler = OnLog;

            Console.Out.WriteLine(_ser.Serialize(new Dictionary<string, object>
            {
                { "ok", true },
                { "ready", true },
                { "ocgVersion", maj + "." + min },
                { "cardsLoaded", _cards.Count },
                { "scriptsLoaded", _scripts.Count }
            }));
            Console.Out.Flush();

            string line;
            while ((line = Console.In.ReadLine()) != null)
            {
                line = line.Trim();
                if (string.IsNullOrEmpty(line)) continue;
                try
                {
                    var req = _ser.Deserialize<Dictionary<string, object>>(line);
                    string cmd = Convert.ToString(req["cmd"]);
                    if (cmd == "quit") break;
                    Dictionary<string, object> resp = cmd == "start" ? HandleStart(req) : HandleRespond(req);
                    Console.Out.WriteLine(_ser.Serialize(resp));
                    Console.Out.Flush();
                }
                catch (Exception ex)
                {
                    Console.Out.WriteLine(_ser.Serialize(new Dictionary<string, object> { { "ok", false }, { "error", ex.Message } }));
                    Console.Out.Flush();
                }
            }
            if (_duel != IntPtr.Zero) OCG_DestroyDuel(_duel);
            return 0;
        }
        catch (Exception ex)
        {
            Console.Out.WriteLine(_ser.Serialize(new Dictionary<string, object> { { "ok", false }, { "error", ex.ToString() } }));
            return 1;
        }
    }
}
