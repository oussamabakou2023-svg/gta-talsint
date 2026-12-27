import { useCallback, useEffect, useRef, useState } from "react";
import { Game, SAVE_KEY, type Hud, type Settings } from "./game/game";

const SETTINGS_KEY = "talsint-settings";
const defaults: Settings = { music: 0.6, sfx: 0.8, voice: 1, quality: "high", sensitivity: 1 };

const loadSettings = (): Settings => {
  try {
    const base: Settings = { ...defaults, quality: "ontouchstart" in window ? "medium" : "high" };
    return { ...base, ...JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}") };
  } catch {
    return defaults;
  }
};

const TIPS = [
  "تالسينت مدينة حقيقية في إقليم فجيج، على علو يفوق 1300 متر.",
  "شوارع اللعبة مأخوذة من خريطة OpenStreetMap للمدينة.",
  "ابحث عن الكرات الذهبية العشر المخبأة في أنحاء المدينة.",
  "اضغط M لفتح الخريطة وحدد وجهتك بنقرة.",
  "للتسديد القوي: استمر في الضغط على المسافة ثم اتركها.",
];

const Star = ({ className = "" }) => (
  <svg viewBox="0 0 100 100" className={className} fill="none" stroke="currentColor" strokeWidth="4">
    <rect x="22" y="22" width="56" height="56" />
    <rect x="22" y="22" width="56" height="56" transform="rotate(45 50 50)" />
    <circle cx="50" cy="50" r="14" />
  </svg>
);

const Logo = ({ small = false }) => (
  <div dir="rtl" className="select-none">
    <div className={`logo leading-[1.25] ${small ? "text-4xl" : "text-5xl md:text-8xl"}`}>أسامة باكو</div>
    <div className={`flex items-center gap-3 font-bold text-amber-200 ${small ? "text-sm" : "text-lg md:text-3xl"}`}>
      <Star className="h-6 w-6 text-emerald-400" />
      أسطورة تالسينت
    </div>
  </div>
);

