import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { CSS2DObject, CSS2DRenderer } from 'three/examples/jsm/renderers/CSS2DRenderer.js';
import { MemoryCenterItem, MemoryCenterWiki } from '../api';
import './MemoryOrbit.css';
import {
  buildMemoryGraph, matchesMemoryFilter, matchesWikiFilter, MEMORY_FILTER_LABELS, MEMORY_GROUP_COLORS,
  MemoryFilterKey, MemoryGraphEdge, MemoryGraphNode, MemoryGroupKey, memorySearchText, wikiSearchText
} from './memoryGraphData';
import {
  ActiveCurveSpec, createGlowTexture, createOrbitalTrack, createPulseStream, createStarDustLayer, prefersReducedMotion
} from './memoryOrbitVisuals';

interface Props {
  memories: MemoryCenterItem[];
  wikis: MemoryCenterWiki[];
  filter: MemoryFilterKey;
  query: string;
  focusNodeId?: string | null;
  focusKey?: number;
  selectedNodeId?: string | null;
  onSelect: (node: MemoryGraphNode) => void;
  onFallback: () => void;
}

type NodeRecord = {
  node: MemoryGraphNode;
  mesh: THREE.Mesh;
  label: HTMLButtonElement;
  labelObject: CSS2DObject;
  material: THREE.MeshStandardMaterial | THREE.MeshBasicMaterial;
  halo: THREE.Sprite | null;
  baseScale: number;
  baseOpacity: number;
  labelWidth: number;
  labelHeight: number;
};
type EdgeRecord = {
  edge: MemoryGraphEdge;
  line: THREE.Line;
  curve: THREE.QuadraticBezierCurve3;
  baseOpacity: number;
  baseColor: number;
};
type SceneActions = {
  syncGraph: (nextGraph: ReturnType<typeof buildMemoryGraph>) => void;
  applyView: () => void;
  applyDrill: () => void;
  focus: (id: string) => void;
  reset: () => void;
  zoom: (direction: 1 | -1) => void;
  setAutoRotate: (enabled: boolean) => void;
};

const CORE_COLOR = 0x2e5a4c;
const WIKI_COLOR = 0xf0f6f1;
const easeInOut = (value: number) => value < 0.5 ? 4 * value ** 3 : 1 - ((-2 * value + 2) ** 3) / 2;

function threadKey(item: MemoryCenterItem): string {
  if (item.sensitivity === 'sensitive') return 'sensitive';
  return item.categories?.[0] || 'other';
}

function passesFilter(node: MemoryGraphNode, filter: MemoryFilterKey): boolean {
  if (node.kind === 'core' || filter === 'all') return true;
  if (node.kind === 'theme') return node.group === filter;
  if (node.kind === 'wiki') return matchesWikiFilter(filter);
  return !!node.item && matchesMemoryFilter(node.item, filter);
}

