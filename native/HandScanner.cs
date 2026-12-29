using System;
using System.Collections;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Web.Script.Serialization;

public class HandScanner
{
    [DllImport("user32.dll")]
    private static extern bool SetProcessDPIAware();

    [DllImport("user32.dll")]
    private static extern int GetSystemMetrics(int nIndex);

    // Top-38% ultra-safe patch (24x10) fits 100% inside the screen EVEN when outer cards rest at the very bottom edge (y=562..593)!
    private const int PATCH_W = 24;
    private const int PATCH_H = 10;
    private const int VEC_LEN = PATCH_W * PATCH_H * 3;
    // True square 16x16 full-76% patch (zero aspect-ratio distortion!) used whenever full artwork fits on screen!
    private const int FULL_W = 16;
    private const int FULL_H = 16;
    private const int FULL_VEC_LEN = FULL_W * FULL_H * 3;

    private class CardTemplate
    {
        public string Name;
        public string Id;
        public string ArtFile;
        public string Section;
        public string FrameKind; // "monster" | "spell" | "trap"
        public int MaxCopies;
        public float[] ZVec;     // Top-38% zero-mean unit-norm RGB vector
        public float[] RawVec;   // Top-38% unit-norm RGB vector
        public float MeanR;
        public float MeanG;
        public float MeanB;
        public float[] FullZVec;   // 68% square 16x16 zero-mean vector (used whenever visible on screen!)
        public float[] FullRawVec; // 68% square 16x16 unit-norm vector
        public float FullMeanR;
        public float FullMeanG;
        public float FullMeanB;
    }

    private class Detection
    {
        public string Name;
        public string Id;
        public string ArtFile;
        public double Confidence;
        public int X;
        public int Y;
        public int W;
        public int H;
        public List<Dictionary<string, object>> Alternatives;
        public List<Tuple<CardTemplate, float>> RankedCandidates;
    }

    private static Bitmap CaptureScreen()
    {
        SetProcessDPIAware();
        int w = GetSystemMetrics(0);
        int h = GetSystemMetrics(1);
        var bmp = new Bitmap(w, h, PixelFormat.Format24bppRgb);
        using (var g = Graphics.FromImage(bmp))
        {
            g.CopyFromScreen(0, 0, 0, 0, new Size(w, h));
        }
        return bmp;
    }

    private static bool NormalizeBothSized(float[] rgb, int pw, int ph, out float[] zVec, out float[] rawVec, out float mR, out float mG, out float mB)
    {
        int vlen = pw * ph * 3;
        zVec = new float[vlen];
        rawVec = new float[vlen];
        mR = mG = mB = 0f;

        double sum = 0, rawSq = 0, sR = 0, sG = 0, sB = 0;
        for (int i = 0; i < vlen; i += 3)
        {
            float r = rgb[i], g = rgb[i + 1], b = rgb[i + 2];
            sR += r; sG += g; sB += b;
            sum += r + g + b;
            rawSq += r * r + g * g + b * b;
        }
        int pix = pw * ph;
        mR = (float)(sR / pix);
        mG = (float)(sG / pix);
        mB = (float)(sB / pix);

        float rawNorm = (float)Math.Sqrt(rawSq);
        if (rawNorm < 1e-4f) return false;

        float mean = (float)(sum / vlen);
        double zSq = 0;
        for (int i = 0; i < vlen; i++)
        {
            float d = rgb[i] - mean;
            zVec[i] = d;
            zSq += d * d;
            rawVec[i] = rgb[i] / rawNorm;
        }
        float zNorm = (float)Math.Sqrt(zSq);
        if (zNorm < 35f) return false;

        float invZ = 1.0f / zNorm;
        for (int i = 0; i < vlen; i++) zVec[i] *= invZ;
        return true;
    }

    private static bool ExtractPatchVectorsSized(Bitmap src, RectangleF cropRect, int pw, int ph, out float[] zVec, out float[] rawVec, out float mR, out float mG, out float mB)
    {
        zVec = null;
        rawVec = null;
        mR = mG = mB = 0f;
        int vlen = pw * ph * 3;
        using (var resized = new Bitmap(pw, ph, PixelFormat.Format24bppRgb))
        {
            using (var g = Graphics.FromImage(resized))
            {
                g.InterpolationMode = InterpolationMode.Bilinear;
                g.DrawImage(src, new RectangleF(0, 0, pw, ph), cropRect, GraphicsUnit.Pixel);
            }

            var bd = resized.LockBits(new Rectangle(0, 0, pw, ph), ImageLockMode.ReadOnly, PixelFormat.Format24bppRgb);
            try
            {
                float[] rgb = new float[vlen];
                int stride = bd.Stride;
                byte[] buf = new byte[stride * ph];
                Marshal.Copy(bd.Scan0, buf, 0, buf.Length);

                int k = 0;
                for (int y = 0; y < ph; y++)
                {
                    int row = y * stride;
                    for (int x = 0; x < pw; x++)
                    {
                        int off = row + x * 3;
                        rgb[k++] = buf[off + 2]; // R
                        rgb[k++] = buf[off + 1]; // G
                        rgb[k++] = buf[off];     // B
                    }
                }
                return NormalizeBothSized(rgb, pw, ph, out zVec, out rawVec, out mR, out mG, out mB);
            }
            finally
            {
                resized.UnlockBits(bd);
            }
        }
    }

    private static bool ExtractPatchVectors(Bitmap src, RectangleF cropRect, out float[] zVec, out float[] rawVec, out float mR, out float mG, out float mB)
    {
        return ExtractPatchVectorsSized(src, cropRect, PATCH_W, PATCH_H, out zVec, out rawVec, out mR, out mG, out mB);
    }

    private static float ScoreFullTemplate(float[] zA, float[] rawA, float mR, float mG, float mB, CardTemplate tpl)
    {
        if (tpl.FullZVec == null) return 0f;
        float dotZ = 0f, dotR = 0f;
        float[] zB = tpl.FullZVec, rawB = tpl.FullRawVec;
        for (int i = 0; i < FULL_VEC_LEN; i++) { dotZ += zA[i] * zB[i]; dotR += rawA[i] * rawB[i]; }
        float rgbDist = (Math.Abs(mR - tpl.FullMeanR) + Math.Abs(mG - tpl.FullMeanG) + Math.Abs(mB - tpl.FullMeanB)) / (3f * 255f);
        float colorMatch = Math.Max(0f, 1f - rgbDist * 2.2f);
        return 0.56f * dotZ + 0.18f * dotR + 0.26f * colorMatch;
    }

