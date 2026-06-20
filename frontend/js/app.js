// Global Configuration & State
const API_BASE = 'http://localhost:5000/api';
const WS_BASE = 'ws://localhost:5000';

let state = {
  token: localStorage.getItem('token') || null,
  currentUser: null,
  projects: [],
  activeProject: null,
  tasks: [],
  activeTask: null,
  socket: null
};

// --- Toast Notifications Helper ---
function showToast(title, message, type = 'info') {
  const container = document.getElementById('toast-container');
  if (!container) return;

  const toast = document.createElement('div');
  toast.className = `toast toast-${type}`;
  
  let iconName = 'info';
  if (type === 'success') iconName = 'check-circle';
  if (type === 'warning') iconName = 'alert-triangle';

  toast.innerHTML = `
    <i data-lucide="${iconName}" class="toast-icon"></i>
    <div class="toast-content">
      <h4>${title}</h4>
      <p>${message}</p>
    </div>
  `;

  container.appendChild(toast);
  lucide.createIcons();

  // Slide out and remove
  setTimeout(() => {
    toast.classList.add('fade-out');
    setTimeout(() => {
      toast.remove();
    }, 300);
  }, 4000);
}

// --- API Request Wrapper ---
async function apiRequest(endpoint, options = {}) {
  const headers = {
    'Content-Type': 'application/json'
  };
  
  if (state.token) {
    headers['Authorization'] = `Bearer ${state.token}`;
  }

  const config = {
    ...options,
    headers: {
      ...headers,
      ...options.headers
    }
  };

  try {
    const response = await fetch(`${API_BASE}${endpoint}`, config);
    const data = await response.json();
    
    if (!response.ok) {
      throw new Error(data.error || 'Something went wrong');
    }
    
    return data;
  } catch (error) {
    console.error(`API Error on ${endpoint}:`, error.message);
    throw error;
  }
}

// --- WebSocket Connections ---
function connectWebSocket() {
  if (state.socket) {
    state.socket.close();
  }

  state.socket = new WebSocket(WS_BASE);

  state.socket.onopen = () => {
    console.log('WebSocket connection established');
    // If a project is already active, rejoin its channel
    if (state.activeProject) {
      state.socket.send(JSON.stringify({
        type: 'join_project',
        projectId: state.activeProject._id
      }));
    }
  };

  state.socket.onmessage = (event) => {
    try {
      const data = JSON.parse(event.data);
      handleWebSocketMessage(data);
    } catch (err) {
      console.error('Error parsing WS message:', err);
    }
  };

  state.socket.onclose = () => {
    console.log('WebSocket disconnected, reconnecting in 5s...');
    setTimeout(connectWebSocket, 5000);
  };
}

function handleWebSocketMessage(data) {
  if (data.projectId !== state.activeProject?._id) return;

  switch (data.type) {
    case 'member_added':
      state.activeProject = data.project;
      renderCollaborators();
      showToast('New Collaborator', `${data.newMember.username} joined the project.`, 'success');
      break;

    case 'task_created':
      state.tasks.push(data.task);
      renderBoard();
      showToast('Task Created', `"${data.task.title}" was added.`, 'info');
      break;

    case 'task_updated':
      state.tasks = state.tasks.map(t => t._id === data.task._id ? data.task : t);
      renderBoard();
      
      // If we have the updated task open in the modal, refresh its view
      if (state.activeTask && state.activeTask._id === data.task._id) {
        state.activeTask = data.task;
        populateTaskDetails(data.task);
      }
      break;

    case 'task_deleted':
      state.tasks = state.tasks.filter(t => t._id !== data.taskId);
      renderBoard();
      
      if (state.activeTask && state.activeTask._id === data.taskId) {
        closeModal(document.getElementById('task-detail-modal'));
        showToast('Task Deleted', 'The task you were viewing was deleted by another user.', 'warning');
      }
      break;

    case 'comment_created':
      // If we are viewing this task, append comment
      if (state.activeTask && state.activeTask._id === data.taskId) {
        appendCommentToUI(data.comment);
      }
      showToast('New Comment', `A comment was added to a task.`, 'info');
      break;
  }
}

