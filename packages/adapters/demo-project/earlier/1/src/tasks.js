// The list is an array of { id, title, done }. Every function returns a new array.

const nextId = (tasks) => Math.max(0, ...tasks.map((task) => task.id)) + 1;

export function addTask(tasks, title) {
  const name = title.trim();
  if (!name) return tasks;
  return [...tasks, { id: nextId(tasks), title: name, done: false }];
}

export function toggleTask(tasks, id) {
  return tasks.map((task) => (task.id === id ? { ...task, done: !task.done } : task));
}

export function removeTask(tasks, id) {
  return tasks.filter((task) => task.id !== id);
}

export function countOpen(tasks) {
  return tasks.filter((task) => !task.done).length;
}
