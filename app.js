"use strict";

const $ = id => document.getElementById(id);
const video = $("video");
const word = $("word");
const meter = $("meter");
const status = $("status");
const substatus = $("substatus");
const retrySpeech = $("retrySpeech");
const SpeechRecognition =
  window.SpeechRecognition || window.webkitSpeechRecognition;

const TASKS = {
  smile: [
    "すごく<ruby>笑顔<rt>えがお</rt></ruby>で",
    "<ruby>口<rt>くち</rt></ruby>の はしを <ruby>上<rt>あ</rt></ruby>げてね"
  ],
  sad: [
    "かなしい<ruby>顔<rt>かお</rt></ruby>で",
    "<ruby>目<rt>め</rt></ruby>を <ruby>細<rt>ほそ</rt></ruby>めてね"
  ],
  surprise: [
    "たいへん びっくり！",
    "<ruby>目<rt>め</rt></ruby>を すこし <ruby>大<rt>おお</rt></ruby>きく<br>" +
    "または まゆげを <ruby>上<rt>あ</rt></ruby>げてね"
  ]
};

let state = "title";
let run = 0;
let stream = null;
let mesh = null;
let speech = null;
let audio = null;
let order, index, baseline, samples, sampleStart, previous, recent;
let holdStart, needRelease;

function screen(name) {
  for (const id of ["title", "game", "done", "error"]) {
    $(`${id}Screen`).hidden = id !== name;
  }
}

function message(text, extra = "", style = "") {
  if (status.textContent !== text) status.textContent = text;
  if (substatus.textContent !== extra) substatus.textContent = extra;
  status.className = style;
}

function stopSpeech() {
  const recognition = speech;
  speech = null;
  retrySpeech.hidden = true;
  if (recognition) {
    recognition.onresult = recognition.onerror = recognition.onend = null;
    try { recognition.abort(); } catch (_) {}
  }
}

function releaseDevices() {
  stopSpeech();
  if (stream) stream.getTracks().forEach(track => track.stop());
  stream = null;
  video.srcObject = null;
  const oldMesh = mesh;
  mesh = null;
  if (oldMesh) Promise.resolve().then(() => oldMesh.close()).catch(console.warn);
}

function fail(text) {
  ++run;
  state = "error";
  releaseDevices();
  $("errorText").textContent = text;
  screen("error");
}

function shuffle(items) {
  for (let i = items.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [items[i], items[j]] = [items[j], items[i]];
  }
  return items;
}

function showTask() {
  $("round").textContent = `おだい ${index + 1} / ${order.length}`;
  [$("task").innerHTML, $("hint").innerHTML] = TASKS[order[index]];
  word.classList.remove("red");
  meter.classList.remove("full");
  meter.value = 0;
  holdStart = null;
  previous = null;
  recent = [];
  needRelease = true;
}

async function start() {
  const token = ++run;
  releaseDevices();
  state = "prepare";
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
    return fail("カメラを使うには、このページを HTTPS で開いてください。");
  }
  if (!SpeechRecognition) {
    return fail("このブラウザでは音声認識を使えません。iPad の Safari で開いてください。");
  }
  if (!window.FaceMesh) {
    return fail("表情判定を読み込めませんでした。インターネット接続を確認してください。");
  }

  // 効果音をタップ操作の中で有効にする。失敗してもゲームは進める。
  try {
    const Audio = window.AudioContext || window.webkitAudioContext;
    audio ??= new Audio();
    audio.resume().catch(() => {});
  } catch (_) {}

  order = shuffle(Object.keys(TASKS));
  index = 0;
  baseline = null;
  samples = [];
  sampleStart = null;
  showTask();
  video.hidden = true;
  $("cameraWait").hidden = false;
  message("カメラとマイクを じゅんび中");
  screen("game");

  try {
    // 先にカメラを開く。マイクは「はあ」が赤くなった後、音声認識が開く。
    const opened = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: "user" }, width: { ideal: 640 },
               height: { ideal: 480 } }
    });
    if (token !== run) {
      opened.getTracks().forEach(track => track.stop());
      return;
    }

    stream = opened;
    video.srcObject = stream;
    await video.play();
    if (token !== run) return;

    mesh = new window.FaceMesh({
      locateFile: file =>
        `https://cdn.jsdelivr.net/npm/@mediapipe/face_mesh@0.4.1633559619/${file}`
    });
    mesh.setOptions({
      maxNumFaces: 1,
      minDetectionConfidence: 0.55,
      minTrackingConfidence: 0.55
    });
    mesh.onResults(result => {
      if (token !== run || !["baseline", "play"].includes(state)) return;
      const points = result.multiFaceLandmarks?.[0];
      updateFace(points ? metrics(points, video.videoWidth, video.videoHeight) : null);
    });

    video.hidden = false;
    $("cameraWait").hidden = true;
    state = "baseline";
    message("まずは ふつうの かおで", "カメラを みてね");

    for (const track of stream.getVideoTracks()) {
      track.addEventListener("ended", () => {
        if (token === run) fail("カメラ映像を取得できません。カメラの許可を確認してください。");
      });
    }

    scan(token);
  } catch (error) {
    console.warn(error);
    if (token === run) {
      fail("ゲームの準備ができませんでした。カメラの許可とインターネット接続を確認してください。");
    }
  }
}

