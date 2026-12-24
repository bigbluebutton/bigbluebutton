// The update sent for a changed shape: the values to set, plus the paths of the keys that are
// gone. akka (WhiteboardModel.mergeUpdate) and the recording scripts (presentation.rb) apply it:
// maps merge key by key, anything else, arrays included, is replaced whole, then the removed
// keys are deleted.
const REMOVED_KEYS = 'removedKeys';

// Keys the server owns, or that never go away: their absence from a local record means nothing.
const REMOVABLE_ROOTS = ['props', 'meta'];
const KEPT_META_KEYS = ['synced', 'createdBy'];

const isMap = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
const has = (map, key) => Object.prototype.hasOwnProperty.call(map, key);

const isSame = (a, b) => {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, index) => isSame(item, b[index]));
  }
  if (isMap(a) && isMap(b)) {
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length
      && keys.every((key) => has(b, key) && isSame(a[key], b[key]));
  }
  return false;
};

const isRemovable = (path) => path.length > 1
  && REMOVABLE_ROOTS.includes(path[0])
  && !(path[0] === 'meta' && KEPT_META_KEYS.includes(path[1]));

const NOTHING = Symbol('nothing to set');
const ABSENT = Symbol('absent');

const compare = (bases, next, path, removed) => {
  if (bases.every((base) => base !== ABSENT && isSame(base, next))) return NOTHING;
  if (!isMap(next)) return next;

  const maps = bases.filter(isMap);
  maps.forEach((base) => Object.keys(base).forEach((key) => {
    const keyPath = [...path, key];
    if (!has(next, key) && isRemovable(keyPath) && !removed.some((r) => isSame(r, keyPath))) {
      removed.push(keyPath);
    }
  }));

  const set = {};
  Object.keys(next).forEach((key) => {
    const values = bases.map((base) => (isMap(base) && has(base, key) ? base[key] : ABSENT));
    const value = compare(values, next[key], [...path, key], removed);
    if (value !== NOTHING) set[key] = value;
  });
  // Where the server may hold no map at all, the map itself has to be sent, even empty.
  return maps.length < bases.length || Object.keys(set).length > 0 ? set : NOTHING;
};

/**
 * @param {object[]} bases every version of the shape the server may hold when the update arrives
 * @param {object} next the shape as it should be, as plain JSON
 * @returns {object|null} the update, or null when every base already equals `next`
 */
const diffShape = (bases, next) => {
  const removed = [];
  const set = compare(bases, next, [], removed);
  if (set === NOTHING && removed.length === 0) return null;
  return {
    ...(set === NOTHING ? {} : set),
    id: next.id,
    ...(removed.length > 0 && { [REMOVED_KEYS]: removed }),
  };
};

export {
  REMOVED_KEYS, ABSENT, isMap, isSame, diffShape,
};
