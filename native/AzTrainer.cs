// Native Multi-Threaded AlphaZero Policy + Value Network Trainer (C# 5 / .NET 4.x)
// Zero external dependencies — trains the exact MLP weights loaded in-process by OcgLiveSolver.exe!
//
// Usage:
//   az_trainer.exe init <deckJsonPath> <modelPath> [hiddenDim=128]
//   az_trainer.exe train <modelPath> <samplesJsonlPath> [epochs=6] [lr=0.002]

using System;
using System.Collections;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Web.Script.Serialization;

class AzTrainer
{
    private static readonly JavaScriptSerializer _ser = new JavaScriptSerializer { MaxJsonLength = 120 * 1024 * 1024 };

    private class ModelData
    {
        public int generation;
        public int totalSamplesTrained;
        public int featureVersion = 2;
        public bool useResidual = true;
        public int inputDim;
        public int hiddenDim;
        public int actionDim;
        public List<string> cardVocab = new List<string>();
        public List<string> actionVocab = new List<string>();
        public float[] W1, B1, W2, B2, Wp, Bp, Wv;
        public float Bv;
    }

    private class Sample
    {
        public float[] State;
        public int[] ActIdx;
        public float[] ActProb;
        public float Value;
        public float Weight = 1.0f;
    }

    private static float[] ToFloatArr(object o)
    {
        var arr = o as ArrayList;
        if (arr == null) return new float[0];
        var res = new float[arr.Count];
        for (int i = 0; i < arr.Count; i++) res[i] = Convert.ToSingle(arr[i]);
        return res;
    }

    private static List<string> ToStrList(object o)
    {
        var arr = o as ArrayList;
        var res = new List<string>();
        if (arr != null) foreach (object x in arr) res.Add(Convert.ToString(x));
        return res;
    }

    private static float[] InitXavier(int fanIn, int fanOut, Random rng)
    {
        var w = new float[fanIn * fanOut];
        double scale = Math.Sqrt(2.0 / Math.Max(1, fanIn + fanOut));
        for (int i = 0; i < w.Length; i++)
        {
            double u1 = Math.Max(1e-9, rng.NextDouble());
            double u2 = rng.NextDouble();
            double z = Math.Sqrt(-2.0 * Math.Log(u1)) * Math.Cos(2.0 * Math.PI * u2);
            w[i] = (float)(z * scale);
        }
        return w;
    }