    private static float ScoreMaskedPatch(float[] rgbA, bool[] validMask, CardTemplate tpl, bool useFull)
    {
        float[] tplRaw = useFull ? tpl.FullRawVec : tpl.RawVec;
        if (tplRaw == null) return 0f;
        int nPix = validMask.Length;
        int validCount = 0;
        double sumA = 0, sumB = 0;
        for (int p = 0; p < nPix; p++)
        {
            if (!validMask[p]) continue;
            validCount++;
            int o = p * 3;
            sumA += rgbA[o] + rgbA[o + 1] + rgbA[o + 2];
            sumB += tplRaw[o] + tplRaw[o + 1] + tplRaw[o + 2];
        }
        if (validCount < nPix * 0.14) return 0f; // tolerate heavy Draw-Phase [grid][^] occlusion down to 14% clean art pixels!
        double meanA = sumA / (validCount * 3.0);
        double meanB = sumB / (validCount * 3.0);
        double dotZ = 0, sqA = 0, sqB = 0;
        double dotR = 0, rSqA = 0, rSqB = 0;
        double sRA = 0, sGA = 0, sBA = 0, sRB = 0, sGB = 0, sBB = 0;
        for (int p = 0; p < nPix; p++)
        {
            if (!validMask[p]) continue;
            int o = p * 3;
            double rA = rgbA[o], gA = rgbA[o + 1], bA = rgbA[o + 2];
            double rB = tplRaw[o], gB = tplRaw[o + 1], bB = tplRaw[o + 2];
            sRA += rA; sGA += gA; sBA += bA;
            sRB += rB; sGB += gB; sBB += bB;
            rSqA += rA * rA + gA * gA + bA * bA;
            rSqB += rB * rB + gB * gB + bB * bB;
            dotR += rA * rB + gA * gB + bA * bB;
            double dRA = rA - meanA, dGA = gA - meanA, dBA = bA - meanA;
            double dRB = rB - meanB, dGB = gB - meanB, dBB = bB - meanB;
            sqA += dRA * dRA + dGA * dGA + dBA * dBA;
            sqB += dRB * dRB + dGB * dGB + dBB * dBB;
            dotZ += dRA * dRB + dGA * dGB + dBA * dBB;
        }
        if (sqA < 1e-3 || sqB < 1e-3 || rSqA < 1e-3 || rSqB < 1e-3) return 0f;
        float cosZ = (float)(dotZ / Math.Sqrt(sqA * sqB));
        float cosR = (float)(dotR / Math.Sqrt(rSqA * rSqB));
        double normA = Math.Max(1.0, sRA + sGA + sBA);
        double normB = Math.Max(1e-4, sRB + sGB + sBB);
        double chromaDist = Math.Abs(sRA / normA - sRB / normB) + Math.Abs(sGA / normA - sGB / normB) + Math.Abs(sBA / normA - sBB / normB);
        float chromaMatch = (float)Math.Max(0.0, 1.0 - chromaDist * 1.8);
        // Absolute brightness match prevents dark spells (Forbidden Droplet) from matching bright-yellow Junk Signal!
        double tplMeanBright = useFull ? (tpl.FullMeanR + tpl.FullMeanG + tpl.FullMeanB) / 3.0 : (tpl.MeanR + tpl.MeanG + tpl.MeanB) / 3.0;
        float brightMatch = (float)Math.Max(0.0, 1.0 - Math.Abs(meanA - tplMeanBright) / 140.0);
        return 0.50f * cosZ + 0.16f * cosR + 0.14f * chromaMatch + 0.20f * brightMatch;
    }

    private static bool ExtractRawAndUiMask(Bitmap src, RectangleF cropRect, int pw, int ph, out float[] rgb, out bool[] validMask, out int uiCount)
    {
        int nPix = pw * ph;
        rgb = new float[nPix * 3];
        validMask = new bool[nPix];
        uiCount = 0;
        using (var resized = new Bitmap(pw, ph, PixelFormat.Format24bppRgb))
        {
            using (var g = Graphics.FromImage(resized))
            {
                g.InterpolationMode = InterpolationMode.Bilinear;
                g.DrawImage(src, new RectangleF(0, 0, pw, ph), cropRect, GraphicsUnit.Pixel);
            }
            var bd = resized.LockBits(new Rectangle(0, 0, pw, ph), ImageLockMode.ReadOnly, PixelFormat.Format24bppRgb);
            try
            {
                byte[] buf = new byte[bd.Stride * ph];
                Marshal.Copy(bd.Scan0, buf, 0, buf.Length);
                int p = 0;
                for (int y = 0; y < ph; y++)
                {
                    int row = y * bd.Stride;
                    for (int x = 0; x < pw; x++)
                    {
                        int off = row + x * 3;
                        float r = buf[off + 2], gg = buf[off + 1], b = buf[off];
                        rgb[p * 3] = r; rgb[p * 3 + 1] = gg; rgb[p * 3 + 2] = b;
                        // Mask out Master Duel Draw Phase [grid][^] UI overlay (strictly yellow glow + teal button on right/bottom, never dark card art!)
                        bool inRightOrBottom = (y >= ph * 0.30) || (x >= pw * 0.50);
                        bool isYellowGlow = (r > 165 && gg > 160 && b < 155 && (r + gg) > b * 2.15 && Math.Abs(r - gg) < 55);
                        bool isTealBtn = (y >= ph * 0.35 && gg > 95 && gg > r + 15 && b > 55 && b < 175);
                        bool isUi = inRightOrBottom && (isYellowGlow || isTealBtn);
                        validMask[p] = !isUi;
                        if (isUi) uiCount++;
                        p++;
                    }
                }
            }
            finally { resized.UnlockBits(bd); }
        }
        return true;
    }

    private static float ScoreTemplate(float[] zA, float[] rawA, float mR, float mG, float mB, CardTemplate tpl)
    {
        float dotZ = 0f;
        float dotR = 0f;
        float[] zB = tpl.ZVec;
        float[] rawB = tpl.RawVec;
        for (int i = 0; i < VEC_LEN; i++)
        {
            dotZ += zA[i] * zB[i];
            dotR += rawA[i] * rawB[i];
        }
        // Brightness & absolute RGB palette match (prevents dark cards from matching bright pastel Mulcharmys!)
        float rgbDist = (Math.Abs(mR - tpl.MeanR) + Math.Abs(mG - tpl.MeanG) + Math.Abs(mB - tpl.MeanB)) / (3f * 255f);
        float colorMatch = Math.Max(0f, 1f - rgbDist * 2.1f);
        return 0.62f * dotZ + 0.18f * dotR + 0.20f * colorMatch;
    }

    private class FastStrip
    {
        public int W;
        public int H;
        public float[] Data;

        public FastStrip(Bitmap bmp, Rectangle roi, int targetW, int targetH)
        {
            W = targetW;
            H = targetH;
            Data = new float[W * H * 3];
            using (var small = new Bitmap(W, H, PixelFormat.Format24bppRgb))
            {
                using (var g = Graphics.FromImage(small))
                {
                    g.InterpolationMode = InterpolationMode.Bilinear;
                    g.DrawImage(bmp, new Rectangle(0, 0, W, H), roi, GraphicsUnit.Pixel);
                }
                var bd = small.LockBits(new Rectangle(0, 0, W, H), ImageLockMode.ReadOnly, PixelFormat.Format24bppRgb);
                try
                {
                    byte[] buf = new byte[bd.Stride * H];
                    Marshal.Copy(bd.Scan0, buf, 0, buf.Length);
                    int k = 0;
                    for (int y = 0; y < H; y++)
                    {
                        int row = y * bd.Stride;
                        for (int x = 0; x < W; x++)
                        {
                            int off = row + x * 3;
                            Data[k++] = buf[off + 2];
                            Data[k++] = buf[off + 1];
                            Data[k++] = buf[off];
                        }
                    }
                }
                finally
                {
                    small.UnlockBits(bd);
                }
            }
        }

        public bool FillPatch(int x0, int y0, float[] zOut, float[] rawOut, out float mR, out float mG, out float mB, out int uiPixels)
        {
            mR = mG = mB = 0f;
            uiPixels = 0;
            if (x0 < 0 || y0 < 0 || x0 + PATCH_W > W || y0 + PATCH_H > H) return false;
            double sum = 0, rawSq = 0, sR = 0, sG = 0, sB = 0;
            int k = 0;
            for (int y = 0; y < PATCH_H; y++)
            {
                int rowOff = ((y0 + y) * W + x0) * 3;
                for (int x = 0; x < PATCH_W; x++)
                {
                    int o = rowOff + x * 3;
                    float r = Data[o], g = Data[o + 1], b = Data[o + 2];
                    if ((r > 185 && g > 175 && b < 95 && Math.Abs(r - g) < 55) || (g > 105 && g > r + 18 && b > 65 && b < 175))
                        uiPixels++;
                    rawOut[k++] = r; rawOut[k++] = g; rawOut[k++] = b;
                    sR += r; sG += g; sB += b;
                    sum += r + g + b;
                    rawSq += r * r + g * g + b * b;
                }
            }
            int pix = PATCH_W * PATCH_H;
            mR = (float)(sR / pix);
            mG = (float)(sG / pix);
            mB = (float)(sB / pix);
            float rawNorm = (float)Math.Sqrt(rawSq);
            if (rawNorm < 1e-4f) return false;
            float mean = (float)(sum / VEC_LEN);
            double zSq = 0;
            float invRaw = 1.0f / rawNorm;
            for (int i = 0; i < VEC_LEN; i++)
            {
                float d = rawOut[i] - mean;
                zOut[i] = d;
                zSq += d * d;
                rawOut[i] *= invRaw;
            }
            float zNorm = (float)Math.Sqrt(zSq);
            if (zNorm < 42f) return false;
            float invZ = 1.0f / zNorm;
            for (int i = 0; i < VEC_LEN; i++) zOut[i] *= invZ;
            return true;
        }
    }

