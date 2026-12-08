// Paviq Studio tutorial: the five setup steps as a small 3D scene, joined by arrows.
//
// Decorative only: the step list and the text next to each screenshot carry the content,
// so the canvas is hidden from screen readers. Loaded when the Tutorial tab first opens.
// Motion runs through GSAP (window.gsap) and stops entirely for prefers-reduced-motion.
import {
  BoxGeometry,
  CatmullRomCurve3,
  Color,
  ConeGeometry,
  CylinderGeometry,
  DirectionalLight,
  EdgesGeometry,
  ExtrudeGeometry,
  Fog,
  GridHelper,
  Group,
  HemisphereLight,
  LineBasicMaterial,
  LineSegments,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  PerspectiveCamera,
  QuadraticBezierCurve3,
  Raycaster,
  Scene,
  Shape,
  SphereGeometry,
  TubeGeometry,
  Vector2,
  Vector3,
  WebGLRenderer,
} from "/static/vendor/three/three.tutorial.min.js";

const SPACING = 5;                       // between stations, in scene units
const STATION_X = [-2, -1, 0, 1, 2].map((i) => i * SPACING);
const LABELS = ["Knowledge Base", "Configuration", "Playground", "Embed", "Metrics"];
const VIEW_DIR = new Vector3(-0.2, 0.46, 1).normalize(); // a three-quarter view from above
const FOV = 35;

function token(name, fallback) {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return value || fallback;
}

/**
 * Build the scene inside `container` (an empty, sized element).
 * Throws when WebGL isn't available, so the caller can leave the stage out.
 *
 * @param {HTMLElement} container
 * @param {{onPick?: (step: number) => void, reducedMotion?: MediaQueryList, onLost?: () => void}} options
 */
