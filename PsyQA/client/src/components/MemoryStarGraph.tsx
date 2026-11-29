import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { CSS2DObject, CSS2DRenderer } from 'three/examples/jsm/renderers/CSS2DRenderer.js';
import { MemoryCenterItem, MemoryCenterWiki } from '../api';
import './MemoryOrbit.css';
import {
  buildMemoryGraph, matchesMemoryFilter, matchesWikiFilter, MEMORY_FILTER_LABELS, MEMORY_GROUP_COLORS,
  MemoryFilterKey, MemoryGraphEdge, MemoryGraphNode, memorySearchText, wikiSearchText
} from './memoryGraphData';

interface Props {
  memories: MemoryCenterItem[];
  wikis: MemoryCenterWiki[];
  filter: MemoryFilterKey;
  query: string;
  focusNodeId?: string | null;
  focusKey?: number;
  onSelect: (node: MemoryGraphNode) => void;
  onFallback: () => void;
}

type NodeRecord = { node: MemoryGraphNode; mesh: THREE.Mesh; label: HTMLButtonElement; labelObject: CSS2DObject; material: THREE.MeshStandardMaterial | THREE.MeshPhysicalMaterial | THREE.MeshBasicMaterial; baseScale: number; baseOpacity: number };
type EdgeRecord = { edge: MemoryGraphEdge; line: THREE.Line; glow: THREE.Mesh; baseOpacity: number; baseGlowOpacity: number; baseColor: number };
type SceneActions = {
  applyView: () => void;
  focus: (id: string) => void;
  reset: () => void;
  zoom: (direction: 1 | -1) => void;
  setAutoRotate: (enabled: boolean) => void;
};

const CORE_COLOR = 0x2e5a4c;
const WIKI_COLOR = 0xf0f6f1;
const easeInOut = (value: number) => value < 0.5 ? 4 * value ** 3 : 1 - ((-2 * value + 2) ** 3) / 2;

function passesFilter(node: MemoryGraphNode, filter: MemoryFilterKey): boolean {
  if (node.kind === 'core' || filter === 'all') return true;
  if (node.kind === 'wiki') return matchesWikiFilter(filter);
  return !!node.item && matchesMemoryFilter(node.item, filter);
}

function passesQuery(node: MemoryGraphNode, query: string): boolean {
  const text = query.trim().toLowerCase();
  if (!text) return true;
  if (node.kind === 'core') return true;
  if (node.item) return memorySearchText(node.item).includes(text);
  return !!node.wiki && wikiSearchText(node.wiki).includes(text);
}

function makeLabel(node: MemoryGraphNode): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = `memory-orbit-label memory-orbit-label--${node.kind}`;
  const chip = document.createElement('span');
  chip.className = 'memory-orbit-chip';
  const title = document.createElement('strong');
  const sub = document.createElement('small');
  let mask: HTMLSpanElement | null = null;
  if (node.kind === 'core') {
    chip.textContent = '核心锚点';
    title.textContent = node.label;
    sub.textContent = node.sublabel;
  } else if (node.kind === 'memory') {
    const group = node.group as keyof typeof MEMORY_GROUP_COLORS;
    const colors = MEMORY_GROUP_COLORS[group];
    chip.textContent = MEMORY_FILTER_LABELS[group] || '记忆';
    chip.style.background = colors.soft;
    chip.style.color = colors.text;
    title.textContent = node.label;
    sub.textContent = node.sublabel;
    if (node.item?.sensitivity === 'sensitive') {
      mask = document.createElement('span');
      mask.className = 'memory-orbit-sensitive';
      mask.textContent = '休眠遮罩';
      button.classList.add('memory-orbit-label--sensitive');
    }
  } else {
    chip.textContent = 'Wiki 科普';
    title.textContent = node.label;
    sub.textContent = node.sublabel;
  }
  button.append(chip, title, sub);
  if (mask) button.append(mask);
  button.title = node.reason;
  button.setAttribute('aria-label', node.kind === 'wiki' ? `阅读知识：${node.label}` : node.kind === 'memory' ? `查看记忆：${node.label}` : '关于我核心锚点');
  return button;
}

