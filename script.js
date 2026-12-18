// The world is an array of memory objects. Each object stores its own choices.
let memories = [];
// These state variables keep all three levels inside the same universe scene.
let navigationLevel = 'universe';
let activeYear = null;
// Stable IDs keep old memories in their original year when a group is renamed.
let universeGroups = [];
const groupPositions = [
  { x: 25, y: 31 }, { x: 65, y: 22 }, { x: 76, y: 68 }, { x: 32, y: 75 },
  { x: 44, y: 17 }, { x: 84, y: 39 }, { x: 56, y: 75 }, { x: 15, y: 57 }
];
const maxGroups = 8;
const groupPresets = [
  { id: 'freshman', name: 'Freshman', slot: 0 },
  { id: 'sophomore', name: 'Sophomore', slot: 1 },
  { id: 'junior', name: 'Junior', slot: 2 },
  { id: 'senior', name: 'Senior', slot: 3 }
];
// Each pattern is an array of local (0–100) coordinates. The arrays below
// are guides only: they never create a memory or a Memory Echo connection.
const constellationPatterns = {
  free: { name: 'Free-form', nodes: [], lines: [] },
  dipper: { name: 'Big Dipper', nodes: [
    { x: 8, y: 65 }, { x: 21, y: 55 }, { x: 35, y: 51 },
    { x: 48, y: 46 }, { x: 52, y: 68 }, { x: 77, y: 64 }, { x: 73, y: 38 }
  ], lines: [[0,1],[1,2],[2,3],[3,4],[4,5],[5,6],[6,3]] },
  wave: { name: 'Wave', nodes: [
    { x: 7, y: 55 }, { x: 21, y: 34 }, { x: 35, y: 34 },
    { x: 50, y: 55 }, { x: 65, y: 76 }, { x: 79, y: 76 }, { x: 93, y: 55 }
  ], lines: [[0,1],[1,2],[2,3],[3,4],[4,5],[5,6]] },
  arc: { name: 'Arc', nodes: [
    { x: 8, y: 73 }, { x: 20, y: 51 }, { x: 34, y: 37 },
    { x: 50, y: 32 }, { x: 66, y: 37 }, { x: 80, y: 51 }, { x: 92, y: 73 }
  ], lines: [[0,1],[1,2],[2,3],[3,4],[4,5],[5,6]] }
};
const emotionColors = { joy: '#f3b967', love: '#f48db6', calm: '#8da9ff', nostalgia: '#bd9af2', hope: '#b5df8a' };
let constellations = [];
let suppressedConnections = new Set();
let connectionQueue = Promise.resolve();
let addingGroup = false;
let groupWrites = new Set();
let selectedOrbs = [];
let activeEchoId = null;
let echoTimers = [];
let zoomFrame = null;
let trackZoom = false;
let database;
let editingMemoryId = null;
let editingWorld = false;
let objectUrls = [];
let worldUrls = [];
let previewUrl = null;
const defaultGroupId = 'my-connections';
let lastFocused = null;
const $ = selector => document.querySelector(selector);
const field = $('#orb-field');
const form = $('#memory-form');
const editor = $('#editor-overlay');
const explorer = $('#explore-overlay');
const message = $('#form-message');
const legacyKey = 'memory-exhibition-v1';