// --- Authentication UI Flow ---
async function checkAuth() {
  if (!state.token) {
    showAuthScreen();
    return;
  }

  try {
    const user = await apiRequest('/auth/me');
    state.currentUser = user;
    showAppScreen();
    await loadWorkspace();
  } catch (error) {
    logout();
  }
}

function showAuthScreen() {
  document.getElementById('auth-screen').classList.remove('hidden');
  document.getElementById('app-screen').classList.add('hidden');
}

function showAppScreen() {
  document.getElementById('auth-screen').classList.add('hidden');
  document.getElementById('app-screen').classList.remove('hidden');
}

function logout() {
  localStorage.removeItem('token');
  state.token = null;
  state.currentUser = null;
  state.projects = [];
  state.activeProject = null;
  state.tasks = [];
  
  if (state.socket) {
    state.socket.close();
    state.socket = null;
  }

  showAuthScreen();
}

// --- Project Workflows ---
async function loadWorkspace() {
  // Update Current User profile visual in sidebar
  const userAvatar = document.getElementById('user-avatar');
  const userName = document.getElementById('user-name');
  
  userName.textContent = state.currentUser.username;
  userAvatar.textContent = state.currentUser.username.substring(0, 2);
  userAvatar.style.backgroundColor = state.currentUser.avatarColor;

  // Load user projects
  try {
    const projects = await apiRequest('/projects');
    state.projects = projects;
    renderProjectsList();
    
    // Auto select first project if available
    if (projects.length > 0) {
      selectProject(projects[0]._id);
    } else {
      showEmptyWorkspace();
    }
  } catch (error) {
    showToast('Load Error', 'Failed to retrieve projects.', 'warning');
  }
}

function renderProjectsList() {
  const list = document.getElementById('project-list');
  list.innerHTML = '';

  state.projects.forEach(project => {
    const li = document.createElement('li');
    li.className = `project-item ${state.activeProject?._id === project._id ? 'active' : ''}`;
    li.dataset.id = project._id;
    li.innerHTML = `
      <i data-lucide="folder"></i>
      <span>${escapeHTML(project.name)}</span>
    `;
    li.addEventListener('click', () => selectProject(project._id));
    list.appendChild(li);
  });

  lucide.createIcons();
}

async function selectProject(projectId) {
  const project = state.projects.find(p => p._id === projectId);
  if (!project) return;

  state.activeProject = project;
  renderProjectsList(); // update active styling

  // Connect WebSocket & Register to Project Room
  connectWebSocket();

  // Hide empty state, show project view
  document.getElementById('empty-workspace').classList.add('hidden');
  document.getElementById('active-project').classList.remove('hidden');

  // Fill project detail header
  document.getElementById('project-title').textContent = project.name;
  document.getElementById('project-desc').textContent = project.description || 'No description provided.';
  
  renderCollaborators();

  // Load Tasks
  try {
    const tasks = await apiRequest(`/projects/${projectId}/tasks`);
    state.tasks = tasks;
    renderBoard();
  } catch (error) {
    showToast('Error', 'Failed to load tasks for this project.', 'warning');
  }
}

function renderCollaborators() {
  const container = document.getElementById('project-members-avatars');
  container.innerHTML = '';

  state.activeProject.members.forEach(member => {
    const bubble = document.createElement('div');
    bubble.className = 'member-avatar-bubble';
    bubble.style.backgroundColor = member.avatarColor;
    bubble.textContent = member.username.substring(0, 2);
    bubble.title = member.username;
    container.appendChild(bubble);
  });
}

function showEmptyWorkspace() {
  document.getElementById('empty-workspace').classList.remove('hidden');
  document.getElementById('active-project').classList.add('hidden');
}