    private static Bitmap RotateBitmap(Bitmap src, float angleDeg)
    {
        var dst = new Bitmap(src.Width, src.Height, PixelFormat.Format24bppRgb);
        using (var g = Graphics.FromImage(dst))
        {
            g.InterpolationMode = InterpolationMode.Bilinear;
            g.Clear(Color.FromArgb(22, 26, 36));
            g.TranslateTransform(src.Width / 2f, src.Height / 2f);
            g.RotateTransform(angleDeg);
            g.TranslateTransform(-src.Width / 2f, -src.Height / 2f);
            g.DrawImage(src, 0, 0, src.Width, src.Height);
        }
        return dst;
    }

    private static List<CardTemplate> LoadDeckTemplates(string deckPath, string artDir, bool includeExtra, float cropBottomFrac)
    {
        var ser = new JavaScriptSerializer { MaxJsonLength = 50 * 1024 * 1024 };
        var deck = ser.Deserialize<Dictionary<string, object>>(File.ReadAllText(deckPath));
        var templates = new List<CardTemplate>();
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        float[] angles = includeExtra ? new[] { 0f } : new[] { 0f, -7f, 7f };

        Action<string> loadSection = (secKey) =>
        {
            object listObj;
            if (!deck.TryGetValue(secKey, out listObj) || !(listObj is ArrayList)) return;
            foreach (object item in (ArrayList)listObj)
            {
                var c = item as Dictionary<string, object>;
                if (c == null) continue;
                string name = c.ContainsKey("name") ? Convert.ToString(c["name"]) : "";
                string id = c.ContainsKey("id") && c["id"] != null ? Convert.ToString(c["id"]) : "";
                string artFile = c.ContainsKey("artFile") && c["artFile"] != null ? Convert.ToString(c["artFile"]) : (id != "" ? id + ".jpg" : "");
                string ctStr = c.ContainsKey("cardType") && c["cardType"] != null ? Convert.ToString(c["cardType"]).ToLowerInvariant() : "monster";
                string frameKind = ctStr.Contains("trap") ? "trap" : (ctStr.Contains("spell") ? "spell" : "monster");
                int maxCopies = c.ContainsKey("count") && c["count"] != null ? Math.Max(1, Math.Min(3, Convert.ToInt32(c["count"]))) : 3;
                if (string.IsNullOrEmpty(name) || string.IsNullOrEmpty(artFile) || seen.Contains(name)) continue;

                string full = Path.Combine(artDir, artFile);
                if (!File.Exists(full)) continue;

                using (var bmp = new Bitmap(full))
                {
                    // Primary: inner 80% x top-38% (fits even on low resting outer cards!)
                    // Secondary: inner 80% x 68% square 16x16 (fits on EVERY raised hand AND zoomed hand strip!)
                    var crop = new RectangleF(bmp.Width * 0.10f, bmp.Height * 0.07f, bmp.Width * 0.80f, bmp.Height * cropBottomFrac);
                    var fullCrop = new RectangleF(bmp.Width * 0.10f, bmp.Height * 0.07f, bmp.Width * 0.80f, bmp.Height * 0.68f);
                    bool anyAdded = false;
                    foreach (float ang in angles)
                    {
                        Bitmap work = ang == 0f ? bmp : RotateBitmap(bmp, ang);
                        try
                        {
                            float[] zVec, rawVec, fzVec, frawVec;
                            float mR, mG, mB, fmR, fmG, fmB;
                            if (ExtractPatchVectors(work, crop, out zVec, out rawVec, out mR, out mG, out mB))
                            {
                                ExtractPatchVectorsSized(work, fullCrop, FULL_W, FULL_H, out fzVec, out frawVec, out fmR, out fmG, out fmB);
                                templates.Add(new CardTemplate
                                {
                                    Name = name,
                                    Id = id,
                                    ArtFile = artFile,
                                    Section = secKey,
                                    FrameKind = frameKind,
                                    MaxCopies = maxCopies,
                                    ZVec = zVec,
                                    RawVec = rawVec,
                                    MeanR = mR,
                                    MeanG = mG,
                                    MeanB = mB,
                                    FullZVec = fzVec,
                                    FullRawVec = frawVec,
                                    FullMeanR = fmR,
                                    FullMeanG = fmG,
                                    FullMeanB = fmB
                                });
                                anyAdded = true;
                            }
                        }
                        finally
                        {
                            if (ang != 0f) work.Dispose();
                        }
                    }
                    if (anyAdded) seen.Add(name);
                }
            }
        };

        loadSection("mainDeck");
        if (includeExtra) loadSection("extraDeck");
        return templates;
    }

    private static List<CardTemplate> LoadAllCachedTemplates(string indexPath, string artDir)
    {
        var ser = new JavaScriptSerializer { MaxJsonLength = 50 * 1024 * 1024 };
        var idx = ser.Deserialize<Dictionary<string, object>>(File.ReadAllText(indexPath));
        var templates = new List<CardTemplate>();
        object byIdObj;
        if (!idx.TryGetValue("byId", out byIdObj) || !(byIdObj is Dictionary<string, object>)) return templates;
        var byId = (Dictionary<string, object>)byIdObj;

        foreach (var kv in byId)
        {
            var c = kv.Value as Dictionary<string, object>;
            if (c == null) continue;
            string id = kv.Key;
            string name = c.ContainsKey("name") ? Convert.ToString(c["name"]) : "";
            string artFile = id + ".jpg";
            string full = Path.Combine(artDir, artFile);
            if (!File.Exists(full)) continue;
            using (var bmp = new Bitmap(full))
            {
                var crop = new RectangleF(bmp.Width * 0.08f, bmp.Height * 0.08f, bmp.Width * 0.84f, bmp.Height * 0.68f);
                float[] zVec, rawVec;
                float mR, mG, mB;
                if (ExtractPatchVectors(bmp, crop, out zVec, out rawVec, out mR, out mG, out mB))
                {
                    templates.Add(new CardTemplate
                    {
                        Name = name,
                        Id = id,
                        ArtFile = artFile,
                        Section = c.ContainsKey("cardType") ? Convert.ToString(c["cardType"]) : "Monster",
                        ZVec = zVec,
                        RawVec = rawVec,
                        MeanR = mR,
                        MeanG = mG,
                        MeanB = mB
                    });
                }
            }
        }
        return templates;
    }

