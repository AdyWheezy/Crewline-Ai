const KEY = 'todo.tasks';

/** An empty list when nothing is saved, or when what is saved can't be read. */
export function loadTasks(storage) {
  try {
    const saved = JSON.parse(storage.getItem(KEY) ?? '[]');
    return Array.isArray(saved) ? saved : [];
  } catch {
    return [];
  }
}

export function saveTasks(storage, tasks) {
  storage.setItem(KEY, JSON.stringify(tasks));
}