// --- Task Kanban Board Render ---
function renderBoard() {
  const columns = ['todo', 'in_progress', 'in_review', 'done'];
  
  columns.forEach(col => {
    const colContainer = document.getElementById(`cards-${col}`);
    const countBadge = document.getElementById(`count-${col}`);
    colContainer.innerHTML = '';
    
    const colTasks = state.tasks.filter(t => t.status === col);
    countBadge.textContent = colTasks.length;

    colTasks.forEach(task => {
      const card = createTaskCard(task);
      colContainer.appendChild(card);
    });
  });

  lucide.createIcons();
}

function createTaskCard(task) {
  const card = document.createElement('div');
  card.className = 'task-card';
  card.draggable = true;
  card.dataset.id = task._id;

  // Due date check
  let dueText = '';
  let dueClass = '';
  if (task.dueDate) {
    const dDate = new Date(task.dueDate);
    const today = new Date();
    today.setHours(0,0,0,0);
    
    dueText = dDate.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    if (dDate < today && task.status !== 'done') {
      dueClass = 'overdue';
    }
  }

  // Assignee initial circle
  let assigneeHTML = '';
  if (task.assignee) {
    assigneeHTML = `
      <div class="member-avatar-bubble card-assignee" 
           style="background-color: ${task.assignee.avatarColor}" 
           title="Assigned to ${task.assignee.username}">
        ${task.assignee.username.substring(0, 2)}
      </div>
    `;
  }

  card.innerHTML = `
    <div class="card-tags">
      <span class="priority-badge badge-${task.priority}">${task.priority}</span>
    </div>
    <h4>${escapeHTML(task.title)}</h4>
    <p>${escapeHTML(task.description || '')}</p>
    <div class="card-footer">
      ${task.dueDate ? `
        <div class="card-due ${dueClass}">
          <i data-lucide="calendar"></i>
          <span>${dueText}</span>
        </div>
      ` : ''}
      ${assigneeHTML}
    </div>
  `;

  // Drag & drop handlers
  card.addEventListener('dragstart', (e) => {
    card.classList.add('dragging');
    e.dataTransfer.setData('text/plain', task._id);
  });

  card.addEventListener('dragend', () => {
    card.classList.remove('dragging');
  });

  // Modal click
  card.addEventListener('click', () => openTaskDetailsModal(task));

  return card;
}

// --- Task Drag-and-Drop Actions ---
function setupDragAndDrop() {
  const columns = document.querySelectorAll('.board-column');

  columns.forEach(column => {
    const status = column.dataset.status;
    const cardsContainer = column.querySelector('.column-cards-container');

    column.addEventListener('dragover', (e) => {
      e.preventDefault();
      column.classList.add('drag-over');
    });

    column.addEventListener('dragleave', () => {
      column.classList.remove('drag-over');
    });

    column.addEventListener('drop', async (e) => {
      e.preventDefault();
      column.classList.remove('drag-over');

      const taskId = e.dataTransfer.getData('text/plain');
      const task = state.tasks.find(t => t._id === taskId);
      
      if (!task || task.status === status) return;

      // Optimistically update locally
      const oldStatus = task.status;
      task.status = status;
      renderBoard();

      try {
        await apiRequest(`/tasks/${taskId}`, {
          method: 'PUT',
          body: JSON.stringify({ status })
        });
      } catch (err) {
        // Rollback on fail
        task.status = oldStatus;
        renderBoard();
        showToast('Error', 'Failed to move task status.', 'warning');
      }
    });
  });
}

// --- Modals Controller Helper ---
function openModal(modal) {
  modal.classList.remove('hidden');
  document.getElementById('modal-backdrop').classList.remove('hidden');
}

function closeModal(modal) {
  modal.classList.add('hidden');
  document.getElementById('modal-backdrop').classList.add('hidden');
  state.activeTask = null;
}