    private static Dictionary<string, object> ScanHand(Bitmap screen, List<CardTemplate> templates)
    {
        int sw = screen.Width;
        int sh = screen.Height;

        // Auto-handle BOTH full 16:9 / 16:10 Master Duel screens (including Draw Phase raised cards!) AND cropped hand strips (aspect > 2.4)!
        double screenAspect = sw / (double)sh;
        bool isHandStrip = screenAspect > 2.4;
        int roiX = isHandStrip ? (int)(sw * 0.04) : (int)(sw * 0.24);
        int roiY = isHandStrip ? (int)(sh * 0.20) : (int)(sh * 0.825);
        int roiW = isHandStrip ? (int)(sw * 0.93) : (int)(sw * 0.52);
        int roiH = sh - roiY;
        var roi = new Rectangle(roiX, roiY, roiW, roiH);

        // Top-38% artwork patch width scales (covers raised 16:9, Draw Phase, resting 16:10, AND wide/narrow hand strips!)
        double[] artWidthFracs = isHandStrip
            ? new[] { 0.105, 0.125, 0.145, 0.165 }
            : new[] { 0.044, 0.050, 0.056, 0.062, 0.068 };
        var rawCandidates = new List<Detection>();
        float[] zBuf = new float[VEC_LEN];
        float[] rawBuf = new float[VEC_LEN];

        foreach (double frac in artWidthFracs)
        {
            double artPxW = sw * frac;
            // Inner 80% width x 38% height => aspect = 0.38 / 0.80 = 0.475 (with slight MD 3D vertical factor => 0.49)
            double artPxH = artPxW * 0.49;
            int stripW = Math.Max(PATCH_W + 2, (int)Math.Round(roiW * (PATCH_W / artPxW)));
            int stripH = Math.Max(PATCH_H + 2, (int)Math.Round(roiH * (PATCH_H / artPxH)));

            var strip = new FastStrip(screen, roi, stripW, stripH);

            for (int y = 0; y <= stripH - PATCH_H; y += 1)
            {
                for (int x = 0; x <= stripW - PATCH_W; x += 2)
                {
                    float mR, mG, mB;
                    int uiPix;
                    if (!strip.FillPatch(x, y, zBuf, rawBuf, out mR, out mG, out mB, out uiPix)) continue;
                    // Only filter neon-yellow/teal Draw-Phase [^] button in the far bottom-right corner of the hand!
                    if (x > stripW * 0.72 && uiPix >= (int)(PATCH_W * PATCH_H * 0.28)) continue;

                    // Deduplicate angle variants by card Name so secondScore is a DIFFERENT card!
                    float bestScore = -1f;
                    CardTemplate bestTpl = null;
                    float secondScore = -1f;
                    CardTemplate secondTpl = null;
                    float thirdScore = -1f;
                    CardTemplate thirdTpl = null;

                    for (int t = 0; t < templates.Count; t++)
                    {
                        CardTemplate cur = templates[t];
                        float sc = ScoreTemplate(zBuf, rawBuf, mR, mG, mB, cur);
                        if (bestTpl != null && cur.Name == bestTpl.Name)
                        {
                            if (sc > bestScore) { bestScore = sc; bestTpl = cur; }
                        }
                        else if (sc > bestScore)
                        {
                            if (secondTpl != null && secondTpl.Name != (bestTpl != null ? bestTpl.Name : ""))
                            {
                                thirdScore = secondScore; thirdTpl = secondTpl;
                            }
                            secondScore = bestScore; secondTpl = bestTpl;
                            bestScore = sc; bestTpl = cur;
                        }
                        else if (secondTpl != null && cur.Name == secondTpl.Name)
                        {
                            if (sc > secondScore) { secondScore = sc; secondTpl = cur; }
                        }
                        else if (sc > secondScore)
                        {
                            thirdScore = secondScore; thirdTpl = secondTpl;
                            secondScore = sc; secondTpl = cur;
                        }
                        else if (sc > thirdScore && (thirdTpl == null || cur.Name != thirdTpl.Name))
                        {
                            thirdScore = sc; thirdTpl = cur;
                        }
                    }

                    // Accept strong matches (>=0.72) OR clear margin winners (>=0.67 with >=0.10 lead over #2 card)
                    bool okMatch = bestTpl != null && (bestScore >= 0.72f || (bestScore >= 0.67f && (bestScore - secondScore) >= 0.10f));
                    if (okMatch)
                    {
                        int nx = roiX + (int)Math.Round(x * (roiW / (double)stripW));
                        int ny = roiY + (int)Math.Round(y * (roiH / (double)stripH));
                        int nw = (int)Math.Round(artPxW);
                        int nh = (int)Math.Round(artPxH);

                        var alts = new List<Dictionary<string, object>>();
                        if (secondTpl != null) alts.Add(new Dictionary<string, object> { { "name", secondTpl.Name }, { "confidence", Math.Round(secondScore, 3) } });
                        if (thirdTpl != null) alts.Add(new Dictionary<string, object> { { "name", thirdTpl.Name }, { "confidence", Math.Round(thirdScore, 3) } });

                        rawCandidates.Add(new Detection
                        {
                            Name = bestTpl.Name,
                            Id = bestTpl.Id,
                            ArtFile = bestTpl.ArtFile,
                            Confidence = Math.Round(bestScore, 3),
                            X = nx,
                            Y = ny,
                            W = nw,
                            H = nh,
                            Alternatives = alts
                        });
                    }
                }
            }
        }

        // Greedy Non-Maximum Suppression by horizontal center distance
        rawCandidates.Sort((a, b) => b.Confidence.CompareTo(a.Confidence));
        double minSepX = isHandStrip ? sw * 0.098 : sw * 0.049;
        var kept = new List<Detection>();

        foreach (var cand in rawCandidates)
        {
            double cx = cand.X + cand.W * 0.5;
            bool overlaps = false;
            foreach (var k in kept)
            {
                double kx = k.X + k.W * 0.5;
                if (Math.Abs(cx - kx) < minSepX)
                {
                    overlaps = true;
                    break;
                }
            }
            if (!overlaps)
            {
                kept.Add(cand);
                if (kept.Count >= 7) break;
            }
        }

        kept.Sort((a, b) => a.X.CompareTo(b.X));

        // Y-Row Alignment & Stride Outlier Pruning: real Master Duel hand cards lie on one smooth horizontal arc!
        // Removes off-row false positives (e.g. yellow card name bars above the artwork or background grass on edges).
        if (kept.Count >= 3)
        {
            var strong = kept.Where(d => d.Confidence >= 0.78).ToList();
            if (strong.Count >= 2)
            {
                var ys = strong.Select(d => d.Y).OrderBy(v => v).ToList();
                int medY = ys[ys.Count / 2];
                // Asymmetric vertical tolerance: popped-up Draw Phase cards rise ABOVE medY,
                // while real hand cards NEVER sit >3.2% screen height BELOW medY (bottom border/glow false positives!).
                int maxDyUp = isHandStrip ? (int)(sh * 0.26) : (int)(sh * 0.080);
                int maxDyDown = isHandStrip ? (int)(sh * 0.16) : (int)(sh * 0.032);
                kept = kept.Where(d => ((d.Y >= medY - maxDyUp && d.Y <= medY + maxDyDown) || d.Confidence >= 0.86)).ToList();
            }
            // Trim weak edge false positives sitting on stone/grass/deck margins outside the real hand cluster
            if (kept.Count >= 4)
            {
                double medConf = kept.Select(d => d.Confidence).OrderBy(v => v).ElementAt(kept.Count / 2);
                if (medConf >= 0.78)
                {
                    while (kept.Count >= 4 && kept[0].Confidence < 0.72 && kept[0].X < (isHandStrip ? sw * 0.14 : sw * 0.30)) kept.RemoveAt(0);
                    while (kept.Count >= 4 && kept[kept.Count - 1].Confidence < 0.72 && kept[kept.Count - 1].X > (isHandStrip ? sw * 0.84 : sw * 0.65)) kept.RemoveAt(kept.Count - 1);
                }
            }
            if (!isHandStrip && kept.Count > 5)
            {
                while (kept.Count > 5 && kept[0].Confidence < 0.76 && kept[0].X < sw * 0.30) kept.RemoveAt(0);
                while (kept.Count > 5 && kept[kept.Count - 1].Confidence < 0.76 && kept[kept.Count - 1].X > sw * 0.64) kept.RemoveAt(kept.Count - 1);
            }
            if (isHandStrip && kept.Count > 5)
            {
                while (kept.Count > 5 && kept[0].Confidence < 0.77 && kept[0].X < sw * 0.09) kept.RemoveAt(0);
                while (kept.Count > 5 && kept[kept.Count - 1].Confidence < 0.77 && kept[kept.Count - 1].X > sw * 0.85) kept.RemoveAt(kept.Count - 1);
            }
        }

        // Helper: read the 100% unoccluded card frame band right ABOVE the artwork (name/type bar!) to classify trap vs spell vs monster!
        Func<int, int, int, string> detectFrameKindAboveArt = (rx, ry, cw) =>
        {
            int y0 = Math.Max(0, ry - (int)(cw * 0.34));
            int y1 = Math.Max(0, ry - (int)(cw * 0.06));
            int x0 = Math.Max(0, rx + (int)(cw * 0.05));
            int x1 = Math.Min(sw - 1, rx + (int)(cw * 0.92));
            if (y1 <= y0 + 2 || x1 <= x0 + 4) return "";
            double sR = 0, sG = 0, sB = 0; int cnt = 0;
            for (int py = y0; py <= y1; py += 2)
            {
                for (int px = x0; px <= x1; px += 3)
                {
                    Color c = screen.GetPixel(px, py);
                    if (c.R > 210 && c.G > 210 && c.B > 210) continue;
                    if (c.R < 35 && c.G < 35 && c.B < 35) continue;
                    sR += c.R; sG += c.G; sB += c.B; cnt++;
                }
            }
            if (cnt < 8) return "";
            double mR = sR / cnt, mG = sG / cnt, mB = sB / cnt;
            if (mR > mG + 22 && mB > mG + 10) return "trap";
            if (mG > mR + 14 && mB > mR + 4) return "spell";
            if (mR > mB + 22 && mR >= mG) return "monster";
            return "";
        };

        // Uniform-Stride Gap-Fill Rescue: Master Duel fans hand cards at a uniform X stride (~6.4% screen width).
        // If two detected cards have a ~2x stride gap between them (e.g. a glowing pale Mulcharmy!), probe the exact midpoint!
        if (kept.Count >= 2 && kept.Count < 7)
        {
            var gaps = new List<double>();
            double minG = isHandStrip ? sw * 0.12 : sw * 0.052;
            double maxG = isHandStrip ? sw * 0.22 : sw * 0.088;
            for (int i = 1; i < kept.Count; i++)
            {
                double dx = (kept[i].X + kept[i].W * 0.5) - (kept[i - 1].X + kept[i - 1].W * 0.5);
                if (dx >= minG && dx <= maxG) gaps.Add(dx);
            }
            double strideX = gaps.Count > 0 ? gaps.Average() : (isHandStrip ? sw * 0.165 : sw * 0.068);
            // If the rightmost detection sits far past the uniform hand stride (> 1.30x stride, e.g. on the Draw Phase [^] button!),
            // discard it so our exact-stride masked probe scans Card #5's TRUE position instead!
            if (gaps.Count >= 2 && kept.Count >= 4)
            {
                double lastGap = (kept[kept.Count - 1].X + kept[kept.Count - 1].W * 0.5) - (kept[kept.Count - 2].X + kept[kept.Count - 2].W * 0.5);
                if (lastGap > strideX * 1.28)
                {
                    kept.RemoveAt(kept.Count - 1);
                }
            }
            var rescued = new List<Detection>();

            for (int i = 1; i < kept.Count; i++)
            {
                double cxL = kept[i - 1].X + kept[i - 1].W * 0.5;
                double cxR = kept[i].X + kept[i].W * 0.5;
                double dx = cxR - cxL;
                if (dx >= strideX * 1.65 && dx <= strideX * 2.45)
                {
                    double midCx = (cxL + cxR) * 0.5;
                    int avgW = (kept[i - 1].W + kept[i].W) / 2;
                    int avgH = (kept[i - 1].H + kept[i].H) / 2;
                    int avgY = (kept[i - 1].Y + kept[i].Y) / 2;

                    float bestSc = -1f;
                    CardTemplate bestT = null;
                    float secSc = -1f;
                    CardTemplate secT = null;
                    int bestX = (int)(midCx - avgW * 0.5);
                    int bestY = avgY;

                    for (int dy = -6; dy <= 6; dy += 2)
                    {
                        for (int ox = -6; ox <= 6; ox += 2)
                        {
                            int rx = (int)Math.Max(0, Math.Min(sw - avgW - 1, midCx - avgW * 0.5 + ox));
                            int ry = (int)Math.Max(0, Math.Min(sh - avgH - 1, avgY + dy));
                            float[] gz, gr;
                            float gmR, gmG, gmB;
                            if (!ExtractPatchVectors(screen, new RectangleF(rx, ry, avgW, avgH), out gz, out gr, out gmR, out gmG, out gmB)) continue;
                            for (int t = 0; t < templates.Count; t++)
                            {
                                float sc = ScoreTemplate(gz, gr, gmR, gmG, gmB, templates[t]);
                                if (sc > bestSc)
                                {
                                    if (bestT != null && bestT.Name != templates[t].Name) { secSc = bestSc; secT = bestT; }
                                    bestSc = sc; bestT = templates[t]; bestX = rx; bestY = ry;
                                }
                                else if (sc > secSc && (bestT == null || templates[t].Name != bestT.Name))
                                {
                                    secSc = sc; secT = templates[t];
                                }
                            }
                        }
                    }

                    if (bestT != null && bestSc >= 0.52f)
                    {
                        var alts = new List<Dictionary<string, object>>();
                        if (secT != null) alts.Add(new Dictionary<string, object> { { "name", secT.Name }, { "confidence", Math.Round(secSc, 3) } });
                        rescued.Add(new Detection
                        {
                            Name = bestT.Name,
                            Id = bestT.Id,
                            ArtFile = bestT.ArtFile,
                            Confidence = Math.Round(bestSc, 3),
                            X = bestX,
                            Y = bestY,
                            W = avgW,
                            H = avgH,
                            Alternatives = alts
                        });
                    }
                }
            }
            if (rescued.Count > 0)
            {
                kept.AddRange(rescued);
                kept.Sort((a, b) => a.X.CompareTo(b.X));
            }

            // Left & Right Edge Stride Rescue (with UI-occlusion masking + unoccluded card-frame Trap/Spell/Monster lock!)
            Func<double, int, int, int, Detection> probeSlot = (targetCx, pW, pH, pY) =>
            {
                if (targetCx - pW * 0.5 < roiX || targetCx + pW * 0.5 > roiX + roiW + pW * 0.15) return null;
                foreach (var k in kept) if (Math.Abs((k.X + k.W * 0.5) - targetCx) < minSepX * 0.85) return null;
                string frameHint = detectFrameKindAboveArt((int)(targetCx - pW * 0.5), pY, pW);
                float bestSc = -1f, secSc = -1f;
                CardTemplate bestT = null, secT = null;
                int bestX = (int)(targetCx - pW * 0.5), bestY = pY;
                bool sawUiMask = false;
                int yRange = isHandStrip ? 18 : 10;
                for (int dy = -yRange; dy <= yRange; dy += 3)
                {
                    for (int ox = -12; ox <= 12; ox += 3)
                    {
                        int rx = (int)Math.Max(0, Math.Min(sw - pW - 1, targetCx - pW * 0.5 + ox));
                        int ry = (int)Math.Max(roiY, Math.Min(sh - pH - 1, pY + dy));
                        float[] mRgb; bool[] mMask; int uiCnt;
                        ExtractRawAndUiMask(screen, new RectangleF(rx, ry, pW, pH), PATCH_W, PATCH_H, out mRgb, out mMask, out uiCnt);
                        bool useMask = uiCnt >= (int)(PATCH_W * PATCH_H * 0.08);
                        if (useMask) sawUiMask = true;
                        float[] gz = null, gr = null; float gmR = 0, gmG = 0, gmB = 0;
                        if (!useMask && !ExtractPatchVectors(screen, new RectangleF(rx, ry, pW, pH), out gz, out gr, out gmR, out gmG, out gmB)) continue;
                        for (int t = 0; t < templates.Count; t++)
                        {
                            if (!string.IsNullOrEmpty(frameHint) && !string.IsNullOrEmpty(templates[t].FrameKind) && templates[t].FrameKind != frameHint) continue;
                            float sc = useMask
                                ? ScoreMaskedPatch(mRgb, mMask, templates[t], false)
                                : ScoreTemplate(gz, gr, gmR, gmG, gmB, templates[t]);
                            if (sc > bestSc)
                            {
                                if (bestT != null && bestT.Name != templates[t].Name) { secSc = bestSc; secT = bestT; }
                                bestSc = sc; bestT = templates[t]; bestX = rx; bestY = ry;
                            }
                            else if (sc > secSc && (bestT == null || templates[t].Name != bestT.Name))
                            {
                                secSc = sc; secT = templates[t];
                            }
                        }
                    }
                }
                bool passThresh = (sawUiMask && !string.IsNullOrEmpty(frameHint))
                    ? (bestSc >= 0.44f)
                    : (bestSc >= 0.69f || (bestSc >= 0.62f && (bestSc - secSc) >= 0.08f));
                if (bestT != null && passThresh)
                {
                    var alts = new List<Dictionary<string, object>>();
                    if (secT != null) alts.Add(new Dictionary<string, object> { { "name", secT.Name }, { "confidence", Math.Round(secSc, 3) } });
                    return new Detection { Name = bestT.Name, Id = bestT.Id, ArtFile = bestT.ArtFile, Confidence = Math.Round(bestSc, 3), X = bestX, Y = bestY, W = pW, H = pH, Alternatives = alts };
                }
                return null;
            };

            // Probe RIGHT edge first (Card #5 behind Draw Phase [grid][^] button), then LEFT edge!
            for (int iter = 0; iter < 3 && kept.Count < 5; iter++)
            {
                bool addedEdge = false;
                int avgW = (int)Math.Round(kept.Average(k => k.W));
                int avgH = (int)Math.Round(kept.Average(k => k.H));
                int medY = kept.Select(k => k.Y).OrderBy(v => v).ElementAt(kept.Count / 2);
                double rightCx = kept[kept.Count - 1].X + kept[kept.Count - 1].W * 0.5 + strideX;
                var rightDet = probeSlot(rightCx, avgW, avgH, medY);
                if (rightDet != null) { kept.Add(rightDet); addedEdge = true; }
                if (kept.Count < 5)
                {
                    double leftCx = kept[0].X + kept[0].W * 0.5 - strideX;
                    var leftDet = probeSlot(leftCx, avgW, avgH, medY);
                    if (leftDet != null) { kept.Add(leftDet); addedEdge = true; }
                }
                if (!addedEdge) break;
                kept.Sort((a, b) => a.X.CompareTo(b.X));
            }
        }

        // Helper: detect if the lower/right region of a card art box is occluded by Master Duel's Draw Phase [grid][^] UI button!
        Func<int, int, int, int, bool> hasBottomUiOcclusion = (rx, ry, cw, fullH) =>
        {
            int y0 = Math.Min(sh - 1, ry + (int)(fullH * 0.35));
            int y1 = Math.Min(sh - 1, ry + fullH - 1);
            int x0 = Math.Max(0, rx);
            int x1 = Math.Min(sw - 1, rx + cw - 1);
            if (y1 <= y0 || x1 <= x0) return false;
            int total = 0, uiPix = 0;
            for (int py = y0; py <= y1; py += 3)
            {
                for (int px = x0; px <= x1; px += 3)
                {
                    Color c = screen.GetPixel(px, py);
                    total++;
                    bool isDarkChrome = (c.R < 24 && c.G < 26 && c.B < 30);
                    bool isYellowGlow = (c.R > 185 && c.G > 175 && c.B < 95 && Math.Abs(c.R - c.G) < 55);
                    bool isTealButton = (c.G > 105 && c.G > c.R + 18 && c.B > 65 && c.B < 175);
                    if (isDarkChrome || isYellowGlow || isTealButton) uiPix++;
                }
            }
            return total > 0 && (uiPix / (double)total) >= 0.16;
        };

        // Post-Detection Full-Art 16x16 Square Verification + Pixel-Masked Draw-Phase Occlusion Immunity + Deck MaxCopies Enforcement Pass:
        var verified = new List<Detection>();
        for (int ki = 0; ki < kept.Count; ki++)
        {
            var d = kept[ki];
            int fullH = (int)Math.Round(d.W * 0.85);
            // Draw Phase [grid][^] prompt bar ONLY sits over the rightmost 1-2 cards! Never mask clean green cards on the left/center!
            // NOTE: On full-screen 1920x1080 resting/Draw-Phase hands, d.Y + fullH can exceed sh-1, so clamp fullH instead of skipping occlusion check!
            bool inRightUiZone = (ki >= kept.Count - 2) && (d.X + d.W * 0.5 > roiX + roiW * 0.55);
            int availH = Math.Max(d.H, Math.Min(fullH, sh - 1 - d.Y));
            bool occludedUi = inRightUiZone && hasBottomUiOcclusion(d.X, d.Y, d.W, availH);
            bool useFull = (d.Y + fullH <= sh - 1) && !occludedUi;
            string detectedFrame = occludedUi ? detectFrameKindAboveArt(d.X, d.Y, d.W) : "";
            var perName = new Dictionary<string, Tuple<CardTemplate, float, int, int>>(StringComparer.OrdinalIgnoreCase);

            int oyMin = -4, oyMax = useFull ? 8 : 6, oyStep = 2;
            int oxMin = -4, oxMax = 4, oxStep = 2;
            for (int oy = oyMin; oy <= oyMax; oy += oyStep)
            {
                for (int ox = oxMin; ox <= oxMax; ox += oxStep)
                {
                    int rx = Math.Max(0, Math.Min(sw - d.W - 1, d.X + ox));
                    int ry = Math.Max(0, Math.Min(sh - (useFull ? fullH : d.H) - 1, d.Y + oy));

                    if (occludedUi)
                    {
                        // Pixel-masked scoring ignores the yellow/green [grid][^] button completely + enforces exact unoccluded Frame Type (Trap/Spell/Monster)!
                        float[] mRgbTop; bool[] mMaskTop; int uiTop;
                        ExtractRawAndUiMask(screen, new RectangleF(rx, ry, d.W, d.H), PATCH_W, PATCH_H, out mRgbTop, out mMaskTop, out uiTop);
                        float[] mRgbFull = null; bool[] mMaskFull = null; int uiFull = 0;
                        bool canMaskFull = (ry + fullH <= sh - 1);
                        if (canMaskFull) ExtractRawAndUiMask(screen, new RectangleF(rx, ry, d.W, fullH), FULL_W, FULL_H, out mRgbFull, out mMaskFull, out uiFull);

                        for (int t = 0; t < templates.Count; t++)
                        {
                            CardTemplate cur = templates[t];
                            if (!string.IsNullOrEmpty(detectedFrame) && !string.IsNullOrEmpty(cur.FrameKind) && cur.FrameKind != detectedFrame) continue;
                            float sTop = ScoreMaskedPatch(mRgbTop, mMaskTop, cur, false);
                            float sFull = canMaskFull ? ScoreMaskedPatch(mRgbFull, mMaskFull, cur, true) : 0f;
                            float sc = sFull > 0f ? (0.55f * sTop + 0.45f * sFull) : sTop;
                            Tuple<CardTemplate, float, int, int> prev;
                            if (!perName.TryGetValue(cur.Name, out prev) || sc > prev.Item2)
                                perName[cur.Name] = Tuple.Create(cur, sc, rx, ry);
                        }
                        continue;
                    }

                    float[] tz, tr;
                    float tmR, tmG, tmB;
                    if (!ExtractPatchVectors(screen, new RectangleF(rx, ry, d.W, d.H), out tz, out tr, out tmR, out tmG, out tmB)) continue;

                    float[] fz = null, fr = null;
                    float fmR = 0f, fmG = 0f, fmB = 0f;
                    if (useFull)
                    {
                        if (!ExtractPatchVectorsSized(screen, new RectangleF(rx, ry, d.W, fullH), FULL_W, FULL_H, out fz, out fr, out fmR, out fmG, out fmB)) continue;
                    }

                    for (int t = 0; t < templates.Count; t++)
                    {
                        CardTemplate cur = templates[t];
                        float tSc = ScoreTemplate(tz, tr, tmR, tmG, tmB, cur);
                        float sc;
                        if (useFull)
                        {
                            float fSc = ScoreFullTemplate(fz, fr, fmR, fmG, fmB, cur);
                            sc = (tSc >= 0.75f && fSc < tSc - 0.16f) ? (0.82f * tSc + 0.18f * fSc) : (0.35f * tSc + 0.65f * fSc);
                        }
                        else sc = tSc;
                        Tuple<CardTemplate, float, int, int> prev;
                        if (!perName.TryGetValue(cur.Name, out prev) || sc > prev.Item2)
                        {
                            perName[cur.Name] = Tuple.Create(cur, sc, rx, ry);
                        }
                    }
                }
            }

            var ranked = perName.Values.OrderByDescending(v => v.Item2).ToList();
            if (ranked.Count > 0 && ranked[0].Item2 >= (occludedUi ? (!string.IsNullOrEmpty(detectedFrame) ? 0.42f : 0.50f) : (useFull ? 0.54f : 0.56f)))
            {
                var top = ranked[0];
                var alts = new List<Dictionary<string, object>>();
                if (ranked.Count > 1) alts.Add(new Dictionary<string, object> { { "name", ranked[1].Item1.Name }, { "confidence", Math.Round(ranked[1].Item2, 3) } });
                if (ranked.Count > 2) alts.Add(new Dictionary<string, object> { { "name", ranked[2].Item1.Name }, { "confidence", Math.Round(ranked[2].Item2, 3) } });
                verified.Add(new Detection
                {
                    Name = top.Item1.Name,
                    Id = top.Item1.Id,
                    ArtFile = top.Item1.ArtFile,
                    Confidence = Math.Round(top.Item2, 3),
                    X = top.Item3,
                    Y = top.Item4,
                    W = d.W,
                    H = d.H,
                    Alternatives = alts,
                    RankedCandidates = ranked.Select(r => Tuple.Create(r.Item1, r.Item2)).ToList()
                });
            }
        }

        // Enforce legal deck MaxCopies (assign strongest slots first!)
        var copyCounts = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
        var byConf = verified.OrderByDescending(v => v.Confidence).ToList();
        foreach (var d in byConf)
        {
            if (d.RankedCandidates == null || d.RankedCandidates.Count == 0) continue;
            foreach (var cand in d.RankedCandidates)
            {
                int used = 0;
                copyCounts.TryGetValue(cand.Item1.Name, out used);
                int maxC = cand.Item1.MaxCopies > 0 ? cand.Item1.MaxCopies : 3;
                if (used < maxC)
                {
                    d.Name = cand.Item1.Name;
                    d.Id = cand.Item1.Id;
                    d.ArtFile = cand.Item1.ArtFile;
                    d.Confidence = Math.Round(cand.Item2, 3);
                    copyCounts[cand.Item1.Name] = used + 1;
                    break;
                }
            }
        }
        verified.Sort((a, b) => a.X.CompareTo(b.X));
        kept = verified;

        var outCards = kept.Select(d => new Dictionary<string, object>
        {
            { "name", d.Name },
            { "id", d.Id },
            { "artFile", d.ArtFile },
            { "confidence", d.Confidence },
            { "x", d.X },
            { "y", d.Y },
            { "width", d.W },
            { "height", d.H },
            { "alternatives", d.Alternatives }
        }).ToList();

        return new Dictionary<string, object>
        {
            { "ok", true },
            { "mode", "hand" },
            { "screenWidth", sw },
            { "screenHeight", sh },
            { "templatesLoaded", templates.Count },
            { "cards", outCards }
        };
    }

