# Cloud Setup Guide (Free Parallel GitHub Actions)

Why **GitHub Actions `windows-latest`** instead of Kaggle?
- Kaggle runners are Linux-only, which cannot directly run our Windows x86 `ocgcore.dll` and `.NET Framework 4.x` solvers without a full port.
- GitHub Actions gives **free unlimited minutes on public repositories** with **up to 20 concurrent `windows-latest` runners** (6h max per job), pre-installed Node.js, PowerShell, Git, and `.NET 4.x csc.exe`.
- Our workflow clones the 4 public ProjectIgnis repos (`CardScripts`, `BabelCDB`, `DeltaBagooska` with `bin/ocgcore.dll`, `LFLists`) into `C:\ProjectIgnis`, caches them, compiles the 3 active C# binaries, rebuilds `ocg-cards.json` / `ocg-scripts.json` / derived caches, runs the regression gate, and fans out all 4 workloads in parallel.

## 1. Create a Public GitHub Repository (in Firefox)
1. Go to https://github.com/new
2. Pick a repository name (e.g. `md-combo-facilitator`).
3. Select **Public** (for unlimited free GitHub Actions minutes).
4. Do **not** initialize with README, `.gitignore`, or license — click **Create repository**.

## 2. Push from PowerShell
```powershell
cd C:\Users\agywork\.gemini\antigravity\scratch\md-combo-facilitator
git remote add origin https://github.com/<USER>/<REPO>.git
git push -u origin master
```

## 3. Run the Parallel Cloud Suite
1. Open your repo on GitHub → **Actions** tab.
2. Select **Parallel Meta Suite (Windows Native)**.
3. Click **Run workflow**.
4. Choose a `suite` (`all`, `multi-brew` for all 4 summoning mechanics — Unchained [Link], Synchron [Synchro], Ryzeal [Xyz], Branded Despia [Fusion] — brewed & benchmarked in parallel, `scoreboard` for the held-out 24-hand seed `20261229` comparison of `unchained-s2-brew` / `synchron-s2-brew` vs meta, `benchmarks`, `brew-unchained`, `brew-synchron`, or `regression-only`), optionally tweak `hands` (`24`), `ms` (`5000`), and `warmup_gens` (`2`), and start it.

## 4. Download & Hand Back Results
When finished, scroll to **Artifacts** at the bottom of the workflow run and download:
- `results-bench-unchained` → `data/models/cloud-bench-unchained.md`
- `results-bench-synchron` → `data/models/cloud-bench-synchron.md`
- `results-brew-unchained` → `data/models/unchained-cloud-s2-brew-report.md` + `data/decks/unchained-cloud-s2-brew.json`
- `results-brew-synchron` → `data/models/synchron-cloud-s2-brew-report.md` + `data/decks/synchron-cloud-s2-brew.json`

Extract them into your local `data/models/` and `data/decks/` folders (or paste the `.md` report paths/contents here) so we can analyze them together.