// --- Task Details Modal Logic ---
async function openTaskDetailsModal(task) {
  state.activeTask = task;
  const modal = document.getElementById('task-detail-modal');

  // Fill detail fields
  populateTaskDetails(task);

  // Setup options for Assignee Select
  const assigneeSelect = document.getElementById('detail-task-assignee');
  assigneeSelect.innerHTML = '<option value="">Unassigned</option>';
  
  state.activeProject.members.forEach(member => {
    const option = document.createElement('option');
    option.value = member._id;
    option.textContent = member.username;
    if (task.assignee?._id === member._id || task.assignee === member._id) {
      option.selected = true;
    }
    assigneeSelect.appendChild(option);
  });

  // Load comments
  const commentsList = document.getElementById('comments-list');
  commentsList.innerHTML = '<div class="text-muted">Loading comments...</div>';

  openModal(modal);

  try {
    const comments = await apiRequest(`/tasks/${task._id}/comments`);
    commentsList.innerHTML = '';
    comments.forEach(comment => appendCommentToUI(comment));
  } catch (err) {
    commentsList.innerHTML = '<div class="text-muted">Failed to load comments.</div>';
  }
}

function populateTaskDetails(task) {
  document.getElementById('detail-task-project-name').textContent = state.activeProject.name;
  document.getElementById('detail-task-title').value = task.title;
  document.getElementById('detail-task-desc').value = task.description || '';
  document.getElementById('detail-task-status').value = task.status;
  document.getElementById('detail-task-priority').value = task.priority;
  document.getElementById('detail-task-due').value = task.dueDate ? task.dueDate.substring(0, 10) : '';
}

function appendCommentToUI(comment) {
  const commentsList = document.getElementById('comments-list');
  const bubble = document.createElement('div');
  bubble.className = 'comment-bubble';
  
  const createdDate = new Date(comment.createdAt).toLocaleString(undefined, { 
    month: 'short', 
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });

  bubble.innerHTML = `
    <div class="user-avatar" style="background-color: ${comment.author.avatarColor || 'var(--accent-primary)'}; width: 30px; height: 30px; font-size: 0.75rem;">
      ${comment.author.username.substring(0, 2)}
    </div>
    <div style="flex-grow: 1;">
      <div class="comment-header">
        <span class="comment-author">${escapeHTML(comment.author.username)}</span>
        <span class="comment-time">${createdDate}</span>
      </div>
      <div class="comment-body">${escapeHTML(comment.content)}</div>
    </div>
  `;
  commentsList.appendChild(bubble);
  commentsList.scrollTop = commentsList.scrollHeight; // scroll to bottom
}

// Save detailed changes helper
async function saveActiveTaskDetails() {
  if (!state.activeTask) return;

  const title = document.getElementById('detail-task-title').value;
  const description = document.getElementById('detail-task-desc').value;
  const status = document.getElementById('detail-task-status').value;
  const priority = document.getElementById('detail-task-priority').value;
  const assigneeVal = document.getElementById('detail-task-assignee').value;
  const dueDate = document.getElementById('detail-task-due').value || null;

  const body = {
    title,
    description,
    status,
    priority,
    assignee: assigneeVal || null,
    dueDate
  };

  try {
    const updated = await apiRequest(`/tasks/${state.activeTask._id}`, {
      method: 'PUT',
      body: JSON.stringify(body)
    });
    
    // Update local state and board
    state.tasks = state.tasks.map(t => t._id === updated._id ? updated : t);
    renderBoard();
  } catch (err) {
    showToast('Error', 'Failed to update task details.', 'warning');
  }
}