    private static Dictionary<string, object> ScanDeckScreenshot(Bitmap img, List<CardTemplate> templates)
    {
        int w = img.Width;
        int h = img.Height;
        double aspect = w / (double)h;

        Rectangle mainRoi;
        Rectangle extraRoi;
        double artFracW;

        if (aspect > 1.55)
        {
            // Full 16:9 Master Duel Deck Editor
            mainRoi = new Rectangle((int)(w * 0.255), (int)(h * 0.195), (int)(w * 0.415), (int)(h * 0.525));
            extraRoi = new Rectangle((int)(w * 0.255), (int)(h * 0.720), (int)(w * 0.415), (int)(h * 0.235));
            artFracW = 0.0265;
        }
        else
        {
            // Cropped Master Duel decklist image (10 columns wide)
            mainRoi = new Rectangle(0, 0, w, (int)(h * 0.62));
            extraRoi = new Rectangle(0, (int)(h * 0.68), w, h - (int)(h * 0.68));
            artFracW = 0.057;
        }

        Func<Rectangle, List<Dictionary<string, object>>> scanRegion = (roi) =>
        {
            double artPxW = w * artFracW;
            double artPxH = artPxW * (PATCH_H / (double)PATCH_W);
            int stripW = Math.Max(PATCH_W + 2, (int)Math.Round(roi.Width * (PATCH_W / artPxW)));
            int stripH = Math.Max(PATCH_H + 2, (int)Math.Round(roi.Height * (PATCH_H / artPxH)));
            var strip = new FastStrip(img, roi, stripW, stripH);

            float[] zBuf = new float[VEC_LEN];
            float[] rawBuf = new float[VEC_LEN];
            var cands = new List<Detection>();

            for (int y = 0; y <= stripH - PATCH_H; y += 2)
            {
                for (int x = 0; x <= stripW - PATCH_W; x += 2)
                {
                    float mR, mG, mB;
                    int uiPix;
                    if (!strip.FillPatch(x, y, zBuf, rawBuf, out mR, out mG, out mB, out uiPix)) continue;
                    // Only filter neon-yellow/teal Draw-Phase [^] button in the far bottom-right corner of the hand!
                    if (x > stripW * 0.72 && uiPix >= (int)(PATCH_W * PATCH_H * 0.28)) continue;
                    float bestScore = -1f;
                    CardTemplate bestTpl = null;
                    for (int t = 0; t < templates.Count; t++)
                    {
                        float sc = ScoreTemplate(zBuf, rawBuf, mR, mG, mB, templates[t]);
                        if (sc > bestScore) { bestScore = sc; bestTpl = templates[t]; }
                    }
                    if (bestTpl != null && bestScore >= 0.72f)
                    {
                        cands.Add(new Detection
                        {
                            Name = bestTpl.Name,
                            Id = bestTpl.Id,
                            ArtFile = bestTpl.ArtFile,
                            Confidence = Math.Round(bestScore, 3),
                            X = roi.X + (int)Math.Round(x * (roi.Width / (double)stripW)),
                            Y = roi.Y + (int)Math.Round(y * (roi.Height / (double)stripH)),
                            W = (int)Math.Round(artPxW),
                            H = (int)Math.Round(artPxH)
                        });
                    }
                }
            }

            cands.Sort((a, b) => b.Confidence.CompareTo(a.Confidence));
            double minSepX = artPxW * 1.40;
            double minSepY = artPxH * 2.10;
            var kept = new List<Detection>();
            foreach (var cand in cands)
            {
                bool ov = false;
                foreach (var k in kept)
                {
                    if (Math.Abs(cand.X - k.X) < minSepX && Math.Abs(cand.Y - k.Y) < minSepY)
                    {
                        ov = true;
                        break;
                    }
                }
                if (!ov) kept.Add(cand);
            }

            // Sort top-to-bottom by row, then left-to-right
            double rowBucket = Math.Max(20.0, artPxH * 1.1);
            kept.Sort((a, b) =>
            {
                int ra = (int)Math.Round(a.Y / rowBucket);
                int rb = (int)Math.Round(b.Y / rowBucket);
                return ra != rb ? ra.CompareTo(rb) : a.X.CompareTo(b.X);
            });

            return kept.Select(d => new Dictionary<string, object>
            {
                { "name", d.Name },
                { "id", d.Id },
                { "artFile", d.ArtFile },
                { "confidence", d.Confidence },
                { "x", d.X },
                { "y", d.Y }
            }).ToList();
        };

        var mainCards = scanRegion(mainRoi);
        var extraCards = scanRegion(extraRoi);

        return new Dictionary<string, object>
        {
            { "ok", true },
            { "mode", "deck-screenshot" },
            { "imageWidth", w },
            { "imageHeight", h },
            { "layout", aspect > 1.55 ? "fullscreen-editor" : "cropped-grid" },
            { "mainCards", mainCards },
            { "extraCards", extraCards }
        };
    }

