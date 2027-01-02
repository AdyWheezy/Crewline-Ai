import { formatDay, today } from './dates.js';
import { loadTasks, saveTasks } from './storage.js';
import { addTask, countOpen, removeTask, sortTasks, toggleTask } from './tasks.js';
import { taskList } from './view.js';

const $ = (id) => document.getElementById(id);
let tasks = loadTasks(localStorage);

function show() {
  const open = countOpen(tasks);
  $('today').textContent = formatDay(today());
  $('list').innerHTML = taskList(sortTasks(tasks));
  $('left').textContent = open === 1 ? '1 task left' : `${open} tasks left`;
}

function change(next) {
  tasks = next;
  saveTasks(localStorage, tasks);
  show();
}

$('add').addEventListener('submit', (event) => {
  event.preventDefault();
  change(addTask(tasks, $('title').value));
  event.target.reset();
  $('title').focus();
});

$('list').addEventListener('click', (event) => {
  const action = event.target.dataset.do;
  const id = Number(event.target.closest('[data-id]')?.dataset.id);
  if (action === 'toggle') change(toggleTask(tasks, id));
  if (action === 'remove') change(removeTask(tasks, id));
});

show();