const MemoryStarGraph: React.FC<Props> = ({ memories, wikis, filter, query, focusNodeId, focusKey = 0, onSelect, onFallback }) => {
  const host = useRef<HTMLDivElement>(null);
  const tooltip = useRef<HTMLDivElement>(null);
  const actions = useRef<SceneActions | null>(null);
  const selectRef = useRef(onSelect);
  const [failed, setFailed] = useState(false);
  const [rotating, setRotating] = useState(true);
  const [graphQuery, setGraphQuery] = useState(query);
  const filterRef = useRef(filter);
  const queryRef = useRef(query);
  const rotatingRef = useRef(rotating);
  const graph = useMemo(() => buildMemoryGraph(memories, wikis, graphQuery), [memories, wikis, graphQuery]);
  selectRef.current = onSelect;

  useEffect(() => {
    const timer = window.setTimeout(() => setGraphQuery(query), 280);
    return () => window.clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    const target = host.current;
    if (!target) return;
    const container = target;
    let renderer: THREE.WebGLRenderer;
    try { renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'low-power' }); }
    catch { setFailed(true); return; }

    const scene = new THREE.Scene();
    scene.fog = new THREE.FogExp2(0xf6f4ef, 0.024);
    const camera = new THREE.PerspectiveCamera(46, 1, 0.1, 100);
    const homeCamera = new THREE.Vector3(0.9, 2.75, 14.4);
    const homeTarget = new THREE.Vector3(0, -0.05, 0);
    camera.position.copy(homeCamera);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.domElement.className = 'memory-orbit-canvas';
    container.appendChild(renderer.domElement);

    const labels = new CSS2DRenderer();
    labels.domElement.className = 'memory-orbit-labels';
    container.appendChild(labels.domElement);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.065;
    controls.enablePan = false;
    controls.minDistance = 5.5;
    controls.maxDistance = 23;
    controls.maxPolarAngle = Math.PI * 0.86;
    controls.autoRotate = rotatingRef.current;
    controls.autoRotateSpeed = 0.35;
    controls.target.copy(homeTarget);

    scene.add(new THREE.AmbientLight(0xffffff, 0.96));
    const key = new THREE.DirectionalLight(0xfffdf8, 1.45);
    key.position.set(6, 10, 8);
    scene.add(key);
    const fill = new THREE.DirectionalLight(0xd8ebe3, 0.9);
    fill.position.set(-8, -5, -6);
    scene.add(fill);

    const graphGroup = new THREE.Group();
    scene.add(graphGroup);
    const ringMaterial = new THREE.MeshBasicMaterial({ color: CORE_COLOR, transparent: true, opacity: 0.065, side: THREE.DoubleSide });
    const ringObjects: THREE.Mesh[] = [];
    [[4.35, 4.41, 96], [6.05, 6.1, 128], [8.05, 8.1, 128]].forEach(([inner, outer, segments], index) => {
      const material = ringMaterial.clone();
      material.opacity = index === 0 ? 0.11 : index === 1 ? 0.085 : 0.06;
      const ring = new THREE.Mesh(new THREE.RingGeometry(inner, outer, segments), material);
      ring.rotation.x = Math.PI / (index ? 2.18 : 2.35);
      ring.rotation.z = index * 0.14;
      graphGroup.add(ring);
      ringObjects.push(ring);
    });

    const nodes = new Map<string, NodeRecord>();
    const edgeRecords: EdgeRecord[] = [];
    const positions = new Map(graph.nodes.map((node) => [node.id, new THREE.Vector3(...node.position)]));
    let coreMesh: THREE.Mesh | null = null;
    let coreHalo: THREE.Mesh | null = null;

    graph.nodes.forEach((node) => {
      let mesh: THREE.Mesh;
      let material: NodeRecord['material'];
      if (node.kind === 'core') {
        material = new THREE.MeshStandardMaterial({ color: CORE_COLOR, roughness: 0.34, metalness: 0.08, emissive: 0x1b3b31, emissiveIntensity: 0.36 });
        mesh = new THREE.Mesh(new THREE.SphereGeometry(0.78, 42, 42), material);
        coreMesh = mesh;
        const haloMaterial = new THREE.MeshBasicMaterial({ color: 0x4a9079, transparent: true, opacity: 0.16 });
        coreHalo = new THREE.Mesh(new THREE.SphereGeometry(1.08, 36, 36), haloMaterial);
        mesh.add(coreHalo);
      } else if (node.kind === 'wiki') {
        material = new THREE.MeshPhysicalMaterial({ color: WIKI_COLOR, emissive: 0xd8ebe3, emissiveIntensity: 0.32, roughness: 0.14, transmission: 0.42, transparent: true, opacity: 0.88 });
        mesh = new THREE.Mesh(new THREE.OctahedronGeometry(0.31, 1), material);
        mesh.add(new THREE.LineSegments(
          new THREE.EdgesGeometry(mesh.geometry),
          new THREE.LineBasicMaterial({ color: 0x91b7a7, transparent: true, opacity: 0.32 })
        ));
      } else {
        const colors = MEMORY_GROUP_COLORS[node.group as keyof typeof MEMORY_GROUP_COLORS];
        material = new THREE.MeshStandardMaterial({ color: colors.main, emissive: colors.main, emissiveIntensity: 0.055, roughness: 0.32, metalness: 0.03, transparent: true, opacity: node.item?.sensitivity === 'sensitive' ? 0.7 : 0.95 });
        mesh = new THREE.Mesh(new THREE.SphereGeometry(0.32, 32, 32), material);
        if (node.item?.sensitivity === 'sensitive') {
          const veil = new THREE.Mesh(
            new THREE.SphereGeometry(0.38, 32, 32),
            new THREE.MeshBasicMaterial({ color: 0xfaf8f5, transparent: true, opacity: 0.22, depthWrite: false })
          );
          mesh.add(veil);
        }
      }
      mesh.position.copy(positions.get(node.id)!);
      mesh.userData.id = node.id;
      graphGroup.add(mesh);
      const label = makeLabel(node);
      const labelObject = new CSS2DObject(label);
      labelObject.position.set(0, node.kind === 'core' ? -1.08 : 0.62, 0);
      mesh.add(labelObject);
      const record: NodeRecord = { node, mesh, label, labelObject, material, baseScale: 1, baseOpacity: material.opacity };
      nodes.set(node.id, record);
      label.addEventListener('pointerenter', (event) => applyHover(node.id, event.clientX, event.clientY));
      label.addEventListener('pointermove', (event) => moveTooltip(event.clientX, event.clientY));
      label.addEventListener('pointerleave', () => applyHover(null));
      label.addEventListener('click', (event) => { event.stopPropagation(); chooseNode(node); });
    });

    graph.edges.forEach((edge) => {
      const start = positions.get(edge.source);
      const end = positions.get(edge.target);
      if (!start || !end) return;
      const middle = start.clone().add(end).multiplyScalar(0.5);
      middle.y += edge.kind === 'ownership' ? 0.3 : 0.58;
      const curve = new THREE.QuadraticBezierCurve3(start, middle, end);
      const geometry = new THREE.BufferGeometry().setFromPoints(curve.getPoints(36));
      const color = edge.kind === 'ownership' ? 0x789e91 : 0x3f876f;
      const baseOpacity = edge.kind === 'ownership' ? 0.4 : 0.3;
      const baseGlowOpacity = edge.kind === 'ownership' ? 0.08 : 0.045;
      const material = edge.kind === 'topic'
        ? new THREE.LineDashedMaterial({ color, transparent: true, opacity: baseOpacity, dashSize: 0.18, gapSize: 0.12 })
        : new THREE.LineBasicMaterial({ color, transparent: true, opacity: baseOpacity });
      const line = new THREE.Line(geometry, material);
      if (line.material instanceof THREE.LineDashedMaterial) line.computeLineDistances();
      const glowMaterial = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: baseGlowOpacity, depthWrite: false });
      const glow = new THREE.Mesh(new THREE.TubeGeometry(curve, 36, edge.kind === 'ownership' ? 0.034 : 0.026, 6, false), glowMaterial);
      graphGroup.add(glow);
      graphGroup.add(line);
      edgeRecords.push({ edge, line, glow, baseOpacity, baseGlowOpacity, baseColor: color });
    });

    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2(-10, -10);
    let hoveredId: string | null = null;
    let flight: { started: number; fromCamera: THREE.Vector3; toCamera: THREE.Vector3; fromTarget: THREE.Vector3; toTarget: THREE.Vector3 } | null = null;
    const clock = new THREE.Clock();

    function moveTooltip(x: number, y: number) {
      const tip = tooltip.current;
      if (!tip || tip.hidden) return;
      tip.style.left = `${Math.min(x + 16, window.innerWidth - 330)}px`;
      tip.style.top = `${Math.min(y + 16, window.innerHeight - 110)}px`;
    }

    function edgeLine(record: EdgeRecord): THREE.LineBasicMaterial {
      return record.line.material as THREE.LineBasicMaterial;
    }

    function edgeGlow(record: EdgeRecord): THREE.MeshBasicMaterial {
      return record.glow.material as THREE.MeshBasicMaterial;
    }

    function applyHover(id: string | null, x = 0, y = 0) {
      const tip = tooltip.current;
      if (id === hoveredId) return;
      hoveredId = id;
      if (!id) {
        nodes.forEach(({ label, mesh, baseScale }) => { label.classList.remove('is-dimmed', 'is-highlighted'); mesh.scale.setScalar(baseScale); });
        edgeRecords.forEach((record) => {
          edgeLine(record).opacity = record.baseOpacity;
          edgeLine(record).color.setHex(record.baseColor);
          edgeGlow(record).opacity = record.baseGlowOpacity;
          edgeGlow(record).color.setHex(record.baseColor);
        });
        if (tip) tip.hidden = true;
        applyView();
        return;
      }
      const connected = new Set([id]);
      const reasons: string[] = [];
      edgeRecords.forEach((record) => {
        const material = edgeLine(record);
        const glowMaterial = edgeGlow(record);
        if (record.edge.source === id || record.edge.target === id) {
          connected.add(record.edge.source); connected.add(record.edge.target);
          material.opacity = 0.98; material.color.setHex(CORE_COLOR);
          glowMaterial.opacity = 0.28; glowMaterial.color.setHex(CORE_COLOR);
          reasons.push(record.edge.reason);
        } else {
          material.opacity = 0.045;
          glowMaterial.opacity = 0.012;
        }
      });
      nodes.forEach((record, nodeId) => {
        const related = connected.has(nodeId);
        record.label.classList.toggle('is-highlighted', related);
        record.label.classList.toggle('is-dimmed', !related);
        record.mesh.scale.setScalar(related ? record.baseScale * 1.16 : record.baseScale);
      });
      const node = nodes.get(id)?.node;
      const reason = reasons.find((item) => item.includes('主题关联')) || reasons[0] || node?.reason || '';
      if (tip && reason) {
        tip.hidden = false;
        tip.querySelector('strong')!.textContent = reason.includes('主题关联') ? '透明关联依据' : '引用与关联依据';
        tip.querySelector('span')!.textContent = reason;
        moveTooltip(x, y);
      }
    }

    function flyTo(position: THREE.Vector3, cameraPosition: THREE.Vector3) {
      flight = { started: performance.now(), fromCamera: camera.position.clone(), toCamera: cameraPosition, fromTarget: controls.target.clone(), toTarget: position.clone() };
    }

    function focusNode(id: string) {
      const record = nodes.get(id);
      if (!record) return;
      const target = record.mesh.position.clone();
      const direction = target.clone().normalize();
      if (direction.lengthSq() < 0.01) direction.set(0, 0.16, 1).normalize();
      const denseDistance = nodes.size > 34 ? 7.8 : 5.2;
      const distance = record.node.kind === 'wiki' ? denseDistance + 0.35 : denseDistance;
      flyTo(target, target.clone().add(direction.multiplyScalar(distance)).add(new THREE.Vector3(0, 0.82, 0)));
    }

    function chooseNode(node: MemoryGraphNode) {
      if (node.kind === 'core') {
        flyTo(homeTarget, homeCamera);
      } else {
        focusNode(node.id);
      }
      selectRef.current(node);
    }

    function applyView() {
      const visible = new Map<string, boolean>();
      const queryPasses = new Map<string, boolean>();
      const hasQuery = queryRef.current.trim().length > 0;
      nodes.forEach((record, id) => {
        const filterPass = passesFilter(record.node, filterRef.current);
        const queryPass = passesQuery(record.node, queryRef.current);
        const show = filterPass;
        visible.set(id, show);
        queryPasses.set(id, queryPass);
        record.mesh.visible = show;
        record.label.style.display = show ? '' : 'none';
        record.label.classList.toggle('is-filtered-out', !filterPass);
        const searchHit = show && hasQuery && queryPass && record.node.kind !== 'core';
        const searchDimmed = show && hasQuery && !queryPass && record.node.kind !== 'core';
        record.label.classList.toggle('is-search-hit', searchHit);
        record.label.classList.toggle('is-search-dimmed', searchDimmed);
        record.material.opacity = searchDimmed ? record.baseOpacity * 0.26 : searchHit ? Math.min(1, record.baseOpacity + 0.12) : record.baseOpacity;
      });
      edgeRecords.forEach((record) => {
        const show = (visible.get(record.edge.source) && visible.get(record.edge.target)) || false;
        record.line.visible = show;
        record.glow.visible = show;
        if (!show) return;
        const material = edgeLine(record);
        const glowMaterial = edgeGlow(record);
        const searchConnected = hasQuery && queryPasses.get(record.edge.source) && queryPasses.get(record.edge.target);
        if (!hasQuery) {
          material.opacity = record.baseOpacity;
          glowMaterial.opacity = record.baseGlowOpacity;
        } else if (searchConnected) {
          material.opacity = Math.min(0.72, record.baseOpacity * 1.35);
          glowMaterial.opacity = Math.min(0.16, record.baseGlowOpacity * 1.6);
        } else {
          material.opacity = 0.035;
          glowMaterial.opacity = 0.006;
        }
      });
    }

    function zoom(direction: 1 | -1) {
      const vector = camera.position.clone().sub(controls.target);
      const length = THREE.MathUtils.clamp(vector.length() * (direction > 0 ? 0.78 : 1.24), controls.minDistance, controls.maxDistance);
      flyTo(controls.target.clone(), controls.target.clone().add(vector.normalize().multiplyScalar(length)));
    }

    actions.current = { applyView, focus: focusNode, reset: () => flyTo(homeTarget, homeCamera), zoom, setAutoRotate: (enabled) => { controls.autoRotate = enabled; } };

    function updatePointer(event: PointerEvent) {
      moveTooltip(event.clientX, event.clientY);
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointer, camera);
      const hits = raycaster.intersectObjects(Array.from(nodes.values()).filter((record) => record.mesh.visible).map((record) => record.mesh), false);
      const id = hits[0]?.object.userData.id || null;
      if (id) applyHover(id, event.clientX, event.clientY);
      else applyHover(null);
    }

    function clickCanvas() {
      raycaster.setFromCamera(pointer, camera);
      const hits = raycaster.intersectObjects(Array.from(nodes.values()).filter((record) => record.mesh.visible).map((record) => record.mesh), false);
      const id = hits[0]?.object.userData.id;
      const node = id ? nodes.get(id)?.node : null;
      if (node) chooseNode(node);
    }

    function resize() {
      const width = container.clientWidth;
      const height = container.clientHeight;
      if (!width || !height) return;
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      renderer.setSize(width, height);
      labels.setSize(width, height);
    }

    function updateLabelCollisions() {
      const width = container.clientWidth;
      const height = container.clientHeight;
      if (!width || !height) return;
      const placed: Array<{ left: number; right: number; top: number; bottom: number }> = [];
      const items = Array.from(nodes.values())
        .filter((record) => record.mesh.visible && record.label.style.display !== 'none')
        .map((record) => {
          const world = new THREE.Vector3();
          record.labelObject.getWorldPosition(world);
          const projected = world.project(camera);
          const pinned = record.node.kind === 'core' || record.label.classList.contains('is-search-hit') || record.label.classList.contains('is-highlighted');
          return {
            record, projected, pinned,
            x: (projected.x * 0.5 + 0.5) * width,
            y: (-projected.y * 0.5 + 0.5) * height,
            width: record.label.offsetWidth || 150,
            height: record.label.offsetHeight || 58,
            priority: (record.node.kind === 'core' ? 0 : record.node.kind === 'memory' ? 1 : 2) + (pinned ? 0 : 10)
          };
        })
        .sort((a, b) => a.priority - b.priority || a.projected.z - b.projected.z);
      const visibleCounts = { memory: 0, wiki: 0 };
      items.forEach((item) => {
        const box = {
          left: item.x - item.width / 2 - 7, right: item.x + item.width / 2 + 7,
          top: item.y - item.height / 2 - 6, bottom: item.y + item.height / 2 + 6
        };
        const overlaps = placed.some((other) => box.left < other.right && box.right > other.left && box.top < other.bottom && box.bottom > other.top);
        const outside = box.left < 2 || box.right > width - 2 || box.top < 2 || box.bottom > height - 2;
        const overCap = !item.pinned && ((item.record.node.kind === 'memory' && visibleCounts.memory >= 4) || (item.record.node.kind === 'wiki' && visibleCounts.wiki >= 7));
        const hide = item.projected.z > 1 || overlaps || outside || overCap;
        item.record.label.style.visibility = hide ? 'hidden' : 'visible';
        if (!hide) {
          placed.push(box);
          if (item.record.node.kind === 'memory') visibleCounts.memory += 1;
          if (item.record.node.kind === 'wiki') visibleCounts.wiki += 1;
        }
      });
    }

    let frame = 0;
    const clearHover = () => applyHover(null);
    function render() {
      const elapsed = clock.getElapsedTime();
      if (coreMesh && coreHalo) {
        const pulse = 1 + Math.sin(elapsed * 2.1) * 0.045;
        coreMesh.scale.setScalar(pulse);
        coreHalo.scale.setScalar(1 + Math.sin(elapsed * 2.1) * 0.12);
      }
      if (flight) {
        const progress = Math.min(1, (performance.now() - flight.started) / 1000);
        const eased = easeInOut(progress);
        camera.position.lerpVectors(flight.fromCamera, flight.toCamera, eased);
        controls.target.lerpVectors(flight.fromTarget, flight.toTarget, eased);
        if (progress >= 1) flight = null;
      }
      controls.update();
      updateLabelCollisions();
      renderer.render(scene, camera);
      labels.render(scene, camera);
      frame = requestAnimationFrame(render);
    }

    const observer = new ResizeObserver(resize);
    observer.observe(container);
    renderer.domElement.addEventListener('pointermove', updatePointer);
    renderer.domElement.addEventListener('pointerleave', clearHover);
    renderer.domElement.addEventListener('click', clickCanvas);
    const lost = (event: Event) => { event.preventDefault(); setFailed(true); };
    renderer.domElement.addEventListener('webglcontextlost', lost);
    resize();
    applyView();
    render();

    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      renderer.domElement.removeEventListener('pointermove', updatePointer);
      renderer.domElement.removeEventListener('pointerleave', clearHover);
      renderer.domElement.removeEventListener('click', clickCanvas);
      renderer.domElement.removeEventListener('webglcontextlost', lost);
      controls.dispose();
      edgeRecords.forEach((record) => {
        record.line.geometry.dispose();
        (record.line.material as THREE.Material).dispose();
        record.glow.geometry.dispose();
        (record.glow.material as THREE.Material).dispose();
      });
      nodes.forEach((record) => {
        record.mesh.traverse((object) => {
          if (!(object instanceof THREE.Mesh) && !(object instanceof THREE.Line)) return;
          object.geometry.dispose();
          if (Array.isArray(object.material)) object.material.forEach((material) => material.dispose());
          else object.material.dispose();
        });
      });
      ringObjects.forEach((ring) => {
        ring.geometry.dispose();
        (ring.material as THREE.Material).dispose();
      });
      ringMaterial.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      container.replaceChildren();
      actions.current = null;
    };
  }, [graph]);

  useEffect(() => {
    filterRef.current = filter;
    queryRef.current = query;
    actions.current?.applyView();
  }, [filter, query, graph]);
  useEffect(() => {
    rotatingRef.current = rotating;
    actions.current?.setAutoRotate(rotating);
  }, [rotating, graph]);
  useEffect(() => { if (focusNodeId) actions.current?.focus(focusNodeId); }, [focusNodeId, focusKey, graph]);

  if (failed) return <div className="memory-graph-fallback" role="status"><h3>这台设备暂时无法显示星图</h3><p>记忆和知识都还在，列表提供相同的查看与管理功能。</p><button type="button" onClick={onFallback}>使用列表视图</button></div>;

  return <section className="memory-graph" aria-label="真实记忆与已发布知识星图">
    <div className="memory-orbit-scene" ref={host} />
    <div className="memory-orbit-hint" aria-hidden="true"><span />左键拖拽旋转 · 滚轮缩放 · 点击节点查看或纠正</div>
    <div ref={tooltip} className="memory-orbit-tooltip" hidden><strong>引用与关联依据</strong><span /></div>
    <div className="memory-orbit-controls" aria-label="星图视角控制">
      <button type="button" onClick={() => actions.current?.reset()}>重置视角</button>
      <button type="button" aria-pressed={rotating} onClick={() => setRotating((value) => !value)}>{rotating ? '暂停微旋转' : '开启微旋转'}</button>
      <button type="button" aria-label="拉近星图" onClick={() => actions.current?.zoom(1)}>＋</button>
      <button type="button" aria-label="拉远星图" onClick={() => actions.current?.zoom(-1)}>－</button>
    </div>
    <div className="memory-orbit-legend">
      <div><strong>图谱节点图例</strong><span>共 {graph.nodes.length} 个节点</span></div>
      <p><i className="legend-core" />关于我（核心锚点）</p>
      <p><i className="legend-memory" />个人记忆（内环）</p>
      <p><i className="legend-wiki" />已发布 LLM Wiki（外环）</p>
      <p><i className="legend-sensitive" />敏感记忆（休眠遮罩）</p>
      <small>实线为真实归属；虚线仅表示主题相近，不代表历史引用。</small>
    </div>
    <p className="memory-center-caption memory-orbit-count">当前星图：{graph.shownMemories}/{memories.length} 条记忆、{graph.shownWikis}/{wikis.length} 篇知识。完整记录请切换列表。</p>
  </section>;
};

export default MemoryStarGraph;