function scan(token) {
  let lastVideoTime = -1;

  const next = callback => {
    if (video.requestVideoFrameCallback) video.requestVideoFrameCallback(callback);
    else requestAnimationFrame(callback);
  };

  async function frame() {
    if (token !== run) return;
    try {
      if (["baseline", "play"].includes(state) && video.readyState >= 2 &&
          video.currentTime !== lastVideoTime) {
        lastVideoTime = video.currentTime;
        await mesh.send({ image: video });
      }
    } catch (error) {
      console.warn(error);
      if (token === run) fail("表情を判定できませんでした。ページを開きなおしてください。");
      return;
    }
    if (token === run) next(frame);
  }

  next(frame);
}

function metrics(points, w, h) {
  const ax = points[33].x * w, ay = points[33].y * h;
  const dx = points[263].x * w - ax, dy = points[263].y * h - ay;
  const scale = Math.hypot(dx, dy);
  if (scale < 25) return null;
  const ux = dx / scale, uy = dy / scale;

  function xy(i) {
    const x = points[i].x * w - ax, y = points[i].y * h - ay;
    return [(x * ux + y * uy) / scale, (-x * uy + y * ux) / scale];
  }

  const x = i => xy(i)[0];
  const y = i => xy(i)[1];
  function eye(a, b, c, d, e, f) {
    const span = Math.max(Math.abs(x(a) - x(b)), 0.01);
    return (Math.abs(y(c) - y(d)) + Math.abs(y(e) - y(f))) / (2 * span);
  }

  const left = eye(33, 133, 160, 144, 158, 153);
  const right = eye(362, 263, 385, 380, 387, 373);
  const brow = ((y(33) + y(133)) / 2 - y(105) +
                (y(362) + y(263)) / 2 - y(334)) / 2;
  const nose = y(2);
  return [nose - y(61), nose - y(291), Math.abs(x(291) - x(61)),
          left, right, brow];
}

function medianRows(rows) {
  return rows[0].map((_, i) => {
    const sorted = rows.map(row => row[i]).sort((a, b) => a - b);
    const m = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[m] : (sorted[m - 1] + sorted[m]) / 2;
  });
}

function matches(task, current, base) {
  const [cl, cr, width, left, right, brow] = current;
  const [bcl, bcr, bwidth, bleft, bright, bbrow] = base;

  if (task === "smile") {
    const lift = (cl - bcl + cr - bcr) / 2;
    const wider = width / Math.max(bwidth, 0.01);
    return (lift >= 0.015 && wider >= 1.03) ||
           (lift >= 0.005 && wider >= 1.10);
  }

  const lr = left / Math.max(bleft, 0.01);
  const rr = right / Math.max(bright, 0.01);
  const average = (lr + rr) / 2;
  if (task === "sad") {
    return Math.min(lr, rr) >= 0.24 && average <= 0.83 && Math.max(lr, rr) <= 0.93;
  }
  return (average >= 1.14 && Math.min(lr, rr) >= 1.02) ||
         (brow - bbrow >= 0.017 && Math.min(lr, rr) >= 0.80);
}

function updateFace(raw) {
  const now = performance.now();
  const fresh = previous !== null && now - previous <= 250;
  previous = raw ? now : null;

  if (state === "baseline") {
    if (!raw || !fresh) {
      samples = [];
      sampleStart = null;
    }
    if (!raw) return;
    sampleStart ??= now;
    samples.push(raw);
    if (now - sampleStart >= 1000 && samples.length >= 8) {
      baseline = medianRows(samples);
      state = "play";
    }
    return;
  }

  if (!raw || !fresh) {
    recent = [];
    holdStart = null;
    meter.value = 0;
  }
  if (!raw) {
    message("かおを カメラに むけてね");
    return;
  }

  recent.push(raw);
  if (recent.length > 3) recent.shift();
  const match = matches(order[index], medianRows(recent), baseline);
  if (needRelease) {
    if (!match) needRelease = false;
    message(needRelease ? "いちど ふつうの かおに もどそう" : "おだいの かおを つくろう");
    return;
  }

  if (!match) {
    holdStart = null;
    meter.value = 0;
    message("おだいの かおを つくろう");
    return;
  }

  holdStart ??= now;
  meter.value = Math.min(2, (now - holdStart) / 1000);
  if (now - holdStart < 2000) {
    message("そのかおを キープ！");
    return;
  }

  state = "red";
  word.classList.add("red");
  meter.classList.add("full");
  message("いま！「はあ」と いってね", "かおは ゆるめて OK", "red");

  // 赤い表示を描画する機会を作ってから音声認識を始める。
  const token = run;
  requestAnimationFrame(() => requestAnimationFrame(() => {
    if (token === run && state === "red") listen(token);
  }));
}

