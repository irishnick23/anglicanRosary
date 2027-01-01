// The three approved Arthur recordings. Match the spoken words before offering audio.
const arthur = (() => {
  const pieces = [
    ["Opening sentence", "The Lord Almighty grant us a peaceful night and a perfect end. Amen."],
    ["Antiphon", "Guide us waking, O Lord, and guard us sleeping; that awake we may watch with Christ, and asleep we may rest in peace."],
    ["Blessing", "The almighty and merciful Lord, Father, Son, and Holy Spirit, bless us and keep us, this night and evermore. Amen."]
  ];
  const clip = i => "./audition/prayer6" + i + ".mp3";
  const sound = new Audio();
  sound.preload = "none";
  sound.preservesPitch = true;
  let generation = 0;
  function stop() {
    generation++;
    sound.onended = sound.onerror = null;
    sound.pause();
    sound.removeAttribute("src");
    sound.load();
  }
  function play(i, button, done) {
    stop();
    const token = generation;
    let finished = false;
    function label(value) { button.textContent = value; }
    function failure() {
      if (token !== generation) return;
      label("Retry audio");
      button.onclick = () => play(i, button, done);
    }
    function resume() {
      sound.defaultPlaybackRate = sound.playbackRate = 1.1;
      sound.play().catch(failure);
      label("Pause");
    }
    sound.onended = () => {
      if (token !== generation) return;
      finished = true;
      label("Replay");
      if (done) done();
    };
    sound.onerror = failure;
    button.onclick = () => {
      if (finished) return play(i, button, done);
      if (sound.paused) resume();
      else { sound.pause(); label("Resume"); }
    };
    sound.src = clip(i);
    resume();
  }
  function listen(i = 0) {
    session.status = "listening";
    GLOBAL_CANVAS.classList.remove("visible");
    APP.innerHTML = '<section class="screen screen--prayer"><div class="prayer-main"><header><span class="meta">Compline · Arthur · 1.1×</span><h2 class="prayer-title"></h2></header><div class="stanza-wrap prayer-text"></div></div><footer><button class="quiet" data-home>Offices</button><button class="quiet" data-prev>Back</button><button class="quiet" data-toggle>Play</button><button class="quiet" data-forward>Next</button></footer></section>';
    APP.querySelector("h2").textContent = pieces[i][0];
    APP.querySelector(".prayer-text").textContent = pieces[i][1];
    const prev = APP.querySelector("[data-prev]");
    prev.disabled = i === 0;
    prev.onclick = () => listen(i - 1);
    const next = APP.querySelector("[data-forward]");
    if (i === pieces.length - 1) next.textContent = "Finish";
    next.onclick = () => i === pieces.length - 1 ? home() : listen(i + 1);
    window.scrollTo(0, 0);
    play(i, APP.querySelector("[data-toggle]"), () => {
      if (i < pieces.length - 1) listen(i + 1);
      else APP.querySelector("[data-toggle]").onclick = () => listen(0);
    });
  }
  const normalize = text => text.toLowerCase().replace(/[^a-z]+/g," ").trim();
  function inline(page, stanza) {
    if (office !== "compline") return;
    const rows = Array.from(stanza.children);
    page.lines.forEach((line, j) => {
      const words = normalize(line.text);
      if (!words || line.type === "rubric") return;
      const i = pieces.findIndex(([,text]) =>
        normalize(text) === words ||
        (normalize(text) === words + " amen" && normalize(page.lines[j+1]?.text || "") === "amen"));
      if (i < 0) return;
      const button = document.createElement("button");
      button.className = "arthur-link";
      button.dataset.arthur = String(i);
      button.textContent = "▷  Arthur · " + pieces[i][0];
      button.setAttribute("aria-label", "Play " + pieces[i][0] + " with Arthur");
      button.addEventListener("click", e => e.stopPropagation());
      const start = () => {
        button.removeAttribute("aria-label");
        play(i, button);
      };
      button.onclick = start;
      rows[j].before(button);
    });
  }
  return { stop, listen, inline };
})();