function passesQuery(node: MemoryGraphNode, query: string): boolean {
  const text = query.trim().toLowerCase();
  if (!text) return true;
  if (node.kind === 'core' || node.kind === 'theme') return true;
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
  } else if (node.kind === 'theme') {
    const group = node.group as keyof typeof MEMORY_GROUP_COLORS;
    const colors = MEMORY_GROUP_COLORS[group];
    chip.textContent = '主题';
    chip.style.background = colors.soft;
    chip.style.color = colors.text;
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

const MemoryStarGraph: React.FC<Props> = ({ memories, wikis, filter, query, focusNodeId, focusKey = 0, selectedNodeId = null, onSelect, onFallback }) => {
  const host = useRef<HTMLDivElement>(null);
  const tooltip = useRef<HTMLDivElement>(null);
  const actions = useRef<SceneActions | null>(null);
  const selectRef = useRef(onSelect);
  const [failed, setFailed] = useState(false);
  const [rotating, setRotating] = useState(() => !prefersReducedMotion());
  const [legendOpen, setLegendOpen] = useState(false);
  const [drillGroup, setDrillGroup] = useState<MemoryGroupKey | null>(null);
  const drillRef = useRef<MemoryGroupKey | null>(null);
  const [drillMemoryId, setDrillMemoryId] = useState<string | null>(null);
  const drillMemoryRef = useRef<string | null>(null);
  const [graphQuery, setGraphQuery] = useState(query);
  const filterRef = useRef(filter);
  const queryRef = useRef(query);
  const selectedRef = useRef(selectedNodeId);
  const rotatingRef = useRef(rotating);
  const graph = useMemo(() => buildMemoryGraph(memories, wikis, graphQuery), [memories, wikis, graphQuery]);
  const initialGraphRef = useRef(graph);
  selectRef.current = onSelect;
  selectedRef.current = selectedNodeId;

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

    const reducedMotion = prefersReducedMotion();
    const glowTexture = createGlowTexture();
    const graphGroup = new THREE.Group();
    scene.add(graphGroup);
    const starDust = createStarDustLayer(glowTexture);
    scene.add(starDust);
    const disposeTrack = createOrbitalTrack(graphGroup);
    const pulseStream = createPulseStream(graphGroup, glowTexture);

    const nodes = new Map<string, NodeRecord>();
    const edgeRecords: EdgeRecord[] = [];
    const activeCurves: ActiveCurveSpec[] = [];
    let coreMesh: THREE.Mesh | null = null;
    let coreHalo: THREE.Mesh | null = null;
    let hoverClearTimer = 0;
    let collisionsDirty = true;
    const lastCameraPos = new THREE.Vector3(Infinity, Infinity, Infinity);
    const lastTargetPos = new THREE.Vector3(Infinity, Infinity, Infinity);

    function makeNodeHalo(colorHex: string | number, scale: number, opacity: number) {
      const sprite = new THREE.Sprite(new THREE.SpriteMaterial({
        map: glowTexture,
        color: colorHex,
        transparent: true,
        opacity,
        depthWrite: false
      }));
      sprite.scale.setScalar(scale);
      return sprite;
    }

    function disposeGraphObjects() {
      activeCurves.length = 0;
      edgeRecords.forEach((record) => {
        graphGroup.remove(record.line);
        record.line.geometry.dispose();
        (record.line.material as THREE.Material).dispose();
      });
      edgeRecords.length = 0;
      nodes.forEach((record) => {
        graphGroup.remove(record.mesh);
        record.label.remove();
        record.mesh.traverse((object) => {
          if (object instanceof THREE.Sprite) {
            object.material.dispose();
            return;
          }
          if (!(object instanceof THREE.Mesh) && !(object instanceof THREE.Line)) return;
          object.geometry.dispose();
          if (Array.isArray(object.material)) object.material.forEach((material) => material.dispose());
          else object.material.dispose();
        });
      });
      nodes.clear();
      coreMesh = null;
      coreHalo = null;
    }

    function buildSceneGraph(nextGraph: ReturnType<typeof buildMemoryGraph>) {
      disposeGraphObjects();
      const positions = new Map(nextGraph.nodes.map((node) => [node.id, new THREE.Vector3(...node.position)]));

      nextGraph.nodes.forEach((node) => {
        let mesh: THREE.Mesh;
        let material: NodeRecord['material'];
        let halo: THREE.Sprite | null = null;
        if (node.kind === 'core') {
          material = new THREE.MeshStandardMaterial({ color: CORE_COLOR, roughness: 0.28, metalness: 0.12, emissive: 0x1b473b, emissiveIntensity: 0.45 });
          mesh = new THREE.Mesh(new THREE.SphereGeometry(0.78, 42, 42), material);
          coreMesh = mesh;
          const haloMaterial = new THREE.MeshBasicMaterial({ color: 0x4a9079, transparent: true, opacity: 0.2 });
          coreHalo = new THREE.Mesh(new THREE.SphereGeometry(1.12, 36, 36), haloMaterial);
          mesh.add(coreHalo);
          halo = makeNodeHalo(0x6a9c86, 3.2, 0.56);
          mesh.add(halo);
        } else if (node.kind === 'wiki') {
          material = new THREE.MeshStandardMaterial({ color: WIKI_COLOR, emissive: 0x6a9c86, emissiveIntensity: 0.28, roughness: 0.2, metalness: 0.16, transparent: true, opacity: 0.9 });
          mesh = new THREE.Mesh(new THREE.OctahedronGeometry(0.32, 0), material);
          mesh.add(new THREE.LineSegments(
            new THREE.EdgesGeometry(mesh.geometry),
            new THREE.LineBasicMaterial({ color: 0x4b9b82, transparent: true, opacity: 0.62 })
          ));
          halo = makeNodeHalo(0x6a9c86, 1.15, 0.34);
          mesh.add(halo);
        } else if (node.kind === 'theme') {
          const colors = MEMORY_GROUP_COLORS[node.group as keyof typeof MEMORY_GROUP_COLORS];
          material = new THREE.MeshStandardMaterial({ color: colors.main, emissive: colors.main, emissiveIntensity: 0.34, roughness: 0.42, metalness: 0.1 });
          mesh = new THREE.Mesh(new THREE.IcosahedronGeometry(0.46, 1), material);
          halo = makeNodeHalo(colors.main, 1.8, 0.5);
          mesh.add(halo);
        } else {
          const colors = MEMORY_GROUP_COLORS[node.group as keyof typeof MEMORY_GROUP_COLORS];
          material = new THREE.MeshStandardMaterial({ color: colors.main, emissive: colors.main, emissiveIntensity: 0.18, roughness: 0.26, metalness: 0.08, transparent: true, opacity: node.item?.sensitivity === 'sensitive' ? 0.74 : 0.96 });
          mesh = new THREE.Mesh(new THREE.SphereGeometry(0.32, 32, 32), material);
          halo = makeNodeHalo(colors.main, 1.24, node.item?.sensitivity === 'sensitive' ? 0.22 : 0.42);
          mesh.add(halo);
          if (node.item?.sensitivity === 'sensitive') {
            const veil = new THREE.Mesh(
              new THREE.SphereGeometry(0.39, 32, 32),
              new THREE.MeshBasicMaterial({ color: 0xfaf8f5, transparent: true, opacity: 0.24, depthWrite: false })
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
        const record: NodeRecord = { node, mesh, label, labelObject, material, halo, baseScale: 1, baseOpacity: material.opacity, labelWidth: 0, labelHeight: 0 };
        nodes.set(node.id, record);
        label.addEventListener('pointerenter', (event) => {
          window.clearTimeout(hoverClearTimer);
          applyHover(node.id, event.clientX, event.clientY);
        });
        label.addEventListener('pointermove', (event) => moveTooltip(event.clientX, event.clientY));
        label.addEventListener('pointerleave', scheduleClearHover);
        label.addEventListener('click', (event) => { event.stopPropagation(); chooseNode(node); });
      });

      nextGraph.edges.forEach((edge) => {
        const start = positions.get(edge.source);
        const end = positions.get(edge.target);
        if (!start || !end) return;
        const middle = start.clone().add(end).multiplyScalar(0.5);
        middle.y += edge.kind === 'ownership' ? 0.34 : 0.62;
        const curve = new THREE.QuadraticBezierCurve3(start, middle, end);
        const geometry = new THREE.BufferGeometry().setFromPoints(curve.getPoints(36));
        const color = edge.kind === 'ownership' ? 0x5c8b7b : 0x2f8772;
        const baseOpacity = edge.kind === 'ownership' ? 0.34 : 0.28;
        const material = edge.kind === 'topic'
          ? new THREE.LineDashedMaterial({ color, transparent: true, opacity: baseOpacity, dashSize: 0.2, gapSize: 0.14 })
          : new THREE.LineBasicMaterial({ color, transparent: true, opacity: baseOpacity });
        const line = new THREE.Line(geometry, material);
        if (line.material instanceof THREE.LineDashedMaterial) line.computeLineDistances();
        graphGroup.add(line);
        edgeRecords.push({ edge, line, curve, baseOpacity, baseColor: color });
      });

      if (hoveredId && !nodes.has(hoveredId)) hoveredId = null;
      applyView();
      collisionsDirty = true;
    }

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

    function syncHighlightState(x = 0, y = 0) {
      const tip = tooltip.current;
      const activeId = hoveredId
        || (selectedRef.current && nodes.has(selectedRef.current) ? selectedRef.current : null)
        || (drillMemoryRef.current && nodes.has(drillMemoryRef.current) ? drillMemoryRef.current : null);
      activeCurves.length = 0;
      if (!activeId) {
        nodes.forEach(({ label, mesh, baseScale }) => {
          label.classList.remove('is-dimmed', 'is-highlighted');
          mesh.scale.setScalar(baseScale);
        });
        edgeRecords.forEach((record) => {
          edgeLine(record).color.setHex(record.baseColor);
        });
        if (tip) tip.hidden = true;
        return;
      }
      const connected = new Set([activeId]);
      const reasons: string[] = [];
      edgeRecords.forEach((record) => {
        const material = edgeLine(record);
        if (record.edge.source === activeId || record.edge.target === activeId) {
          connected.add(record.edge.source);
          connected.add(record.edge.target);
          material.opacity = 0.98;
          const activeColor = record.edge.kind === 'topic' ? 0xd98a6c : 0x14b8a6;
          material.color.setHex(activeColor);
          if (record.line.visible) activeCurves.push({ curve: record.curve, color: activeColor });
          reasons.push(record.edge.reason);
        } else {
          material.opacity = 0.05;
        }
      });
      nodes.forEach((record, nodeId) => {
        const related = connected.has(nodeId);
        record.label.classList.toggle('is-highlighted', related);
        record.label.classList.toggle('is-dimmed', !related);
        record.mesh.scale.setScalar(related ? record.baseScale * 1.18 : record.baseScale);
      });
      if (!hoveredId) {
        if (tip) tip.hidden = true;
        return;
      }
      const node = nodes.get(hoveredId)?.node;
      const reason = reasons.find((item) => item.includes('主题关联')) || reasons[0] || node?.reason || '';
      if (tip && reason) {
        tip.hidden = false;
        tip.querySelector('strong')!.textContent = reason.includes('主题关联') ? '透明关联依据' : '引用与关联依据';
        tip.querySelector('span')!.textContent = reason;
        moveTooltip(x, y);
      }
    }

    function applyHover(id: string | null, x = 0, y = 0) {
      window.clearTimeout(hoverClearTimer);
      if (id === hoveredId) {
        if (id) moveTooltip(x, y);
        return;
      }
      hoveredId = id;
      if (!id) applyView();
      else syncHighlightState(x, y);
      collisionsDirty = true;
    }

    function scheduleClearHover(event: PointerEvent) {
      const next = event.relatedTarget as Node | null;
      if (next && (labels.domElement.contains(next) || renderer.domElement === next)) return;
      window.clearTimeout(hoverClearTimer);
      hoverClearTimer = window.setTimeout(() => applyHover(null), 50);
    }

    function flyTo(position: THREE.Vector3, cameraPosition: THREE.Vector3) {
      if (reducedMotion) {
        camera.position.copy(cameraPosition);
        controls.target.copy(position);
        flight = null;
        collisionsDirty = true;
        return;
      }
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
      if (node.kind === 'theme') {
        if (drillRef.current === node.group) {
          setDrillMemoryId(null);
          setDrillGroup(null);
        } else {
          setDrillMemoryId(null);
          setDrillGroup(node.group as MemoryGroupKey);
        }
        return;
      }
      if (node.kind === 'memory' && drillRef.current) {
        if (drillMemoryRef.current === node.id) {
          selectRef.current(node);
        } else {
          setDrillMemoryId(node.id);
        }
        return;
      }
      if (node.kind === 'core') {
        setDrillMemoryId(null);
        setDrillGroup(null);
        flyTo(homeTarget, homeCamera);
      } else {
        focusNode(node.id);
      }
      selectRef.current(node);
    }

    function applyDrill() {
      applyView();
      const drilledMemory = drillMemoryRef.current;
      if (drilledMemory) {
        const record = nodes.get(drilledMemory);
        if (record) {
          const pos = record.mesh.position.clone();
          const dir = pos.clone().setY(0).normalize();
          const camPos = pos.clone().add(dir.multiplyScalar(2.6)).add(new THREE.Vector3(0, 1.5, 0));
          flyTo(pos, camPos);
          return;
        }
      }
      const drill = drillRef.current;
      if (!drill) {
        flyTo(homeTarget, homeCamera);
        return;
      }
      const hub = nodes.get(`theme:${drill}`);
      if (!hub) return;
      const pos = hub.mesh.position.clone();
      const outward = pos.clone().setY(0).normalize();
      const camPos = pos.clone().add(outward.multiplyScalar(3.4)).add(new THREE.Vector3(0, 2.1, 0));
      flyTo(pos.clone().multiplyScalar(0.7), camPos);
    }

    function applyView() {
      const visible = new Map<string, boolean>();
      const queryPasses = new Map<string, boolean>();
      const hasQuery = queryRef.current.trim().length > 0;
      const drill = drillRef.current;
      nodes.forEach((record, id) => {
        const filterPass = passesFilter(record.node, filterRef.current);
        const queryPass = passesQuery(record.node, queryRef.current);
        let show = filterPass;
        if (drill) {
          if (record.node.kind === 'memory' || record.node.kind === 'theme') show = record.node.group === drill;
          if (record.node.kind === 'wiki') show = false;
        }
        const drilledMemory = drillMemoryRef.current;
        if (show && drilledMemory && record.node.kind === 'memory') {
          const focusItem = nodes.get(drilledMemory)?.node.item;
          show = id === drilledMemory || (!!record.node.item && !!focusItem && threadKey(record.node.item) === threadKey(focusItem));
        }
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
        if (!show) return;
        const material = edgeLine(record);
        material.color.setHex(record.baseColor);
        const searchConnected = hasQuery && queryPasses.get(record.edge.source) && queryPasses.get(record.edge.target);
        if (!hasQuery) {
          material.opacity = record.baseOpacity;
        } else if (searchConnected) {
          material.opacity = Math.min(0.82, record.baseOpacity * 1.6);
        } else {
          material.opacity = 0.04;
        }
      });
      syncHighlightState();
      collisionsDirty = true;
    }

    function zoom(direction: 1 | -1) {
      const vector = camera.position.clone().sub(controls.target);
      const length = THREE.MathUtils.clamp(vector.length() * (direction > 0 ? 0.78 : 1.24), controls.minDistance, controls.maxDistance);
      flyTo(controls.target.clone(), controls.target.clone().add(vector.normalize().multiplyScalar(length)));
    }

    actions.current = {
      syncGraph: buildSceneGraph,
      applyView,
      applyDrill,
      focus: focusNode,
      reset: () => flyTo(homeTarget, homeCamera),
      zoom,
      setAutoRotate: (enabled) => { controls.autoRotate = enabled; }
    };

    function updatePointer(event: PointerEvent) {
      window.clearTimeout(hoverClearTimer);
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
      nodes.forEach((record) => { record.labelWidth = 0; record.labelHeight = 0; });
      collisionsDirty = true;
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
          if (!record.labelWidth || !record.labelHeight) {
            record.labelWidth = record.label.offsetWidth || 150;
            record.labelHeight = record.label.offsetHeight || 58;
          }
          const pinned = record.node.kind === 'core'
            || record.node.id === selectedRef.current
            || record.label.classList.contains('is-search-hit')
            || record.label.classList.contains('is-highlighted');
          return {
            record, projected, pinned,
            x: (projected.x * 0.5 + 0.5) * width,
            y: (-projected.y * 0.5 + 0.5) * height,
            width: record.labelWidth,
            height: record.labelHeight,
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
    function render() {
      const elapsed = clock.getElapsedTime();
      if (coreMesh && coreHalo && !reducedMotion) {
        const pulse = 1 + Math.sin(elapsed * 2.1) * 0.045;
        coreMesh.scale.setScalar(pulse);
        coreHalo.scale.setScalar(1 + Math.sin(elapsed * 2.1) * 0.12);
      }
      if (!reducedMotion) {
        starDust.rotation.y = elapsed * 0.018;
      }
      pulseStream.update(activeCurves, elapsed, reducedMotion);
      if (flight) {
        const progress = Math.min(1, (performance.now() - flight.started) / 1000);
        const eased = easeInOut(progress);
        camera.position.lerpVectors(flight.fromCamera, flight.toCamera, eased);
        controls.target.lerpVectors(flight.fromTarget, flight.toTarget, eased);
        if (progress >= 1) flight = null;
      }
      controls.update();
      if (
        collisionsDirty
        || camera.position.distanceToSquared(lastCameraPos) > 1e-5
        || controls.target.distanceToSquared(lastTargetPos) > 1e-5
      ) {
        updateLabelCollisions();
        lastCameraPos.copy(camera.position);
        lastTargetPos.copy(controls.target);
        collisionsDirty = false;
      }
      renderer.render(scene, camera);
      labels.render(scene, camera);
      frame = requestAnimationFrame(render);
    }

    const observer = new ResizeObserver(resize);
    observer.observe(container);
    renderer.domElement.addEventListener('pointermove', updatePointer);
    renderer.domElement.addEventListener('pointerleave', scheduleClearHover);
    renderer.domElement.addEventListener('click', clickCanvas);
    const lost = (event: Event) => { event.preventDefault(); setFailed(true); };
    renderer.domElement.addEventListener('webglcontextlost', lost);
    resize();
    buildSceneGraph(initialGraphRef.current);
    render();

    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      window.clearTimeout(hoverClearTimer);
      renderer.domElement.removeEventListener('pointermove', updatePointer);
      renderer.domElement.removeEventListener('pointerleave', scheduleClearHover);
      renderer.domElement.removeEventListener('click', clickCanvas);
      renderer.domElement.removeEventListener('webglcontextlost', lost);
      controls.dispose();
      disposeGraphObjects();
      pulseStream.dispose();
      disposeTrack();
      starDust.geometry.dispose();
      (starDust.material as THREE.Material).dispose();
      glowTexture.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      container.replaceChildren();
      actions.current = null;
    };
  }, []);

  useEffect(() => {
    actions.current?.syncGraph(graph);
  }, [graph]);

  useEffect(() => {
    filterRef.current = filter;
    queryRef.current = query;
    selectedRef.current = selectedNodeId;
    actions.current?.applyView();
  }, [filter, query, selectedNodeId]);
  useEffect(() => {
    drillRef.current = drillGroup;
    if (!drillGroup) setDrillMemoryId(null);
    actions.current?.applyDrill();
  }, [drillGroup]);
  useEffect(() => {
    drillMemoryRef.current = drillMemoryId;
    actions.current?.applyDrill();
  }, [drillMemoryId]);
  useEffect(() => {
    rotatingRef.current = rotating;
    actions.current?.setAutoRotate(rotating);
  }, [rotating]);
  useEffect(() => { if (focusNodeId) actions.current?.focus(focusNodeId); }, [focusNodeId, focusKey]);

  if (failed) return <div className="memory-graph-fallback" role="status"><h3>这台设备暂时无法显示星图</h3><p>记忆和知识都还在，列表提供相同的查看与管理功能。</p><button type="button" onClick={onFallback}>使用列表视图</button></div>;

  return <section className="memory-graph" aria-label="真实记忆与已发布知识星图">
    <div className="memory-orbit-scene" ref={host} />
    <div className="memory-orbit-hint" aria-hidden="true"><span />左键拖拽旋转 · 滚轮缩放 · 点击节点查看或纠正</div>
    <div ref={tooltip} className="memory-orbit-tooltip" hidden><strong>引用与关联依据</strong><span /></div>
    {drillGroup && (
      <div className="memory-orbit-breadcrumb" aria-label="星图层级">
        <button type="button" onClick={() => { setDrillMemoryId(null); setDrillGroup(null); }}>记忆星图</button>
        <span aria-hidden="true">›</span>
        {drillMemoryId ? (
          <button type="button" onClick={() => setDrillMemoryId(null)}>{MEMORY_FILTER_LABELS[drillGroup]}</button>
        ) : (
          <span>{MEMORY_FILTER_LABELS[drillGroup]}</span>
        )}
        {drillMemoryId && (
          <>
            <span aria-hidden="true">›</span>
            <span>对话片段</span>
          </>
        )}
      </div>
    )}
    <div className="memory-orbit-controls" aria-label="星图视角控制">
      <button type="button" onClick={() => { setDrillMemoryId(null); setDrillGroup(null); actions.current?.reset(); }}>重置视角</button>
      <button type="button" aria-pressed={rotating} onClick={() => setRotating((value) => !value)}>{rotating ? '暂停微旋转' : '开启微旋转'}</button>
      <button type="button" aria-label="拉近星图" onClick={() => actions.current?.zoom(1)}>＋</button>
      <button type="button" aria-label="拉远星图" onClick={() => actions.current?.zoom(-1)}>－</button>
    </div>
    <div className={`memory-orbit-legend${legendOpen ? ' memory-orbit-legend--open' : ''}`}>
      <div><strong>图谱节点图例</strong><span>共 {graph.nodes.length} 个节点</span>
        <button type="button" className="memory-orbit-legend-toggle" aria-expanded={legendOpen} onClick={() => setLegendOpen((v) => !v)}>
          {legendOpen ? '收起图例' : '展开图例'}
        </button>
      </div>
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