    private static void SaveModel(string path, ModelData m)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(path)));
        var obj = new Dictionary<string, object>
        {
            { "generation", m.generation },
            { "totalSamplesTrained", m.totalSamplesTrained },
            { "featureVersion", m.featureVersion },
            { "useResidual", m.useResidual },
            { "inputDim", m.inputDim },
            { "hiddenDim", m.hiddenDim },
            { "actionDim", m.actionDim },
            { "cardVocab", m.cardVocab },
            { "actionVocab", m.actionVocab },
            { "W1", m.W1.Select(v => Math.Round(v, 5)).ToArray() },
            { "B1", m.B1.Select(v => Math.Round(v, 5)).ToArray() },
            { "W2", m.W2.Select(v => Math.Round(v, 5)).ToArray() },
            { "B2", m.B2.Select(v => Math.Round(v, 5)).ToArray() },
            { "Wp", m.Wp.Select(v => Math.Round(v, 5)).ToArray() },
            { "Bp", m.Bp.Select(v => Math.Round(v, 5)).ToArray() },
            { "Wv", m.Wv.Select(v => Math.Round(v, 5)).ToArray() },
            { "Bv", Math.Round(m.Bv, 5) }
        };
        string tmp = path + ".tmp";
        File.WriteAllText(tmp, _ser.Serialize(obj));
        if (File.Exists(path)) File.Delete(path);
        File.Move(tmp, path);
    }

    private static ModelData LoadModel(string path)
    {
        var raw = _ser.Deserialize<Dictionary<string, object>>(File.ReadAllText(path));
        return new ModelData
        {
            generation = raw.ContainsKey("generation") ? Convert.ToInt32(raw["generation"]) : 0,
            totalSamplesTrained = raw.ContainsKey("totalSamplesTrained") ? Convert.ToInt32(raw["totalSamplesTrained"]) : 0,
            featureVersion = raw.ContainsKey("featureVersion") ? Convert.ToInt32(raw["featureVersion"]) : 1,
            useResidual = raw.ContainsKey("useResidual") && Convert.ToBoolean(raw["useResidual"]),
            inputDim = Convert.ToInt32(raw["inputDim"]),
            hiddenDim = Convert.ToInt32(raw["hiddenDim"]),
            actionDim = Convert.ToInt32(raw["actionDim"]),
            cardVocab = ToStrList(raw["cardVocab"]),
            actionVocab = ToStrList(raw["actionVocab"]),
            W1 = ToFloatArr(raw["W1"]),
            B1 = ToFloatArr(raw["B1"]),
            W2 = ToFloatArr(raw["W2"]),
            B2 = ToFloatArr(raw["B2"]),
            Wp = ToFloatArr(raw["Wp"]),
            Bp = ToFloatArr(raw["Bp"]),
            Wv = ToFloatArr(raw["Wv"]),
            Bv = Convert.ToSingle(raw["Bv"])
        };
    }

    private static void InitFromDeck(string deckPath, string modelPath, int hiddenDim, int featureVersion)
    {
        var deck = _ser.Deserialize<Dictionary<string, object>>(File.ReadAllText(deckPath));
        var cardSet = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var cardVocab = new List<string>();
        var actionSet = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var actionVocab = new List<string>();

        Action<string> addAct = (k) => { if (actionSet.Add(k)) actionVocab.Add(k); };
        addAct("STOP");

        foreach (var sec in new[] { "mainDeck", "extraDeck" })
        {
            if (!deck.ContainsKey(sec) || !(deck[sec] is ArrayList)) continue;
            foreach (object o in (ArrayList)deck[sec])
            {
                var d = o as Dictionary<string, object>;
                if (d == null || !d.ContainsKey("name")) continue;
                string nm = Convert.ToString(d["name"]);
                if (cardSet.Add(nm)) cardVocab.Add(nm);
                if (sec == "mainDeck")
                {
                    addAct("NS:" + nm);
                    addAct("ACT:" + nm + "@2");
                    addAct("ACT:" + nm + "@4");
                    addAct("ACT:" + nm + "@8");
                    addAct("ACT:" + nm + "@16");
                    addAct("SET:" + nm);
                    addAct("SP:" + nm);
                }
                else
                {
                    addAct("SP:" + nm);
                    addAct("ACT:" + nm + "@4");
                    addAct("ACT:" + nm + "@16");
                }
            }
        }

        int inputDim = featureVersion >= 2 ? (cardVocab.Count * 6 + 16) : (cardVocab.Count * 4 + 8);
        bool useRes = featureVersion >= 2;
        int actionDim = actionVocab.Count;
        var rng = new Random(42);
        var m = new ModelData
        {
            generation = 0,
            totalSamplesTrained = 0,
            featureVersion = featureVersion,
            useResidual = useRes,
            inputDim = inputDim,
            hiddenDim = hiddenDim,
            actionDim = actionDim,
            cardVocab = cardVocab,
            actionVocab = actionVocab,
            W1 = InitXavier(inputDim, hiddenDim, rng),
            B1 = new float[hiddenDim],
            W2 = InitXavier(hiddenDim, hiddenDim, rng),
            B2 = new float[hiddenDim],
            Wp = InitXavier(hiddenDim, actionDim, rng),
            Bp = new float[actionDim],
            Wv = InitXavier(hiddenDim, 1, rng),
            Bv = 0f
        };
        SaveModel(modelPath, m);
        Console.WriteLine("Initialized Gen-0 AlphaZero model (v" + featureVersion + (useRes ? " Residual" : "") + "): inputDim=" + inputDim + " hiddenDim=" + hiddenDim + " actionDim=" + actionDim + " -> " + modelPath);
    }

    private static void AdamStep(float[] w, float[] g, float[] m, float[] v, float lr, float wd, float b1Corr, float b2Corr)
    {
        const float b1 = 0.9f, b2 = 0.999f, eps = 1e-8f;
        for (int i = 0; i < w.Length; i++)
        {
            float gi = g[i] + wd * w[i];
            if (gi > 5f) gi = 5f; else if (gi < -5f) gi = -5f;
            m[i] = b1 * m[i] + (1f - b1) * gi;
            v[i] = b2 * v[i] + (1f - b2) * gi * gi;
            float mh = m[i] / b1Corr;
            float vh = v[i] / b2Corr;
            w[i] -= lr * mh / ((float)Math.Sqrt(vh) + eps);
        }
    }

    private static void TrainModel(string modelPath, string samplesPath, int epochs, float lr)
    {
        var model = LoadModel(modelPath);
        var actMap = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
        for (int i = 0; i < model.actionVocab.Count; i++) actMap[model.actionVocab[i]] = i;

        var samples = new List<Sample>();
        foreach (string line in File.ReadLines(samplesPath))
        {
            if (string.IsNullOrWhiteSpace(line)) continue;
            try
            {
                var obj = _ser.Deserialize<Dictionary<string, object>>(line);
                float[] st = ToFloatArr(obj["state"]);
                if (st.Length != model.inputDim) continue;
                var pol = obj["policy"] as Dictionary<string, object>;
                if (pol == null || pol.Count == 0) continue;
                var idxList = new List<int>();
                var probList = new List<float>();
                float sumP = 0f;
                foreach (var kv in pol)
                {
                    int ai;
                    if (!actMap.TryGetValue(kv.Key, out ai)) continue;
                    float p = Convert.ToSingle(kv.Value);
                    if (p <= 0f) continue;
                    idxList.Add(ai);
                    probList.Add(p);
                    sumP += p;
                }
                if (idxList.Count == 0 || sumP <= 0f) continue;
                for (int k = 0; k < probList.Count; k++) probList[k] /= sumP;
                samples.Add(new Sample
                {
                    State = st,
                    ActIdx = idxList.ToArray(),
                    ActProb = probList.ToArray(),
                    Value = Convert.ToSingle(obj["value"]),
                    Weight = obj.ContainsKey("weight") ? Math.Max(0.25f, Math.Min(3.0f, Convert.ToSingle(obj["weight"]))) : 1.0f
                });
            }
            catch { }
        }

        if (samples.Count == 0)
        {
            Console.WriteLine("No valid training samples found in " + samplesPath);
            return;
        }

        int D = model.inputDim, H = model.hiddenDim, A = model.actionDim;
        var mW1 = new float[model.W1.Length]; var vW1 = new float[model.W1.Length];
        var mB1 = new float[model.B1.Length]; var vB1 = new float[model.B1.Length];
        var mW2 = new float[model.W2.Length]; var vW2 = new float[model.W2.Length];
        var mB2 = new float[model.B2.Length]; var vB2 = new float[model.B2.Length];
        var mWp = new float[model.Wp.Length]; var vWp = new float[model.Wp.Length];
        var mBp = new float[model.Bp.Length]; var vBp = new float[model.Bp.Length];
        var mWv = new float[model.Wv.Length]; var vWv = new float[model.Wv.Length];
        var mBv = new float[1]; var vBv = new float[1];
        var bvArr = new float[] { model.Bv };

        var gW1 = new float[model.W1.Length]; var gB1 = new float[model.B1.Length];
        var gW2 = new float[model.W2.Length]; var gB2 = new float[model.B2.Length];
        var gWp = new float[model.Wp.Length]; var gBp = new float[model.Bp.Length];
        var gWv = new float[model.Wv.Length]; var gBv = new float[1];

        var h1 = new float[H]; var h2 = new float[H];
        var dh2 = new float[H]; var dh1 = new float[H];
        var logits = new float[A]; var probs = new float[A];

        var rng = new Random(1337 + model.generation);
        int batchSize = Math.Min(64, Math.Max(8, samples.Count / 8));
        int step = 0;
        double lastPolLoss = 0, lastValLoss = 0, lastAcc = 0;

        for (int ep = 0; ep < epochs; ep++)
        {
            // Fisher-Yates shuffle
            for (int i = samples.Count - 1; i > 0; i--)
            {
                int j = rng.Next(i + 1);
                var tmp = samples[i]; samples[i] = samples[j]; samples[j] = tmp;
            }
            double sumPol = 0, sumVal = 0;
            int correct = 0;

            for (int start = 0; start < samples.Count; start += batchSize)
            {
                int end = Math.Min(samples.Count, start + batchSize);
                int bCnt = end - start;
                Array.Clear(gW1, 0, gW1.Length); Array.Clear(gB1, 0, gB1.Length);
                Array.Clear(gW2, 0, gW2.Length); Array.Clear(gB2, 0, gB2.Length);
                Array.Clear(gWp, 0, gWp.Length); Array.Clear(gBp, 0, gBp.Length);
                Array.Clear(gWv, 0, gWv.Length); gBv[0] = 0f;

                float invB = 1.0f / bCnt;
                for (int si = start; si < end; si++)
                {
                    var s = samples[si];
                    float[] x = s.State;

                    // Forward L1
                    for (int j = 0; j < H; j++)
                    {
                        float sum = model.B1[j];
                        for (int i = 0; i < D; i++) { float xi = x[i]; if (xi != 0f) sum += xi * model.W1[i * H + j]; }
                        h1[j] = sum > 0f ? sum : 0f;
                    }
                    // Forward L2 (Residual skip from h1 when useResidual is enabled)
                    for (int j = 0; j < H; j++)
                    {
                        float sum = model.B2[j] + (model.useResidual ? h1[j] : 0f);
                        for (int i = 0; i < H; i++) { float hi = h1[i]; if (hi != 0f) sum += hi * model.W2[i * H + j]; }
                        h2[j] = sum > 0f ? sum : 0f;
                    }
                    // Value head (sigmoid)
                    float vLogit = bvArr[0];
                    for (int i = 0; i < H; i++) vLogit += h2[i] * model.Wv[i];
                    float vPred = (float)(1.0 / (1.0 + Math.Exp(-Math.Max(-10.0, Math.Min(10.0, vLogit)))));
                    float vErr = vPred - s.Value;
                    sumVal += vErr * vErr;

                    // Masked Policy head over legal actions in sample
                    float maxL = -1e9f;
                    for (int k = 0; k < s.ActIdx.Length; k++)
                    {
                        int ai = s.ActIdx[k];
                        float ls = model.Bp[ai];
                        for (int i = 0; i < H; i++) { float hi = h2[i]; if (hi != 0f) ls += hi * model.Wp[i * A + ai]; }
                        logits[ai] = ls;
                        if (ls > maxL) maxL = ls;
                    }
                    float sumExp = 0f;
                    int bestPredK = 0, bestTgtK = 0;
                    float bestPredP = -1f, bestTgtP = -1f;
                    for (int k = 0; k < s.ActIdx.Length; k++)
                    {
                        int ai = s.ActIdx[k];
                        float ex = (float)Math.Exp(Math.Max(-20f, logits[ai] - maxL));
                        probs[ai] = ex;
                        sumExp += ex;
                    }
                    for (int k = 0; k < s.ActIdx.Length; k++)
                    {
                        int ai = s.ActIdx[k];
                        probs[ai] /= Math.Max(1e-12f, sumExp);
                        float tp = s.ActProb[k];
                        sumPol -= tp * Math.Log(Math.Max(1e-8, probs[ai]));
                        if (probs[ai] > bestPredP) { bestPredP = probs[ai]; bestPredK = k; }
                        if (tp > bestTgtP) { bestTgtP = tp; bestTgtK = k; }
                    }
                    if (bestPredK == bestTgtK) correct++;

                    // Backprop Value + Policy -> dh2 (with per-sample elite weight)
                    float wScale = invB * s.Weight;
                    Array.Clear(dh2, 0, H);
                    float dvLogit = 2.0f * vErr * vPred * (1f - vPred) * wScale;
                    gBv[0] += dvLogit;
                    for (int i = 0; i < H; i++)
                    {
                        gWv[i] += dvLogit * h2[i];
                        dh2[i] += dvLogit * model.Wv[i];
                    }
                    for (int k = 0; k < s.ActIdx.Length; k++)
                    {
                        int ai = s.ActIdx[k];
                        float dl = (probs[ai] - s.ActProb[k]) * wScale;
                        gBp[ai] += dl;
                        for (int i = 0; i < H; i++)
                        {
                            float hi = h2[i];
                            if (hi != 0f) gWp[i * A + ai] += dl * hi;
                            dh2[i] += dl * model.Wp[i * A + ai];
                        }
                    }

                    // Backprop L2 -> dh1 (including residual skip gradient)
                    Array.Clear(dh1, 0, H);
                    for (int j = 0; j < H; j++)
                    {
                        if (h2[j] <= 0f) continue;
                        float dz2 = dh2[j];
                        gB2[j] += dz2;
                        if (model.useResidual) dh1[j] += dz2;
                        for (int i = 0; i < H; i++)
                        {
                            float hi = h1[i];
                            if (hi != 0f) gW2[i * H + j] += dz2 * hi;
                            dh1[i] += dz2 * model.W2[i * H + j];
                        }
                    }
                    // Backprop L1
                    for (int j = 0; j < H; j++)
                    {
                        if (h1[j] <= 0f) continue;
                        float dz1 = dh1[j];
                        gB1[j] += dz1;
                        for (int i = 0; i < D; i++)
                        {
                            float xi = x[i];
                            if (xi != 0f) gW1[i * H + j] += dz1 * xi;
                        }
                    }
                }

                step++;
                float b1c = 1f - (float)Math.Pow(0.9, step);
                float b2c = 1f - (float)Math.Pow(0.999, step);
                AdamStep(model.W1, gW1, mW1, vW1, lr, 1e-4f, b1c, b2c);
                AdamStep(model.B1, gB1, mB1, vB1, lr, 0f, b1c, b2c);
                AdamStep(model.W2, gW2, mW2, vW2, lr, 1e-4f, b1c, b2c);
                AdamStep(model.B2, gB2, mB2, vB2, lr, 0f, b1c, b2c);
                AdamStep(model.Wp, gWp, mWp, vWp, lr, 1e-4f, b1c, b2c);
                AdamStep(model.Bp, gBp, mBp, vBp, lr, 0f, b1c, b2c);
                AdamStep(model.Wv, gWv, mWv, vWv, lr, 1e-4f, b1c, b2c);
                AdamStep(bvArr, gBv, mBv, vBv, lr, 0f, b1c, b2c);
            }

            lastPolLoss = sumPol / samples.Count;
            lastValLoss = sumVal / samples.Count;
            lastAcc = 100.0 * correct / samples.Count;
        }

        model.Bv = bvArr[0];
        model.generation++;
        model.totalSamplesTrained += samples.Count;
        SaveModel(modelPath, model);
        Console.WriteLine(string.Format("Trained Gen-{0} on {1} samples ({2} epochs) | PolicyLoss={3:F4} | ValueMSE={4:F4} | Top1Acc={5:F1}%",
            model.generation, samples.Count, epochs, lastPolLoss, lastValLoss, lastAcc));
    }

    static void Main(string[] args)
    {
        if (args.Length < 3)
        {
            Console.WriteLine("Usage: az_trainer.exe init <deckJson> <modelPath> [hiddenDim] | train <modelPath> <samplesJsonl> [epochs] [lr]");
            return;
        }
        if (args[0] == "init")
        {
            int h = args.Length >= 4 ? int.Parse(args[3]) : 256;
            int fv = (args.Length >= 5 && args[4] == "v1") ? 1 : 2;
            InitFromDeck(args[1], args[2], h, fv);
        }
        else if (args[0] == "train")
        {
            int ep = args.Length >= 4 ? int.Parse(args[3]) : 6;
            float lr = args.Length >= 5 ? float.Parse(args[4], System.Globalization.CultureInfo.InvariantCulture) : 0.002f;
            TrainModel(args[1], args[2], ep, lr);
        }
    }
}