    private static Dictionary<string, object> ScanOppField(Bitmap screen, List<CardTemplate> templates)
    {
        int sw = screen.Width;
        int sh = screen.Height;

        var mzone = new List<Dictionary<string, object>>();
        var szone = new List<Dictionary<string, object>>();

        // Helper: probe a single Master Duel zone center against all cached card templates (returns best match if >= thresh)
        Func<double, double, double, double, float, Dictionary<string, object>> probeZone = (cxFrac, cyFrac, wFrac, hFrac, thresh) =>
        {
            int cw = Math.Max(20, (int)Math.Round(sw * wFrac));
            int ch = Math.Max(20, (int)Math.Round(sh * hFrac));
            int cx = (int)Math.Round(sw * cxFrac);
            int cy = (int)Math.Round(sh * cyFrac);
            float bestSc = -1f, secSc = -1f;
            CardTemplate bestT = null;

            for (int dy = -12; dy <= 12; dy += 4)
            {
                for (int dx = -12; dx <= 12; dx += 4)
                {
                    int rx = Math.Max(0, Math.Min(sw - cw - 1, cx - cw / 2 + dx));
                    int ry = Math.Max(0, Math.Min(sh - ch - 1, cy - ch / 2 + dy));
                    float[] tz, tr;
                    float tmR, tmG, tmB;
                    if (!ExtractPatchVectors(screen, new RectangleF(rx, ry, cw, ch), out tz, out tr, out tmR, out tmG, out tmB)) continue;
                    for (int t = 0; t < templates.Count; t++)
                    {
                        float sc = ScoreTemplate(tz, tr, tmR, tmG, tmB, templates[t]);
                        if (sc > bestSc)
                        {
                            if (bestT != null && bestT.Name != templates[t].Name) secSc = bestSc;
                            bestSc = sc; bestT = templates[t];
                        }
                        else if (sc > secSc && (bestT == null || templates[t].Name != bestT.Name)) secSc = sc;
                    }
                }
            }
            if (bestT != null && bestSc >= thresh && (bestSc - secSc) >= 0.045f)
            {
                return new Dictionary<string, object>
                {
                    { "name", bestT.Name },
                    { "code", int.Parse(bestT.Id) },
                    { "artFile", bestT.ArtFile },
                    { "confidence", Math.Round(bestSc, 3) }
                };
            }
            return null;
        };

        // Helper: detect if a S/T zone holds a face-down Set card (distinct rectangular card back vs empty field tile)
        Func<double, double, bool> isSetCardInZone = (cxFrac, cyFrac) =>
        {
            int cx = (int)Math.Round(sw * cxFrac);
            int cy = (int)Math.Round(sh * cyFrac);
            int hw = Math.Max(10, (int)(sw * 0.018));
            int hh = Math.Max(10, (int)(sh * 0.025));
            double sumB = 0, sumR = 0, sumG = 0, sumSq = 0;
            int cnt = 0;
            for (int py = Math.Max(0, cy - hh); py <= Math.Min(sh - 1, cy + hh); py += 3)
            {
                for (int px = Math.Max(0, cx - hw); px <= Math.Min(sw - 1, cx + hw); px += 3)
                {
                    Color c = screen.GetPixel(px, py);
                    double lum = 0.299 * c.R + 0.587 * c.G + 0.114 * c.B;
                    sumR += c.R; sumG += c.G; sumB += c.B; sumSq += lum * lum; cnt++;
                }
            }
            if (cnt < 10) return false;
            double mR = sumR / cnt, mG = sumG / cnt, mB = sumB / cnt;
            double mLum = 0.299 * mR + 0.587 * mG + 0.114 * mB;
            double varLum = Math.Max(0, (sumSq / cnt) - mLum * mLum);
            // Master Duel card backs are warm dark brown/orange or dark sleeved rectangles with noticeable edge/oval contrast
            bool isWarmBack = (mR > mB + 15 && mR > 45 && mR < 160 && mLum > 35 && mLum < 125);
            bool isDarkSleeve = (mLum < 55 && varLum > 180);
            return isWarmBack || isDarkSleeve;
        };

        // 1. Scan Opponent 5 MMZ + 2 EMZ
        double[] mmzX = new[] { 0.312, 0.406, 0.500, 0.594, 0.688 };
        for (int i = 0; i < 5; i++)
        {
            var hit = probeZone(mmzX[i], 0.305, 0.044, 0.072, 0.82f);
            if (hit != null)
            {
                hit["slot"] = "OPP-M" + (i + 1);
                hit["def"] = false;
                mzone.Add(hit);
            }
        }
        double[] emzX = new[] { 0.402, 0.598 };
        for (int i = 0; i < 2; i++)
        {
            var hit = probeZone(emzX[i], 0.455, 0.046, 0.074, 0.82f);
            if (hit != null)
            {
                hit["slot"] = i == 0 ? "EMZ-L" : "EMZ-R";
                hit["def"] = false;
                mzone.Add(hit);
            }
        }

        // 2. Scan Opponent 5 S/T Zones + Field Zone
        double[] stX = new[] { 0.320, 0.410, 0.500, 0.590, 0.680 };
        int setCount = 0;
        for (int i = 0; i < 5; i++)
        {
            var hit = probeZone(stX[i], 0.185, 0.040, 0.064, 0.83f);
            if (hit != null)
            {
                hit["slot"] = "OPP-ST" + (i + 1);
                hit["faceDown"] = false;
                szone.Add(hit);
            }
            else if (isSetCardInZone(stX[i], 0.185))
            {
                setCount++;
                szone.Add(new Dictionary<string, object>
                {
                    { "slot", "OPP-ST" + (i + 1) },
                    { "name", "Infinite Impermanence" },
                    { "code", 10045474 },
                    { "faceDown", true },
                    { "unknownSet", true }
                });
            }
        }
        var fzHit = probeZone(0.768, 0.275, 0.040, 0.064, 0.73f);
        if (fzHit != null)
        {
            fzHit["slot"] = "OPP-FZ";
            fzHit["faceDown"] = false;
            szone.Add(fzHit);
        }

        // 3. Estimate Opponent Unknown Hand Count along top edge (y = 0.01..0.06, x = 0.30..0.70)
        int handCardsEst = 0;
        int yBand = Math.Max(4, (int)(sh * 0.028));
        bool inCard = false;
        int runPx = 0;
        int minCardPx = Math.Max(14, (int)(sw * 0.028));
        for (int px = (int)(sw * 0.30); px <= (int)(sw * 0.70); px += 2)
        {
            Color c = screen.GetPixel(px, yBand);
            double lum = 0.299 * c.R + 0.587 * c.G + 0.114 * c.B;
            bool isCardPixel = (c.R > c.B + 8 && lum > 30 && lum < 175) || (lum < 65 && (c.R + c.G + c.B) > 25);
            if (isCardPixel) { runPx += 2; inCard = true; }
            else
            {
                if (inCard && runPx >= minCardPx) handCardsEst += Math.Max(1, (int)Math.Round(runPx / (sw * 0.058)));
                inCard = false; runPx = 0;
            }
        }
        if (inCard && runPx >= minCardPx) handCardsEst += Math.Max(1, (int)Math.Round(runPx / (sw * 0.058)));
        handCardsEst = Math.Min(6, handCardsEst);

        return new Dictionary<string, object>
        {
            { "ok", true },
            { "mode", "opp-field" },
            { "imageWidth", sw },
            { "imageHeight", sh },
            { "mzone", mzone },
            { "szone", szone },
            { "setBackrowCount", setCount },
            { "unknownHandCount", handCardsEst }
        };
    }