function isHaa(text) {
  const normalized = text.normalize("NFKC")
    .replace(/[ァ-ヶ]/g, c => String.fromCodePoint(c.codePointAt(0) - 0x60))
    .replace(/[\s、。！？!?・]+/g, "")
    .replace(/[ぁー〜~]/g, "あ")
    .replace(/っ+$/, "");
  return /^はあ+$/.test(normalized);
}

function speechFallback(text) {
  stopSpeech();
  message("いま！「はあ」と いってね", text, "red");
  retrySpeech.hidden = false;
}

function listen(token) {
  if (token !== run || state !== "red") return;
  stopSpeech();
  const recognition = new SpeechRecognition();
  speech = recognition;
  recognition.lang = "ja-JP";
  recognition.continuous = false;
  recognition.interimResults = false;
  recognition.maxAlternatives = 3;

  recognition.onstart = () => {
    if (speech === recognition) {
      message("いま！「はあ」と いってね", "かおは ゆるめて OK", "red");
    }
  };

  recognition.onresult = event => {
    if (speech !== recognition || token !== run || state !== "red") return;
    for (let i = event.resultIndex; i < event.results.length; i++) {
      const result = event.results[i];
      if (!result.isFinal) continue;
      for (const alternative of Array.from(result)) {
        if (isHaa(alternative.transcript)) {
          correct(token);
          return;
        }
      }
    }
  };

  recognition.onerror = event => {
    if (speech !== recognition) return;
    if (event.error === "no-speech" || event.error === "aborted") return;
    const denied = ["not-allowed", "service-not-allowed"].includes(event.error);
    speechFallback(denied
      ? "ボタンをタップし、マイクの許可を確認してね"
      : "音声認識を使えませんでした。マイクと接続を確認してね");
  };

  recognition.onend = () => {
    if (speech !== recognition) return;
    speech = null;
    setTimeout(() => {
      if (token === run && state === "red" && !speech && retrySpeech.hidden) {
        listen(token);
      }
    }, 250);
  };

  try {
    recognition.start();
  } catch (error) {
    console.warn(error);
    speechFallback("ボタンをタップして、マイクを使ってね");
  }
}

function playNotes(notes) {
  if (!audio || audio.state !== "running") return;
  let startAt = audio.currentTime;
  for (const [hz, duration] of notes) {
    const oscillator = audio.createOscillator();
    const gain = audio.createGain();
    oscillator.frequency.value = hz;
    gain.gain.setValueAtTime(0, startAt);
    gain.gain.linearRampToValueAtTime(0.18, startAt + 0.01);
    gain.gain.linearRampToValueAtTime(0, startAt + duration);
    oscillator.connect(gain).connect(audio.destination);
    oscillator.start(startAt);
    oscillator.stop(startAt + duration);
    startAt += duration;
  }
}

function confetti(count) {
  const container = $("confetti");
  container.replaceChildren();
  const colors = ["#f65597", "#4fbde5", "#ffca41", "#5ecd8f", "#ac7ef2"];
  for (let i = 0; i < count; i++) {
    const piece = document.createElement("span");
    piece.className = "paper";
    piece.style.left = `${Math.random() * 100}%`;
    piece.style.background = colors[i % colors.length];
    piece.style.setProperty("--duration", `${0.9 + Math.random() * 1.4}s`);
    piece.style.setProperty("--drift", `${Math.random() * 200 - 100}px`);
    piece.addEventListener("animationend", () => piece.remove(), { once: true });
    container.append(piece);
  }
}

function correct(token) {
  state = "correct";
  stopSpeech();
  word.classList.remove("red");
  message("ピンポン！ せいかい！", "", "correct");
  playNotes([[659, 0.12], [880, 0.14], [1047, 0.32]]);
  confetti(120);

  setTimeout(() => {
    if (token !== run || state !== "correct") return;
    index++;
    if (index === order.length) {
      ++run;
      state = "done";
      releaseDevices();
      screen("done");
      confetti(280);
      playNotes([[523, 0.14], [659, 0.14], [784, 0.14], [1047, 0.55]]);
      return;
    }
    showTask();
    state = "play";
    message("いちど ふつうの かおに もどそう");
  }, 1500);
}

$("start").addEventListener("click", start);
$("retry").addEventListener("click", start);
retrySpeech.addEventListener("click", () => {
  if (state === "red") listen(run);
});
$("home").addEventListener("click", () => {
  $("confetti").replaceChildren();
  state = "title";
  screen("title");
});
window.addEventListener("pagehide", () => {
  ++run;
  releaseDevices();
  state = "title";
  screen("title");
});