// IndexedDB can store original image, video and audio files (Blobs).
function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('MemoryExhibition', 3);
    request.onupgradeneeded = event => {
      const db = request.result;
      if (event.oldVersion < 1) db.createObjectStore('memories', { keyPath: 'id' });
      if (event.oldVersion < 3) {
        const groups = db.createObjectStore('worldGroups', { keyPath: 'id' });
        for (const group of groupPresets) groups.put(group);
        db.createObjectStore('connectionSettings', { keyPath: 'id' });
      }
      if (event.oldVersion < 2) {
        const groups = db.createObjectStore('constellations', { keyPath: 'id' });
        // Preserve the previous version's ungrouped links as one named constellation.
        const get = request.transaction.objectStore('memories').getAll();
        get.onsuccess = () => {
          const old = get.result; const connections = []; const seen = new Set();
          for (const memory of old) for (const id of (memory.links || [])) {
            if (id === memory.id || !old.some(item => item.id === id)) continue;
            const key = [memory.id, id].sort().join('|');
            if (!seen.has(key)) { seen.add(key); connections.push({ from: memory.id, to: id }); }
          }
          if (connections.length) groups.put({ id: 'earlier-connections', name: 'Earlier connections', memoryIds: Array.from(new Set(connections.flatMap(edge => [edge.from, edge.to]))), connections });
        };
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
function readAll() {
  return new Promise((resolve, reject) => {
    const request = database.transaction('memories').objectStore('memories').getAll();
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
function readConstellations() {
  return new Promise((resolve, reject) => {
    const request = database.transaction('constellations').objectStore('constellations').getAll();
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
function readWorldGroups() {
  return new Promise((resolve, reject) => {
    const request = database.transaction('worldGroups').objectStore('worldGroups').getAll();
    request.onsuccess = () => resolve(request.result.sort((a, b) => a.slot - b.slot));
    request.onerror = () => reject(request.error);
  });
}
// A group deletion moves its memories to Unassigned in the same transaction.
function writeWorldGroups(group, removedId, changedMemories = []) {
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(['worldGroups', 'memories'], 'readwrite');
    const store = transaction.objectStore('worldGroups');
    if (group) store.put(group);
    if (removedId) store.delete(removedId);
    for (const memory of changedMemories) transaction.objectStore('memories').put(memory);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
}
function readSuppressedConnections() {
  return new Promise((resolve, reject) => {
    const request = database.transaction('connectionSettings').objectStore('connectionSettings').get('suppressed');
    request.onsuccess = () => resolve(new Set(request.result ? request.result.pairs : []));
    request.onerror = () => reject(request.error);
  });
}
// Save the link and its visibility together, so a removed automatic link stays removed.
function writeConnectionChanges(groups, suppressed) {
  return new Promise((resolve, reject) => {
    const tx = database.transaction(['constellations', 'connectionSettings'], 'readwrite');
    for (const group of groups) tx.objectStore('constellations').put(group);
    tx.objectStore('connectionSettings').put({ id: 'suppressed', pairs: Array.from(suppressed) });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}
// Wait for the whole transaction, not just the individual request, to complete.
function writeChanges(items, deletedId, groups = [], changedWorldGroups = []) {
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(['memories', 'constellations', 'worldGroups'], 'readwrite');
    for (const group of changedWorldGroups) transaction.objectStore('worldGroups').put(group);
    for (const group of groups) transaction.objectStore('constellations').put(group);
    const store = transaction.objectStore('memories');
    for (const item of items) store.put(item);
    if (deletedId) store.delete(deletedId);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
}
// The previous version used localStorage and data URLs. Import it once, leaving
// the old copy intact. Existing ID checks prevent duplicates on later visits.
async function importPreviousMemories() {
  let old;
  try {
    if (localStorage.getItem('memory-exhibition-imported')) return;
    old = JSON.parse(localStorage.getItem(legacyKey) || '[]');
  } catch (error) { return; }
  if (!Array.isArray(old)) return;
  const oldColors = { joy: '#f3b967', love: '#f48db6', calm: '#8da9ff', nostalgia: '#bd9af2', hope: '#b5df8a' };
  const imported = [];
  for (const item of old) {
    if (!item.image || memories.some(memory => memory.id === item.id)) continue;
    try {
      const blob = await (await fetch(item.image)).blob();
      const { image, ...oldData } = item;
      imported.push({ ...oldData, id: item.id, title: item.title || '', date: item.date || '', description: item.description || '', mediaType: 'image', media: blob, color: item.color || oldColors[item.emotion] || '#bd9af2', size: Number(item.size || item.significance) || 3, clarity: Number(item.clarity) || 3, x: item.x ?? 25 + (imported.length % 4) * 17, y: item.y ?? 30 + (Math.floor(imported.length / 4) % 3) * 20 });
    } catch (error) { console.warn('Could not import an older memory.', error); }
  }
  if (imported.length) { await writeChanges(imported); memories = await readAll(); }
  // Some earlier localStorage memories also contained links. Merge them into
  // the existing connection store without changing already saved links.
  const groups = await readConstellations();
  const previous = groups.find(group => group.id === 'earlier-connections');
  const group = previous ? { ...previous, connections: [...previous.connections] } : { id: 'earlier-connections', name: 'Earlier connections', memoryIds: [], connections: [] };
  const seen = new Set(group.connections.map(edge => [edge.from, edge.to].sort().join('|')));
  let added = false;
  for (const item of old) for (const id of (Array.isArray(item.links) ? item.links : [])) {
    const key = [item.id, id].sort().join('|');
    if (item.id !== id && !seen.has(key) && memories.some(memory => memory.id === item.id) && memories.some(memory => memory.id === id)) {
      group.connections.push({ from: item.id, to: id }); seen.add(key); added = true;
    }
  }
  if (added) {
    group.memoryIds = Array.from(new Set(group.connections.flatMap(edge => [edge.from, edge.to])));
    await writeChanges([], null, [group]);
  }
  try { localStorage.setItem('memory-exhibition-imported', 'yes'); } catch (error) { /* Storage may be blocked. */ }
}
function notice(text) {
  const element = $('#notice'); element.textContent = text; element.hidden = false;
  clearTimeout(notice.timer); notice.timer = setTimeout(() => { element.hidden = true; }, 3500);
}
function setScene(name) {
  for (const scene of document.querySelectorAll('.scene')) {
    const active = scene.id === name;
    scene.classList.toggle('active', active); scene.setAttribute('aria-hidden', String(!active));
    // Inactive scene controls should not receive keyboard focus.
    scene.inert = !active;
  }
}
function applyOrbStyle(orb, memory) {
  orb.style.setProperty('--color', memory.color);
  // Clarity changes the picture in the orb, never the original file.
  const clarity = Number(memory.clarity) || 3;
  const importance = Number(memory.size) || 3;
  const intensity = Number(memory.intensity) || 3;
  orb.style.setProperty('--clear', String(.22 + clarity * .105 + importance * .035));
  orb.style.setProperty('--clarity-blur', ((5 - clarity) * .35) + 'px');
  orb.style.setProperty('--image-blur', ((5 - clarity) * 1.5 + (intensity - 1) * .35) + 'px');
  orb.style.setProperty('--image-opacity', String(.4 + clarity * .11));
}
// A missing or deleted group never deletes the memory itself.
function memoryYear(memory) {
  return universeGroups.some(group => group.id === memory.year) ? memory.year : 'unassigned';
}
function groupName(id) {
  const group = universeGroups.find(item => item.id === id);
  return group ? group.name : 'Unassigned';
}
function memoriesForYear(year) {
  return memories.filter(memory => memoryYear(memory) === year);
}
function centerForGroup(id) {
  const group = universeGroups.find(item => item.id === id);
  return group ? groupPositions[group.slot] : { x: 50, y: 50 };
}
// The stored x/y values are not rewritten when the view zooms.
function projection(memory) {
  const year = memoryYear(memory);
  if (activeYear === year) return { centerX: 50, centerY: 48, scaleX: .8, scaleY: .8 };
  const center = centerForGroup(year);
  return { centerX: center.x, centerY: center.y, scaleX: .29, scaleY: .31 };
}
function patternFor(group) {
  return constellationPatterns[group && group.pattern] || constellationPatterns.free;
}
// Slots keep memory IDs, so deleting one memory does not move all the others.
function syncPatternSlots(group, currentMemories) {
  const key = group.pattern || 'free';
  const pattern = patternFor(group);
  if (!pattern.nodes.length) return group;
  const saved = (group.patternAssignments && group.patternAssignments[key]) || [];
  const belonging = currentMemories.filter(memory => memory.year === group.id);
  const validIds = new Set(belonging.map(memory => memory.id));
  const assigned = new Set();
  const slots = pattern.nodes.map((node, index) => {
    const id = saved[index];
    if (id && validIds.has(id) && !assigned.has(id)) { assigned.add(id); return id; }
    return null;
  });
  for (const memory of belonging) {
    if (assigned.has(memory.id)) continue;
    const index = slots.indexOf(null);
    if (index === -1) break;
    slots[index] = memory.id; assigned.add(memory.id);
  }
  return { ...group, patternAssignments: { ...(group.patternAssignments || {}), [key]: slots } };
}
function patternSlot(memory) {
  const group = universeGroups.find(item => item.id === memory.year);
  const key = group && (group.pattern || 'free');
  const slots = group && group.patternAssignments && group.patternAssignments[key];
  const index = slots ? slots.indexOf(memory.id) : -1;
  return index >= 0 && patternFor(group).nodes[index] ? { group, key, index } : null;
}
function localPosition(memory) {
  const slot = patternSlot(memory);
  if (slot) {
    const id = slot.group.id + ':' + slot.key;
    return (memory.patternPositions && memory.patternPositions[id]) || patternFor(slot.group).nodes[slot.index];
  }
  return { x: Number.isFinite(Number(memory.x)) ? Number(memory.x) : 50,
    y: Number.isFinite(Number(memory.y)) ? Number(memory.y) : 50 };
}
function displayPosition(memory) {
  const p = projection(memory), local = localPosition(memory);
  return { x: p.centerX + (local.x - 50) * p.scaleX, y: p.centerY + (local.y - 50) * p.scaleY };
}
// Nebulae and dust are decorative; they are never placed in the memories array.
function renderAmbience() {
  const container = $('#galaxy-ambience');
  const colors = ['#b38bf5', '#79b6ed', '#e39ac3', '#7fcfc7', '#d9b777', '#a7c988', '#d69c91', '#9c9ce2'];
  const valid = new Set(universeGroups.map(group => group.id));
  for (const node of Array.from(container.children)) if (!valid.has(node.dataset.group)) node.remove();
  for (const group of universeGroups) {
    const center = activeYear === group.id ? { x: 50, y: 48 } : centerForGroup(group.id);
    for (const kind of ['group-nebula', 'group-dust']) {
      let node = Array.from(container.children).find(item => item.dataset.group === group.id && item.classList.contains(kind));
      if (!node) { node = document.createElement('div'); node.className = kind; node.dataset.group = group.id; container.append(node); }
      node.style.left = center.x + '%'; node.style.top = center.y + '%';
      node.style.setProperty('--nebula-color', colors[group.slot % colors.length]);
      node.classList.toggle('background-muted', Boolean(activeYear && activeYear !== group.id));
    }
  }
}
function updateClusterControls() {
  const controls = $('#cluster-controls'); controls.replaceChildren();
  const visibleGroups = [...universeGroups];
  if (memoriesForYear('unassigned').length || activeYear === 'unassigned') visibleGroups.push({ id: 'unassigned', name: 'Unassigned' });
  for (const group of visibleGroups) {
    const button = document.createElement('button');
    button.type = 'button'; button.className = 'cluster-label'; button.dataset.year = group.id;
    const center = centerForGroup(group.id);
    button.style.left = center.x + '%'; button.style.top = (center.y - 8) + '%';
    const sparkle = document.createElement('span'); sparkle.textContent = '✦';
    button.append(sparkle, document.createTextNode(' ' + group.name));
    button.classList.toggle('is-active', activeYear === group.id);
    button.setAttribute('aria-pressed', String(activeYear === group.id));
    button.setAttribute('aria-label', group.name + ', ' + memoriesForYear(group.id).length + ' memories');
    button.addEventListener('click', () => selectYear(group.id));
    controls.append(button);
  }
  controls.classList.toggle('cluster-focused', Boolean(activeYear));
  field.classList.toggle('cluster-focused', Boolean(activeYear));
  $('#back-universe').hidden = !activeYear;
  $('#cluster-caption').textContent = activeYear ? groupName(activeYear) + ' memories' : 'Explore a group';
}
function updateYearOptions(selected) {
  const select = $('#year'); select.replaceChildren();
  const empty = document.createElement('option'); empty.value = ''; empty.textContent = 'Unassigned'; select.append(empty);
  for (const group of universeGroups) {
    const option = document.createElement('option'); option.value = group.id; option.textContent = group.name; select.append(option);
  }
  select.value = selected === 'unassigned' ? '' : (selected || '');
}
function selectYear(year) {
  if (editingWorld) { notice('Save your arrangement to explore a group.'); return; }
  clearEcho(); activeYear = year; navigationLevel = year ? 'cluster' : 'universe';
  renderWorld();
}
function renderWorld(newId) {
  if (zoomFrame) cancelAnimationFrame(zoomFrame);
  trackZoom = false;
  const previousPositions = new Map();
  field.querySelectorAll('.memory-orb').forEach(orb => {
    previousPositions.set(orb.dataset.id, { left: orb.style.left, top: orb.style.top, width: orb.style.width, height: orb.style.height });
    orb.remove();
  });
  for (const url of worldUrls) URL.revokeObjectURL(url);
  worldUrls = [];
  updateClusterControls();
  renderAmbience();
  drawConnections();
  $('#world-empty').hidden = memories.length > 0;
  $('#memory-count').textContent = memories.length ? memories.length + (memories.length === 1 ? ' MEMORY IN YOUR WORLD' : ' MEMORIES IN YOUR WORLD') : 'YOUR WORLD IS WAITING';
  $('#world-hint').textContent = memories.length ? 'Your college memories, together in one world.' : 'Add a moment from your college years to begin.';
  // A loop turns every object in the array into one clickable orb.
  for (const memory of memories) {
    const button = document.createElement('button');
    button.type = 'button'; button.className = 'memory-orb';
    if (editingWorld) button.classList.add('editing');
    if (memory.id === newId) button.classList.add('new');
    if (selectedOrbs.includes(memory.id)) button.classList.add('selected');
    button.dataset.id = memory.id;
    const position = displayPosition(memory);
    button.style.left = position.x + '%'; button.style.top = position.y + '%';
    const inCluster = activeYear && memoryYear(memory) === activeYear;
    if (activeYear && !inCluster) button.classList.add('cluster-muted');
    const pixels = (65 + Number(memory.size) * 20) * (inCluster ? .9 : .52);
    button.style.width = pixels + 'px'; button.style.height = pixels + 'px';
    button.setAttribute('aria-label', (editingWorld ? 'Edit ' : 'Explore ') + (memory.title || 'untitled memory'));
    const orb = document.createElement('div'); orb.className = 'orb'; applyOrbStyle(orb, memory);
    if ((memory.mediaType === 'image' || memory.mediaType === 'video') && memory.media) {
      const url = URL.createObjectURL(memory.media); worldUrls.push(url);
      addOrbMedia(orb, memory.mediaType, url);
    }
    const name = document.createElement('span'); name.className = 'orb-name'; name.textContent = memory.title || 'Untitled memory';
    button.append(orb, name); field.append(button);
    const previous = previousPositions.get(memory.id);
    if (previous) {
      const target = { left: button.style.left, top: button.style.top, width: button.style.width, height: button.style.height };
      Object.assign(button.style, previous);
      button.getBoundingClientRect(); // Commit the starting position for the CSS transition.
      requestAnimationFrame(() => { if (button.isConnected) Object.assign(button.style, target); });
    }
    setupOrbEvents(button, memory);
  }
  // During the CSS zoom, redraw the strands at the spheres' current positions.
  if (previousPositions.size) {
    trackZoom = true;
    const start = performance.now();
    function followZoom(now) {
      drawConnections();
      if (now - start < 850) zoomFrame = requestAnimationFrame(followZoom);
      else { trackZoom = false; zoomFrame = null; drawConnections(); }
    }
    zoomFrame = requestAnimationFrame(followZoom);
  }
}
// A connection is an object {from, to} inside a named constellation.
// The same pair can appear in several constellations, but is drawn once.
function manualConnections() {
  const result = []; const seen = new Set();
  for (const group of constellations) for (const edge of group.connections) {
    const key = [edge.from, edge.to].sort().join('|');
    if (!seen.has(key) && memories.some(m => m.id === edge.from) && memories.some(m => m.id === edge.to)) {
      seen.add(key); result.push(edge);
    }
  }
  return result;
}
// Only actual, nonempty matching metadata can create an automatic connection.
function valuesFor(memory, fields) {
  const result = [];
  for (const fieldName of fields) {
    const value = memory[fieldName];
    const values = Array.isArray(value) ? value : [value];
    for (const item of values) if (typeof item === 'string' && item.trim()) result.push(item.trim().toLowerCase());
  }
  return result;
}
function shareMemoryData(first, second) {
  const dimensions = [['people', 'person'], ['location', 'locations'], ['emotion'], ['tags', 'tag']];
  for (const fields of dimensions) {
    const firstValues = valuesFor(first, fields), secondValues = valuesFor(second, fields);
    if (firstValues.some(value => secondValues.includes(value))) return true;
  }
  return false;
}
function allConnections() {
  const result = manualConnections().filter(edge => !suppressedConnections.has([edge.from, edge.to].sort().join('|')));
  const seen = new Set(result.map(edge => [edge.from, edge.to].sort().join('|')));
  for (let i = 0; i < memories.length; i++) {
    for (let j = i + 1; j < memories.length; j++) {
      const first = memories[i], second = memories[j];
      const key = [first.id, second.id].sort().join('|');
      if (!seen.has(key) && !suppressedConnections.has(key) && shareMemoryData(first, second)) {
        result.push({ from: first.id, to: second.id, automatic: true }); seen.add(key);
      }
    }
  }
  return result;
}
// A quadratic curve gently bends each connection between its two orbs.
// Using the same curve in either direction keeps echoes on the visible strand.
function strandPosition(memory) {
  if (trackZoom) {
    const button = Array.from(field.querySelectorAll('.memory-orb')).find(item => item.dataset.id === memory.id);
    if (button) {
      const bounds = field.getBoundingClientRect(), orb = button.getBoundingClientRect();
      if (bounds.width && bounds.height) return {
        x: (orb.left + orb.width / 2 - bounds.left) / bounds.width * 100,
        y: (orb.top + orb.height / 2 - bounds.top) / bounds.height * 100
      };
    }
  }
  return displayPosition(memory);
}
function connectionPath(from, to) {
  const width = field.clientWidth, height = field.clientHeight;
  const start = strandPosition(from), end = strandPosition(to);
  const x1 = start.x * width / 100, y1 = start.y * height / 100;
  const x2 = end.x * width / 100, y2 = end.y * height / 100;
  const dx = x2 - x1, dy = y2 - y1;
  const distance = Math.hypot(dx, dy) || 1;
  const bend = Math.min(distance * .14, 38) * (from.id < to.id ? 1 : -1);
  const cx = (x1 + x2) / 2 - dy / distance * bend;
  const cy = (y1 + y2) / 2 + dx / distance * bend;
  return `M ${x1} ${y1} Q ${cx} ${cy} ${x2} ${y2}`;
}
function makeConnectionPath(from, to, className) {
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', connectionPath(from, to));
  path.setAttribute('pathLength', '1');
  path.classList.add(className);
  return path;
}
// Guides are drawn separately from connections and do not participate in Echo.
function drawPatternGuides(svg) {
  const width = field.clientWidth, height = field.clientHeight;
  for (const group of universeGroups) {
    const pattern = patternFor(group);
    if (!pattern.nodes.length) continue;
    const p = projection({ year: group.id });
    const slots = (group.patternAssignments && group.patternAssignments[group.pattern]) || [];
    const muted = activeYear && activeYear !== group.id;
    // An occupied point follows its memory; an empty one stays at the guide star.
    function point(index) {
      const memory = memories.find(item => item.id === slots[index] && item.year === group.id);
      if (memory) {
        const position = strandPosition(memory);
        return { x: position.x * width / 100, y: position.y * height / 100 };
      }
      const node = pattern.nodes[index];
      return { x: (p.centerX + (node.x - 50) * p.scaleX) * width / 100,
        y: (p.centerY + (node.y - 50) * p.scaleY) * height / 100 };
    }
    for (const pair of pattern.lines) {
      const first = point(pair[0]), second = point(pair[1]);
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('d', `M ${first.x} ${first.y} L ${second.x} ${second.y}`);
      path.classList.add('guide-path'); if (muted) path.classList.add('cluster-muted'); svg.append(path);
    }
    pattern.nodes.forEach((node, index) => {
      // A filled position is drawn as a real memory orb by renderWorld().
      if (slots[index] && memories.some(memory => memory.id === slots[index] && memory.year === group.id)) return;
      const position = point(index);
      const star = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
      star.setAttribute('cx', position.x); star.setAttribute('cy', position.y); star.setAttribute('r', '2.5');
      star.classList.add('guide-star'); if (muted) star.classList.add('cluster-muted'); svg.append(star);
    });
  }
}
function drawConnections() {
  const svg = $('#constellation'); svg.replaceChildren();
  drawPatternGuides(svg);
  const edges = allConnections();
  field.classList.toggle('has-connections', edges.length > 0);
  for (const edge of edges) {
    const from = memories.find(memory => memory.id === edge.from);
    const to = memories.find(memory => memory.id === edge.to);
    // The faint solid strand stays continuous; a second path carries light.
    const strand = makeConnectionPath(from, to, 'connection-strand');
    const flow = makeConnectionPath(from, to, 'connection-flow');
    if (activeYear && memoryYear(from) !== activeYear && memoryYear(to) !== activeYear) { strand.classList.add('cluster-muted'); flow.classList.add('cluster-muted'); }
    svg.append(strand, flow);
  }
}
function clearEcho() {
  for (const timer of echoTimers) clearTimeout(timer);
  echoTimers = []; activeEchoId = null;
  $('#echo-hud').hidden = true;
  field.querySelectorAll('.memory-orb').forEach(orb => orb.classList.remove('echo-source', 'echo-related', 'echo-dim'));
  field.querySelectorAll('.echo-travel').forEach(line => line.remove());
}
// Breadth-first search finds each connected memory and its distance from the source.
function activateEcho(memory) {
  clearEcho(); activeEchoId = memory.id;
  const distances = new Map([[memory.id, 0]]); const queue = [memory.id];
  const edges = allConnections(); const travel = [];
  while (queue.length) {
    const current = queue.shift();
    for (const edge of edges) {
      let next = null;
      if (edge.from === current) next = edge.to;
      else if (edge.to === current) next = edge.from;
      if (next && !distances.has(next)) {
        distances.set(next, distances.get(current) + 1); queue.push(next);
        travel.push({ from: current, to: next, level: distances.get(current) });
      }
    }
  }
  const buttons = field.querySelectorAll('.memory-orb');
  buttons.forEach(button => {
    if (button.dataset.id === memory.id) button.classList.add('echo-source');
    else button.classList.add('echo-dim');
  });
  for (const journey of travel) {
    const from = memories.find(item => item.id === journey.from);
    const to = memories.find(item => item.id === journey.to);
    const line = makeConnectionPath(from, to, 'echo-travel');
    line.style.animationDelay = journey.level * 700 + 'ms';
    $('#constellation').append(line);
    echoTimers.push(setTimeout(() => {
      const target = Array.from(buttons).find(button => button.dataset.id === journey.to);
      if (target) { target.classList.remove('echo-dim'); target.classList.add('echo-related'); }
    }, (journey.level + 1) * 700));
  }
  $('#echo-title').textContent = memory.title || 'Untitled memory';
  $('#echo-hud').hidden = false;
}
// Pointer events work with a mouse, touch, or pen. A click without a drag edits.
function setupOrbEvents(button, memory) {
  let startX, startY, moved = false;
  button.addEventListener('pointerdown', event => {
    if (!editingWorld) return;
    startX = event.clientX; startY = event.clientY; moved = false;
    button.setPointerCapture(event.pointerId);
  });
  button.addEventListener('pointermove', event => {
    if (!editingWorld || !button.hasPointerCapture(event.pointerId)) return;
    if (Math.hypot(event.clientX - startX, event.clientY - startY) > 4) moved = true;
    if (!moved) return;
    button.classList.add('dragging');
    const bounds = field.getBoundingClientRect();
    const p = projection(memory);
    const screenX = (event.clientX - bounds.left) / bounds.width * 100;
    const screenY = (event.clientY - bounds.top) / bounds.height * 100;
    // Invert the projection so dragging saves local positions, not zoomed ones.
    const x = Math.max(0, Math.min(100, 50 + (screenX - p.centerX) / p.scaleX));
    const y = Math.max(0, Math.min(100, 50 + (screenY - p.centerY) / p.scaleY));
    const slot = patternSlot(memory);
    if (slot) {
      const key = slot.group.id + ':' + slot.key;
      memory.patternPositions = { ...(memory.patternPositions || {}), [key]: { x, y } };
    } else { memory.x = x; memory.y = y; }
    const position = displayPosition(memory);
    button.style.left = position.x + '%'; button.style.top = position.y + '%';
    drawConnections();
  });
  button.addEventListener('pointerup', () => button.classList.remove('dragging'));
  button.addEventListener('click', () => {
    if (moved) { moved = false; return; }
    if (editingWorld) selectOrb(memory.id);
    else activateEcho(memory);
  });
}
// The preview uses the selected file as a temporary browser URL.
function addOrbMedia(orb, type, url) {
  const media = document.createElement(type === 'video' ? 'video' : 'img');
  media.className = 'orb-image'; media.setAttribute('aria-hidden', 'true');
  if (type === 'video') { media.muted = true; media.playsInline = true; media.preload = 'metadata'; }
  else media.alt = '';
  media.src = url; orb.append(media);
}
function showPreviewMedia(file, type) {
  const orb = $('#preview-orb');
  const old = orb.querySelector('.orb-image'); if (old) old.remove();
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  previewUrl = null;
  if (file && (type === 'image' || type === 'video')) {
    previewUrl = URL.createObjectURL(file); addOrbMedia(orb, type, previewUrl);
  }
}
function updatePreview() {
  const orb = $('#preview-orb');
  const memory = { color: form.elements.color.value, clarity: $('#clarity').value, size: $('#size').value, intensity: $('#intensity').value };
  applyOrbStyle(orb, memory);
  const size = 125 + Number($('#size').value) * 22;
  orb.style.width = size + 'px'; orb.style.height = size + 'px';
}
function showOverlay(overlay) {
  lastFocused = document.activeElement;
  overlay.hidden = false; document.querySelector('main').inert = true;
  overlay.querySelector('.close').focus();
}
function closeOverlay(overlay) {
  if (overlay === editor) showPreviewMedia(null, null);
  overlay.hidden = true; document.querySelector('main').inert = false;
  if (lastFocused && lastFocused.isConnected) lastFocused.focus();
}
function openEditor(memory) {
  form.reset(); message.textContent = '';
  editingMemoryId = memory ? memory.id : null;
  $('#editor-title').textContent = memory ? 'Revisit this light.' : 'Capture a little light.';
  $('#editor-kicker').textContent = memory ? 'EDIT YOUR MEMORY' : 'A NEW MEMORY';
  $('#save-memory').textContent = memory ? 'Save Changes  ✦' : 'Save Memory  ✦';
  $('#delete-memory').hidden = !memory;
  $('#upload-label').textContent = memory ? 'Replace media (optional)' : 'Choose a photo, video or audio';
  const selectedYear = memory ? memoryYear(memory) : activeYear;
  updateYearOptions(selectedYear);
  const emotionSelect = $('#emotion');
  emotionSelect.querySelectorAll('[data-custom]').forEach(option => option.remove());
  if (memory && memory.emotion && !Array.from(emotionSelect.options).some(option => option.value === memory.emotion)) {
    const option = document.createElement('option'); option.value = memory.emotion; option.textContent = memory.emotion; option.dataset.custom = 'true'; emotionSelect.append(option);
  }
  emotionSelect.value = memory && memory.emotion ? memory.emotion : '';
  document.querySelectorAll('#color-options [data-custom-color]').forEach(option => option.remove());
  if (memory && memory.color && !Array.from(form.elements.color).some(input => input.value === memory.color)) {
    const label = document.createElement('label'); label.dataset.customColor = 'true';
    const input = document.createElement('input'); input.type = 'radio'; input.name = 'color'; input.value = memory.color;
    const swatch = document.createElement('i'); swatch.style.setProperty('--swatch', memory.color);
    const text = document.createElement('span'); text.textContent = 'Saved color';
    label.append(input, swatch, text); $('#color-options').append(label);
  }
  if (memory) {
    $('#intensity').value = memory.intensity || 3;
    $('#title').value = memory.title; $('#date').value = memory.date;
    $('#description').value = memory.description; $('#size').value = memory.size; $('#clarity').value = memory.clarity;
    const color = Array.from(form.elements.color).find(input => input.value === memory.color);
    if (color) color.checked = true;
  }
  showPreviewMedia(memory ? memory.media : null, memory ? memory.mediaType : null);
  updatePreview(); showOverlay(editor);
}
function openMemory(memory) {
  // Object URLs show the original file directly, without applying orb effects.
  for (const url of objectUrls) URL.revokeObjectURL(url);
  objectUrls = [];
  const container = $('#explore-media'); container.replaceChildren();
  const url = URL.createObjectURL(memory.media); objectUrls.push(url);
  let media;
  if (memory.mediaType === 'image') { media = document.createElement('img'); media.alt = memory.title || 'Memory photograph'; }
  else { media = document.createElement(memory.mediaType === 'video' ? 'video' : 'audio'); media.controls = true; }
  media.src = url; container.append(media);
  $('#explore-title').textContent = memory.title || 'Untitled memory';
  $('#explore-date').textContent = memory.date || '';
  $('#explore-description').textContent = memory.description || '';
  $('#explore-year').textContent = groupName(memoryYear(memory));
  $('#back-to-world').textContent = navigationLevel === 'cluster' ? 'Back to cluster' : 'Back to universe';
  $('#explore-emotion').textContent = memory.emotion ? memory.emotion[0].toUpperCase() + memory.emotion.slice(1) : 'Feeling not specified';
  $('#explore-clarity').textContent = 'Clarity: ' + (memory.clarity || 3) + ' / 5';
  navigationLevel = 'memory';
  showOverlay(explorer);
}
function closeMemory() {
  navigationLevel = activeYear ? 'cluster' : 'universe';
  $('#explore-media').replaceChildren();
  for (const url of objectUrls) URL.revokeObjectURL(url);
  objectUrls = []; closeOverlay(explorer);
}
function setEditing(active) {
  editingWorld = active;
  if (active) { clearEcho(); activeYear = null; navigationLevel = 'universe'; }
  selectedOrbs = [];
  $('#constellation-panel').hidden = !active;
  updateConnectionUI();
  renderGroupManager();
  $('#edit-bar').hidden = !active; $('.world-footer').hidden = active;
  $('#edit-world').textContent = active ? 'Editing your universe' : '✧   Edit My Universe';
  $('#edit-world').disabled = active;
  renderWorld();
}
// Select two spheres to create a direct connection; no group is needed.
function selectOrb(id) {
  if (selectedOrbs.includes(id)) selectedOrbs = selectedOrbs.filter(item => item !== id);
  else { if (selectedOrbs.length === 2) selectedOrbs = []; selectedOrbs.push(id); }
  field.querySelectorAll('.memory-orb').forEach(button => button.classList.toggle('selected', selectedOrbs.includes(button.dataset.id)));
  updateConnectionUI();
  if (selectedOrbs.length === 2) {
    const [first, second] = selectedOrbs;
    field.querySelectorAll('.memory-orb').forEach(button => {
      if (selectedOrbs.includes(button.dataset.id)) {
        button.classList.remove('connection-pulse'); void button.offsetWidth; button.classList.add('connection-pulse');
        setTimeout(() => button.classList.remove('connection-pulse'), 900);
      }
    });
    // Queue writes so quickly choosing another pair cannot overwrite a connection.
    connectionQueue = connectionQueue.then(() => connectPair(first, second));
  }
}
function selectedPairIsConnected() {
  if (selectedOrbs.length !== 2) return false;
  const [first, second] = selectedOrbs;
  return allConnections().some(edge => (edge.from === first && edge.to === second) || (edge.from === second && edge.to === first));
}
function updateConnectionUI() {
  const names = selectedOrbs.map(id => memories.find(memory => memory.id === id)?.title || 'Untitled memory');
  $('#selection-hint').textContent = names.length ? 'Selected: ' + names.join(' + ') : 'Select an orb to edit it. Select two to connect them.';
  $('#edit-selected-memory').disabled = selectedOrbs.length !== 1;
  $('#toggle-connection').disabled = selectedOrbs.length !== 2 || !selectedPairIsConnected();
  $('#toggle-connection').textContent = 'Remove connection';
  $('#connection-status').textContent = selectedOrbs.length === 2 ? (selectedPairIsConnected() ? 'These memories are connected.' : 'Connecting these memories…') : '';
}
async function connectPair(first, second) {
  if (!memories.some(memory => memory.id === first) || !memories.some(memory => memory.id === second)) return;
  const key = [first, second].sort().join('|');
  const suppressed = new Set(suppressedConnections); suppressed.delete(key);
  const existing = constellations.find(group => group.id === defaultGroupId);
  const group = existing ? { ...existing, connections: [...existing.connections] } : { id: defaultGroupId, name: 'My connections', memoryIds: [], connections: [] };
  if (!manualConnections().some(edge => [edge.from, edge.to].sort().join('|') === key)) group.connections.push({ from: first, to: second });
  try {
    await writeConnectionChanges([group], suppressed);
    if (existing) constellations = constellations.map(item => item.id === group.id ? group : item);
    else constellations.push(group);
    suppressedConnections = suppressed; drawConnections(); updateConnectionUI();
    notice('Your memories resonate ✦');
  } catch (error) { $('#connection-status').textContent = 'Could not save this connection. Select the two memories to try again.'; }
}
function renderGroupManager() {
  const list = $('#group-list'); list.replaceChildren();
  for (const group of universeGroups) {
    const row = document.createElement('div'); row.className = 'group-row';
    const input = document.createElement('input'); input.value = group.name; input.maxLength = 60;
    input.setAttribute('aria-label', 'Name for ' + group.name);
    const rename = document.createElement('button'); rename.type = 'button'; rename.className = 'group-rename subtle-button'; rename.textContent = 'Save';
    rename.setAttribute('aria-label', 'Save name for ' + group.name);
    rename.addEventListener('click', () => renameWorldGroup(group, input.value));
    const remove = document.createElement('button'); remove.type = 'button'; remove.className = 'group-delete subtle-button'; remove.textContent = 'Delete';
    remove.setAttribute('aria-label', 'Delete group ' + group.name);
    remove.addEventListener('click', () => deleteWorldGroup(group));
    const patterns = document.createElement('select'); patterns.className = 'group-pattern-select';
    patterns.setAttribute('aria-label', 'Constellation pattern for ' + group.name);
    for (const [key, pattern] of Object.entries(constellationPatterns)) {
      const option = document.createElement('option'); option.value = key; option.textContent = pattern.name; patterns.append(option);
    }
    patterns.value = group.pattern || 'free';
    patterns.addEventListener('change', () => changeWorldPattern(group.id, patterns.value, patterns));
    row.append(input, rename, remove, patterns); list.append(row);
  }
  $('#add-group').disabled = universeGroups.length >= maxGroups;
  $('#group-name').disabled = universeGroups.length >= maxGroups;
  $('#group-status').textContent = universeGroups.length >= maxGroups ? 'You have reached the 8-group limit.' : universeGroups.length + ' of 8 groups';
}
async function changeWorldPattern(id, pattern, select) {
  const group = universeGroups.find(item => item.id === id);
  if (!group || !Object.hasOwn(constellationPatterns, pattern)) return;
  if (groupWrites.has(id)) { select.value = group.pattern || 'free'; return; }
  groupWrites.add(id);
  const updated = syncPatternSlots({ ...group, pattern }, memories);
  select.disabled = true;
  try {
    await writeWorldGroups(updated);
    universeGroups = universeGroups.map(item => item.id === id ? updated : item);
    renderWorld(); notice(constellationPatterns[pattern].name + ' pattern selected ✦');
  } catch (error) {
    select.value = group.pattern || 'free'; $('#group-status').textContent = 'Could not save the pattern. Please try again.';
  } finally { groupWrites.delete(id); select.disabled = false; }
}
async function renameWorldGroup(group, value) {
  group = universeGroups.find(item => item.id === group.id);
  if (!group || groupWrites.has(group.id)) { $('#group-status').textContent = 'Please wait for this group to finish saving.'; return; }
  const name = value.trim();
  if (!name) { $('#group-status').textContent = 'Please enter a group name.'; return; }
  if (name.toLowerCase() === 'unassigned' || universeGroups.some(item => item.id !== group.id && item.name.toLowerCase() === name.toLowerCase())) { $('#group-status').textContent = 'Please choose a different group name.'; return; }
  const updated = { ...group, name };
  groupWrites.add(group.id);
  try {
    await writeWorldGroups(updated); universeGroups = universeGroups.map(item => item.id === group.id ? updated : item);
    renderGroupManager(); updateClusterControls(); notice('Group renamed ✦');
  } catch (error) { $('#group-status').textContent = 'Could not rename the group. Please try again.'; }
  finally { groupWrites.delete(group.id); }
}
async function deleteWorldGroup(group) {
  if (groupWrites.has(group.id)) { $('#group-status').textContent = 'Please wait for this group to finish saving.'; return; }
  const affected = memories.filter(memory => memory.year === group.id).map(memory => ({ ...memory, year: '' }));
  if (!confirm('Delete “' + group.name + '”? Its ' + affected.length + ' memories will move to Unassigned; no memories or connections will be deleted.')) return;
  groupWrites.add(group.id);
  try {
    await writeWorldGroups(null, group.id, affected);
    const changed = new Map(affected.map(memory => [memory.id, memory]));
    memories = memories.map(memory => changed.get(memory.id) || memory);
    universeGroups = universeGroups.filter(item => item.id !== group.id);
    if (activeYear === group.id) { activeYear = null; navigationLevel = 'universe'; }
    renderGroupManager(); renderWorld(); notice('Group removed; its memories are Unassigned.');
  } catch (error) { $('#group-status').textContent = 'Could not delete the group. Please try again.'; }
  finally { groupWrites.delete(group.id); }
}
$('#add-group').addEventListener('click', async () => {
  if (addingGroup) return;
  const name = $('#group-name').value.trim();
  if (!name) { $('#group-status').textContent = 'Please enter a group name.'; return; }
  if (universeGroups.length >= maxGroups) { $('#group-status').textContent = 'You have reached the 8-group limit.'; return; }
  if (name.toLowerCase() === 'unassigned' || universeGroups.some(item => item.name.toLowerCase() === name.toLowerCase())) { $('#group-status').textContent = 'Please choose a different group name.'; return; }
  const slot = groupPositions.findIndex((position, index) => !universeGroups.some(group => group.slot === index));
  if (slot < 0) return;
  const group = { id: 'group-' + Date.now().toString() + Math.random().toString(36).slice(2, 7), name, slot };
  addingGroup = true; $('#add-group').disabled = true;
  try {
    await writeWorldGroups(group); universeGroups.push(group); universeGroups.sort((a, b) => a.slot - b.slot);
    $('#group-name').value = ''; renderGroupManager(); updateClusterControls(); renderAmbience(); notice('Group added ✦');
  } catch (error) { $('#group-status').textContent = 'Could not add the group. Please try again.'; $('#add-group').disabled = false; }
  finally { addingGroup = false; }
});
$('#edit-selected-memory').addEventListener('click', () => {
  const memory = memories.find(item => item.id === selectedOrbs[0]); if (memory) openEditor(memory);
});
$('#toggle-connection').addEventListener('click', () => {
  if (selectedOrbs.length !== 2) return;
  const [first, second] = selectedOrbs;
  connectionQueue = connectionQueue.then(async () => {
    const key = [first, second].sort().join('|');
    const groups = constellations.map(group => ({ ...group, connections: group.connections.filter(edge => [edge.from, edge.to].sort().join('|') !== key) }));
    const suppressed = new Set(suppressedConnections); suppressed.add(key);
    try {
      await writeConnectionChanges(groups, suppressed); constellations = groups; suppressedConnections = suppressed;
      drawConnections(); updateConnectionUI(); $('#connection-status').textContent = 'Connection removed.'; notice('Connection removed');
    } catch (error) { $('#connection-status').textContent = 'Could not remove the connection. Please try again.'; }
  });
});
$('#clear-echo').addEventListener('click', clearEcho);
$('#open-echo-memory').addEventListener('click', () => {
  const memory = memories.find(item => item.id === activeEchoId); if (memory) openMemory(memory);
});
// Recalculate curves when the world changes size.
window.addEventListener('resize', () => {
  const current = memories.find(memory => memory.id === activeEchoId);
  drawConnections();
  if (current) activateEcho(current);
});
$('#enter-button').addEventListener('click', () => { setScene('world'); drawConnections(); });
$('#home-button').addEventListener('click', () => { if (!editingWorld) { clearEcho(); setScene('entrance'); } });
$('#create-button').addEventListener('click', () => openEditor(null));
$('#close-editor').addEventListener('click', () => closeOverlay(editor));
$('#close-explore').addEventListener('click', closeMemory);
$('#back-to-world').addEventListener('click', closeMemory);
$('#explore-universe').addEventListener('click', () => { closeMemory(); selectYear(null); });
$('#media').addEventListener('change', event => {
  const file = event.target.files[0];
  $('#upload-label').textContent = file ? file.name : 'Choose a photo, video or audio';
  const original = memories.find(item => item.id === editingMemoryId);
  showPreviewMedia(file || (original && original.media), file ? file.type.split('/')[0] : original && original.mediaType);
});
form.addEventListener('input', updatePreview);
$('#emotion').addEventListener('change', event => {
  const color = emotionColors[event.target.value];
  if (color) {
    const option = Array.from(form.elements.color).find(input => input.value === color);
    if (option) option.checked = true;
    updatePreview();
  }
});
form.addEventListener('change', event => {
  const option = event.target;
  if (option.name === 'color' && $('#emotion').value && emotionColors[$('#emotion').value] !== option.value) $('#emotion').value = '';
});
$('#back-universe').addEventListener('click', () => selectYear(null));
$('#edit-world').addEventListener('click', () => {
  setEditing(true);
});
$('#save-world').addEventListener('click', async () => {
  try { await writeChanges(memories); setEditing(false); notice('Your arrangement is saved ✦'); }
  catch (error) { notice('Could not save your arrangement. Please try again.'); }
});
form.addEventListener('submit', async event => {
  event.preventDefault(); message.textContent = '';
  if (!database) { message.textContent = 'Storage is unavailable. Please check browser settings.'; return; }
  const old = memories.find(memory => memory.id === editingMemoryId);
  const file = $('#media').files[0];
  if (!file && !old) { message.textContent = 'Choose a photo, video, or audio recording first.'; return; }
  const type = file ? file.type.split('/')[0] : old.mediaType;
  if (!['image', 'video', 'audio'].includes(type)) { message.textContent = 'Please choose an image, video, or audio file.'; return; }
  const memory = {
    ...(old || {}),
    id: old ? old.id : Date.now().toString() + Math.random().toString(36).slice(2, 7),
    title: $('#title').value.trim(), date: $('#date').value, description: $('#description').value.trim(),
    mediaType: type, media: file || old.media, color: form.elements.color.value,
    year: $('#year').value, emotion: $('#emotion').value,
    size: Number($('#size').value), clarity: Number($('#clarity').value), intensity: Number($('#intensity').value),
    x: old ? old.x : 25 + Math.random() * 50, y: old ? old.y : 25 + Math.random() * 50
  };
  try {
    const updatedMemories = old ? memories.map(item => item.id === old.id ? memory : item) : [...memories, memory];
    const affectedIds = new Set([old && old.year, memory.year]);
    const updatedGroups = universeGroups.filter(group => affectedIds.has(group.id)).map(group => syncPatternSlots(group, updatedMemories));
    await writeChanges([memory], null, [], updatedGroups);
    memories = updatedMemories;
    universeGroups = universeGroups.map(group => updatedGroups.find(item => item.id === group.id) || group);
    closeOverlay(editor); renderWorld(old ? null : memory.id);
    notice(old ? 'Your memory has been updated ✦' : 'A new light in your world ✦');
  } catch (error) { message.textContent = 'Could not save this memory. Browser storage may be full; try a smaller file.'; }
});
$('#delete-memory').addEventListener('click', async () => {
  if (!confirm('Delete this memory from your world?')) return;
  try {
    const remaining = memories.filter(memory => memory.id !== editingMemoryId);
    const updatedGroups = constellations.map(group => ({ ...group, memoryIds: (group.memoryIds || []).filter(id => id !== editingMemoryId), connections: group.connections.filter(edge => edge.from !== editingMemoryId && edge.to !== editingMemoryId) }));
    const updatedWorldGroups = universeGroups.map(group => syncPatternSlots(group, remaining));
    await writeChanges(remaining, editingMemoryId, updatedGroups, updatedWorldGroups);
    memories = remaining; constellations = updatedGroups; universeGroups = updatedWorldGroups; selectedOrbs = [];
    updateConnectionUI();
    closeOverlay(editor); renderWorld(); notice('Memory removed from your world.');
  } catch (error) { message.textContent = 'Could not delete this memory. Please try again.'; }
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape') {
    if (!editor.hidden) closeOverlay(editor);
    else if (!explorer.hidden) closeMemory();
  }
});
// Initial state is the entrance. Loading does not change a user's choices.
setScene('entrance');
(async function start() {
  try { database = await openDatabase(); memories = await readAll(); await importPreviousMemories(); constellations = await readConstellations(); universeGroups = await readWorldGroups(); suppressedConnections = await readSuppressedConnections(); renderWorld(); }
  catch (error) { if (!universeGroups.length) universeGroups = groupPresets.map(group => ({ ...group })); renderWorld(); notice('Browser storage is unavailable. Memories cannot be saved.'); }
})();