export default function App() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const minimap = useRef<HTMLCanvasElement>(null);
  const bigmap = useRef<HTMLCanvasElement>(null);
  const game = useRef<Game | null>(null);
  const [stage, setStage] = useState<"boot" | "loading" | "press" | "menu" | "game">("boot");
  const [progress, setProgress] = useState({ f: 0, label: "" });
  const [error, setError] = useState("");
  const [hud, setHud] = useState<Hud | null>(null);
  const [settings, setSettings] = useState<Settings>(loadSettings);
  const [panel, setPanel] = useState<"" | "settings" | "controls" | "credits" | "story">("");
  const [map, setMap] = useState(false);
  const [art, setArt] = useState(0);
  const [touch] = useState(() => "ontouchstart" in window);

  useEffect(() => {
    const t = setInterval(() => setArt((a) => a + 1), 6500);
    return () => clearInterval(t);
  }, []);

  const boot = useCallback(async () => {
    setStage("loading");
    try {
      const g = new Game(canvas.current!);
      game.current = g;
      g.settings = loadSettings();
      g.onHud = setHud;
      g.minimap = minimap.current;
      g.audio.resume();
      await g.load((f, label) => setProgress({ f, label }));
      setStage("press");
    } catch (e) {
      console.error(e);
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => () => game.current?.dispose(), []);

  useEffect(() => {
    if (stage !== "press") return;
    const go = () => {
      game.current!.audio.resume();
      game.current!.audio.startMusic();
      game.current!.audio.play("chime", 0.4);
      setStage("menu");
    };
    window.addEventListener("keydown", go);
    window.addEventListener("pointerdown", go);
    return () => {
      window.removeEventListener("keydown", go);
      window.removeEventListener("pointerdown", go);
    };
  }, [stage]);

  useEffect(() => {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    game.current?.applySettings(settings);
  }, [settings]);

  const paused = hud?.phase === "paused";

  const toggleMap = useCallback(() => setMap((m) => !m), []);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const g = game.current;
      if (!g || stage !== "game") return;
      if (e.code === "KeyM" && (g.phase === "play" || map)) toggleMap();
      else if ((e.code === "Escape" || e.code === "KeyP") && g.phase === "paused") {
        if (map) setMap(false);
        else g.setPaused(false);
      }
    };
    const lock = () => {
      // leaving pointer lock (Esc) opens the pause menu
      if (!document.pointerLockElement && game.current?.phase === "play") game.current.setPaused(true);
    };
    window.addEventListener("keydown", key);
    document.addEventListener("pointerlockchange", lock);
    return () => {
      window.removeEventListener("keydown", key);
      document.removeEventListener("pointerlockchange", lock);
    };
  }, [stage, map, toggleMap]);

  // the game pauses while the full map is open
  useEffect(() => {
    const g = game.current;
    if (!g || stage !== "game") return;
    if (map) {
      g.setPaused(true);
      requestAnimationFrame(() => bigmap.current && g.drawBigMap(bigmap.current));
    } else g.setPaused(false);
  }, [map, stage]);

  const start = (cont: boolean) => {
    setStage("game");
    setPanel("");
    void game.current!.startGame(cont);
  };

  const quit = () => {
    setMap(false);
    game.current!.audio.resume();
    game.current!.enterTitle();
    setStage("menu");
    setPanel("");
  };

  const hasSave = stage === "menu" && !!localStorage.getItem(SAVE_KEY);
  const playing = stage === "game" && hud?.phase === "play";
  const cinematic = stage === "game" && hud?.phase === "cinematic";

  const hold = (code: string) => ({
    onPointerDown: () => game.current?.press(code),
    onPointerUp: () => game.current?.release(code),
    onPointerLeave: () => game.current?.release(code),
  });

  return (
    <div dir="rtl" className="fixed inset-0 overflow-hidden bg-black font-game text-white">
      <canvas ref={canvas} className="absolute inset-0 h-full w-full touch-none" />

      {/* ---------- boot ---------- */}
      {(stage === "boot" || stage === "loading") && (
        <div className="absolute inset-0 z-30 bg-black">
          {[0, 1].map((i) => (
            <img key={i} src={`./art/loading${i + 1}.jpg`} alt="" className={`kenburns absolute inset-0 h-full w-full object-cover transition-opacity duration-1000 ${art % 2 === i ? "opacity-100" : "opacity-0"}`} />
          ))}
          <div className="absolute inset-0 bg-gradient-to-t from-black via-black/20 to-black/50" />
          <div className="absolute left-6 top-6 md:left-14 md:top-10">
            <Logo />
          </div>
          <div className="absolute inset-x-6 bottom-8 md:inset-x-14">
            {stage === "boot" ? (
              <div className="flex flex-col items-center gap-3">
                <button onClick={boot} className="rise rounded-full bg-gradient-to-l from-amber-500 to-orange-600 px-12 py-4 text-2xl font-black shadow-2xl shadow-orange-900/60 transition hover:scale-105">
                  ▶ ادخل إلى تالسينت
                </button>
                <p className="text-sm text-white/70">يفضّل اللعب على حاسوب مع سماعات</p>
              </div>
            ) : (
              <>
                <p key={art} className="rise mb-3 text-base text-amber-100 md:text-lg">
                  {TIPS[art % TIPS.length]}
                </p>
                <div className="h-1.5 overflow-hidden rounded bg-white/20">
                  <div className="h-full bg-gradient-to-l from-amber-300 to-orange-600 transition-all" style={{ width: `${progress.f * 100}%` }} />
                </div>
                <div className="mt-2 flex justify-between text-sm text-white/70">
                  <span>{error ? `تعذر التشغيل: ${error}` : progress.label}</span>
                  <span dir="ltr">{Math.round(progress.f * 100)}%</span>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {stage === "press" && (
        <div className="absolute inset-0 z-20 flex flex-col items-center justify-between bg-gradient-to-t from-black/70 via-transparent to-black/50 py-12 text-center">
          <Logo />
          <p className="animate-pulse text-xl font-bold drop-shadow-lg md:text-2xl">اضغط أي زر للبدء</p>
        </div>
      )}

      {/* ---------- main menu ---------- */}
      {stage === "menu" && (
        <div className="absolute inset-0 z-20 overflow-y-auto bg-gradient-to-l from-black/90 via-black/45 to-transparent">
          <div className="flex min-h-full w-full max-w-md flex-col justify-center gap-6 p-6 md:p-12">
            <Logo />
            <nav className="flex flex-col gap-1">
              {hasSave && <MenuItem onClick={() => start(true)}>متابعة القصة</MenuItem>}
              <MenuItem onClick={() => start(false)}>قصة جديدة</MenuItem>
              <MenuItem onClick={() => setPanel(panel === "story" ? "" : "story")}>حكاية أسامة</MenuItem>
              <MenuItem onClick={() => setPanel(panel === "settings" ? "" : "settings")}>الإعدادات</MenuItem>
              <MenuItem onClick={() => setPanel(panel === "controls" ? "" : "controls")}>التحكم</MenuItem>
              <MenuItem onClick={() => setPanel(panel === "credits" ? "" : "credits")}>المصادر</MenuItem>
            </nav>
            {panel && <Panel panel={panel} settings={settings} setSettings={setSettings} />}
          </div>
        </div>
      )}

      {/* ---------- cinematic ---------- */}
      {cinematic && (
        <>
          <div className="absolute inset-x-0 top-0 h-[10vh] bg-black" />
          <div className="absolute inset-x-0 bottom-0 h-[10vh] bg-black" />
          <button onClick={() => game.current!.press("Enter")} className="absolute left-4 top-[11vh] z-10 rounded bg-black/50 px-4 py-2 text-sm hover:bg-black/80">
            تخطي (Enter) ⏭
          </button>
          {hud?.banner && (
            <div key={hud.banner.title} className="rise pointer-events-none absolute inset-x-0 top-[18vh] flex justify-center text-center">
              <Logo />
            </div>
          )}
        </>
      )}

      {/* ---------- in-game HUD ---------- */}
      <div className={`pointer-events-none absolute bottom-3 left-3 z-10 ${playing ? "" : "invisible"} ${touch ? "!bottom-auto !top-3" : ""}`}>
        <div className="overflow-hidden rounded-2xl border-2 border-black/70 shadow-xl shadow-black/50">
          <canvas ref={minimap} width={220} height={170} className={`block ${touch ? "h-[105px] w-[135px]" : "h-[140px] w-[181px] md:h-[170px] md:w-[220px]"}`} />
        </div>
        {hud && (
          <div className="mt-1 flex justify-between gap-2 text-xs font-bold text-white drop-shadow">
            <span>{hud.zone}</span>
            {hud.distance > 0 && <span className="text-amber-300">{hud.distance} م</span>}
          </div>
        )}
      </div>

      {playing && hud && (
        <div className="pointer-events-none absolute inset-0">
          <div className="hud-shadow absolute right-4 top-3 text-left" dir="ltr">
            <div className="text-2xl font-black text-emerald-300 md:text-3xl">{hud.money} DH</div>
            <div className="text-sm font-bold">{hud.clock}</div>
            <div className="text-xs text-amber-300">⚽ {hud.balls}/10</div>
            {hud.wanted > 0 && <div className="animate-pulse text-xl text-red-400">{"🚨".repeat(hud.wanted)}</div>}
          </div>

          {(hud.score || hud.timer) && (
            <div className="absolute inset-x-0 top-3 flex flex-col items-center gap-2">
              {hud.score && (
                <div className="flex items-center gap-4 rounded-lg bg-black/70 px-5 py-1.5 text-lg font-black">
                  <span className="text-emerald-300">تالسينت</span>
                  <span dir="ltr" className="text-2xl">
                    {hud.score.them} - {hud.score.us}
                  </span>
                  <span className="text-red-400">{hud.mission === "نهائي تالسينت" ? "فريق منير" : "الحارس"}</span>
                </div>
              )}
              {hud.timer && <div className="rounded bg-black/70 px-4 py-1 text-xl font-bold text-amber-300">{hud.timer}</div>}
            </div>
          )}

          {(hud.objective || hud.mission) && (
            <div className={`hud-shadow absolute max-w-xs text-right ${touch ? "right-4 top-28" : "right-4 top-32"}`}>
              {hud.mission && <div className="text-xs font-bold text-amber-300">◆ {hud.mission}</div>}
              <div className="text-sm font-bold md:text-base">{hud.objective}</div>
            </div>
          )}

          {hud.prompt && <div className={`absolute left-1/2 -translate-x-1/2 whitespace-nowrap rounded-lg bg-black/70 px-4 py-2 text-sm font-bold ${touch ? "bottom-3" : "bottom-24"}`}>{hud.prompt}</div>}

          {hud.speed !== null && (
            <div className={`hud-shadow absolute right-5 text-center ${touch ? "bottom-56" : "bottom-5"}`} dir="ltr">
              <div className="text-5xl font-black italic">{hud.speed}</div>
              <div className="text-xs font-bold text-white/70">KM/H</div>
            </div>
          )}

          {hud.charge > 0 && (
            <div className="absolute left-1/2 top-[62%] h-3 w-48 -translate-x-1/2 overflow-hidden rounded-full border border-white/60 bg-black/50">
              <div className="h-full bg-gradient-to-l from-red-500 via-amber-400 to-emerald-400" style={{ width: `${hud.charge * 100}%` }} />
            </div>
          )}
        </div>
      )}

      {stage === "game" && hud?.subtitle && !paused && (
        <div className={`pointer-events-none absolute flex justify-center ${cinematic ? "inset-x-3 bottom-[11vh]" : touch ? `left-48 right-36 ${hud.score || hud.timer ? "top-24" : "top-2"}` : "inset-x-3 bottom-10"}`}>
          <div className={`hud-shadow max-w-2xl rounded-xl bg-black/55 text-center ${touch ? "px-3 py-1 text-xs sm:text-sm" : "px-5 py-2 text-base md:text-xl"}`}>
            <span className="font-black text-amber-300">{hud.subtitle.name}: </span>
            {hud.subtitle.text}
          </div>
        </div>
      )}

      {playing && hud?.banner && (
        <div key={hud.banner.title + hud.banner.sub} className="rise pointer-events-none absolute inset-x-0 top-[24%] bg-gradient-to-l from-transparent via-black/75 to-transparent py-3 text-center">
          <div className={`text-4xl font-black md:text-6xl ${hud.banner.kind === "pass" ? "text-amber-300" : hud.banner.kind === "fail" ? "text-red-500" : "text-white"}`}>{hud.banner.title}</div>
          <div className="mt-1 text-sm md:text-lg">{hud.banner.sub}</div>
        </div>
      )}

      {/* ---------- touch controls ---------- */}
      {playing && touch && (
        <>
          <Joystick onMove={(x, y) => game.current && (game.current.touch = { x, y })} />
          <div dir="ltr" className="absolute bottom-6 right-4 grid select-none grid-cols-3 gap-2 text-xs font-bold">
            {(
              [
                ["KeyF", "ركوب F"],
                ["ShiftLeft", "جري"],
                ["Space", hud?.speed !== null ? "فرامل" : "تسديد"],
                ["KeyH", "بوق"],
                ["Enter", "تخطي"],
              ] as const
            ).map(([code, label]) => (
              <button key={code} {...hold(code)} className="h-16 w-16 rounded-full border border-white/40 bg-black/45 active:bg-amber-500/80">
                {label}
              </button>
            ))}
            <button onClick={toggleMap} className="h-16 w-16 rounded-full border border-white/40 bg-black/45">
              خريطة
            </button>
          </div>
          <button onClick={() => game.current!.setPaused(true)} className="absolute left-44 top-3 rounded bg-black/50 px-3 py-2">
            ⏸
          </button>
        </>
      )}

      {hud && <div className={`pointer-events-none absolute inset-0 z-10 bg-black transition-opacity duration-500 ${hud.fade && stage === "game" ? "opacity-100" : "opacity-0"}`} />}

      {/* ---------- pause ---------- */}
      {stage === "game" && paused && !map && (
        <div className="absolute inset-0 z-20 overflow-y-auto bg-black/70 backdrop-blur-sm">
          <div className="mx-auto flex min-h-full max-w-md flex-col justify-center gap-4 p-6">
            <Logo small />
            <div className="flex flex-col gap-1">
              <MenuItem onClick={() => game.current!.setPaused(false)}>استئناف</MenuItem>
              <MenuItem onClick={toggleMap}>الخريطة</MenuItem>
              <MenuItem onClick={() => setPanel(panel === "settings" ? "" : "settings")}>الإعدادات</MenuItem>
              <MenuItem onClick={() => setPanel(panel === "controls" ? "" : "controls")}>التحكم</MenuItem>
              <MenuItem onClick={quit}>القائمة الرئيسية</MenuItem>
            </div>
            {panel && <Panel panel={panel} settings={settings} setSettings={setSettings} />}
          </div>
        </div>
      )}

      {/* ---------- big map ---------- */}
      {map && (
        <div className="absolute inset-0 z-30 flex flex-col items-center justify-center gap-3 bg-black/90 p-3">
          <div className="text-xl font-black text-amber-300">خريطة تالسينت</div>
          <canvas
            ref={bigmap}
            width={1100}
            height={750}
            className="max-h-[75vh] max-w-full cursor-crosshair rounded-xl border border-white/20"
            style={{ aspectRatio: "1100/750" }}
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              game.current!.clickBigMap(e.currentTarget, (e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height);
            }}
          />
          <div className="flex items-center gap-4 text-sm">
            <span className="text-white/70">انقر لتحديد وجهة • البيانات © مساهمو OpenStreetMap</span>
            <button onClick={toggleMap} className="rounded bg-amber-600 px-6 py-2 font-bold">
              إغلاق (M)
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function MenuItem({ children, onClick }: { children: React.ReactNode; onClick: () => void }) {
  return (
    <button onClick={onClick} className="border-r-4 border-transparent px-4 py-2 text-right text-xl font-bold text-white/85 transition-all hover:border-amber-400 hover:bg-gradient-to-l hover:from-amber-500/35 hover:to-transparent hover:pr-6 hover:text-white md:text-2xl">
      {children}
    </button>
  );
}

function Panel({ panel, settings, setSettings }: { panel: string; settings: Settings; setSettings: (s: Settings) => void }) {
  const slider = (label: string, key: "music" | "sfx" | "voice" | "sensitivity", max = 1) => (
    <label className="flex items-center justify-between gap-3">
      <span>{label}</span>
      <input type="range" min={key === "sensitivity" ? 0.3 : 0} max={max} step={0.05} value={settings[key]} onChange={(e) => setSettings({ ...settings, [key]: +e.target.value })} className="w-44 accent-amber-500" />
    </label>
  );
  return (
    <div className="rise space-y-3 rounded-xl border border-white/15 bg-black/70 p-4 text-sm leading-7">
      {panel === "settings" && (
        <>
          {slider("الموسيقى", "music")}
          {slider("المؤثرات", "sfx")}
          {slider("أصوات الشخصيات", "voice")}
          {slider("حساسية الكاميرا", "sensitivity", 2.5)}
          <div className="flex items-center justify-between">
            <span>جودة الرسوم</span>
            <div className="flex gap-1">
              {(["low", "medium", "high"] as const).map((q) => (
                <button key={q} onClick={() => setSettings({ ...settings, quality: q })} className={`rounded px-3 py-1 ${settings.quality === q ? "bg-amber-500 font-bold text-black" : "bg-white/10"}`}>
                  {q === "low" ? "منخفضة" : q === "medium" ? "متوسطة" : "عالية"}
                </button>
              ))}
            </div>
          </div>
        </>
      )}
      {panel === "controls" && (
        <ul>
          <li><b>WASD / الأسهم:</b> المشي والقيادة</li>
          <li><b>الفأرة:</b> تدوير الكاميرا (انقر على الشاشة)</li>
          <li><b>Shift:</b> الجري السريع • <b>C:</b> المشي</li>
          <li><b>F أو E:</b> ركوب/نزول السيارة، والسلام</li>
          <li><b>Space:</b> تسديد الكرة (مطولا) أو الفرامل</li>
          <li><b>H:</b> البوق • <b>R:</b> إعادة السيارة للطريق</li>
          <li><b>M:</b> الخريطة • <b>Enter:</b> تخطي الحوار • <b>Esc:</b> إيقاف</li>
        </ul>
      )}
      {panel === "story" && (
        <p>أسامة باكو شاب من تالسينت يعشق كرة القدم. غدا نهائي المدينة، وكشاف المواهب السي كريم سيحضر. بين نصائح أمه، وصديقه ياسين، وصرامة المدرب حسن، ومكائد منير، على أسامة أن يثبت أن أبناء الجبل قادرون على الوصول.</p>
      )}
      {panel === "credits" && (
        <ul className="text-xs text-white/80">
          <li>الخريطة: © مساهمو OpenStreetMap (رخصة ODbL)</li>
          <li>التضاريس: Terrain Tiles المفتوحة على AWS</li>
          <li>الشخصيات والحركات: Microsoft Rocketbox (رخصة MIT)</li>
          <li>الأخامات: Poly Haven (رخصة CC0)</li>
          <li>مؤثرات صوتية: Google Sound Library (رخصة CC BY 4.0)</li>
          <li>أصوات الشخصيات: أصوات آلية مغربية من Microsoft (edge-tts)</li>
          <li>الموسيقى والسيارات والقصة: من إنتاج اللعبة. لوحات التحميل مولدة بالذكاء الاصطناعي.</li>
          <li>البيوت ومواقع بعض المعالم تقريبية. لعبة أصلية غير مرتبطة بأي لعبة تجارية.</li>
        </ul>
      )}
    </div>
  );
}

function Joystick({ onMove }: { onMove: (x: number, y: number) => void }) {
  const [knob, setKnob] = useState({ x: 0, y: 0 });
  const move = (e: React.PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    let x = (e.clientX - r.left - r.width / 2) / 45;
    let y = (e.clientY - r.top - r.height / 2) / 45;
    const l = Math.hypot(x, y);
    if (l > 1) {
      x /= l;
      y /= l;
    }
    setKnob({ x, y });
    onMove(x, -y);
  };
  const end = () => {
    setKnob({ x: 0, y: 0 });
    onMove(0, 0);
  };
  return (
    <div
      className="absolute bottom-8 left-6 h-32 w-32 touch-none rounded-full border border-white/40 bg-black/35"
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        move(e);
      }}
      onPointerMove={(e) => e.buttons && move(e)}
      onPointerUp={end}
      onPointerCancel={end}
    >
      <div className="absolute left-1/2 top-1/2 h-14 w-14 rounded-full bg-white/60" style={{ transform: `translate(calc(-50% + ${knob.x * 40}px), calc(-50% + ${knob.y * 40}px))` }} />
    </div>
  );
}