export function createTutorialScene(container, { onPick, reducedMotion, onLost } = {}) {
  const gsap = window.gsap || null;
  const still = () => !gsap || Boolean(reducedMotion && reducedMotion.matches);

  const colors = {
    stage: new Color(token("--color-surface-1", "#0f1011")),
    body: new Color(token("--color-surface-4", "#1d1e20")),
    raised: new Color(token("--color-surface-3", "#18191a")),
    hairline: new Color(token("--color-hairline", "#23252a")),
    edge: new Color(token("--color-stage-edge", "#4a4e57")), // future steps: quiet, still visible on the stage
    done: new Color(token("--color-ink-subtle", "#8a8f98")),
    detail: new Color(token("--color-control-border", "#62666d")),
    accent: new Color(token("--color-accent", "#00d4b1")),
  };

  // ---- Renderer, camera, light -------------------------------------------------------
  const renderer = new WebGLRenderer({ antialias: true, alpha: false, powerPreference: "low-power" });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setClearColor(colors.stage, 1);
  // The stage draws once its shaders are ready. compileAsync (bottom) compiles them in the
  // background where the browser allows it, so opening the Tutorial doesn't stall a slow
  // phone on shader compiles; until then the stage shows its own background colour.
  let ready = typeof renderer.compileAsync !== "function";
  let disposed = false;
  const canvas = renderer.domElement;
  canvas.className = "tutorial-canvas";
  canvas.setAttribute("aria-hidden", "true");
  container.appendChild(canvas);

  const labelLayer = document.createElement("div");
  labelLayer.className = "tutorial-stage-labels";
  labelLayer.setAttribute("aria-hidden", "true");
  const labelEls = LABELS.map((text, i) => {
    const el = document.createElement("span");
    el.className = "tutorial-stage-label";
    el.innerHTML = `<b>${i + 1}</b><span>${text}</span>`;
    labelLayer.appendChild(el);
    return el;
  });
  container.appendChild(labelLayer);

  const scene = new Scene();
  scene.fog = new Fog(colors.stage, 18, 42);
  const camera = new PerspectiveCamera(FOV, 2, 0.1, 100);
  const target = new Vector3();

  scene.add(new HemisphereLight(0xffffff, colors.stage, 1.1));
  const sun = new DirectionalLight(0xffffff, 1.6);
  sun.position.set(6, 12, 8);
  scene.add(sun);

  const grid = new GridHelper(60, 60, colors.hairline, colors.hairline);
  grid.position.y = -0.001;
  scene.add(grid);

  // ---- Building blocks ---------------------------------------------------------------
  const disposables = [];
  const keep = (thing) => (disposables.push(thing), thing);

  function solid(geometry, station, { raised = false } = {}) {
    const mesh = new Mesh(keep(geometry), raised ? station.raisedMat : station.bodyMat);
    const edges = new LineSegments(keep(new EdgesGeometry(geometry, 30)), station.edgeMat);
    mesh.add(edges);
    return mesh;
  }
  function detail(geometry, material) {
    return new Mesh(keep(geometry), material);
  }
  function roundedRect(width, height, radius) {
    const s = new Shape();
    const x = -width / 2;
    const y = -height / 2;
    s.moveTo(x + radius, y);
    s.lineTo(x + width - radius, y);
    s.quadraticCurveTo(x + width, y, x + width, y + radius);
    s.lineTo(x + width, y + height - radius);
    s.quadraticCurveTo(x + width, y + height, x + width - radius, y + height);
    s.lineTo(x + radius, y + height);
    s.quadraticCurveTo(x, y + height, x, y + height - radius);
    s.lineTo(x, y + radius);
    s.quadraticCurveTo(x, y, x + radius, y);
    return s;
  }
  function panel(width, height, depth, radius) {
    const geometry = new ExtrudeGeometry(roundedRect(width, height, radius), {
      depth, bevelEnabled: true, bevelThickness: 0.02, bevelSize: 0.02, bevelSegments: 2, curveSegments: 8,
    });
    geometry.translate(0, 0, -depth / 2);
    return geometry;
  }

  const lineMat = keep(new MeshBasicMaterial({ color: colors.detail }));
  const accentMat = keep(new MeshBasicMaterial({ color: colors.accent }));

  // ---- The five stations ------------------------------------------------------------
  const stations = STATION_X.map((x, index) => {
    const group = new Group();
    group.position.set(x, 0, 0);
    scene.add(group);
    const station = {
      index,
      group,
      body: new Group(), // floats while active; the pedestal stays put
      bodyMat: keep(new MeshStandardMaterial({ color: colors.body, roughness: 0.82, metalness: 0.08 })),
      raisedMat: keep(new MeshStandardMaterial({ color: colors.raised, roughness: 0.82, metalness: 0.08 })),
      edgeMat: keep(new LineBasicMaterial({ color: colors.edge })),
      parts: {},
      tweens: [],
    };
    group.add(station.body);
    const pedestal = solid(new CylinderGeometry(1.3, 1.3, 0.08, 64), station, { raised: true });
    pedestal.position.y = 0.04;
    group.add(pedestal);
    return station;
  });

  // 1. Knowledge Base: a stack of documents, with an upload arrow above it
  (function documents(st) {
    const sheets = [];
    [[-0.12, -0.2], [0.06, 0.05], [-0.02, -0.06]].forEach(([dx, rot], i) => {
      const sheet = solid(new BoxGeometry(1.5, 0.05, 1.95), st);
      sheet.position.set(dx, 0.14 + i * 0.1, 0);
      sheet.rotation.y = rot;
      st.body.add(sheet);
      sheets.push(sheet);
    });
    const top = sheets[2];
    [0.95, 1.1, 0.7, 1.05, 0.55].forEach((w, i) => {
      const line = detail(new BoxGeometry(w, 0.012, 0.07), lineMat);
      line.position.set(-0.55 + w / 2 - 0.05, 0.032, -0.62 + i * 0.28);
      top.add(line);
    });
    const arrow = new Group();
    const shaft = detail(new CylinderGeometry(0.05, 0.05, 0.5, 16), lineMat);
    shaft.position.y = 0.25;
    const head = detail(new ConeGeometry(0.15, 0.28, 24), lineMat);
    head.position.y = 0.64;
    arrow.add(shaft, head);
    arrow.position.set(0, 0.85, 0);
    st.body.add(arrow);
    st.body.rotation.x = 0.3; // tip the stack toward the camera so the page reads
    st.parts = { top, arrow, arrowParts: [shaft, head] };
  })(stations[0]);

  // 2. Configuration: a panel of three sliders
  (function sliders(st) {
    const plate = solid(new BoxGeometry(1.9, 0.12, 1.7), st);
    plate.position.y = 0.2;
    st.body.add(plate);
    const knobs = [];
    [[-0.5, -0.32], [0, 0.38], [0.5, -0.05]].forEach(([z, x]) => {
      const rail = detail(new BoxGeometry(1.45, 0.025, 0.05), lineMat);
      rail.position.set(0, 0.075, z);
      plate.add(rail);
      const knob = solid(new CylinderGeometry(0.13, 0.13, 0.16, 32), st, { raised: true });
      knob.position.set(x, 0.14, z);
      knob.userData.rest = x;
      plate.add(knob);
      knobs.push(knob);
    });
    st.body.rotation.x = 0.42;
    st.parts = { knobs };
  })(stations[1]);

  // 3. Playground: a visitor's question and the assistant's answer
  (function playground(st) {
    const question = solid(panel(1.25, 0.5, 0.12, 0.2), st, { raised: true });
    question.position.set(0.45, 1.55, 0.05);
    const answer = solid(panel(1.75, 0.72, 0.12, 0.24), st);
    answer.position.set(-0.25, 0.82, 0.2);
    const dots = [-0.28, 0, 0.28].map((dx) => {
      const dot = detail(new SphereGeometry(0.075, 20, 12), lineMat);
      dot.position.set(dx, 0, 0.1);
      answer.add(dot);
      return dot;
    });
    st.body.add(question, answer);
    st.parts = { question, answer, dots };
  })(stations[2]);

  // 4. Embed: a website with the chat bubble in its corner
  (function website(st) {
    const page = solid(panel(2.1, 1.45, 0.1, 0.12), st);
    page.position.set(0, 1.05, 0);
    const bar = detail(new BoxGeometry(2.06, 0.2, 0.02), keep(new MeshStandardMaterial({ color: colors.raised, roughness: 0.9 })));
    bar.position.set(0, 0.6, 0.075);
    page.add(bar);
    [-0.88, -0.74, -0.6].forEach((x) => {
      const dot = detail(new CylinderGeometry(0.035, 0.035, 0.02, 16), lineMat);
      dot.rotation.x = Math.PI / 2;
      dot.position.set(x, 0.6, 0.09);
      page.add(dot);
    });
    [[1.3, 0.25], [0.95, 0.05], [1.15, -0.15]].forEach(([w, y]) => {
      const line = detail(new BoxGeometry(w, 0.06, 0.012), lineMat);
      line.position.set(-0.85 + w / 2, y, 0.07);
      page.add(line);
    });
    const launcherMat = keep(new MeshStandardMaterial({ color: colors.detail, roughness: 0.5 }));
    const launcher = detail(new SphereGeometry(0.17, 32, 16), launcherMat);
    launcher.position.set(0.78, -0.48, 0.18);
    page.add(launcher);
    st.body.add(page);
    st.parts = { launcher, launcherMat };
  })(stations[3]);

  // 5. Metrics: a bar chart
  (function chart(st) {
    const plate = solid(new BoxGeometry(1.8, 0.1, 1.15), st);
    plate.position.y = 0.16;
    st.body.add(plate);
    const bars = [0.55, 0.95, 0.75, 1.4].map((h, i) => {
      const geometry = new BoxGeometry(0.28, h, 0.28);
      geometry.translate(0, h / 2, 0); // grow from the plate
      const bar = solid(geometry, st, { raised: i === 3 });
      bar.position.set(-0.6 + i * 0.4, 0.05, 0);
      plate.add(bar);
      return bar;
    });
    st.parts = { bars };
  })(stations[4]);

  // ---- Arrows: step to step, and the loop from Metrics back to the documents ----------
  function makeArrow(curve, radius) {
    const material = keep(new MeshBasicMaterial({ color: colors.edge }));
    const group = new Group();
    const tube = new Mesh(keep(new TubeGeometry(curve, 64, radius, 8, false)), material);
    const head = new Mesh(keep(new ConeGeometry(radius * 3.4, radius * 9, 20)), material);
    const end = curve.getPointAt(1);
    const tangent = curve.getTangentAt(1);
    head.position.copy(end);
    head.quaternion.setFromUnitVectors(new Vector3(0, 1, 0), tangent);
    group.add(tube, head);
    scene.add(group);
    return { curve, material, length: curve.getLength() };
  }
  const arrows = STATION_X.slice(0, -1).map((x, i) => {
    const from = new Vector3(x + 1.5, 0.55, 0);
    const to = new Vector3(STATION_X[i + 1] - 1.62, 0.55, 0);
    const mid = from.clone().lerp(to, 0.5).add(new Vector3(0, 0.7, 0));
    return makeArrow(new QuadraticBezierCurve3(from, mid, to), 0.035);
  });
  const last = STATION_X[STATION_X.length - 1];
  const first = STATION_X[0];
  arrows.push(makeArrow(new CatmullRomCurve3([
    new Vector3(last, 0.2, -1.45),
    new Vector3(last - 0.6, 0.2, -3.5),
    new Vector3(last / 2, 0.2, -4.3),
    new Vector3(0, 0.2, -4.4),
    new Vector3(first / 2, 0.2, -4.3),
    new Vector3(first + 0.6, 0.2, -3.5),
    new Vector3(first, 0.2, -1.62),
  ]), 0.03));

  const packet = new Mesh(keep(new SphereGeometry(0.09, 20, 12)), accentMat);
  packet.visible = false;
  scene.add(packet);

  // ---- Camera framing ----------------------------------------------------------------
  let width = 1;
  let height = 1;
  function poseFor(step) {
    const aspect = width / height;
    const vHalf = Math.tan(((FOV / 2) * Math.PI) / 180);
    const hHalf = vHalf * aspect;
    const span = Math.max(9, Math.min(13, 4.3 * aspect)); // how much of the row to show
    const distance = Math.max(span / 2 / hHalf, 2.3 / vHalf);
    const focusX = STATION_X[step] * (aspect > 1.6 ? 0.82 : 1);
    const look = new Vector3(focusX, 0.95, -0.2);
    return { look, eye: look.clone().addScaledVector(VIEW_DIR, distance) };
  }
  function overviewPose() {
    const aspect = width / height;
    const vHalf = Math.tan(((FOV / 2) * Math.PI) / 180);
    const distance = Math.max(26 / 2 / (vHalf * aspect), 3 / vHalf);
    const look = new Vector3(0, 0.6, -1.2);
    return { look, eye: look.clone().addScaledVector(VIEW_DIR, distance) };
  }
  function placeCamera(pose) {
    camera.position.copy(pose.eye);
    target.copy(pose.look);
    camera.lookAt(target);
  }

  // ---- Highlighting the current step ------------------------------------------------
  let current = -1;
  let packetTween = null;

  function resetStation(st) {
    st.tweens.forEach((t) => t.kill());
    st.tweens = [];
    st.body.position.y = 0;
    const { parts } = st;
    if (parts.top) parts.top.position.y = 0.34;
    if (parts.arrow) parts.arrow.position.y = 0.85;
    if (parts.knobs) parts.knobs.forEach((k) => { k.position.x = k.userData.rest; });
    if (parts.dots) parts.dots.forEach((d) => { d.position.y = 0; });
    if (parts.question) { parts.question.scale.setScalar(1); parts.answer.scale.setScalar(1); }
    if (parts.launcher) parts.launcher.scale.setScalar(1);
    if (parts.bars) parts.bars.forEach((b) => { b.scale.y = 1; });
  }

  function activateStation(st) {
    const { parts } = st;
    const add = (t) => st.tweens.push(t);
    if (parts.top) {
      add(gsap.fromTo(parts.top.position, { y: 1.1 }, { y: 0.34, duration: 0.7, ease: "power3.out" }));
      add(gsap.to(parts.arrow.position, { y: 1.05, duration: 0.9, ease: "sine.inOut", yoyo: true, repeat: -1 }));
    }
    if (parts.knobs) {
      parts.knobs.forEach((k, i) => add(gsap.to(k.position, {
        x: [0.42, -0.36, 0.2][i], duration: 0.9, ease: "power2.inOut", yoyo: true, repeat: 1, delay: 0.15 + i * 0.12,
      })));
    }
    if (parts.dots) {
      add(gsap.fromTo([parts.question.scale, parts.answer.scale], { x: 0.85, y: 0.85, z: 0.85 },
        { x: 1, y: 1, z: 1, duration: 0.5, ease: "back.out(2)", stagger: 0.18 }));
      add(gsap.to(parts.dots.map((d) => d.position), {
        y: 0.12, duration: 0.32, ease: "sine.inOut", yoyo: true, repeat: -1, stagger: 0.12, delay: 0.5,
      }));
    }
    if (parts.launcher) {
      add(gsap.fromTo(parts.launcher.scale, { x: 0, y: 0, z: 0 }, { x: 1, y: 1, z: 1, duration: 0.6, ease: "back.out(2.4)", delay: 0.2 }));
      add(gsap.to(parts.launcher.scale, { x: 1.15, y: 1.15, z: 1.15, duration: 0.8, ease: "sine.inOut", yoyo: true, repeat: -1, delay: 0.9 }));
    }
    if (parts.bars) {
      add(gsap.fromTo(parts.bars.map((b) => b.scale), { y: 0.05 }, { y: 1, duration: 0.7, ease: "power3.out", stagger: 0.09 }));
    }
    // A slow float, so the current step reads as the live one
    add(gsap.to(st.body.position, { y: 0.08, duration: 1.6, ease: "sine.inOut", yoyo: true, repeat: -1 }));
  }

  function paint(step) {
    stations.forEach((st, i) => {
      const color = i === step ? colors.accent : i < step ? colors.done : colors.edge;
      st.edgeMat.color.copy(color);
      st.bodyMat.emissive.copy(i === step ? colors.accent : new Color(0x000000));
      st.bodyMat.emissiveIntensity = i === step ? 0.06 : 0;
      labelEls[i].classList.toggle("is-current", i === step);
    });
    stations[3].parts.launcherMat.color.copy(step === 3 ? colors.accent : colors.detail);
    arrows.forEach((a, i) => a.material.color.copy(i === step ? colors.accent : i < step ? colors.done : colors.edge));
  }

  function runPacket(step) {
    if (packetTween) packetTween.kill();
    packetTween = null;
    packet.visible = false;
    if (still()) return;
    const arrow = arrows[step];
    const progress = { t: 0 };
    packet.visible = true;
    packetTween = gsap.to(progress, {
      t: 1,
      duration: Math.max(1.1, arrow.length / 4),
      ease: "power1.inOut",
      repeat: -1,
      repeatDelay: 0.5,
      delay: 0.6,
      onUpdate: () => packet.position.copy(arrow.curve.getPointAt(progress.t)),
    });
    packet.position.copy(arrow.curve.getPointAt(0));
  }

  let cameraTween = null;
  function show(step, { instant = false } = {}) {
    const previous = current;
    current = step;
    paint(step);
    if (previous >= 0) resetStation(stations[previous]);
    resetStation(stations[step]);
    const pose = poseFor(step);
    if (cameraTween) cameraTween.kill();
    cameraTween = null;
    if (instant || still()) {
      placeCamera(pose);
    } else {
      const from = { ex: camera.position.x, ey: camera.position.y, ez: camera.position.z, lx: target.x, ly: target.y, lz: target.z };
      cameraTween = gsap.to(from, {
        ex: pose.eye.x, ey: pose.eye.y, ez: pose.eye.z, lx: pose.look.x, ly: pose.look.y, lz: pose.look.z,
        duration: previous < 0 ? 1.8 : 1.1,
        ease: "power3.inOut",
        onUpdate: () => placeCamera({ eye: new Vector3(from.ex, from.ey, from.ez), look: new Vector3(from.lx, from.ly, from.lz) }),
      });
      activateStation(stations[step]);
    }
    runPacket(step);
    requestRender();
  }

  // ---- Rendering: a loop while anything moves, single frames otherwise ---------------
  const projected = new Vector3();
  function placeLabels() {
    stations.forEach((st, i) => {
      projected.set(st.group.position.x, 2.35, 0).project(camera);
      const visible = projected.z < 1 && Math.abs(projected.x) < 1.15;
      const el = labelEls[i];
      el.style.visibility = visible ? "visible" : "hidden";
      el.style.transform = `translate(-50%, -100%) translate(${((projected.x + 1) / 2) * width}px, ${((1 - projected.y) / 2) * height}px)`;
    });
  }
  function render() {
    if (ready) renderer.render(scene, camera);
    placeLabels();
  }

  let running = false;
  let inView = true;
  let frame = 0;
  function loop() {
    frame = 0;
    if (!running || !inView) return;
    render();
    frame = requestAnimationFrame(loop);
  }
  function requestRender() {
    if (running && inView && !still()) {
      if (!frame) frame = requestAnimationFrame(loop);
    } else {
      render();
    }
  }

  function resize() {
    const box = container.getBoundingClientRect();
    width = Math.max(1, Math.round(box.width));
    height = Math.max(1, Math.round(box.height));
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    if (current >= 0) {
      if (cameraTween) cameraTween.kill();
      cameraTween = null;
      placeCamera(poseFor(current));
    }
    render();
  }
  resize();
  placeCamera(overviewPose());

  const resizeObserver = new ResizeObserver(() => resize());
  resizeObserver.observe(container);
  const viewObserver = new IntersectionObserver(([entry]) => {
    inView = entry.isIntersecting;
    if (inView) requestRender();
  });
  viewObserver.observe(container);

  // ---- Picking a station with the pointer (the step list is the keyboard route) ------
  const raycaster = new Raycaster();
  const pointer = new Vector2();
  function stationAt(event) {
    const rect = canvas.getBoundingClientRect();
    pointer.set(((event.clientX - rect.left) / rect.width) * 2 - 1, -((event.clientY - rect.top) / rect.height) * 2 + 1);
    raycaster.setFromCamera(pointer, camera);
    // The pedestal, or anything standing on it
    const hit = raycaster.intersectObjects(stations.map((st) => st.group), true)[0];
    if (!hit) return -1;
    let node = hit.object;
    while (node && !stations.some((st) => st.group === node)) node = node.parent;
    return node ? stations.findIndex((st) => st.group === node) : -1;
  }
  function onMove(event) {
    canvas.style.cursor = stationAt(event) >= 0 ? "pointer" : "";
  }
  function onClick(event) {
    const step = stationAt(event);
    if (step >= 0 && onPick) onPick(step);
  }
  canvas.addEventListener("pointermove", onMove);
  canvas.addEventListener("click", onClick);
  canvas.addEventListener("webglcontextlost", (event) => {
    event.preventDefault();
    stop();
    if (onLost) onLost();
  });

  function onMotionChange() {
    if (current < 0) return;
    show(current, { instant: true });
    if (still()) stations.forEach(resetStation);
  }
  if (reducedMotion && reducedMotion.addEventListener) reducedMotion.addEventListener("change", onMotionChange);

  function start() {
    running = true;
    requestRender();
  }
  function stop() {
    running = false;
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
  }
  function dispose() {
    disposed = true;
    stop();
    if (cameraTween) cameraTween.kill();
    if (packetTween) packetTween.kill();
    stations.forEach(resetStation);
    resizeObserver.disconnect();
    viewObserver.disconnect();
    if (reducedMotion && reducedMotion.removeEventListener) reducedMotion.removeEventListener("change", onMotionChange);
    disposables.forEach((thing) => thing.dispose && thing.dispose());
    grid.geometry.dispose();
    grid.material.dispose();
    renderer.dispose();
    canvas.remove();
    labelLayer.remove();
  }

  if (!ready) {
    const draw = () => {
      ready = true;
      if (!disposed) requestRender();
    };
    renderer.compileAsync(scene, camera).then(draw, draw); // a failure still draws: compiling then, as before
  }

  return { show, start, stop, resize, dispose };
}
