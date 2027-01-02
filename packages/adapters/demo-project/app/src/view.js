const ENTITIES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const escapeHtml = (text) => text.replace(/[&<>"']/g, (character) => ENTITIES[character]);

/** One task as HTML. It knows nothing about the page, so it can be tested without one. */
export function taskRow(task) {
  const title = escapeHtml(task.title);
  const parts = [
    `<input type="checkbox" data-do="toggle" aria-label="Done: ${title}"${task.done ? ' checked' : ''} />`,
    `<span class="title">${title}</span>`,
    `<button type="button" class="quiet" data-do="remove" aria-label="Remove ${title}">Remove</button>`,
  ];
  return `<li class="task${task.done ? ' done' : ''}" data-id="${task.id}">${parts.join('')}</li>`;
}

export function taskList(tasks) {
  if (!tasks.length) return '<li class="empty">Nothing to do. Enjoy it.</li>';
  return tasks.map((task) => taskRow(task)).join('');
}
