import React, { useEffect, useMemo, useRef, useState } from "react";

// ProfBacchio – Voice-only English Tutor (MVP)
// Single-file React component. PWA-ready shell (add manifest & SW separately).
// Features:
// - Voice in/out (Web Speech API)
// - Tutor persona (friendly, concise)
// - CEFR level estimation (heuristics)
// - Error detection + recast + brief explanation
// - Minimal pairs pronunciation drills
// - Local multi-profile (no account)
// - Dashboard of progress
//
// Notes:
// - This MVP uses browser TTS and ASR; enable Chrome/Edge mobile for best support.
// - No telemetry, all data saved locally per profile (localStorage).

export default function App() {
  // ---------- Profiles (local, no account) ----------
  const [profiles, setProfiles] = useState(() => loadProfiles());
  const [currentId, setCurrentId] = useState(() => loadCurrentId());
  const current = profiles.find((p) => p.id === currentId) || null;

  // ---------- UI State ----------
  const [listening, setListening] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [status, setStatus] = useState("Idle");
  const [transcript, setTranscript] = useState("");
  const [messages, setMessages] = useState(() => current?.messages || []);
  const [gentleInterrupt, setGentleInterrupt] = useState(true); // both modes allowed

  // Drills
  const [activeDrill, setActiveDrill] = useState(null); // {type:"minimal_pair", pair:{A,B}, target:"A"}
  const recognitionRef = useRef(null);

  // Voices
  const [voice, setVoice] = useState(null);
  const englishFemaleVoice = useMemo(() => selectEnglishFemaleVoice(voice), [voice]);

  // Init voices
  useEffect(() => {
    const onVoicesChanged = () => {
      const voices = window.speechSynthesis?.getVoices?.() || [];
      setVoice(voices);
    };
    window.speechSynthesis?.addEventListener?.("voiceschanged", onVoicesChanged);
    onVoicesChanged();
    return () => window.speechSynthesis?.removeEventListener?.("voiceschanged", onVoicesChanged);
  }, []);

  // Persist profile data when messages change
  useEffect(() => {
    if (!current) return;
    const updated = profiles.map((p) => (p.id === current.id ? { ...p, messages } : p));
    setProfiles(updated);
    saveProfiles(updated);
  }, [messages]);

  // ---------- Speech Recognition ----------
  const hasWebSpeech = typeof window !== "undefined" && (window.SpeechRecognition || window.webkitSpeechRecognition);

  function startListening() {
    if (!hasWebSpeech) {
      alert("Speech Recognition not supported on this browser. Try Chrome/Edge on Android.");
      return;
    }
    const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    const rec = new Recognition();
    recognitionRef.current = rec;
    rec.lang = "en-US"; // Tutor and interface in English
    rec.continuous = false;
    rec.interimResults = false;
    rec.maxAlternatives = 1;

    setStatus("Listening…");
    setListening(true);

    rec.onresult = (e) => {
      const text = e.results?.[0]?.[0]?.transcript || "";
      setTranscript(text);
      setListening(false);
      setStatus("Processing…");
      handleUserUtterance(text);
    };
    rec.onerror = () => {
      setListening(false);
      setStatus("Error in recognition");
    };
    rec.onend = () => {
      setListening(false);
      if (status === "Listening…") setStatus("Idle");
    };

    rec.start();
  }

  function stopListening() {
    recognitionRef.current?.stop?.();
    setListening(false);
    setStatus("Idle");
  }

  // ---------- Speech Synthesis ----------
  function speak(text) {
    if (!window.speechSynthesis) return;
    const utter = new SpeechSynthesisUtterance(text);
    const v = pickVoice(englishFemaleVoice);
    if (v) utter.voice = v;
    utter.rate = 0.97;
    utter.pitch = 1.02;

    utter.onstart = () => setSpeaking(true);
    utter.onend = () => setSpeaking(false);
    window.speechSynthesis.speak(utter);
  }

  // ---------- Tutor Brain ----------
  async function handleUserUtterance(text) {
    if (!current) {
      alert("Create/select a profile first.");
      setStatus("Idle");
      return;
    }

    const ts = Date.now();
    const userMsg = { role: "user", text, ts };

    // Analyze utterance
    const analysis = analyzeUtterance(text, current);

    // Decide response
    const { tutorText, recast, explain, drill } = craftTutorTurn(text, analysis, {
      gentleInterrupt,
    });

    const tutorMsg = {
      role: "tutor",
      text: tutorText,
      meta: { recast, explain, cefr: analysis.estimatedCEFR, errors: analysis.errors },
      ts: Date.now(),
    };

    // Update state
    setMessages((msgs) => [...msgs, userMsg, tutorMsg]);

    // Update profile progress
    const updatedProfile = updateProfileFromAnalysis(current, analysis);
    const newProfiles = profiles.map((p) => (p.id === updatedProfile.id ? updatedProfile : p));
    setProfiles(newProfiles);
    saveProfiles(newProfiles);

    // Speak tutor response
    speak(tutorText);

    // If a drill is proposed, activate it
    if (drill) setActiveDrill(drill);

    setStatus("Idle");
  }

  // ---------- Minimal Pair Drill ----------
  const minimalPairs = useMemo(() => defaultMinimalPairs(), []);

  function startMinimalPairDrill(type = "th") {
    const pairs = minimalPairs[type] || minimalPairs.th;
    const pair = pairs[Math.floor(Math.random() * pairs.length)];
    const target = Math.random() > 0.5 ? pair.A : pair.B;
    const prompt = `Say: "${target}"`;
    const drill = { type: "minimal_pair", pair, target, prompt };
    setActiveDrill(drill);
    speak(`Please repeat: ${target}`);
    setTimeout(() => startListening(), 400);
  }

  async function scoreMinimalPair(userSaid) {
    if (!activeDrill) return;
    const expected = activeDrill.target.toLowerCase().trim();
    const got = (userSaid || "").toLowerCase().trim();
    const dist = levenshtein(expected, got);
    const ok = dist <= Math.max(1, Math.floor(expected.length * 0.3));

    const feedback = ok
      ? `Good! I heard something close to “${expected}”.`
      : `Almost there. Focus on the sound difference. Target was “${expected}”.`;

    const tutorMsg = { role: "tutor", text: feedback, ts: Date.now(), meta: { drill: activeDrill } };
    setMessages((m) => [...m, { role: "user", text: userSaid, ts: Date.now() }, tutorMsg]);
    speak(feedback);
    setActiveDrill(null);
  }

  // If a drill is active and we get a transcript, try to score it
  useEffect(() => {
    if (!activeDrill) return;
    if (!transcript) return;
    scoreMinimalPair(transcript);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [transcript]);

  // ---------- Helpers ----------
  function createProfile(name) {
    const id = `p_${Date.now()}`;
    const p = {
      id,
      name,
      cefr: { level: "B1", confidence: 0.5 },
      errors: {}, // map errorKey -> count
      messages: [
        {
          role: "tutor",
          text: `Hi ${name}! I'm ProfBacchio. Let's chat in English. I will gently correct your mistakes and help with pronunciation. Say something about your day!`,
          ts: Date.now(),
        },
      ],
      settings: {
        voice: "auto-female",
        gentleInterrupt: true,
      },
    };
    const list = [...profiles, p];
    setProfiles(list);
    setCurrentId(id);
    saveProfiles(list);
    saveCurrentId(id);
  }

  function switchProfile(id) {
    setCurrentId(id);
    saveCurrentId(id);
    const p = profiles.find((x) => x.id === id);
    setMessages(p?.messages || []);
  }

  function resetProfileData(id) {
    if (!confirm("Reset progress for this profile?")) return;
    const list = profiles.map((p) =>
      p.id === id
        ? {
            ...p,
            cefr: { level: "B1", confidence: 0.5 },
            errors: {},
            messages: [
              {
                role: "tutor",
                text: `Welcome back ${p.name}! Ready to practice? Tell me about your week.`,
                ts: Date.now(),
              },
            ],
          }
        : p
    );
    setProfiles(list);
    saveProfiles(list);
    if (currentId === id) setMessages(list.find((x) => x.id === id)?.messages || []);
  }

  // ---------- Render ----------
  return (
    <div className="min-h-screen w-full bg-gradient-to-b from-slate-950 to-slate-900 text-slate-100">
      <div className="max-w-3xl mx-auto px-4 py-6">
        <HeaderBrand />

        {/* Profile Bar */}
        <div className="mt-4 p-3 rounded-2xl bg-slate-800/60 border border-slate-700/50">
          <div className="flex flex-wrap items-center gap-3 justify-between">
            <div className="flex items-center gap-2">
              <span className="text-sm uppercase tracking-wider text-slate-400">Profile</span>
              <select
                className="bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-slate-100"
                value={currentId || ""}
                onChange={(e) => switchProfile(e.target.value)}
              >
                <option value="" disabled>
                  Select profile
                </option>
                {profiles.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
              <button
                className="px-3 py-2 text-sm rounded-xl bg-emerald-600 hover:bg-emerald-500"
                onClick={() => {
                  const name = prompt("New profile name (e.g., Dionisio, Partner)");
                  if (name) createProfile(name);
                }}
              >
                New
              </button>
              {current && (
                <button
                  className="px-3 py-2 text-sm rounded-xl bg-slate-700 hover:bg-slate-600"
                  onClick={() => resetProfileData(current.id)}
                >
                  Reset
                </button>
              )}
            </div>

            <div className="flex items-center gap-3">
              <label className="flex items-center gap-2 text-sm text-slate-300">
                <input
                  type="checkbox"
                  checked={gentleInterrupt}
                  onChange={(e) => setGentleInterrupt(e.target.checked)}
                />
                Gentle Interrupt
              </label>
              <span className="text-xs text-slate-400">{status}</span>
            </div>
          </div>
        </div>

        {/* Avatar & Controls */}
        <div className="mt-6 grid grid-cols-1 md:grid-cols-[220px_1fr] gap-4">
          <div className="p-4 rounded-2xl bg-slate-800/60 border border-slate-700/50 flex flex-col items-center">
            <Avatar speaking={speaking} listening={listening} />

            <div className="mt-4 flex gap-3">
              {!listening ? (
                <button
                  onClick={startListening}
                  className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500"
                >
                  {activeDrill ? "Answer" : "Speak"}
                </button>
              ) : (
                <button onClick={stopListening} className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-500">
                  Stop
                </button>
              )}
              <button
                onClick={() => startMinimalPairDrill("th")}
                className="px-4 py-2 rounded-xl bg-slate-700 hover:bg-slate-600"
              >
                Pronunciation
              </button>
            </div>

            {activeDrill && (
              <div className="mt-3 text-center text-sm text-slate-300">
                <div className="font-semibold">Pronunciation drill</div>
                <div>{activeDrill.prompt}</div>
              </div>
            )}

            {current && <MiniDashboard profile={current} />}
          </div>

          {/* Conversation */}
          <div className="p-4 rounded-2xl bg-slate-800/60 border border-slate-700/50">
            <div className="h-[58vh] overflow-y-auto pr-2 custom-scroll">
              <ChatList messages={messages} />
            </div>

            <div className="mt-3 text-xs text-slate-400">
              <p>
                Voice-only. Press <span className="text-slate-200">Speak</span>, talk, and wait for the tutor’s reply. Corrections and
                short explanations will appear here.
              </p>
            </div>
          </div>
        </div>

        <footer className="mt-6 text-center text-[11px] text-slate-500">
          ProfBacchio · always free · on-device profiles · no data collection
        </footer>
      </div>

      <style>{`
        .custom-scroll::-webkit-scrollbar { width: 8px; }
        .custom-scroll::-webkit-scrollbar-thumb { background: #334155; border-radius: 8px; }
      `}</style>
    </div>
  );
}

// ---------- Components ----------
function HeaderBrand() {
  return (
    <div className="flex items-center justify-between">
      <div className="flex items-center gap-3">
        <div className="h-9 w-9 rounded-2xl bg-indigo-600 flex items-center justify-center shadow">
          <span className="font-black">PB</span>
        </div>
        <div>
          <div className="text-xl font-semibold">ProfBacchio</div>
          <div className="text-xs text-slate-400">Friendly English voice tutor</div>
        </div>
      </div>
      <div className="text-xs text-slate-400">PWA prototype</div>
    </div>
  );
}

function Avatar({ speaking, listening }) {
  return (
    <div className="w-40 h-40 rounded-full relative overflow-hidden shadow-xl">
      {/* Background */}
      <div className="absolute inset-0 bg-[radial-gradient(circle_at_30%_20%,#64748b,transparent_60%),radial-gradient(circle_at_70%_80%,#334155,transparent_60%)]" />
      {/* Face silhouette simplified */}
      <div className="absolute inset-0 flex items-center justify-center">
        <div className="w-28 h-28 rounded-full bg-slate-300/90" />
      </div>
      {/* Mouth pulse when speaking */}
      <div
        className={`absolute left-1/2 -translate-x-1/2 bottom-10 w-10 h-1.5 rounded-full ${
          speaking ? "animate-pulse bg-rose-400" : listening ? "bg-emerald-400 animate-ping" : "bg-slate-500"
        }`}
      />
      {/* Ring */}
      <div className={`absolute inset-0 rounded-full ${listening ? "ring-4 ring-emerald-500/60" : speaking ? "ring-4 ring-rose-500/60" : "ring-2 ring-slate-600/60"}`} />
    </div>
  );
}

function ChatList({ messages }) {
  return (
    <div className="space-y-3">
      {messages.map((m, i) => (
        <div key={i} className={`flex ${m.role === "tutor" ? "justify-start" : "justify-end"}`}>
          <div
            className={`max-w-[80%] rounded-2xl px-3 py-2 text-sm ${
              m.role === "tutor" ? "bg-slate-700/80" : "bg-indigo-600"
            }`}
          >
            <div className="whitespace-pre-wrap leading-relaxed">{m.text}</div>
            {m.meta?.recast && (
              <div className="mt-1 text-[11px] text-slate-300">
                <span className="font-semibold">Correction: </span>
                {m.meta.recast}
                {m.meta.explain ? <span> · {m.meta.explain}</span> : null}
              </div>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}

function MiniDashboard({ profile }) {
  return (
    <div className="mt-4 w-full">
      <div className="text-sm text-slate-300 mb-1">Progress</div>
      <div className="grid grid-cols-3 gap-2 text-xs">
        <div className="rounded-xl bg-slate-900/60 p-3 border border-slate-700/50">
          <div className="text-slate-400">Level</div>
          <div className="text-slate-100 font-semibold">{profile.cefr.level}</div>
          <div className="text-slate-400">conf {Math.round(profile.cefr.confidence * 100)}%</div>
        </div>
        <div className="rounded-xl bg-slate-900/60 p-3 border border-slate-700/50">
          <div className="text-slate-400">Top errors</div>
          <ul className="list-disc list-inside">
            {Object.entries(profile.errors)
              .sort((a, b) => b[1] - a[1])
              .slice(0, 3)
              .map(([k, v]) => (
                <li key={k} className="text-slate-200">
                  {k} ({v})
                </li>
              ))}
            {Object.keys(profile.errors).length === 0 && <li className="text-slate-500">—</li>}
          </ul>
        </div>
        <div className="rounded-xl bg-slate-900/60 p-3 border border-slate-700/50">
          <div className="text-slate-400">Tips</div>
          <div className="text-slate-200">Short answers, then ask follow-ups. Practice daily shadowing 2′.</div>
        </div>
      </div>
    </div>
  );
}

// ---------- Analytics & Heuristics ----------
function analyzeUtterance(text, profile) {
  const lower = text.toLowerCase();
  const tokens = tokenize(text);
  const len = tokens.length;

  // Simple lexical coverage using rough NGSL subset
  const ngsl = NGSL_CORE;
  const known = tokens.filter((t) => ngsl.has(t)).length;
  const coverage = len ? known / len : 0;

  // Error patterns (very rough, for MVP)
  const errors = {};
  // 3rd person -s
  if (/\b(he|she|it)\s+(go|do|say|want|need|like)\b/i.test(text)) incr(errors, "3rd-person -s");
  // past simple regular
  if (/\b(yesterday|last\s+(night|week|year))\b/i.test(text) && /\b(go|do|be|see|come)\b/i.test(text)) incr(errors, "past tense");
  // articles
  if (/\bI\s+am\s+student\b/i.test(text)) incr(errors, "articles (a/an)");
  // prepositions
  if (/\bin\s+the\s+evening\s+of\s+Monday\b/i.test(text)) incr(errors, "prepositions");
  // pronunciation proxies: th -> t/d, v->b (based on ASR text hints)
  if (/\b(tink|sink)\b/i.test(lower)) incr(errors, "pronunciation: th /ð/ /θ/");

  // Complexity proxy
  const hasConnectors = /(because|although|however|therefore|which|that|when|while|if)/i.test(text);
  const avgLen = averageSentenceLength(text);

  // Estimate CEFR (toy formula)
  let score = 0;
  score += Math.min(1, coverage * 1.5);
  score += hasConnectors ? 0.5 : 0;
  score += Math.min(0.5, Math.max(0, (avgLen - 8) / 10));
  score -= Math.min(0.5, Object.keys(errors).length * 0.1);
  const { level, conf } = scoreToCEFR(score);

  return { tokens, coverage, errors, estimatedCEFR: level, confidence: conf };
}

function craftTutorTurn(userText, analysis, { gentleInterrupt }) {
  // Recast & explain
  const { recast, explain } = generateCorrection(userText);

  // Keep tutor concise & friendly
  const followup = pickFollowupTopic();
  const openQ = pickOpenQuestion(followup);
  const levelTag = analysis.estimatedCEFR;

  let tutorText = "";
  tutorText += `${recast ? recast + "\n" : ""}`;
  tutorText += openQ;
  tutorText += `\n(I'm keeping it at your level: ${levelTag}).`;

  // Drill suggestion (only if pronunciation-related or repeated error)
  let drill = null;
  if (analysis.errors && Object.keys(analysis.errors).some((k) => k.startsWith("pronunciation"))) {
    drill = { kind: "pronunciation_suggest", type: "th" };
  }

  return { tutorText, recast, explain, drill };
}

function generateCorrection(text) {
  // Extremely small demo rules → recast & one-line explanation
  // Real version would parse with a grammar lib or small LLM
  let recast = "";
  let explain = "";

  // he/she/it present simple
  const m1 = text.match(/\b(he|she|it)\s+(go|do|say|want|need|like)\b/i);
  if (m1) {
    const subj = m1[1].toLowerCase();
    const verb = m1[2].toLowerCase();
    const corrected = verb === "do" ? "does" : verb + "s";
    recast = `Try: “${capitalize(subj)} ${corrected} …”`;
    explain = "Third person singular needs -s (or 'does').";
  }

  // past time marker but present verb
  if (!recast && /\b(yesterday|last\s+(night|week|year))\b/i.test(text) && /\b(go|do|be|see|come)\b/i.test(text)) {
    recast = `Try: “I went / I did / I was … yesterday.”`;
    explain = "Use past forms when talking about past time.";
  }

  // article missing
  if (!recast && /\bI\s+am\s+student\b/i.test(text)) {
    recast = `Try: “I am a student.”`;
    explain = "Use article 'a' before singular countable nouns.";
  }

  if (!recast) {
    // generic positive recast
    recast = "Great! Let me rephrase it more naturally if needed.";
  }

  return { recast, explain };
}

function updateProfileFromAnalysis(profile, analysis) {
  const alpha = 0.15; // smoothing for CEFR confidence
  const cur = profile.cefr;
  const scoreMap = { A1: 0.2, A2: 0.4, B1: 0.6, B2: 0.75, C1: 0.88, C2: 0.97 };
  const newScore = scoreMap[analysis.estimatedCEFR] || 0.6;
  const blended = cur.confidence * (scoreMap[cur.level] || 0.6) * (1 - alpha) + newScore * alpha;
  const { level, conf } = scoreToCEFR(blended);
  const nextErrors = { ...profile.errors };
  Object.keys(analysis.errors || {}).forEach((k) => incr(nextErrors, k));
  return { ...profile, cefr: { level, confidence: Math.max(cur.confidence, conf) }, errors: nextErrors };
}

// ---------- Utilities ----------
function loadProfiles() {
  try {
    const raw = localStorage.getItem("pb_profiles");
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}
function saveProfiles(list) {
  try {
    localStorage.setItem("pb_profiles", JSON.stringify(list));
  } catch {}
}
function loadCurrentId() {
  try {
    return localStorage.getItem("pb_current") || "";
  } catch {
    return "";
  }
}
function saveCurrentId(id) {
  try {
    localStorage.setItem("pb_current", id);
  } catch {}
}

function selectEnglishFemaleVoice(voices) {
  if (!voices || !voices.length) return null;
  const preferred = voices.filter(
    (v) => /en-/i.test(v.lang) && /female|woman|samantha|victoria|serena|zoe|amy|emma|joanna|salli/i.test(`${v.name} ${v.voiceURI}`)
  );
  const english = voices.filter((v) => /en-/i.test(v.lang));
  return preferred.length ? preferred : english.length ? english : voices;
}
function pickVoice(list) {
  if (!list || !list.length) return null;
  // Heuristic: prefer en-GB or en-US female-like names
  const gb = list.find((v) => /en-GB/i.test(v.lang));
  const us = list.find((v) => /en-US/i.test(v.lang));
  return gb || us || list[0];
}

function tokenize(t) {
  return (t || "").toLowerCase().replace(/[^a-z'\s]/g, " ").split(/\s+/).filter(Boolean);
}
function averageSentenceLength(t) {
  const sents = (t || "").split(/[.!?]+/).map((s) => s.trim()).filter(Boolean);
  if (!sents.length) return 0;
  const words = sents.map((s) => s.split(/\s+/).filter(Boolean).length);
  return words.reduce((a, b) => a + b, 0) / sents.length;
}
function scoreToCEFR(score) {
  // score ~0..1
  if (score < 0.25) return { level: "A1", conf: 0.4 };
  if (score < 0.45) return { level: "A2", conf: 0.5 };
  if (score < 0.65) return { level: "B1", conf: 0.6 };
  if (score < 0.8) return { level: "B2", conf: 0.65 };
  if (score < 0.93) return { level: "C1", conf: 0.7 };
  return { level: "C2", conf: 0.75 };
}
function incr(obj, key) {
  obj[key] = (obj[key] || 0) + 1;
}
function capitalize(s) {
  return s.charAt(0).toUpperCase() + s.slice(1);
}
function levenshtein(a, b) {
  if (a === b) return 0;
  const m = a.length;
  const n = b.length;
  const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
    }
  }
  return dp[m][n];
}

// Minimal pair datasets (small demo)
function defaultMinimalPairs() {
  return {
    th: [
      { A: "think", B: "tink" },
      { A: "this", B: "dis" },
      { A: "three", B: "tree" },
      { A: "bath", B: "bat" },
    ],
    rl: [
      { A: "light", B: "right" },
      { A: "fly", B: "fry" },
    ],
    vw: [
      { A: "vest", B: "best" },
      { A: "wine", B: "bine" },
    ],
  };
}

// Tiny NGSL subset (demo only)
const NGSL_CORE = new Set([
  "i","you","he","she","it","we","they","go","do","be","have","get","make","say","tell","come","see","know","think","like","want","need","good","bad","great","small","big","time","day","people","work","year","today","yesterday","tomorrow","because","if","when","while","that","which","and","but","or","so","then","really","very","quite","more","most","many","much","some","any","a","an","the"
]);
