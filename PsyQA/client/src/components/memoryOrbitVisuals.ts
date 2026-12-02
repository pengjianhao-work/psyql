import * as THREE from 'three';

const DUST_PALETTE = [0x2e5a4c, 0x6a9c86, 0x14b8a6, 0xd98a6c];

export function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function createGlowTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const gradient = ctx.createRadialGradient(32, 32, 2, 32, 32, 32);
    gradient.addColorStop(0, 'rgba(255, 255, 255, 1)');
    gradient.addColorStop(0.28, 'rgba(255, 255, 255, 0.72)');
    gradient.addColorStop(0.65, 'rgba(255, 255, 255, 0.16)');
    gradient.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, 64, 64);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.needsUpdate = true;
  return texture;
}

export function createStarDustLayer(glowTexture: THREE.Texture): THREE.Points {
  const count = 220;
  const positions = new Float32Array(count * 3);
  const colors = new Float32Array(count * 3);
  const color = new THREE.Color();

  for (let i = 0; i < count; i += 1) {
    const angle = i * Math.PI * (3 - Math.sqrt(5));
    const radius = 2.4 + ((i * 19) % 85) * 0.1;
    const y = (((i * 13) % 41) - 20) * 0.22;
    positions[i * 3] = Math.cos(angle) * radius;
    positions[i * 3 + 1] = y;
    positions[i * 3 + 2] = Math.sin(angle) * radius * 0.85;
    color.setHex(DUST_PALETTE[i % DUST_PALETTE.length]);
    colors[i * 3] = color.r;
    colors[i * 3 + 1] = color.g;
    colors[i * 3 + 2] = color.b;
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  const material = new THREE.PointsMaterial({
    size: 0.24,
    map: glowTexture,
    vertexColors: true,
    transparent: true,
    opacity: 0.56,
    depthWrite: false
  });
  return new THREE.Points(geometry, material);
}

export function createOrbitalTrack(group: THREE.Group): () => void {
  const disposables: Array<{ geometry: THREE.BufferGeometry; material: THREE.Material }> = [];
  const specs: Array<[number, number, number, number, number]> = [
    [4.18, 4.24, 96, 0.22, 0x2e5a4c],
    [6.12, 6.17, 128, 0.17, 0x4a9079],
    [8.08, 8.13, 128, 0.14, 0x6a9c86]
  ];

  specs.forEach(([inner, outer, segments, opacity, hex], index) => {
    const geometry = new THREE.RingGeometry(inner, outer, segments);
    const material = new THREE.MeshBasicMaterial({ color: hex, transparent: true, opacity, side: THREE.DoubleSide });
    const ring = new THREE.Mesh(geometry, material);
    ring.rotation.x = Math.PI / (index ? 2.18 : 2.35);
    ring.rotation.z = index * 0.14;
    group.add(ring);
    disposables.push({ geometry, material });

    if (index === 0 || index === 2) {
      const tickCount = 24;
      const tickPositions = new Float32Array(tickCount * 6);
      for (let i = 0; i < tickCount; i += 1) {
        const theta = (i / tickCount) * Math.PI * 2;
        const major = i % 6 === 0;
        const r0 = inner - (major ? 0.22 : 0.11);
        const r1 = outer + (major ? 0.22 : 0.08);
        const offset = i * 6;
        tickPositions[offset] = Math.cos(theta) * r0;
        tickPositions[offset + 1] = Math.sin(theta) * r0;
        tickPositions[offset + 2] = 0;
        tickPositions[offset + 3] = Math.cos(theta) * r1;
        tickPositions[offset + 4] = Math.sin(theta) * r1;
        tickPositions[offset + 5] = 0;
      }
      const tickGeometry = new THREE.BufferGeometry();
      tickGeometry.setAttribute('position', new THREE.BufferAttribute(tickPositions, 3));
      const tickMaterial = new THREE.LineBasicMaterial({ color: hex, transparent: true, opacity: index === 0 ? 0.34 : 0.24 });
      const ticks = new THREE.LineSegments(tickGeometry, tickMaterial);
      ring.add(ticks);
      disposables.push({ geometry: tickGeometry, material: tickMaterial });
    }
  });

  const outerPoints: THREE.Vector3[] = [];
  for (let i = 0; i < 96; i += 1) {
    const theta = (i / 96) * Math.PI * 2;
    outerPoints.push(new THREE.Vector3(Math.cos(theta) * 8.48, Math.sin(theta) * 8.48, 0));
  }
  const dashGeometry = new THREE.BufferGeometry().setFromPoints(outerPoints);
  const dashMaterial = new THREE.LineDashedMaterial({ color: 0x14b8a6, transparent: true, opacity: 0.24, dashSize: 0.34, gapSize: 0.24 });
  const dashLoop = new THREE.LineLoop(dashGeometry, dashMaterial);
  dashLoop.computeLineDistances();
  dashLoop.rotation.x = Math.PI / 2.18;
  dashLoop.rotation.z = 0.28;
  group.add(dashLoop);
  disposables.push({ geometry: dashGeometry, material: dashMaterial });

  return () => {
    disposables.forEach(({ geometry, material }) => {
      geometry.dispose();
      material.dispose();
    });
  };
}

export interface ActiveCurveSpec {
  curve: THREE.QuadraticBezierCurve3;
  color: number;
}

export function createPulseStream(group: THREE.Group, glowTexture: THREE.Texture, maxEdges = 56) {
  const beadsPerEdge = 3;
  const maxPoints = maxEdges * beadsPerEdge;
  const positions = new Float32Array(maxPoints * 3);
  const colors = new Float32Array(maxPoints * 3);
  const geometry = new THREE.BufferGeometry();
  const posAttr = new THREE.BufferAttribute(positions, 3);
  const colorAttr = new THREE.BufferAttribute(colors, 3);
  geometry.setAttribute('position', posAttr);
  geometry.setAttribute('color', colorAttr);
  geometry.setDrawRange(0, 0);

  const material = new THREE.PointsMaterial({
    size: 0.36,
    map: glowTexture,
    vertexColors: true,
    transparent: true,
    opacity: 0.94,
    depthWrite: false
  });
  const points = new THREE.Points(geometry, material);
  points.visible = false;
  points.frustumCulled = false;
  group.add(points);

  const sample = new THREE.Vector3();
  const color = new THREE.Color();

  return {
    update(active: ActiveCurveSpec[], elapsed: number, reducedMotion: boolean) {
      if (reducedMotion || active.length === 0) {
        points.visible = false;
        geometry.setDrawRange(0, 0);
        return;
      }
      const limit = Math.min(active.length, maxEdges);
      let count = 0;
      for (let i = 0; i < limit; i += 1) {
        const spec = active[i];
        color.setHex(spec.color);
        for (let b = 0; b < beadsPerEdge; b += 1) {
          const t = (elapsed * 0.45 + b / beadsPerEdge + i * 0.13) % 1;
          spec.curve.getPointAt(t, sample);
          const idx = count * 3;
          positions[idx] = sample.x;
          positions[idx + 1] = sample.y;
          positions[idx + 2] = sample.z;
          colors[idx] = color.r;
          colors[idx + 1] = color.g;
          colors[idx + 2] = color.b;
          count += 1;
        }
      }
      geometry.setDrawRange(0, count);
      posAttr.needsUpdate = true;
      colorAttr.needsUpdate = true;
      points.visible = true;
    },
    dispose() {
      group.remove(points);
      geometry.dispose();
      material.dispose();
    }
  };
}
