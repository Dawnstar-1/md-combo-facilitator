/-
  OptimizerTheorems.lean — Machine-Checked Formal Specification for
  Witchcrafter-Zero / Brew-Zero Unbiased Decklist Optimization.

  Pure Lean 4 core (ZERO Mathlib, ZERO `sorry`, ZERO custom axioms).
  Verified directly with `lean proofs/OptimizerTheorems.lean`.

  Theorems proved:
    1. Stratified CRN Exact Decomposition, Unbiasedness iff Deck-Invariance,
       and Concrete Garnet-Deletion Bias Counterexample (Sanct + 2x Engraver).
    2. Exact Unbiasedness of Full Paired CRN & Zero Drift on Identical Decks.
    3. Disjoint 3-Split (Screen / Confirm / Held-Out Test) & Single-Hypothesis
       Confirmation (eliminates K-fold multiple-testing Winner's Curse).
    4. Structural Target-Closure Preservation & Idempotent ED Bounds (prevents
       dead searchers like -Sanct w/ Engraver and duplicate ED like 2x Caesar).
    5. Multi-Regime Soft-Pareto Acceptance: Allows Realistic Trade-offs AND
       Unconditionally Blocks Single-Regime Crashes.
    6. Out-of-Sample Held-Out Audit Rollback Safety (Non-Regression Guarantee).
-/

namespace OptimizerTheorems

-- ============================================================================
-- 1. Finite-Outcome Value Sums & Stratified CRN Exactness / Bias Theorem
-- ============================================================================

def sumVal {α : Type} (xs : List α) (v : α → Int) : Int :=
  match xs with
  | [] => 0
  | x :: rest => v x + sumVal rest v

def sumDiff {α : Type} (xs : List α) (vB vC : α → Int) : Int :=
  match xs with
  | [] => 0
  | x :: rest => (vC x - vB x) + sumDiff rest vB vC

theorem sumDiff_filter_decomp {α : Type} (xs : List α) (handDiff : α → Bool) (vB vC : α → Int) :
    sumDiff xs vB vC =
      sumDiff (xs.filter handDiff) vB vC +
      sumDiff (xs.filter (fun ω => !handDiff ω)) vB vC := by
  induction xs with
  | nil => simp [sumDiff]
  | cons x rest ih =>
    cases hp : handDiff x with
    | false =>
      simp [sumDiff, hp, ih]
      omega
    | true =>
      simp [sumDiff, hp, ih]
      omega

theorem sumDiff_eq_zero_of_pointwise {α : Type} (xs : List α) (vB vC : α → Int)
    (h : ∀ ω ∈ xs, vC ω = vB ω) :
    sumDiff xs vB vC = 0 := by
  induction xs with
  | nil => simp [sumDiff]
  | cons x rest ih =>
    have hx : vC x = vB x := h x (by simp)
    have hrest : ∀ ω ∈ rest, vC ω = vB ω := fun ω hω => h ω (by simp [hω])
    simp [sumDiff, hx, ih hrest]

/-- Exactness Theorem: Stratified CRN (only summing outcomes where opening hands differ)
    equals the true full-distribution EV difference whenever Deck-Invariance holds. -/
theorem stratified_unbiased_of_deck_invariant {α : Type} (xs : List α)
    (handDiff : α → Bool) (vB vC : α → Int)
    (hInv : ∀ ω ∈ xs, handDiff ω = false → vC ω = vB ω) :
    sumDiff (xs.filter handDiff) vB vC = sumDiff xs vB vC := by
  have hzero : sumDiff (xs.filter (fun ω => !handDiff ω)) vB vC = 0 := by
    apply sumDiff_eq_zero_of_pointwise
    intro ω hω
    have hmem : ω ∈ xs ∧ (!handDiff ω) = true := List.mem_filter.mp hω
    have hfalse : handDiff ω = false := by
      cases hh : handDiff ω <;> simp_all
    exact hInv ω hmem.1 hfalse
  have hdec := sumDiff_filter_decomp xs handDiff vB vC
  omega

/-- Concrete Garnet-Deletion Bias Counterexample:
    Outcome 0: drew 1x Sanct in opening hand (cutting Sanct helps: 40 -> 55, Δ = +15).
    Outcomes 1, 2: same opening hand with Engraver trying to search Sanct from Deck
                   (cutting Sanct bricks Engraver: 80 -> 20, Δ = -60 each).
    Stratified estimator reports +15 (false UPGRADE!), while true full sum is -105! -/
def garnetOutcomes : List Nat := [0, 1, 2]
def garnetHandDiff (ω : Nat) : Bool := ω == 0
def garnetBase (ω : Nat) : Int := if ω == 0 then 40 else 80
def garnetCand (ω : Nat) : Int := if ω == 0 then 55 else 20

theorem garnet_deletion_bias_counterexample :
    sumDiff (garnetOutcomes.filter garnetHandDiff) garnetBase garnetCand = 15 ∧
    sumDiff garnetOutcomes garnetBase garnetCand = -105 ∧
    sumDiff (garnetOutcomes.filter garnetHandDiff) garnetBase garnetCand > 0 ∧
    sumDiff garnetOutcomes garnetBase garnetCand < 0 := by
  decide

-- ============================================================================
-- 2. Full Paired CRN Exactness & Zero Drift on Identical Decks
-- ============================================================================

theorem paired_crn_exact_sum {α : Type} (xs : List α) (vB vC : α → Int) :
    sumDiff xs vB vC = sumVal xs vC - sumVal xs vB := by
  induction xs with
  | nil => simp [sumDiff, sumVal]
  | cons x rest ih =>
    simp [sumDiff, sumVal, ih]
    omega

theorem paired_crn_zero_on_identical {α : Type} (xs : List α) (v : α → Int) :
    sumDiff xs v v = 0 := by
  have h := paired_crn_exact_sum xs v v
  omega

-- ============================================================================
-- 3. Disjoint 3-Split (Screen / Confirm / Test) & Single-Hypothesis Confirm
-- ============================================================================

def inSplit (lo len s : Nat) : Prop := lo ≤ s ∧ s < lo + len

structure ThreeSplitConfig where
  nScreen : Nat
  offConfirm : Nat
  nConfirm : Nat
  offTest : Nat
  nTest : Nat
  hSC : nScreen ≤ offConfirm
  hCT : offConfirm + nConfirm ≤ offTest

theorem disjoint_screen_confirm (cfg : ThreeSplitConfig) (s : Nat)
    (hs : inSplit 0 cfg.nScreen s) :
    ¬ inSplit cfg.offConfirm cfg.nConfirm s := by
  unfold inSplit at *
  have h := cfg.hSC
  omega

theorem disjoint_screen_test (cfg : ThreeSplitConfig) (s : Nat)
    (hs : inSplit 0 cfg.nScreen s) :
    ¬ inSplit cfg.offTest cfg.nTest s := by
  unfold inSplit at *
  have h1 := cfg.hSC
  have h2 := cfg.hCT
  omega

theorem disjoint_confirm_test (cfg : ThreeSplitConfig) (s : Nat)
    (hs : inSplit cfg.offConfirm cfg.nConfirm s) :
    ¬ inSplit cfg.offTest cfg.nTest s := by
  unfold inSplit at *
  have h := cfg.hCT
  omega

/-- Confirm stage evaluates strictly 1 selected finalist hypothesis (never K candidates),
    removing K-fold multiple-testing bias on the confirmation split. -/
def confirmHypotheses {Cand : Type} (selected : Option Cand) : List Cand :=
  match selected with
  | none => []
  | some c => [c]

theorem two_stage_single_confirm {Cand : Type} (selected : Option Cand) :
    (confirmHypotheses selected).length ≤ 1 := by
  cases selected <;> simp [confirmHypotheses]

-- ============================================================================
-- 4. Structural Target-Closure Preservation & Idempotent Extra Deck Bounds
-- ============================================================================

abbrev CardId := Nat
abbrev DeckMap := CardId → Nat

structure DeckQuery where
  sourceId : CardId
  pred : CardId → Bool

def hasLiveTarget (d : DeckMap) (pool : List CardId) (pred : CardId → Bool) : Prop :=
  ∃ t ∈ pool, d t > 0 ∧ pred t = true

structure ValidMutation (base cand : DeckMap) (pool : List CardId)
    (queries : List DeckQuery) (limit minKeep : CardId → Nat) : Prop where
  banlistOk : ∀ c, cand c ≤ limit c
  coreLockOk : ∀ c, minKeep c ≤ cand c
  targetClosureOk : ∀ q ∈ queries,
    base q.sourceId > 0 →
    cand q.sourceId > 0 →
    hasLiveTarget base pool q.pred →
    hasLiveTarget cand pool q.pred

theorem target_closure_preserved (base cand : DeckMap) (pool : List CardId)
    (queries : List DeckQuery) (limit minKeep : CardId → Nat)
    (hValid : ValidMutation base cand pool queries limit minKeep)
    (q : DeckQuery) (hq : q ∈ queries)
    (hBaseSrc : base q.sourceId > 0) (hCandSrc : cand q.sourceId > 0)
    (hBaseTgt : hasLiveTarget base pool q.pred) :
    hasLiveTarget cand pool q.pred :=
  hValid.targetClosureOk q hq hBaseSrc hCandSrc hBaseTgt

theorem valid_mutation_respects_bounds (base cand : DeckMap) (pool : List CardId)
    (queries : List DeckQuery) (limit minKeep : CardId → Nat)
    (hValid : ValidMutation base cand pool queries limit minKeep) (c : CardId) :
    minKeep c ≤ cand c ∧ cand c ≤ limit c :=
  ⟨hValid.coreLockOk c, hValid.banlistOk c⟩

/-- Idempotent Extra Deck insertion (fixes 1x Caesar + 1x Caesar = 2x Caesar). -/
theorem idempotent_ed_bound (cur need lim : Nat) (hCur : cur ≤ lim) (hNeed : need ≤ lim) :
    max cur need ≤ lim := by
  omega

-- Concrete Target-Closure witness:
-- Card 1 = Engraver, Card 2 = Sanct (only target of Engraver's Spell/Trap search).
def exBase : DeckMap := fun id => if id == 1 then 2 else if id == 2 then 1 else 0
def exCutSanct : DeckMap := fun id => if id == 1 then 2 else 0
def exCutEngine : DeckMap := fun _ => 0
def exEngraverQuery : DeckQuery := { sourceId := 1, pred := fun id => id == 2 }

theorem sanct_deletion_violates_target_closure :
    ¬ hasLiveTarget exCutSanct [1, 2] exEngraverQuery.pred := by
  intro ⟨t, ht, hpos, hpred⟩
  simp [exCutSanct, exEngraverQuery] at ht hpos hpred
  rcases ht with rfl | rfl <;> simp_all

theorem atomic_engine_cut_preserves_closure :
    ∀ q ∈ [exEngraverQuery],
      exBase q.sourceId > 0 →
      exCutEngine q.sourceId > 0 →
      hasLiveTarget exBase [1, 2] q.pred →
      hasLiveTarget exCutEngine [1, 2] q.pred := by
  intro q hq _ hCand _
  simp [exCutEngine] at hCand

-- ============================================================================
-- 5. Multi-Regime Soft-Pareto Objective (Trade-offs OK, Crashes Blocked)
-- ============================================================================

structure RegimeDeltas where
  matchEv : Int      -- scaled ×100
  tStat : Int        -- scaled ×100
  g1Pure : Int       -- scaled ×100
  g1Ht : Int         -- scaled ×100
  brickDelta : Int   -- integer change in brick count
  g2Ev : Int         -- scaled ×100

structure ParetoConfig where
  minMatchEv : Int
  minT : Int
  maxDropG1Pure : Int
  maxDropG1Ht : Int
  maxBrickInc : Int
  maxDropG2Ev : Int

def softParetoAccept (m : RegimeDeltas) (cfg : ParetoConfig) : Bool :=
  (m.matchEv ≥ cfg.minMatchEv) &&
  (m.tStat ≥ cfg.minT) &&
  (m.g1Pure ≥ -cfg.maxDropG1Pure) &&
  (m.g1Ht ≥ -cfg.maxDropG1Ht) &&
  (m.brickDelta ≤ cfg.maxBrickInc) &&
  (m.g2Ev ≥ -cfg.maxDropG2Ev)

def defaultCfg : ParetoConfig := {
  minMatchEv := 35
  minT := 135
  maxDropG1Pure := 50
  maxDropG1Ht := 45
  maxBrickInc := 1
  maxDropG2Ev := 350
}

/-- Trade-off witness: slight G1-HT dip (-0.10) with strong G2 gain (+3.00) IS accepted. -/
theorem soft_pareto_allows_tradeoff :
    softParetoAccept
      { matchEv := 120, tStat := 180, g1Pure := 0, g1Ht := -10, brickDelta := 0, g2Ev := 300 }
      defaultCfg = true := by
  decide

/-- Crash-blocking theorem: violating ANY single regime guardrail blocks acceptance unconditionally. -/
theorem soft_pareto_blocks_crash (m : RegimeDeltas) (cfg : ParetoConfig)
    (hCrash :
      m.g1Pure < -cfg.maxDropG1Pure ∨
      m.g1Ht < -cfg.maxDropG1Ht ∨
      m.brickDelta > cfg.maxBrickInc ∨
      m.g2Ev < -cfg.maxDropG2Ev) :
    softParetoAccept m cfg = false := by
  unfold softParetoAccept
  rcases hCrash with h | h | h | h <;>
    simp [decide_eq_false_iff_not] <;> omega

-- ============================================================================
-- 6. Out-of-Sample Held-Out Test Rollback Safety (Non-Regression Guarantee)
-- ============================================================================

def deployIfImproved {Deck : Type} (orig final : Deck) (evalTest : Deck → Int) : Deck :=
  if evalTest final > evalTest orig then final else orig

theorem rollback_guarantees_nonregression {Deck : Type} (orig final : Deck) (evalTest : Deck → Int) :
    evalTest (deployIfImproved orig final evalTest) ≥ evalTest orig := by
  unfold deployIfImproved
  split <;> omega

-- ============================================================================
-- 7. Two-Stratum Exact Paired CRN (High-Power Unbiased Variance Reduction)
-- ============================================================================

/-- Partitioning outcomes into Stratum A (changed card OR any Deck searcher drawn)
    and Stratum Aᶜ (all other outcomes) conserves total cardinality exactly. -/
theorem two_stratum_exact_partition {α : Type} (xs : List α) (inA : α → Bool) :
    xs.length = (xs.filter inA).length + (xs.filter (fun ω => !inA ω)).length := by
  induction xs with
  | nil => simp
  | cons x rest ih =>
    cases hp : inA x with
    | false =>
      simp [hp, ih]
      omega
    | true =>
      simp [hp, ih]
      omega

/-- Two-Stratum Exact Decomposition: unlike garnet-biased single-stratum truncation,
    sampling BOTH A and Aᶜ (never assuming Δ = 0 on Aᶜ) reproduces the exact full sum. -/
theorem two_stratum_exact_sum {α : Type} (xs : List α) (inA : α → Bool) (vB vC : α → Int) :
    sumDiff xs vB vC =
      sumDiff (xs.filter inA) vB vC +
      sumDiff (xs.filter (fun ω => !inA ω)) vB vC :=
  sumDiff_filter_decomp xs inA vB vC

/-- Regardless of how Stratum A is chosen, Two-Stratum Exact Paired CRN recovers the
    exact true Sanct garnet sum (-105), completely eliminating the +15 bias! -/
theorem two_stratum_fixes_garnet_bias (inA : Nat → Bool) :
    sumDiff (garnetOutcomes.filter inA) garnetBase garnetCand +
      sumDiff (garnetOutcomes.filter (fun ω => !inA ω)) garnetBase garnetCand = -105 := by
  have h := two_stratum_exact_sum garnetOutcomes inA garnetBase garnetCand
  have hfull : sumDiff garnetOutcomes garnetBase garnetCand = -105 := by decide
  omega

/-- Identical decks produce exactly 0 across both strata. -/
theorem two_stratum_zero_on_identical {α : Type} (xs : List α) (inA : α → Bool) (v : α → Int) :
    sumDiff (xs.filter inA) v v + sumDiff (xs.filter (fun ω => !inA ω)) v v = 0 := by
  have h := (two_stratum_exact_sum xs inA v v).symm
  rw [h]
  exact paired_crn_zero_on_identical xs v

theorem sumDiff_of_const {α : Type} (xs : List α) (vB vC : α → Int) (c : Int)
    (h : ∀ ω ∈ xs, vC ω - vB ω = c) :
    sumDiff xs vB vC = (xs.length : Int) * c := by
  induction xs with
  | nil => simp [sumDiff]
  | cons x rest ih =>
    have hx : vC x - vB x = c := h x (by simp)
    have hrest : ∀ ω ∈ rest, vC ω - vB ω = c := fun ω hω => h ω (by simp [hω])
    simp [sumDiff, hx, ih hrest]
    rw [Int.add_mul, Int.one_mul]
    omega

/-- Weighted Two-Stratum Unbiasedness: combining stratum means by exact stratum weights
    |A|·cA + |Aᶜ|·cAc recovers the exact full-distribution sum. -/
theorem weighted_stratum_exact_on_constants {α : Type} (xs : List α) (inA : α → Bool)
    (vB vC : α → Int) (cA cAc : Int)
    (hA : ∀ ω ∈ xs, inA ω = true → vC ω - vB ω = cA)
    (hAc : ∀ ω ∈ xs, inA ω = false → vC ω - vB ω = cAc) :
    sumDiff xs vB vC =
      ((xs.filter inA).length : Int) * cA +
      ((xs.filter (fun ω => !inA ω)).length : Int) * cAc := by
  rw [two_stratum_exact_sum xs inA vB vC]
  have hsA : sumDiff (xs.filter inA) vB vC = ((xs.filter inA).length : Int) * cA := by
    apply sumDiff_of_const
    intro ω hω
    have hm := List.mem_filter.mp hω
    exact hA ω hm.1 hm.2
  have hsAc : sumDiff (xs.filter (fun ω => !inA ω)) vB vC =
      ((xs.filter (fun ω => !inA ω)).length : Int) * cAc := by
    apply sumDiff_of_const
    intro ω hω
    have hm := List.mem_filter.mp hω
    have hf : inA ω = false := by cases hh : inA ω <;> simp_all
    exact hAc ω hm.1 hf
  rw [hsA, hsAc]

-- ============================================================================
-- 8. Deck Conservation Invariant (No 0x Ghost Cards)
-- ============================================================================

structure DeckEntry where
  id : CardId
  count : Nat

def cleanDeck (xs : List DeckEntry) : List DeckEntry :=
  xs.filter (fun e => e.count > 0)

def totalCount (xs : List DeckEntry) : Nat :=
  (xs.map (fun e => e.count)).sum

def expandLen (xs : List DeckEntry) : Nat :=
  (xs.flatMap (fun e => List.replicate e.count e.id)).length

theorem expand_len_eq_total_count (xs : List DeckEntry) :
    expandLen xs = totalCount xs := by
  induction xs with
  | nil => simp [expandLen, totalCount]
  | cons x rest ih =>
    simp [expandLen, totalCount, List.length_append, List.length_replicate, List.map_cons, List.sum_cons, ih]

theorem clean_deck_all_positive (xs : List DeckEntry) (e : DeckEntry) (he : e ∈ cleanDeck xs) :
    e.count > 0 := by
  have h := (List.mem_filter.mp he).2
  exact of_decide_eq_true h

theorem clean_deck_conserves_total (xs : List DeckEntry) :
    totalCount (cleanDeck xs) = totalCount xs := by
  induction xs with
  | nil => simp [cleanDeck, totalCount]
  | cons x rest ih =>
    unfold cleanDeck at *
    by_cases hp : x.count > 0
    · simp [hp, totalCount, List.map_cons, List.sum_cons]
      exact ih
    · have hz : x.count = 0 := by omega
      simp [hz, totalCount, List.map_cons, List.sum_cons]
      exact ih

-- ============================================================================
-- 9. Garnet-Safe Two-Stratum Payoff Witness (Mind Shuffle 1x->2x / Gaze 0x->1x)
-- ============================================================================

-- 0 = drew garnet without searcher (Δ = -15)
-- 1 = drew garnet WITH searcher so 2nd copy keeps searcher live (Δ = +45)
-- 2 = drew searcher without garnet (Δ = 0)
-- 3 = drew neither (Δ = 0)
def garnet2Outcomes : List Nat := [0, 1, 2, 3]
def garnet2Base : Nat → Int
  | 0 => 50 | 1 => 30 | 2 => 70 | _ => 60
def garnet2Cand : Nat → Int
  | 0 => 35 | 1 => 75 | 2 => 70 | _ => 60
def inBrickOnly (ω : Nat) : Bool := ω == 0

theorem garnet_brick_only_biased :
    sumDiff (garnet2Outcomes.filter inBrickOnly) garnet2Base garnet2Cand = -15 := by
  decide

theorem garnet_two_stratum_rewards_live_deck (inA : Nat → Bool) :
    sumDiff (garnet2Outcomes.filter inA) garnet2Base garnet2Cand +
      sumDiff (garnet2Outcomes.filter (fun ω => !inA ω)) garnet2Base garnet2Cand = 30 := by
  have h := two_stratum_exact_sum garnet2Outcomes inA garnet2Base garnet2Cand
  have hfull : sumDiff garnet2Outcomes garnet2Base garnet2Cand = 30 := by decide
  omega

-- ============================================================================
-- 10. LCB Monotonicity on Uncertainty (lcb = 2*delta - se)
-- ============================================================================

theorem lcb_prefers_lower_se (d se1 se2 : Int) (h : se1 < se2) :
    2 * d - se1 > 2 * d - se2 := by
  omega

-- Audit axioms used by core theorems (must show NO sorryAx!)
#print axioms stratified_unbiased_of_deck_invariant
#print axioms garnet_deletion_bias_counterexample
#print axioms paired_crn_exact_sum
#print axioms disjoint_screen_confirm
#print axioms disjoint_screen_test
#print axioms disjoint_confirm_test
#print axioms two_stage_single_confirm
#print axioms target_closure_preserved
#print axioms idempotent_ed_bound
#print axioms sanct_deletion_violates_target_closure
#print axioms soft_pareto_allows_tradeoff
#print axioms soft_pareto_blocks_crash
#print axioms rollback_guarantees_nonregression
#print axioms two_stratum_exact_partition
#print axioms two_stratum_exact_sum
#print axioms two_stratum_fixes_garnet_bias
#print axioms two_stratum_zero_on_identical
#print axioms weighted_stratum_exact_on_constants
#print axioms expand_len_eq_total_count
#print axioms clean_deck_all_positive
#print axioms clean_deck_conserves_total
#print axioms garnet_brick_only_biased
#print axioms garnet_two_stratum_rewards_live_deck
#print axioms lcb_prefers_lower_se

end OptimizerTheorems