    public static int Main(string[] args)
    {
        try
        {
            string mode = "hand";
            string deckPath = "";
            string artDir = "";
            string indexPath = "";
            string imagePath = "";

            for (int i = 0; i < args.Length; i++)
            {
                if (args[i] == "--mode" && i + 1 < args.Length) mode = args[++i];
                else if (args[i] == "--deck" && i + 1 < args.Length) deckPath = args[++i];
                else if (args[i] == "--art-dir" && i + 1 < args.Length) artDir = args[++i];
                else if (args[i] == "--index" && i + 1 < args.Length) indexPath = args[++i];
                else if (args[i] == "--image" && i + 1 < args.Length) imagePath = args[++i];
            }

            var sw = System.Diagnostics.Stopwatch.StartNew();
            Bitmap bmp = !string.IsNullOrEmpty(imagePath) ? new Bitmap(imagePath) : CaptureScreen();
            Dictionary<string, object> result;

            using (bmp)
            {
                if (mode == "deck-screenshot")
                {
                    var templates = !string.IsNullOrEmpty(indexPath) && File.Exists(indexPath)
                        ? LoadAllCachedTemplates(indexPath, artDir)
                        : LoadDeckTemplates(deckPath, artDir, true, 0.84f);
                    result = ScanDeckScreenshot(bmp, templates);
                }
                else if (mode == "opp-field")
                {
                    var templates = !string.IsNullOrEmpty(indexPath) && File.Exists(indexPath)
                        ? LoadAllCachedTemplates(indexPath, artDir)
                        : LoadDeckTemplates(deckPath, artDir, true, 0.68f);
                    result = ScanOppField(bmp, templates);
                }
                else
                {
                    var templates = LoadDeckTemplates(deckPath, artDir, false, 0.38f);
                    result = ScanHand(bmp, templates);
                }
            }

            sw.Stop();
            result["elapsedMs"] = sw.ElapsedMilliseconds;

            var ser = new JavaScriptSerializer { MaxJsonLength = 50 * 1024 * 1024 };
            Console.Out.WriteLine(ser.Serialize(result));
            return 0;
        }
        catch (Exception ex)
        {
            var ser = new JavaScriptSerializer();
            Console.Out.WriteLine(ser.Serialize(new Dictionary<string, object> { { "ok", false }, { "error", ex.Message } }));
            return 1;
        }
    }
}