// --- DOM Event Listeners & Bootstrapping ---
document.addEventListener('DOMContentLoaded', () => {
  // Init Icons
  lucide.createIcons();

  // Auth screen toggle links
  document.getElementById('to-register').addEventListener('click', (e) => {
    e.preventDefault();
    document.getElementById('login-form').classList.add('hidden');
    document.getElementById('register-form').classList.remove('hidden');
    document.getElementById('auth-subtitle').textContent = 'Sign up to create custom boards and start work.';
  });

  document.getElementById('to-login').addEventListener('click', (e) => {
    e.preventDefault();
    document.getElementById('login-form').classList.remove('hidden');
    document.getElementById('register-form').classList.add('hidden');
    document.getElementById('auth-subtitle').textContent = 'Login to coordinate with your team in real-time.';
  });

  // Handle Register
  document.getElementById('register-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const username = document.getElementById('register-username').value;
    const email = document.getElementById('register-email').value;
    const password = document.getElementById('register-password').value;

    try {
      const data = await apiRequest('/auth/register', {
        method: 'POST',
        body: JSON.stringify({ username, email, password })
      });
      state.token = data.token;
      state.currentUser = data.user;
      localStorage.setItem('token', data.token);
      
      showAppScreen();
      await loadWorkspace();
      showToast('Registration Success', 'Your account has been created.', 'success');
      e.target.reset();
    } catch (err) {
      showToast('Registration Failed', err.message, 'warning');
    }
  });

  // Handle Login
  document.getElementById('login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const username = document.getElementById('login-username').value;
    const password = document.getElementById('login-password').value;

    try {
      const data = await apiRequest('/auth/login', {
        method: 'POST',
        body: JSON.stringify({ username, password })
      });
      state.token = data.token;
      state.currentUser = data.user;
      localStorage.setItem('token', data.token);

      showAppScreen();
      await loadWorkspace();
      showToast('Login Success', 'Welcome back!', 'success');
      e.target.reset();
    } catch (err) {
      showToast('Login Failed', err.message, 'warning');
    }
  });

  // Logout button
  document.getElementById('logout-btn').addEventListener('click', logout);

  // Invite Member Popover Toggles
  const inviteBtn = document.getElementById('invite-btn');
  const invitePopover = document.getElementById('invite-popover');
  inviteBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    invitePopover.classList.toggle('hidden');
  });

  document.addEventListener('click', (e) => {
    if (!invitePopover.contains(e.target) && e.target !== inviteBtn) {
      invitePopover.classList.add('hidden');
    }
  });

  // Handle Invitation Submissions
  document.getElementById('invite-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const usernameOrEmail = document.getElementById('invite-input').value;
    
    try {
      const updatedProj = await apiRequest(`/projects/${state.activeProject._id}/members`, {
        method: 'POST',
        body: JSON.stringify({ usernameOrEmail })
      });
      state.activeProject = updatedProj;
      renderCollaborators();
      
      // Update local state list entry
      state.projects = state.projects.map(p => p._id === updatedProj._id ? updatedProj : p);
      
      showToast('Invitation Accepted', `${usernameOrEmail} was added to the project.`, 'success');
      document.getElementById('invite-input').value = '';
      invitePopover.classList.add('hidden');
    } catch (err) {
      showToast('Invitation Error', err.message, 'warning');
    }
  });

  // Project Creation Modal events
  const createProjModal = document.getElementById('create-project-modal');
  document.getElementById('open-create-proj-modal').addEventListener('click', () => openModal(createProjModal));
  document.getElementById('empty-create-btn').addEventListener('click', () => openModal(createProjModal));

  document.getElementById('create-project-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = document.getElementById('proj-name').value;
    const description = document.getElementById('proj-desc').value;

    try {
      const newProj = await apiRequest('/projects', {
        method: 'POST',
        body: JSON.stringify({ name, description })
      });
      state.projects.push(newProj);
      renderProjectsList();
      selectProject(newProj._id);
      
      closeModal(createProjModal);
      e.target.reset();
      showToast('Project Created', `Project "${name}" is ready for tasks.`, 'success');
    } catch (err) {
      showToast('Error', 'Failed to create project.', 'warning');
    }
  });

  // Task Creation Inline triggers & Modal events
  const createTaskModal = document.getElementById('create-task-modal');
  document.querySelectorAll('.add-task-inline').forEach(btn => {
    btn.addEventListener('click', (e) => {
      const col = btn.dataset.column;
      document.getElementById('task-form-status').value = col;

      // Populate Assignee options for Create Task
      const taskAssigneeSelect = document.getElementById('task-assignee');
      taskAssigneeSelect.innerHTML = '<option value="">Unassigned</option>';
      
      state.activeProject.members.forEach(member => {
        const option = document.createElement('option');
        option.value = member._id;
        option.textContent = member.username;
        taskAssigneeSelect.appendChild(option);
      });

      openModal(createTaskModal);
    });
  });

  document.getElementById('create-task-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const status = document.getElementById('task-form-status').value;
    const title = document.getElementById('task-title').value;
    const description = document.getElementById('task-desc').value;
    const priority = document.getElementById('task-priority').value;
    const assigneeId = document.getElementById('task-assignee').value;
    const dueDate = document.getElementById('task-due').value || null;

    try {
      const newTask = await apiRequest(`/projects/${state.activeProject._id}/tasks`, {
        method: 'POST',
        body: JSON.stringify({ title, description, priority, assigneeId, dueDate })
      });

      // Move task to correct status container if it was created inline in in_progress / review etc
      if (status !== 'todo') {
        const updated = await apiRequest(`/tasks/${newTask._id}`, {
          method: 'PUT',
          body: JSON.stringify({ status })
        });
        state.tasks.push(updated);
      } else {
        state.tasks.push(newTask);
      }

      renderBoard();
      closeModal(createTaskModal);
      e.target.reset();
      showToast('Task Added', `"${title}" was added to column.`, 'success');
    } catch (err) {
      showToast('Error', 'Failed to create task.', 'warning');
    }
  });

  // Comments Submissions
  document.getElementById('comment-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!state.activeTask) return;
    const input = document.getElementById('comment-input');
    const content = input.value;

    try {
      const newComment = await apiRequest(`/tasks/${state.activeTask._id}/comments`, {
        method: 'POST',
        body: JSON.stringify({ content })
      });
      appendCommentToUI(newComment);
      input.value = '';
    } catch (err) {
      showToast('Comment Error', 'Failed to save comment.', 'warning');
    }
  });

  // Task detailed updates save events (Autosave when select or inputs blur)
  const detailModal = document.getElementById('task-detail-modal');
  const autosaveElements = [
    document.getElementById('detail-task-title'),
    document.getElementById('detail-task-desc'),
    document.getElementById('detail-task-status'),
    document.getElementById('detail-task-priority'),
    document.getElementById('detail-task-assignee'),
    document.getElementById('detail-task-due')
  ];

  autosaveElements.forEach(elem => {
    elem.addEventListener('change', saveActiveTaskDetails);
    // for text inputs, save on blur
    if (elem.tagName === 'INPUT' || elem.tagName === 'TEXTAREA') {
      elem.addEventListener('blur', saveActiveTaskDetails);
    }
  });

  // Task Deletion button
  document.getElementById('delete-task-btn').addEventListener('click', async () => {
    if (!state.activeTask || !confirm('Are you sure you want to delete this task?')) return;

    try {
      await apiRequest(`/tasks/${state.activeTask._id}`, {
        method: 'DELETE'
      });
      state.tasks = state.tasks.filter(t => t._id !== state.activeTask._id);
      renderBoard();
      closeModal(detailModal);
      showToast('Task Deleted', 'The task has been deleted.', 'info');
    } catch (err) {
      showToast('Error', 'Failed to delete task.', 'warning');
    }
  });

  // Modal Cancel / Close triggers
  document.querySelectorAll('.modal-close-btn, .modal-cancel').forEach(btn => {
    btn.addEventListener('click', () => {
      closeModal(btn.closest('.modal'));
    });
  });

  // Backdrop clicking closes open modals
  document.getElementById('modal-backdrop').addEventListener('click', () => {
    document.querySelectorAll('.modal:not(.hidden)').forEach(modal => {
      closeModal(modal);
    });
  });

  // Bootstrap Drag & Drop
  setupDragAndDrop();

  // Run Auth Check
  checkAuth();
});

// --- Simple Utility Helpers ---
function escapeHTML(str) {
  if (!str) return '';
  return str.replace(/[&<>'"]/g, 
    tag => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      "'": '&#39;',
      '"': '&quot;'
    }[tag] || tag)
  );
}
