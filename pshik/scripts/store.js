// Минимальное KV-хранилище поверх одного JSON-файла.
// Заменяет node:sqlite (DatabaseSync), который Антон просил убрать.
// Интерфейс совпадает с прежним: get/set/del/keys возвращают и принимают
// уже разобранные значения (объекты/примитивы), как ожидают local.mjs,
// network.js и integration.js.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export function createStore(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const file = path.join(dataDir, 'kv.json');
  let cache = null;
  let stamp = null;

  // Права могут быть выданы отдельным процессом (scripts/admin.mjs), поэтому
  // кэш сверяется с mtime и размером файла при каждом обращении.
  function mark() {
    try {
      const s = fs.statSync(file);
      stamp = s.mtimeMs + ':' + s.size;
    } catch {
      stamp = 'missing';
    }
  }

  function load() {
    const before = stamp;
    mark();
    if (cache && before === stamp) return cache;
    try {
      cache = JSON.parse(fs.readFileSync(file, 'utf8'));
      mark();
    } catch {
      cache = {};
    }
    return cache;
  }

  // Атомарная запись: пишем во временный файл и переименовываем.
  function flush() {
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(load()));
    fs.renameSync(tmp, file);
    mark();
  }

  return {
    get(k) {
      const m = load();
      return k in m ? m[k] : undefined;
    },
    set(k, v) {
      const m = load();
      m[k] = v;
      flush();
    },
    del(k) {
      const m = load();
      if (k in m) {
        delete m[k];
        flush();
      }
    },
    keys(prefix) {
      return Object.keys(load()).filter((k) => k.startsWith(prefix));
    },
    // Групповая запись в одну операцию (аналог транзакции BEGIN/COMMIT).
    transaction(fn) {
      const m = load();
      const snapshot = { ...m };
      try {
        const result = fn({
          get: (k) => (k in m ? m[k] : undefined),
          set: (k, v) => { m[k] = v; },
          del: (k) => { delete m[k]; },
        });
        flush();
        return result;
      } catch (error) {
        cache = snapshot; // откат в памяти
        throw error;
      }
    },
  };
}
