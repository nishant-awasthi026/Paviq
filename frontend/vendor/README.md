# Vendored libraries

Served from `/static/vendor/`. They're kept in the repo, not loaded from a CDN, so the studio (which holds sign-in tokens) runs no third-party scripts. None of them is used by `widget.js`, which runs on customers' sites.

| File | Version | Licence | Used by |
| --- | --- | --- | --- |
| `gsap/gsap.min.js` | GSAP 3.15.1 | [GSAP Standard "no charge" licence](https://gsap.com/standard-license): free, including commercial use | `index.html` (studio) and `landing.html` |
| `gsap/ScrollTrigger.min.js` | GSAP 3.15.1 | as above | `landing.html` |
| `three/three.tutorial.min.js` | three.js r187 (`three@0.187.0`) | MIT, see `three/LICENSE` | `tutorial3d.js`, imported only when the Tutorial tab first opens and the browser has WebGL2 |

The GSAP files are copied unchanged from the `gsap@3.15.1` npm package.

## Rebuilding the three.js bundle

three.js no longer ships a minified build, and the full module is over 1 MB. This bundle has only the 27 classes `tutorial3d.js` imports (565 KB, 142 KB over the wire: the app gzips it, and browsers keep vendored files for a week). If you import another class in `tutorial3d.js`, add it to `entry.js` and rebuild:

```sh
mkdir build-three && cd build-three
npm install three@0.187.0 esbuild
cat > entry.js <<'EOF'
export { BoxGeometry, CatmullRomCurve3, Color, ConeGeometry, CylinderGeometry, DirectionalLight, EdgesGeometry, ExtrudeGeometry, Fog, GridHelper, Group, HemisphereLight, LineBasicMaterial, LineSegments, Mesh, MeshBasicMaterial, MeshStandardMaterial, PerspectiveCamera, QuadraticBezierCurve3, Raycaster, Scene, Shape, SphereGeometry, TubeGeometry, Vector2, Vector3, WebGLRenderer } from "three";
EOF
npx esbuild entry.js --bundle --format=esm --minify --target=es2020 --legal-comments=inline \
  --outfile=../frontend/vendor/three/three.tutorial.min.js
```

Keep the one-line comment at the top of the bundle (add it back with `--banner:js=...`) so the version is visible in the file itself.
